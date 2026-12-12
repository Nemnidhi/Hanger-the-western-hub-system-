import mongoose from "mongoose";
import { Contact, Location, MediaTag, Order, ReplyLog, Sku, StockLevel, Style } from "../models/index.js";
import { orderSizes, waIdFromPhone } from "../commerce/picks.js";
import { sizeLabel } from "../commerce/catalog.js";
import { statusWords } from "../commerce/messages.js";
import { stateForAddress } from "../commerce/pincode.js";
import { detectIntent, HANDOFF_INTENTS } from "./intents.js";
import { lookUrl, trackLink } from "../instagram/links.js";
import { CLAIM_WORDS, codLine, returnsLine, shippingLine } from "../commerce/policy.js";

// The reply engine (docs/MESSAGING_AUTOMATION.md). One decision for a customer's message, the same for
// Instagram DMs and WhatsApp; the channel only changes how the answer is sent. Layers, first that
// answers wins:
//   0 flow     the owner's own keyword rules (Settings > Automatic replies)
//   1 context  the pieces the chat is about: the reel / post / ad she came from, a code or our link
//   2 intent   the common questions, answered from the shop's own data
//   4 handoff  complaints, returns, payments, "human": a person takes over
// Nothing understood: layer "none" (the AI in phase 2, else staff in the inbox; no reply is sent).

const rupees = (paise) => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
const CONTEXT_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_CARDS = 5;

export const MENU = [
  { id: "ar:new", title: "New arrivals" },
  { id: "ar:track", title: "Track my order" },
  { id: "ar:human", title: "Talk to the team" },
];
const BUTTON_INTENTS = { "ar:new": "new_arrivals", "ar:track": "order_status", "ar:human": "human", "ar:buy": "how_to_buy" };

/** Live styles with the sizes in stock for online orders (the online stock room, else every location). */
export async function loadPieces({ tenantId, settings, codes = null }) {
  const filter = { tenantId, status: "live" };
  if (codes) filter.code = mongoose.trusted({ $in: codes.map((code) => String(code).toUpperCase()) });
  const styles = await Style.find(filter).lean();
  if (!styles.length) return [];
  const skus = await Sku.find({ tenantId, styleId: mongoose.trusted({ $in: styles.map((style) => style._id) }) }).lean();
  const online = settings.onlineLocationCode ? await Location.findOne({ tenantId, code: settings.onlineLocationCode }).lean() : null;
  const levels = await StockLevel.find({ tenantId, skuId: mongoose.trusted({ $in: skus.map((sku) => sku._id) }), ...(online ? { locationId: online._id } : {}) }).lean();
  const available = new Map();
  for (const level of levels) available.set(String(level.skuId), (available.get(String(level.skuId)) || 0) + Math.max(0, level.available || 0));
  return styles.map((style) => {
    const own = skus.filter((sku) => String(sku.styleId) === String(style._id));
    const sizes = orderSizes(own.map((sku) => sku.size));
    const stock = Object.fromEntries(own.map((sku) => [sku.size, available.get(String(sku._id)) || 0]));
    return {
      code: style.code,
      name: style.name,
      category: style.category,
      colour: style.attributes?.colour || "",
      fabric: style.attributes?.fabric || "",
      fit: style.attributes?.fit || "",
      pattern: style.attributes?.pattern || "",
      description: style.description || "",
      highlights: style.highlights || [],
      sizing: style.sizing || "true",
      pricePaise: style.pricePaise,
      images: style.images || [],
      since: new Date(style.liveAt || style.createdAt || 0),
      sizes,
      inStock: sizes.filter((size) => stock[size] > 0),
      stock,
      skuBySize: Object.fromEntries(own.map((sku) => [sku.size, sku.code])),
    };
  });
}

/**
 * The pieces a chat is about: codes she wrote or linked, the tagged post / reel / ad, the pieces the AI
 * was sure it saw in her photo, or what it was about lately. `mediaId`: the tagged post it came from.
 */
export async function contextCodesFor({ tenantId, found, mediaIds = [], photoCodes = [], remembered = [], rememberedAt = null, rememberedMediaId = "", now = new Date() }) {
  if (found.codes.length) return { codes: found.codes, source: "message", mediaId: "" };
  const ids = mediaIds.filter(Boolean).map(String);
  if (ids.length) {
    const tags = await MediaTag.find({ tenantId, mediaId: mongoose.trusted({ $in: ids }) }).lean();
    const tagged = tags.filter((tag) => tag.codes.length);
    const codes = tagged.flatMap((tag) => tag.codes);
    if (codes.length) return { codes: [...new Set(codes)], source: "post", mediaId: tagged[0].mediaId };
  }
  if (photoCodes.length) return { codes: [...new Set(photoCodes)], source: "photo", mediaId: "" };
  if (remembered.length && rememberedAt && now - new Date(rememberedAt) < CONTEXT_MS) return { codes: remembered, source: "earlier", mediaId: rememberedMediaId || "" };
  return { codes: [], source: "", mediaId: "" };
}

/**
 * A product card: photo, name, price, sizes in stock, and the two ways to buy it. `track`: { ref, mediaId,
 * channel, link } marks the Buy now link (see trackLink), so her order is counted for the chat, the reel and the link.
 */
export function cardFor(piece, { size = "", storeUrl = "", waNumber = "", track = null, look = "" } = {}) {
  const wanted = size && piece.stock[size] > 0 ? size : "";
  const store = String(storeUrl || "").replace(/\/$/, "");
  const ask = `Hi, I want ${piece.code}${wanted ? ` in ${wanted}` : ""} (${piece.name})`;
  return {
    code: piece.code,
    title: piece.name.slice(0, 80),
    subtitle: `${rupees(piece.pricePaise)} · ${piece.inStock.length ? `Sizes ${piece.inStock.map(sizeLabel).join(" ")}` : "Sold out"}`.slice(0, 80),
    image: piece.images[0] || "",
    buyUrl: store ? (track ? trackLink : (url) => url)(`${store}/p/${encodeURIComponent(piece.code.toLowerCase())}${wanted ? `?size=${encodeURIComponent(wanted)}` : ""}`, track || {}) : "",
    waUrl: waNumber ? `https://wa.me/${waNumber}?text=${encodeURIComponent(ask)}` : "",
    ...(look ? { lookUrl: look } : {}),
    skuCode: piece.skuBySize[wanted] || piece.skuBySize[piece.inStock[0]] || "",
  };
}

const keywordMatches = (text, keyword) => {
  const word = String(keyword || "").trim().toLowerCase();
  if (!word || word === "*") return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(String(text || "").toLowerCase());
};

/** The owner's rule this message matches (layer 0), or null. */
export function matchOwnerRule(text, rules) {
  return (rules || []).find((rule) => (rule.keywords || []).some((keyword) => keywordMatches(text, keyword))) || null;
}

function sizeChartText(settings, piece) {
  const charts = settings.shop?.sizeCharts || [];
  const chart = (piece && charts.find((entry) => (entry.categories || []).includes(piece.category))) || charts.find((entry) => !(entry.categories || []).length) || charts[0];
  if (!chart) return "";
  const [, ...measures] = chart.columns || [];
  const rows = (chart.rows || []).map((row) => `${row[0]}: ${measures.map((name, index) => `${name} ${row[index + 1]}`).join(", ")}`);
  const fit = piece?.sizing === "runs_small" ? "\nThis piece runs small: take one size up." : piece?.sizing === "runs_large" ? "\nThis piece runs large: take one size down." : "";
  return `Size chart${chart.unit ? ` (${chart.unit})` : ""}:\n${rows.join("\n")}${chart.note ? `\n${chart.note}` : ""}${fit}`;
}

function orderLine(order, prefix) {
  const tracking = order.shipment?.awb ? (order.shipment.provider === "shiprocket" ? ` Track it here: https://shiprocket.co/tracking/${encodeURIComponent(order.shipment.awb)}` : ` ${order.shipment.courier || "Courier"} tracking number ${order.shipment.awb}.`) : "";
  return `Your order ${prefix}-${order.number} is ${statusWords(order)}.${tracking}`;
}

/** Her recent orders (WhatsApp: by her number; Instagram: by the linked customer, or the order number and phone she sends). */
async function ordersFor({ tenantId, customer, found }) {
  if (customer?.contactId) {
    const orders = await Order.find({ tenantId, contactId: customer.contactId, status: mongoose.trusted({ $ne: "draft" }) }).sort({ createdAt: -1 }).limit(3).lean();
    if (found.orderNumber) {
      const named = orders.find((order) => order.number === found.orderNumber) || (await Order.findOne({ tenantId, contactId: customer.contactId, number: found.orderNumber }).lean());
      if (named) return { orders: [named] };
    }
    if (orders.length) return { orders };
  }
  // Someone we do not know by phone (Instagram): only with the order number AND the phone it was placed with.
  if (found.orderNumber && found.phone) {
    const waId = waIdFromPhone(found.phone);
    const order = await Order.findOne({ tenantId, number: found.orderNumber }).lean();
    const contact = order?.contactId ? await Contact.findOne({ _id: order.contactId, tenantId }).lean() : null;
    if (order && contact && contact.waId === waId) return { orders: [order], link: { contactId: contact._id, waId } };
  }
  return { orders: [] };
}

const firstLine = (pieces) => pieces.slice(0, 3).map((piece) => `${piece.name}: ${rupees(piece.pricePaise)}${piece.inStock.length ? `, sizes in stock ${piece.inStock.map(sizeLabel).join(", ")}` : ", sold out right now"}.`).join("\n");

/**
 * Decides the answer to one message. `channel` is "whatsapp" or "instagram". `customer` is
 * { contactId } when the shop knows her. `mediaIds` are the posts / reels / ads her message comes from;
 * `remembered` / `rememberedAt` what the chat was about before. `photoCodes`: the pieces the AI was sure
 * it saw in her photo; `photoUnsure`: she sent a photo lately that the AI could not place (a person
 * looks at it). `track`: { ref (Instagram's signed chat), channel, link (the ChatLink token) }, put on every link we send.
 * Returns { layer, intent, text, cards, images, buttons, handoff, reason, note, codes, link, mediaId }.
 */
export async function decideReply({ tenantId, config, settings, channel, text, payload = "", mediaIds = [], photoCodes = [], photoUnsure = false, remembered = [], rememberedAt = null, rememberedMediaId = "", customer = null, track = null, now = new Date() }) {
  const setup = settings.replies || {};
  const brand = settings.brandName || "our shop";
  const prefix = settings.orderPrefix || "ORD";
  const storeUrl = config.PUBLIC_STORE_URL || "";
  const waNumber = waIdFromPhone(settings.shop?.whatsappNumber || "") || "";
  const found = detectIntent(text, { orderPrefix: prefix, storeUrl });
  let intent = BUTTON_INTENTS[payload] || found.intent;
  const out = { layer: "intent", intent, text: "", cards: [], images: [], buttons: [], handoff: false, reason: "", note: "", codes: [], link: null, mediaId: "" };
  const handTo = (reason, reply) => Object.assign(out, { layer: "handoff", intent: reason, handoff: true, reason, note: String(text || "").slice(0, 200), text: reply || "Thank you for telling us. A person from our team will reply here shortly." });

  // Layer 0: the owner's own rules.
  const rule = payload ? null : matchOwnerRule(text, setup.rules);
  if (rule) {
    const pieces = rule.codes?.length ? await loadPieces({ tenantId, settings, codes: rule.codes }) : [];
    Object.assign(out, { layer: "flow", intent: "rule", text: String(rule.reply || "").replaceAll("{brand}", brand).replaceAll("{link}", storeUrl).trim(), cards: pieces.map((piece) => cardFor(piece, { storeUrl, waNumber, track })) });
    if (rule.handoff) Object.assign(out, { handoff: true, reason: "rule", note: String(text || "").slice(0, 200) });
    if (!out.text) out.text = out.handoff ? "A person from our team will reply here shortly." : "";
    return out;
  }

  if (HANDOFF_INTENTS.has(intent)) {
    return handTo(intent, intent === "complaint" ? "We are sorry about this. A person from our team will look into it and reply here shortly." : intent === "human" ? "Sure. A person from our team will reply here shortly." : undefined);
  }
  if (intent === "ack") return { ...out, layer: "none", intent: "ack" };

  // Layer 1: what the chat is about.
  const context = await contextCodesFor({ tenantId, found, mediaIds, photoCodes, remembered, rememberedAt, rememberedMediaId, now });
  // In the order staff tagged them (or the AI ranked them): the first is the main piece.
  const named = context.codes.length ? (await loadPieces({ tenantId, settings, codes: context.codes })).sort((a, b) => context.codes.indexOf(a.code) - context.codes.indexOf(b.code)) : [];
  // She sent a screenshot the AI could not place, or a reel or post not tagged yet: a person checks it,
  // rather than asking her for the reel she just sent.
  const pieceQuestion = ["", "price", "availability", "photo", "colours", "fabric", "how_to_buy", "greeting"].includes(intent || "");
  if (!named.length && pieceQuestion && (photoUnsure || (channel === "instagram" && mediaIds.some(Boolean)))) {
    return handTo(photoUnsure ? "screenshot" : "untagged_post", "Thank you! Let me check this piece for you. A person from our team will reply here shortly.");
  }
  // A code that is not one of ours may be her order number ("TH-1042").
  if (!named.length && found.codes.length && found.orderNumber && !intent) intent = "order_status";
  if (!named.length && found.codes.length && intent === "price" && found.orderNumber && found.codes.every((code) => code.startsWith(`${prefix}-`))) intent = "order_status";
  if (named.length) Object.assign(out, { layer: ["message", "post", "photo"].includes(context.source) ? "context" : "intent", codes: named.map((piece) => piece.code), mediaId: context.mediaId });
  const size = found.size;
  const tracking = track ? { ...track, mediaId: context.mediaId || "" } : null;
  // A reel with several pieces (or a photo showing them): each card also offers the whole look at once.
  const namedCodes = new Set(named.map((piece) => piece.code));
  const look = track && named.length >= 2 ? lookUrl(storeUrl, named.map((piece) => piece.code), { size, ...tracking }) : "";
  const cards = (pieces) => pieces.slice(0, MAX_CARDS).map((piece) => cardFor(piece, { size, storeUrl, waNumber, track: tracking, look: namedCodes.has(piece.code) ? look : "" }));
  const newest = async (filter = () => true) => (await loadPieces({ tenantId, settings })).filter((piece) => piece.inStock.length && filter(piece)).sort((a, b) => b.since - a.since);
  const whichPiece = async (lead) => {
    const fresh = (await newest(size ? (piece) => piece.stock[size] > 0 : undefined)).slice(0, 4);
    out.text = `${lead} Send me the reel or post, or the code on it (like ${fresh[0]?.code || "DRS-015"}).${fresh.length ? `\n\nNew in${size ? ` size ${size}` : ""}:` : ""}`;
    out.cards = cards(fresh);
    return out;
  };

  // A greeting that replies to a tagged reel is a question about that piece.
  if ((intent === "greeting" || !intent) && named.length && context.source !== "earlier") intent = "price";
  out.intent = intent;

  switch (intent) {
    case "greeting":
      out.text = String(setup.welcome || "Hi! How can we help?").replaceAll("{brand}", brand);
      out.buttons = MENU;
      out.layer = "intent";
      return out;
    case "thanks":
      out.text = "You're welcome! Happy to help 💛";
      return out;
    case "price":
    case "how_to_buy": {
      if (!named.length) return intent === "price" ? whichPiece("Happy to help with the price!") : Object.assign(out, { text: howToBuy(channel, storeUrl) });
      const sizeLine = size ? named.map((piece) => (piece.stock[size] > 0 ? `${size} is in stock in the ${piece.name}.` : `${size} is sold out in the ${piece.name}.`)).slice(0, 2).join(" ") : "";
      out.text = [firstLine(named), sizeLine, intent === "how_to_buy" ? howToBuy(channel, storeUrl) : ""].filter(Boolean).join("\n");
      out.cards = cards(named);
      return out;
    }
    case "availability": {
      if (!named.length) {
        if (!size) return whichPiece("Which piece would you like?");
        const fresh = (await newest((piece) => piece.stock[size] > 0)).slice(0, 4);
        out.text = fresh.length ? `Here is what's in stock in ${size}:` : `Nothing new is in stock in ${size} right now. A person from our team will check for you.`;
        out.cards = cards(fresh);
        if (!fresh.length) Object.assign(out, { handoff: true, reason: "unsure", note: `Asked for size ${size}` });
        return out;
      }
      const piece = named[0];
      if (size && piece.stock[size] > 0) out.text = `Yes! The ${piece.name} is in stock in ${size}: ${rupees(piece.pricePaise)}.${piece.stock[size] <= 2 ? " Only a few left." : ""}`;
      else if (size && piece.sizes.includes(size)) out.text = `Sorry, ${size} is sold out in the ${piece.name}.${piece.inStock.length ? ` In stock: ${piece.inStock.map(sizeLabel).join(", ")}.` : ""}`;
      else if (size) out.text = `The ${piece.name} does not come in ${size}.${piece.inStock.length ? ` In stock: ${piece.inStock.map(sizeLabel).join(", ")}.` : ""}`;
      else out.text = piece.inStock.length ? `The ${piece.name} is in stock in ${piece.inStock.map(sizeLabel).join(", ")}: ${rupees(piece.pricePaise)}.` : `Sorry, the ${piece.name} is sold out right now.`;
      const missing = !piece.inStock.length || (size && !(piece.stock[size] > 0));
      const alike = missing ? (await newest((other) => other.code !== piece.code && other.category === piece.category && (!size || other.stock[size] > 0))).slice(0, 3) : [];
      if (alike.length) out.text += `\n\nSimilar ${size ? `in ${size} ` : ""}in stock:`;
      out.cards = cards(missing ? alike : named);
      return out;
    }
    case "photo": {
      if (!named.length) return whichPiece("Sure!");
      const piece = named[0];
      out.text = piece.images.length > 1 ? `Here are more photos of the ${piece.name}.` : `Here is the ${piece.name}.`;
      out.cards = cards([piece]);
      out.images = piece.images.slice(1, 4);
      return out;
    }
    case "colours": {
      if (!named.length) return whichPiece("Happy to show you the colours!");
      const piece = named[0];
      const others = (await newest((other) => other.code !== piece.code && other.category === piece.category && other.colour && other.colour !== piece.colour)).slice(0, 3);
      out.text = `The ${piece.name} comes in ${piece.colour || "the colour in the photo"}.${others.length ? ` Other ${piece.category} in stock in other colours:` : ""}`;
      out.cards = cards([piece, ...others]);
      return out;
    }
    case "fabric": {
      if (!named.length) return { ...out, layer: "none", intent: "" };
      const piece = named[0];
      const facts = [piece.fabric && `fabric: ${piece.fabric}`, piece.fit && `fit: ${piece.fit}`, piece.pattern && `pattern: ${piece.pattern}`].filter(Boolean);
      const words = piece.highlights.length ? piece.highlights.slice(0, 3).join(". ") : piece.description.slice(0, 220);
      if (!facts.length && !words) return { ...out, layer: "none", intent: "" };
      out.text = `The ${piece.name}${facts.length ? `: ${facts.join(", ")}` : ""}.${words ? ` ${words}` : ""}`;
      out.cards = cards([piece]);
      return out;
    }
    case "size_chart": {
      const chart = sizeChartText(settings, named[0]);
      if (!chart) return { ...out, layer: "none", intent: "" };
      out.text = chart;
      out.cards = cards(named.slice(0, 1));
      return out;
    }
    case "delivery": {
      const state = found.pincode ? stateForAddress({ pincode: found.pincode }).state : "";
      out.text = [found.pincode ? `Yes, we deliver to ${found.pincode}${state ? ` (${state})` : ""}.` : "", shippingLine(settings), codLine(settings)].filter(Boolean).join(" ");
      out.cards = cards(named.slice(0, 1));
      return out;
    }
    case "returns_policy":
      out.text = `${returnsLine(settings)} ${CLAIM_WORDS}`;
      return out;
    case "store": {
      const stores = await Location.find({ tenantId, kind: "store", active: true }).lean();
      if (!stores.length) return handTo("store", "A person from our team will share the store address with you shortly.");
      out.text = stores
        .slice(0, 3)
        .map((store) => {
          const where = [store.address, store.city, store.pincode].filter(Boolean).join(", ");
          return `${store.name}: ${where}${where ? `\nMap: https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${brand} ${where}`)}` : ""}`;
        })
        .join("\n\n");
      if (setup.storeHours) out.text += `\nOpen: ${setup.storeHours}`;
      return out;
    }
    case "order_status": {
      const { orders, link } = await ordersFor({ tenantId, customer, found });
      if (orders.length) {
        out.text = orders.slice(0, 2).map((order) => orderLine(order, prefix)).join("\n");
        out.link = link || null;
        return out;
      }
      if (channel === "instagram" && !customer?.contactId) {
        out.text = found.orderNumber ? "I could not match that order to the phone number. Please send the order number and the phone number you ordered with, together (like " + `${prefix}-1042 98XXXXXXXX).` : `Please send your order number and the phone number you ordered with (like ${prefix}-1042 98XXXXXXXX), and I'll check it.`;
        return out;
      }
      return handTo("order_status", "I could not find an order on this number. A person from our team will check and reply here shortly.");
    }
    case "new_arrivals": {
      const fresh = (await newest(size ? (piece) => piece.stock[size] > 0 : undefined)).slice(0, MAX_CARDS);
      if (!fresh.length) return handTo("new_arrivals", "A person from our team will send you the latest pieces shortly.");
      out.text = `Here is what's new${size ? ` in ${size}` : ""}:`;
      out.cards = cards(fresh);
      return out;
    }
    default:
      return { ...out, layer: "none", intent: "" };
  }
}

function howToBuy(channel, storeUrl) {
  return channel === "instagram"
    ? `Tap "Buy now" on a piece to order on our website, with cash on delivery or online payment. Or tap "Order on WhatsApp" and we'll take your order there.`
    : `Tap "View items" below, choose your size, add it to the cart and send it here. I'll ask for your address and how you'd like to pay.${storeUrl ? ` You can also order on ${storeUrl}` : ""}`;
}

/** Records what the engine did with a message, for the counters on Reports. */
export async function logReply({ tenantId, channel, decision, ref, at = new Date(), session }) {
  await ReplyLog.create([{ tenantId, channel, layer: decision.handoff && decision.layer !== "flow" ? "handoff" : decision.layer, intent: decision.intent || "", handoff: Boolean(decision.handoff), ref: String(ref || ""), at }], { session });
}

/** The first automated reply in a chat in 30 days says who is answering and how to reach a person. */
export function introFor({ brand, introAt, now = new Date() }) {
  if (introAt && now - new Date(introAt) < 30 * 24 * 60 * 60 * 1000) return "";
  return `\n\n(${brand}'s assistant here. Type "human" any time to reach our team.)`;
}
