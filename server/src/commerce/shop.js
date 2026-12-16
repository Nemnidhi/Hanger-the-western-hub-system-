import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import mongoose from "mongoose";
import { Contact, Conversation, CustomerSession, LoginCode, Order, Sku, StockLevel, Style, getSettings, nextNumber, orderLabel } from "../models/index.js";
import { enqueue } from "../jobs/queue.js";
import { queuePush } from "../push/push.js";
import { queueOutbound } from "../whatsapp/outbound.js";
import { outfitPart, waIdFromPhone } from "./picks.js";
import { askCodFee, chargesFor, dueOnDelivery, confirmOrder, historyEntry, httpError, onlineLocation, paymentOptions, priceLines, scheduleExpiry, scoreCod, setTotals } from "./orders.js";
import { codBand } from "./codRisk.js";
import { holdStock } from "./stock.js";
import { findPincode, stateForAddress } from "./pincode.js";
import { applyDiscount, quoteDiscount, redeemPoints, tierFor, yearSpend } from "./loyalty.js";
import { memberPrices } from "./buying.js";
import { readCookie } from "../auth/sessions.js";
import { raiseAlert } from "../alerts/alerts.js";

// The website storefront's side of the platform: the live collection with sizes in stock at the
// online location, search, size charts, sign-in with a WhatsApp code, the bag's price with codes and
// points, and the website order (same stock holds, COD score, invoice and messages as WhatsApp).

const trusted = (filter) => mongoose.trusted(filter);
const DAY_MS = 24 * 3600_000;
const MAX_UNPAID_ORDERS = 2;
const CODE_MS = 10 * 60_000;
const SESSION_MS = 60 * DAY_MS;
const TOUCH_MS = 10 * 60_000;
export const SHOP_COOKIE = "hh_shop";
const sha = (value) => createHash("sha256").update(String(value)).digest("hex");
const NEW_DAYS = 21;

// ---- The collection ------------------------------------------------------------------------------

/** Sizes in stock at the online location, by SKU id. */
async function onlineStock({ tenantId, skuIds, settings }) {
  const location = await onlineLocation({ tenantId, settings, session: null });
  const levels = await StockLevel.find({ skuId: trusted({ $in: skuIds }), locationId: location._id }).lean();
  return new Map(levels.map((level) => [String(level.skuId), level.available]));
}

/** The public face of a style: what the website shows. No costs, no supplier. */
export function publicStyle(style, skus, stock, now = new Date()) {
  const sizes = skus
    .filter((sku) => String(sku.styleId) === String(style._id))
    .map((sku) => {
      const available = stock.get(String(sku._id)) || 0;
      return { code: sku.code, size: sku.size, pricePaise: sku.pricePaise, inStock: available > 0, few: available > 0 && available <= 2, last: available === 1 };
    });
  const prices = sizes.map((size) => size.pricePaise);
  const publicMarkdown = style.markdown?.kind === "public" && style.markdown.listPaise > Math.min(...prices);
  return {
    code: style.code,
    slug: style.code.toLowerCase(),
    name: pieceName(style.name),
    category: style.category,
    part: outfitPart(style),
    description: style.description || "",
    highlights: style.highlights || [],
    imageAlt: style.imageAlt || style.name,
    images: style.images || [],
    colour: style.attributes?.colour || "",
    fabric: style.attributes?.fabric || "",
    fit: style.attributes?.fit || "",
    pattern: style.attributes?.pattern || "",
    occasion: style.attributes?.occasion || [],
    sizing: style.sizing || "true",
    pairsWith: style.pairsWith || [],
    design: style.design || "",
    pricePaise: prices.length ? Math.min(...prices) : style.pricePaise,
    listPaise: publicMarkdown ? style.markdown.listPaise : 0,
    offPct: publicMarkdown ? style.markdown.pct : 0,
    isNew: Boolean(style.liveAt && now - style.liveAt < NEW_DAYS * DAY_MS),
    inStock: sizes.some((size) => size.inStock),
    // Shown before the pieces arrive: "Coming soon - DM to reserve" instead of "Sold out".
    preorder: Boolean(style.preorder) && !sizes.some((size) => size.inStock),
    sizes,
    liveAt: style.liveAt,
  };
}

async function liveStyles({ tenantId, filter = {} }) {
  const settings = await getSettings(tenantId);
  const styles = await Style.find({ tenantId, status: "live", ...filter }).lean();
  const skus = styles.length ? await Sku.find({ tenantId, styleId: trusted({ $in: styles.map((style) => style._id) }) }).lean() : [];
  const stock = skus.length ? await onlineStock({ tenantId, skuIds: skus.map((sku) => sku._id), settings }) : new Map();
  return { settings, list: styles.map((style) => publicStyle(style, skus, stock)) };
}

// In stock first, then pre-orders ("coming soon"), then sold out.
const shelf = (style) => (style.inStock ? 2 : style.preorder ? 1 : 0);
const SORTS = {
  new: (a, b) => shelf(b) - shelf(a) || new Date(b.liveAt || 0) - new Date(a.liveAt || 0),
  price_low: (a, b) => shelf(b) - shelf(a) || a.pricePaise - b.pricePaise,
  price_high: (a, b) => shelf(b) - shelf(a) || b.pricePaise - a.pricePaise,
};

// Small words stay small inside a name ("Knit Cape with Belt"); the first word is always capital.
const SMALL_WORDS = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);

/**
 * A piece's name as the website shows it: every word capitalised the same way, so "Fur trim cape
 * coat" sits beside "Faux Fur Trim Cape Coat" without looking like a mistake. A word already in
 * capitals (a code, "LBD") and the rest of a hyphenated word ("Co-ord") are left as staff typed them.
 */
export function pieceName(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .map((word, index) => {
      if (!word) return word;
      if (index > 0 && SMALL_WORDS.has(word.toLowerCase())) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

/** A colour of a design, as a grid card needs it to switch to that colour. */
const colourOf = (style) => ({
  code: style.code,
  slug: style.slug,
  name: style.name,
  colour: style.colour,
  images: style.images.slice(0, 1),
  imageAlt: style.imageAlt,
  pricePaise: style.pricePaise,
  listPaise: style.listPaise,
  offPct: style.offPct,
  isNew: style.isNew,
  inStock: style.inStock,
  preorder: style.preorder,
  sizes: style.sizes,
});

/**
 * One row a design, the same rule as the home page's rail: the colours of one article share a design
 * code, and a list shows the article once with its colours inside (`variants`, when it has more than
 * one). `rows` are already filtered and sorted: a design takes the place of its first colour there,
 * and shows that colour, or, in the "new" order, the colour the owner hangs on the rail (Settings >
 * Website) when it is as available as that one. Only the colours that pass the filters are inside,
 * in stock first, so "In my size: M" or Sale never offers a colour that does not match.
 */
export function byDesign(rows, { picks = [], sort = "new" } = {}) {
  const groups = new Map();
  for (const style of rows) {
    const key = style.design || style.code;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(style);
  }
  const picked = new Set(picks.map((code) => String(code).toUpperCase()));
  return [...groups.values()].map((colours) => {
    const first = colours[0];
    const lead = (sort === "new" && colours.find((style) => picked.has(style.code) && shelf(style) === shelf(first))) || first;
    if (colours.length < 2) return lead;
    const ordered = [lead, ...colours.filter((style) => style !== lead).sort((a, b) => shelf(b) - shelf(a))];
    return { ...lead, variants: ordered.map(colourOf) };
  });
}

/**
 * The live collection, sold-out styles last. Filters: category, size in stock, occasion, on sale.
 * `group`: one row a design with its colours inside (the website's lists); without, a row a colour
 * (the sitemap, the feeds, the fitting room, the rail).
 */
export async function shopCatalog({ tenantId, category = "", size = "", occasion = "", sale = false, sort = "new", group = false }) {
  const { settings, list } = await liveStyles({ tenantId, filter: category ? { category: String(category).toLowerCase() } : {} });
  const rows = list
    .filter((style) => !size || style.sizes.some((row) => row.size === String(size).toUpperCase() && row.inStock))
    .filter((style) => !occasion || style.occasion.includes(String(occasion).toLowerCase()))
    .filter((style) => !sale || style.listPaise > 0)
    .sort(SORTS[sort] || SORTS.new);
  const all = (await liveStyles({ tenantId })).list;
  const facets = {
    categories: [...new Set(all.map((style) => style.category))].sort(),
    sizes: [...new Set(all.flatMap((style) => style.sizes.filter((row) => row.inStock).map((row) => row.size)))],
    occasions: [...new Set(all.flatMap((style) => style.occasion))].sort(),
    sale: all.some((style) => style.listPaise > 0),
  };
  return { styles: group ? byDesign(rows, { picks: settings.shop?.railPieces || [], sort }) : rows, facets };
}

/** One style with the pieces it pairs with (live, in stock). */
export async function shopStyle({ tenantId, code }) {
  const wanted = String(code || "").toUpperCase();
  const { settings, list } = await liveStyles({ tenantId, filter: { code: wanted } });
  const style = list[0];
  if (!style) throw httpError(404, "Not in the current collection", "NOT_FOUND");
  const pairCodes = style.pairsWith.map((value) => String(value).toUpperCase());
  let pairs = pairCodes.length ? (await liveStyles({ tenantId, filter: { code: trusted({ $in: pairCodes }) } })).list : [];
  // No pairings set: a few from the same occasion or colour, in stock.
  if (!pairs.length) {
    const others = (await liveStyles({ tenantId, filter: { code: trusted({ $ne: wanted }) } })).list.filter((row) => row.inStock && row.category !== style.category);
    const score = (row) => row.occasion.filter((value) => style.occasion.includes(value)).length * 2 + (row.colour && row.colour === style.colour ? 1 : 0);
    pairs = others.sort((a, b) => score(b) - score(a)).slice(0, 4);
  }
  return { style, pairs: pairs.filter((row) => row.inStock).slice(0, 4), sizeChart: sizeChartFor(settings, style.category) };
}

/** Search the live collection. Each word scores where it is found; best first. */
export async function shopSearch({ tenantId, q, group = false }) {
  const words = String(q || "")
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .filter((word) => word.length >= 2)
    .slice(0, 6);
  if (!words.length) return { styles: [] };
  const { settings, list } = await liveStyles({ tenantId });
  const score = (style) =>
    words.reduce((sum, word) => {
      const stem = word.replace(/(es|s)$/, "");
      const has = (text) => String(text || "").toLowerCase().includes(stem);
      return (
        sum +
        (style.code.toLowerCase() === word ? 10 : 0) +
        (has(style.name) ? 4 : 0) +
        (has(style.category) ? 3 : 0) +
        (has(style.colour) || has(style.fabric) || has(style.pattern) || has(style.fit) ? 2 : 0) +
        (style.occasion.some(has) ? 2 : 0) +
        (has(style.description) || style.highlights.some(has) ? 1 : 0)
      );
    }, 0);
  const styles = list
    .map((style) => ({ style, score: score(style) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.style.inStock) - Number(a.style.inStock))
    .slice(0, 48)
    .map((row) => row.style);
  // Grouped, a design shows its best-matching colour ("black dress" finds the black one), the colours inside.
  return { styles: group ? byDesign(styles, { picks: settings.shop?.railPieces || [], sort: "match" }) : styles };
}

/** The size chart for a category (Settings > Website), else the first chart. */
export function sizeChartFor(settings, category) {
  const charts = settings.shop?.sizeCharts || [];
  return charts.find((chart) => chart.categories.includes(category)) || charts.find((chart) => !chart.categories.length) || charts[0] || null;
}

/** What the website needs to know about the shop. */
export async function shopInfo({ tenantId, razorpayReady, demo = false }) {
  const settings = await getSettings(tenantId);
  return {
    brandName: settings.brandName,
    brand: { city: settings.brand?.city || "", line: settings.brand?.line || "Fashion", about: settings.brand?.about || "", colour: settings.brand?.colour || "" },
    demo,
    legalName: settings.legalName,
    address: settings.registeredAddress,
    gstin: settings.gstin,
    orderPrefix: settings.orderPrefix,
    cod: { enabled: Boolean(settings.cod?.enabled), maxOrderPaise: settings.cod?.maxOrderPaise || 0 },
    prepaid: Boolean(razorpayReady),
    shippingNote: settings.shop?.shippingNote || "",
    returnsNote: settings.shop?.returnsNote || "",
    whatsapp: settings.shop?.whatsappNumber || "",
    instagram: settings.shop?.instagram || "",
    email: settings.shop?.supportEmail || "",
    phone: settings.shop?.supportPhone || "",
    grievanceName: settings.shop?.grievanceName || "",
    storeHours: settings.shop?.storeHours || "",
    heroFirst: settings.shop?.heroFirst || [],
    // Google Analytics (loaded only after she agrees to cookies) and Search Console's site check.
    ga4Id: settings.shop?.ga4Id || "",
    searchConsole: settings.shop?.searchConsole || "",
    // For the policy pages: how long an unpaid online order holds its pieces, and how long a cash on
    // delivery order waits for her confirmation.
    holdMinutes: settings.paymentHoldMinutes || 10,
    codConfirmHours: settings.cod?.confirmHours || 12,
    // Charges the owner sets (Settings > Payments and delivery), for the bag and the policy pages.
    deliveryPaise: settings.delivery?.chargePaise || 0,
    freeDeliveryAbovePaise: settings.delivery?.chargePaise ? settings.delivery?.freeAbovePaise || 0 : 0,
    codFeePaise: settings.cod?.feePaise || 0,
    refundFeePct: settings.refunds?.feePct || 0,
    sizeCharts: settings.shop?.sizeCharts || [],
    loyalty: { enabled: settings.loyalty?.enabled !== false, pointValuePaise: settings.loyalty?.pointValuePaise || 100, tiers: settings.loyalty?.tiers || [] },
  };
}

// ---- Sign-in with a WhatsApp code ---------------------------------------------------------------

async function contactAndChat({ tenantId, waId, session }) {
  const contact = await Contact.findOneAndUpdate({ tenantId, waId }, { $setOnInsert: { firstSeenAt: new Date(), codeOnly: true } }, { upsert: true, new: true, session });
  const conversation = await Conversation.findOneAndUpdate({ tenantId, contactId: contact._id }, { $setOnInsert: { status: "open", codeOnly: contact.codeOnly } }, { upsert: true, new: true, session });
  return { contact, conversation };
}

/**
 * The WhatsApp id for a website sign-in: an Indian 10-digit number as before, or, with another
 * country's dial code, that code plus the number (a leading 0 dropped), 8 to 15 digits in all.
 */
export function loginWaId(phone, country = "91") {
  const code = String(country || "91").replace(/\D/g, "") || "91";
  if (code === "91") return waIdFromPhone(phone);
  const national = String(phone || "").replace(/\D/g, "").replace(/^0+/, "");
  const digits = national.startsWith(code) && national.length > 10 ? national : code + national;
  return /^[1-9]\d{7,14}$/.test(digits) && national.length >= 6 ? digits : "";
}
const BAD_PHONE = (country) => (String(country || "91") === "91" ? "Type your 10-digit mobile number" : "Type your WhatsApp number without the country code");

/**
 * Sends a 6-digit sign-in code to her WhatsApp: the authentication template (Settings > Website),
 * or plain text when her chat window is open. At most one a minute and 5 an hour per number, 20 an
 * hour per address. `standIn` (development only) sends nothing and returns the code. `review`
 * ({ waId, code }, from REVIEW_LOGIN_*): that one number's code is the fixed one and nothing is sent.
 */
export async function sendLoginCode({ tenantId, phone, country = "91", ip = "", standIn = false, review = null, withTransaction, codesPerDay = 300, now = new Date() }) {
  const waId = loginWaId(phone, country);
  if (!waId) throw httpError(400, BAD_PHONE(country), "BAD_PHONE");
  const hourAgo = new Date(now.getTime() - 3600_000);
  const recent = await LoginCode.find({ tenantId, waId, createdAt: trusted({ $gte: hourAgo }) }).sort({ createdAt: -1 }).limit(6).lean();
  if (recent[0] && now - recent[0].createdAt < 60_000) throw httpError(429, "A code is on its way. Wait a minute before asking for another.", "WAIT");
  if (recent.length >= 5) throw httpError(429, "Too many codes for this number. Try again in an hour.", "TOO_MANY");
  if (ip && (await LoginCode.countDocuments({ tenantId, ip, createdAt: trusted({ $gte: hourAgo }) })) >= 20) throw httpError(429, "Too many sign-in codes from here. Try again later.", "TOO_MANY");
  // A cap for the whole shop: each code is a paid WhatsApp message, so someone sending codes to many
  // numbers from many addresses is stopped here and the owner is told.
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const today = await LoginCode.countDocuments({ tenantId, createdAt: trusted({ $gte: dayAgo }) });
  if (today >= codesPerDay) {
    await raiseAlert({ tenantId, key: "security:login-codes-cap", kind: "security", severity: "high", title: "Website sign-in codes paused for today", detail: `${codesPerDay} WhatsApp sign-in codes were asked for in 24 hours, far more than usual. New codes wait until the count drops, so nobody can run up the WhatsApp bill. Customers already signed in are not affected. If this is real demand, raise SHOP_CODES_PER_DAY.`, now }).catch(() => undefined);
    throw httpError(429, "Sign-in is busy right now. Please try again in a while, or message us on WhatsApp.", "BUSY");
  }

  if (review?.waId && review.waId === waId) {
    await LoginCode.create({ tenantId, waId, codeHash: sha(`${waId}:${review.code}`), ip: String(ip).slice(0, 64), expiresAt: new Date(now.getTime() + CODE_MS) });
    return { sent: true, via: "review", waId };
  }
  const settings = await getSettings(tenantId);
  const template = settings.shop?.loginTemplate;
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const via = await withTransaction(async (session) => {
    const { conversation } = await contactAndChat({ tenantId, waId, session });
    const insideWindow = Boolean(conversation.lastInboundAt && now - conversation.lastInboundAt < DAY_MS - 5 * 60_000);
    let content = null;
    if (template?.name) {
      // Meta authentication template: the code in the body and in the copy-code button.
      content = { template: { name: template.name, language: template.language || "en", components: [{ type: "body", parameters: [{ type: "text", text: code }] }, { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] }] } };
    } else if (insideWindow) {
      content = { text: `${code} is your ${settings.brandName || "website"} sign-in code. It works for 10 minutes. Do not share it with anyone.` };
    } else if (!standIn) {
      throw httpError(409, "Website sign-in is not set up yet: the shop needs its WhatsApp code template (Settings > Website).", "NO_LOGIN_TEMPLATE");
    }
    if (content) await queueOutbound({ tenantId, session }, { conversationId: conversation._id, content: { ...content, purpose: "login" } });
    await LoginCode.create([{ tenantId, waId, codeHash: sha(`${waId}:${code}`), ip: String(ip).slice(0, 64), expiresAt: new Date(now.getTime() + CODE_MS) }], { session });
    return content ? (content.template ? "template" : "text") : "stand-in";
  });
  return { sent: true, via, waId, ...(via === "stand-in" ? { devCode: code } : {}) };
}

/** Checks the code and starts a 60-day website session. Returns { token, contact }. */
export async function verifyLoginCode({ tenantId, phone, country = "91", code, offers = false, userAgent = "", now = new Date() }) {
  const waId = loginWaId(phone, country);
  if (!waId) throw httpError(400, BAD_PHONE(country), "BAD_PHONE");
  const row = await LoginCode.findOne({ tenantId, waId, usedAt: null, expiresAt: trusted({ $gt: now }) }).sort({ createdAt: -1 });
  if (!row) throw httpError(400, "That code has expired. Ask for a new one.", "EXPIRED");
  // The try is counted in the database before the code is compared, in one step: guesses sent all at
  // once each use up a try, so five is really five.
  const counted = await LoginCode.findOneAndUpdate({ _id: row._id, usedAt: null, tries: trusted({ $lt: 5 }) }, { $inc: { tries: 1 } }, { new: true });
  if (!counted) throw httpError(429, "Too many wrong tries. Ask for a new code.", "TOO_MANY");
  const given = Buffer.from(sha(`${waId}:${String(code || "").replace(/\D/g, "")}`));
  if (!timingSafeEqual(given, Buffer.from(row.codeHash))) {
    const left = 5 - counted.tries;
    throw httpError(400, left > 0 ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong tries. Ask for a new code.", "WRONG_CODE");
  }
  // One use only, even if two requests race.
  const used = await LoginCode.updateOne({ _id: row._id, usedAt: null }, { $set: { usedAt: now } });
  if (!used.modifiedCount) throw httpError(400, "That code was already used. Ask for a new one.", "EXPIRED");
  const contact = await Contact.findOneAndUpdate({ tenantId, waId }, { $setOnInsert: { firstSeenAt: now }, $set: { codeOnly: false } }, { upsert: true, new: true });
  await Conversation.updateOne({ tenantId, contactId: contact._id, codeOnly: true }, { $set: { codeOnly: false } });
  if (offers && !contact.consents?.offers?.given) {
    contact.set("consents.offers", { given: true, at: now, source: "website:sign-in", askedAt: now });
    await contact.save();
  }
  const token = randomBytes(32).toString("base64url");
  await CustomerSession.create({ tenantId, contactId: contact._id, tokenHash: sha(token), userAgent: String(userAgent).slice(0, 300), lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_MS) });
  return { token, contact };
}

/** The signed-in customer of a request, or null. Slides the session's expiry. */
export async function customerFor(req, { tenantId, now = new Date() } = {}) {
  const token = readCookie(req, SHOP_COOKIE);
  if (!token) return null;
  const session = await CustomerSession.findOne({ tenantId, tokenHash: sha(token) });
  if (!session || session.expiresAt <= now) return null;
  if (now - session.lastSeenAt > TOUCH_MS) {
    session.lastSeenAt = now;
    session.expiresAt = new Date(now.getTime() + SESSION_MS);
    await session.save();
  }
  const contact = await Contact.findOne({ _id: session.contactId, tenantId });
  return contact ? { contact, session } : null;
}

export async function endCustomerSession(req, { tenantId }) {
  const token = readCookie(req, SHOP_COOKIE);
  if (token) await CustomerSession.deleteOne({ tenantId, tokenHash: sha(token) });
}

export function setShopCookie(res, token, { secure }) {
  res.cookie(SHOP_COOKIE, token, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: SESSION_MS });
}
export function clearShopCookie(res, { secure }) {
  res.clearCookie(SHOP_COOKIE, { httpOnly: true, secure, sameSite: "lax", path: "/" });
}

/** Her account as the website shows it. */
/** Her first and last name and email; until all three are given the website asks once after sign-in. */
function aboutHer(contact) {
  const words = String(contact.name || contact.profileName || "").trim().split(/\s+/).filter(Boolean);
  const firstName = contact.firstName || words[0] || "";
  const lastName = contact.lastName || (contact.firstName ? "" : words.slice(1).join(" "));
  const email = contact.email || "";
  return { firstName, lastName, email, needsDetails: !(contact.firstName && contact.lastName && email) };
}

export async function accountView({ tenantId, contact }) {
  const settings = await getSettings(tenantId);
  const spend = await yearSpend({ tenantId, contactId: contact._id });
  return {
    name: contact.name || contact.profileName || "",
    ...aboutHer(contact),
    phone: contact.waId,
    usualSize: contact.fit?.usualSize || "",
    waist: contact.fit?.waist || "",
    offers: Boolean(contact.consents?.offers?.given),
    points: contact.loyalty?.points || 0,
    pointValuePaise: settings.loyalty?.pointValuePaise || 100,
    tier: tierFor(settings, spend),
    spendPaise: spend,
    referralCode: contact.loyalty?.referralCode || "",
    lastAddress: contact.lastAddress?.address ? { name: contact.lastAddress.name, address: contact.lastAddress.address, pincode: contact.lastAddress.pincode } : null,
  };
}

// ---- The bag and the website order ---------------------------------------------------------------

/** What the bag costs: members' prices when she is signed in, then her code and points. */
export async function shopQuote({ tenantId, contact, items, code = "", redeem = 0, razorpayReady }) {
  const settings = await getSettings(tenantId);
  const lines = await priceLines({ tenantId, items, settings, session: null });
  const listPaise = lines.reduce((sum, line) => sum + line.unitPaise * line.qty, 0);
  const memberSavingPaise = contact ? await memberPrices({ tenantId, lines, settings, session: null }) : 0;
  const grossPaise = lines.reduce((sum, line) => sum + line.unitPaise * line.qty, 0);
  const quote = await quoteDiscount({ tenantId, settings, contact, code, redeemPoints: redeem, grossPaise, session: null });
  const itemsPaise = grossPaise - quote.totalPaise;
  const options = paymentOptions({ totals: { itemsPaise, totalPaise: itemsPaise } }, settings, razorpayReady);
  // Delivery (free above the owner's value) and the COD charge, shown before she chooses.
  const { deliveryPaise } = chargesFor(itemsPaise, settings);
  const codFeePaise = settings.cod?.feePaise || 0;
  return {
    lines: lines.map(({ skuCode, styleCode, name, size, qty, unitPaise }) => ({ skuCode, styleCode, name, size, qty, unitPaise })),
    listPaise,
    memberSavingPaise,
    quote,
    itemsPaise,
    deliveryPaise,
    freeDeliveryAbovePaise: settings.delivery?.chargePaise ? settings.delivery?.freeAbovePaise || 0 : 0,
    codFeePaise,
    totalPaise: itemsPaise + deliveryPaise,
    ...options,
  };
}

/**
 * A website order, in one step: prices the bag (members' prices, code, points), holds the stock at the
 * online location, records the address, then takes the payment choice. Prepaid: a payment link is made
 * (the page waits for it). COD: scored; low risk is confirmed now, medium waits for her to confirm on
 * the page, high needs online payment. Runs inside the caller's transaction.
 */
export async function placeWebsiteOrder({ tenantId, contact, items, address, method, code = "", redeem = 0, attribution = null, razorpayReady, review = false, session, now = new Date() }) {
  // Unpaid orders hold their pieces: two at a time per customer, so nobody can tie up the stock.
  const unpaid = await Order.countDocuments({ tenantId, contactId: contact._id, status: trusted({ $in: ["awaiting_payment", "awaiting_confirmation"] }) }).session(session || null);
  if (unpaid >= MAX_UNPAID_ORDERS) throw httpError(409, `You already have ${unpaid} orders waiting for payment or confirmation. Finish or cancel one in My orders, then order again.`, "TOO_MANY_UNPAID");
  const settings = await getSettings(tenantId, session);
  const location = await onlineLocation({ tenantId, settings, session });
  const lines = await priceLines({ tenantId, items, settings, session });
  await memberPrices({ tenantId, lines, settings, session, now });
  const gross = lines.reduce((sum, line) => sum + line.unitPaise * line.qty, 0);
  const quote = code || redeem ? await quoteDiscount({ tenantId, settings, contact, code, redeemPoints: redeem, grossPaise: gross, session }) : null;
  if (quote) applyDiscount(lines, quote.totalPaise, settings);
  const itemsPaise = lines.reduce((sum, line) => sum + line.unitPaise * line.qty, 0);
  const options = paymentOptions({ totals: { totalPaise: itemsPaise } }, settings, razorpayReady);
  if (method === "prepaid" && !options.prepaidAllowed) throw httpError(409, "Online payment is not available yet. Choose cash on delivery.", "NO_PAYMENTS");
  // The reviewer's account (REVIEW_LOGIN_*): online payment only, so an unpaid test order lapses
  // on its own and never reaches the packing table.
  if (review && method === "cod") throw httpError(409, "This is the review account: choose Pay online to see the payment page.", "REVIEW_PREPAID_ONLY");
  if (method === "cod" && !options.codAllowed) throw httpError(409, "Cash on delivery is not available for this order. Pay online instead.", "NO_COD");

  const text = String(address.address || "").trim();
  const pincode = String(address.pincode || findPincode(text) || "").trim();
  if (!/^[1-9]\d{5}$/.test(pincode)) throw httpError(400, "The address needs a 6-digit pincode", "NO_PINCODE");
  const state = stateForAddress({ pincode, text });
  await holdStock({ tenantId, locationId: location._id, lines, session });
  const conversation = await Conversation.findOne({ tenantId, contactId: contact._id }).session(session);
  const name = String(address.name || contact.name || contact.profileName || "").trim().slice(0, 80);

  const order = new Order({
    tenantId,
    number: await nextNumber(`order:${tenantId}`, session),
    channel: "website",
    contactId: contact._id,
    attribution: attribution || undefined,
    conversationId: conversation?._id || null,
    customer: { name: review ? `TEST ${name}`.slice(0, 80) : name, phone: contact.waId },
    locationId: location._id,
    lines,
    totals: { itemsPaise, totalPaise: itemsPaise },
    discount: quote
      ? { code: quote.code?.code || "", kind: quote.code?.kind || "", creatorId: quote.code?.creatorId || null, referrerId: quote.code?.referrerId || null, codePaise: quote.code?.paise || 0, pointsUsed: quote.points.used, pointsPaise: quote.points.paise }
      : undefined,
    shipTo: { name, address: text.slice(0, 400), pincode, stateCode: state.stateCode, state: state.state, stateSure: state.sure },
    status: "draft",
    chatStep: "",
    stockState: "held",
    holdUntil: new Date(now.getTime() + settings.paymentHoldMinutes * 60_000),
    history: [
      historyEntry("customer", "placed", `${lines.reduce((sum, line) => sum + line.qty, 0)} piece(s) via website`, now),
      historyEntry("customer", "address", `${pincode}${state.state ? `, ${state.state}` : ""}`, now),
      ...(review ? [historyEntry("system", "test", "TEST: placed from the review sign-in (REVIEW_LOGIN_PHONE), not a customer", now)] : []),
    ],
  });
  if (quote?.points.used) await redeemPoints({ tenantId, contact, order, points: quote.points.used, by: "customer", session, now });
  await Contact.updateOne({ _id: contact._id }, { $set: { lastAddress: { name, address: order.shipTo.address, pincode }, ...(contact.name ? {} : name ? { name } : {}) } }, { session });

  if (method === "prepaid") {
    order.payment.method = "prepaid";
    order.payment.status = "pending";
    setTotals(order, settings, "prepaid");
    order.status = "awaiting_payment";
    order.history.push(historyEntry("customer", "payment_chosen", "prepaid", now));
    await scheduleExpiry(order, session);
    await enqueue("payment.createLink", { orderId: String(order._id) }, { session, dedupeKey: `paylink:${order._id}` });
    await order.save({ session });
    return order;
  }

  const { score, reasons } = await scoreCod({ tenantId, order, session, now });
  const band = codBand(score, settings.cod);
  order.payment.method = "cod";
  order.cod = { score, band, reasons, confirmedAt: null, feePaidAt: null };
  setTotals(order, settings, "cod");
  order.history.push(historyEntry("customer", "payment_chosen", `cash on delivery, risk ${score} (${band}): ${reasons.join("; ")}`, now));
  // The COD charge is paid online now (its page waits for it, like a prepaid order); paying confirms it.
  if (band !== "high" && order.totals.codFeePaise > 0) {
    if (!options.prepaidAllowed) throw httpError(409, "The cash on delivery charge is paid online, and online payment is not set up yet.", "NO_PAYMENTS");
    return askCodFee({ order, settings, session, now });
  }
  if (band === "low") return confirmOrder({ tenantId, order, by: "system", session, now });
  order.status = "awaiting_confirmation";
  order.holdUntil = new Date(now.getTime() + settings.cod.confirmHours * 3600_000);
  await scheduleExpiry(order, session);
  await queuePush("cod", order._id, { session });
  await order.save({ session });
  return order;
}

const STEP_WORDS = {
  draft: "Not finished",
  awaiting_payment: "Waiting for payment",
  awaiting_confirmation: "Waiting for you to confirm",
  confirmed: "Confirmed: being packed",
  packed: "Packed: waiting for the courier",
  shipped: "On its way",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  expired: "Not completed in time",
  rto: "Returned to us",
  returned: "Returned",
};

/** An order as its customer sees it. */
export function customerOrder(order, settings) {
  return {
    _id: order._id,
    label: orderLabel(order, settings.orderPrefix),
    status: order.status,
    statusWords: STEP_WORDS[order.status] || order.status,
    placedAt: order.createdAt,
    lines: order.lines.map(({ skuCode, styleCode, name, size, qty, unitPaise, returnedQty }) => ({ skuCode, styleCode, slug: String(styleCode || "").toLowerCase(), name, size, qty, unitPaise, returnedQty: returnedQty || 0 })),
    totalPaise: order.totals.totalPaise,
    itemsPaise: order.totals.itemsPaise ?? order.totals.totalPaise,
    deliveryPaise: order.totals.deliveryPaise || 0,
    codFeePaise: order.totals.codFeePaise || 0,
    // A COD order: what she pays the courier (after the COD charge paid online).
    dueOnDeliveryPaise: dueOnDelivery(order),
    refundDuePaise: order.refundDue?.amountPaise || 0,
    discount: order.discount?.code || order.discount?.pointsUsed ? { code: order.discount.code, codePaise: order.discount.codePaise, pointsUsed: order.discount.pointsUsed, pointsPaise: order.discount.pointsPaise } : null,
    payment: { method: order.payment.method, status: order.payment.status, url: order.status === "awaiting_payment" ? order.payment.url || "" : "" },
    cod: order.payment.method === "cod" ? { band: order.cod?.band || "", needsConfirm: order.status === "awaiting_confirmation" && order.cod?.band === "medium", prepayOnly: order.status === "awaiting_confirmation" && order.cod?.band === "high", feeDue: order.status === "awaiting_payment" && !order.cod?.feePaidAt, feePaid: Boolean(order.cod?.feePaidAt) } : null,
    holdUntil: order.holdUntil,
    shipTo: { name: order.shipTo?.name || "", address: order.shipTo?.address || "", pincode: order.shipTo?.pincode || "" },
    shipment: { courier: order.shipment?.courier || "", awb: order.shipment?.awb || "", trackingUrl: order.shipment?.awb && order.shipment?.provider === "shiprocket" ? `https://shiprocket.co/tracking/${encodeURIComponent(order.shipment.awb)}` : "" },
    invoiceId: order.invoiceId || null,
  };
}

/** For the automatic picks: the bag she left, if she is signed in and has not ordered since. */
export async function bagLeft({ tenantId, contact, pieces, schedulePicksFollowUp, now = new Date() }) {
  const codes = [...new Set((pieces || []).map((code) => String(code).toUpperCase()).filter(Boolean))].slice(0, 6);
  if (!codes.length) return null;
  return schedulePicksFollowUp({ tenantId, phone: contact.waId, pieces: codes, now });
}

// ---- The Google Merchant Center product feed ----------------------------------------------------

const xml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
const money = (paise) => `${(paise / 100).toFixed(2)} INR`;

/** Every size of every live style as a Google Shopping item (RSS 2.0 with the g: namespace). */
export async function googleFeed({ tenantId, siteUrl }) {
  const { settings, list } = await liveStyles({ tenantId });
  const base = String(siteUrl || "").replace(/\/$/, "");
  const brand = settings.brandName;
  // Pieces kept out of Google Shopping and ads (another brand's logo in the photo) are not in the feed.
  const off = new Set((await Style.find({ tenantId, adsOff: true }, { code: 1 }).lean()).map((row) => row.code));
  // What delivery costs on this piece bought alone, as checkout charges it (orders.js): the shop's charge,
  // free from the free-delivery amount up. Google checks it against checkout; "free" on every piece
  // while checkout added the charge would get the pieces disapproved.
  const delivery = settings.delivery || {};
  const deliveryOn = (paise) => (!delivery.chargePaise || (delivery.freeAbovePaise > 0 && paise >= delivery.freeAbovePaise) ? 0 : delivery.chargePaise);
  const items = list.filter((style) => !off.has(style.code)).flatMap((style) =>
    style.sizes.map((size) => {
      const fields = [
        ["g:id", size.code],
        ["g:item_group_id", style.code],
        ["title", `${style.name} - ${size.size}`.slice(0, 150)],
        ["description", (style.description || style.highlights.join(". ") || style.name).slice(0, 5000)],
        ["link", `${base}/p/${style.slug}?size=${encodeURIComponent(size.size)}`],
        ["g:image_link", style.images[0] || ""],
        ...style.images.slice(1, 10).map((image) => ["g:additional_image_link", image]),
        ["g:availability", size.inStock ? "in_stock" : "out_of_stock"],
        ["g:price", money(style.listPaise && style.listPaise > size.pricePaise ? style.listPaise : size.pricePaise)],
        ...(style.listPaise && style.listPaise > size.pricePaise ? [["g:sale_price", money(size.pricePaise)]] : []),
        ["g:brand", brand],
        ["g:condition", "new"],
        ["g:identifier_exists", "no"],
        ["g:google_product_category", "1604"],
        ["g:product_type", `Women > ${style.category}`],
        ["g:gender", "female"],
        ["g:age_group", "adult"],
        ["g:size", size.size],
        ["g:size_system", "IN"],
        ...(style.colour ? [["g:color", style.colour]] : []),
        ...(style.fabric ? [["g:material", style.fabric]] : []),
        ...(style.pattern ? [["g:pattern", style.pattern]] : []),
        ["g:shipping", ""],
      ].filter(([key, value]) => key === "g:shipping" || value);
      const body = fields
        .map(([key, value]) => (key === "g:shipping" ? `<g:shipping><g:country>IN</g:country><g:price>${money(deliveryOn(size.pricePaise))}</g:price></g:shipping>` : `<${key}>${xml(value)}</${key}>`))
        .join("");
      return `<item>${body}</item>`;
    }),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>${xml(brand)}</title><link>${xml(base)}</link><description>${xml(`${brand} collection`)}</description>${items.join("\n")}</channel></rss>\n`;
}
