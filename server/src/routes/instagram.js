import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { sizeLabel } from "../commerce/catalog.js";
import { randomBytes } from "node:crypto";
import { Contact, InstagramCartLink, InstagramComment, InstagramMessage, InstagramPost, InstagramThread, MediaTag, Order, Sku, Style, getSettings } from "../models/index.js";
import { enqueue } from "../jobs/queue.js";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { withTransaction } from "../db.js";
import { audit } from "../audit.js";
import { httpError, parseBody, route } from "./validate.js";
import { createInstagramClient, igReplyWindowOpen, queueInstagramMessage, scheduleNudge } from "../instagram/instagram.js";
import { replyStats } from "../replies/handlers.js";
import { cardFor, loadPieces } from "../replies/engine.js";
import { detectIntent } from "../replies/intents.js";
import { igRef, lookUrl, trackLink } from "../instagram/links.js";
import { waIdFromPhone } from "../commerce/picks.js";

// The Instagram inbox in the staff app: threads, messages, replies inside Instagram's 24 hours, linking
// a thread to a customer by phone, and the comments the keyword rules answered.
const DAY_MS = 24 * 60 * 60 * 1000;
const HUMAN_AGENT_MS = 7 * DAY_MS;

export function createInstagramRouter({ config, fetchImpl = fetch, matcher = null }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;
  const read = [requireAuth(), requirePermission("inbox:read")];
  const write = [requireAuth(), requirePermission("inbox:write")];
  const connected = Boolean(config.INSTAGRAM_ACCOUNT_ID && config.INSTAGRAM_ACCESS_TOKEN);
  const client = createInstagramClient({ config, fetchImpl });
  const manage = [requireAuth(), requirePermission("catalog:write")];

  const view = (thread, last, now = new Date()) => ({
    id: String(thread._id),
    username: thread.username,
    name: thread.name,
    phone: thread.phone,
    contactId: thread.contactId ? String(thread.contactId) : null,
    status: thread.status,
    unread: thread.unread,
    lastMessageAt: thread.lastMessageAt,
    windowOpen: igReplyWindowOpen(thread, now),
    windowEndsAt: thread.lastInboundAt ? new Date(new Date(thread.lastInboundAt).getTime() + DAY_MS) : null,
    // Human Agent (once Meta approves it): staff may reply up to 7 days after her last message.
    humanAgentEndsAt: thread.lastInboundAt ? new Date(new Date(thread.lastInboundAt).getTime() + HUMAN_AGENT_MS) : null,
    assistantOffUntil: thread.assistantOffUntil && new Date(thread.assistantOffUntil) > now ? thread.assistantOffUntil : null,
    assistantNote: thread.assistantOffUntil && new Date(thread.assistantOffUntil) > now ? thread.assistantNote || "" : "",
    // The pieces the chat is about lately (the picker starts with them).
    contextCodes: thread.contextAt && now - new Date(thread.contextAt) < 3 * DAY_MS ? thread.contextCodes || [] : [],
    last: last ? { direction: last.direction, text: String(last.text || (last.attachments?.[0]?.type ? `[${last.attachments[0].type}]` : "")).slice(0, 140), kind: last.kind } : null,
  });

  async function loadThread(req) {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(404, "Thread not found");
    const thread = await InstagramThread.findOne({ _id: req.params.id, tenantId });
    if (!thread) throw httpError(404, "Thread not found");
    return thread;
  }

  router.get("/api/instagram/threads", ...read, route(async (req, res) => {
    const status = req.query.status === "closed" ? "closed" : "open";
    const threads = await InstagramThread.find({ tenantId, status }).sort({ lastMessageAt: -1 }).limit(100).lean();
    const out = [];
    for (const thread of threads) {
      const last = await InstagramMessage.findOne({ threadId: thread._id }).sort({ at: -1 }).lean();
      out.push(view(thread, last));
    }
    res.json({ connected, demo: config.DEMO_MODE, threads: out });
  }));

  router.get("/api/instagram/threads/:id", ...read, route(async (req, res) => {
    const thread = await loadThread(req);
    const messages = await InstagramMessage.find({ threadId: thread._id }).sort({ at: -1 }).limit(200).lean();
    // Her orders: by the customer the thread is linked to, and any placed from a link sent in this chat.
    const whose = [{ "attribution.igThreadId": thread._id }, ...(thread.contactId ? [{ contactId: thread.contactId }] : [])];
    const orders = await Order.find({ tenantId, $or: mongoose.trusted(whose), status: mongoose.trusted({ $ne: "draft" }) }).sort({ createdAt: -1 }).limit(5).select("number status totals createdAt channel").lean();
    const settings = await getSettings(tenantId);
    res.json({
      connected,
      humanAgent: Boolean(settings.instagram?.humanAgent),
      thread: view(thread),
      messages: messages.reverse().map((message) => ({ id: String(message._id), direction: message.direction, kind: message.kind, text: message.text, attachments: message.attachments, cards: message.cards || [], buttons: message.buttons || [], status: message.status, error: message.error, sentBy: message.sentBy, tag: message.tag || "", matchStatus: message.matchStatus || "", matches: message.matches || [], matchError: message.matchError || "", at: message.at })),
      orders: orders.map((order) => ({ id: String(order._id), number: order.number, status: order.status, totalPaise: order.totals.totalPaise, at: order.createdAt, channel: order.channel })),
    });
  }));

  /** "" inside the 24 hours, "HUMAN_AGENT" inside 7 days when Meta allows it; else Instagram refuses. */
  async function replyTag(thread) {
    if (!connected) throw httpError(409, "Instagram is not connected on the server yet.", "NOT_CONNECTED");
    if (igReplyWindowOpen(thread)) return "";
    const settings = await getSettings(tenantId);
    const withinWeek = thread.lastInboundAt && Date.now() - new Date(thread.lastInboundAt) < HUMAN_AGENT_MS;
    if (!settings.instagram?.humanAgent || !withinWeek) {
      throw httpError(409, settings.instagram?.humanAgent ? "More than 7 days since her last message: Instagram allows no reply until she writes again." : "Instagram allows replies only within 24 hours of her last message. Reply from the Instagram app, or wait for her to write again.", "WINDOW_CLOSED");
    }
    return "HUMAN_AGENT";
  }

  const storeUrl = String(config.PUBLIC_STORE_URL || "").replace(/\/$/, "");
  const codeList = z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "a style code"));

  /** The live pieces staff can send, with the sizes in stock online. */
  router.get("/api/instagram/pieces", ...read, route(async (req, res) => {
    const settings = await getSettings(tenantId);
    const pieces = (await loadPieces({ tenantId, settings })).sort((a, b) => b.since - a.since);
    res.json({ pieces: pieces.map((piece) => ({ code: piece.code, name: piece.name, category: piece.category, colour: piece.colour, pricePaise: piece.pricePaise, image: piece.images[0] || "", sizes: piece.sizes, inStock: piece.inStock })) });
  }));

  /** Staff send pieces as cards (photo, price, sizes, Buy now with her size, the whole look). */
  router.post("/api/instagram/threads/:id/pieces", ...write, route(async (req, res) => {
    const thread = await loadThread(req);
    const body = parseBody(z.object({ codes: codeList.min(1).max(5), size: z.string().trim().max(10).default(""), text: z.string().trim().max(1000).default(""), mediaId: z.string().regex(/^\d{0,30}$/).default("") }), req);
    const tag = await replyTag(thread);
    const settings = await getSettings(tenantId);
    const codes = [...new Set(body.codes)];
    const pieces = await loadPieces({ tenantId, settings, codes });
    if (pieces.length !== codes.length) throw httpError(400, `Not live in the shop: ${codes.filter((code) => !pieces.some((piece) => piece.code === code)).join(", ")}`, "NOT_LIVE");
    const ordered = codes.map((code) => pieces.find((piece) => piece.code === code));
    const mediaId = body.mediaId || thread.contextMediaId || "";
    const track = { ref: igRef(config, thread._id), mediaId };
    const look = lookUrl(storeUrl, codes, { size: body.size, ...track });
    const waNumber = waIdFromPhone(settings.shop?.whatsappNumber || "") || "";
    const cards = ordered.map((piece) => {
      const { code, title, subtitle, image, buyUrl, waUrl } = cardFor(piece, { size: body.size, storeUrl, waNumber, track, look });
      return { code, title, subtitle, image, buyUrl, waUrl, lookUrl: look };
    });
    const at = new Date();
    const message = await withTransaction(async (session) => {
      const sent = await queueInstagramMessage({ tenantId, thread, text: body.text, cards, tag, sentBy: req.user.name || "staff", session });
      await InstagramThread.updateOne({ _id: thread._id }, { $set: { contextCodes: codes, contextAt: at, contextMediaId: mediaId, cardsSentAt: at } }, { session });
      await scheduleNudge({ thread, at, session });
      return sent;
    });
    await audit({ req, action: "instagram.pieces_sent", targetType: "instagram_thread", targetId: thread._id, meta: { codes } });
    res.status(202).json({ id: String(message._id) });
  }));

  /**
   * An order link: staff pick the pieces and sizes, she gets one button that opens the website with them
   * in her bag, at checkout (her address, then UPI / card or cash on delivery). Stock is held once she
   * places the order, as for any website order.
   */
  router.post("/api/instagram/threads/:id/order-link", ...write, route(async (req, res) => {
    const thread = await loadThread(req);
    const body = parseBody(
      z.object({
        items: z.array(z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/), size: z.string().trim().min(1).max(10), qty: z.number().int().min(1).max(5).default(1) })).min(1).max(8),
        text: z.string().trim().max(600).default(""),
        mediaId: z.string().regex(/^\d{0,30}$/).default(""),
      }),
      req,
    );
    if (!storeUrl) throw httpError(409, "The website address is not set on the server (PUBLIC_STORE_URL).", "NO_STORE");
    const tag = await replyTag(thread);
    const settings = await getSettings(tenantId);
    const pieces = await loadPieces({ tenantId, settings, codes: [...new Set(body.items.map((item) => item.code))] });
    for (const item of body.items) {
      const piece = pieces.find((entry) => entry.code === item.code);
      if (!piece) throw httpError(400, `${item.code} is not live in the shop.`, "NOT_LIVE");
      if (!((piece.stock[item.size] || 0) >= item.qty)) throw httpError(409, `${item.code} in ${item.size} is not in stock online${piece.inStock.length ? ` (in stock: ${piece.inStock.join(", ")})` : ""}.`, "NO_STOCK");
    }
    const token = randomBytes(12).toString("base64url");
    const mediaId = body.mediaId || thread.contextMediaId || "";
    const url = trackLink(`${storeUrl}/c/${token}`, { ref: igRef(config, thread._id), mediaId });
    const names = body.items.map((item) => `${pieces.find((piece) => piece.code === item.code).name} (${item.size}${item.qty > 1 ? ` x${item.qty}` : ""})`).join(", ");
    const text = body.text || `Your bag is ready: ${names}. Tap below to check out: add your address, then pay by UPI or card, or choose cash on delivery.`;
    const at = new Date();
    const message = await withTransaction(async (session) => {
      await InstagramCartLink.create([{ tenantId, token, threadId: thread._id, mediaId, items: body.items, createdBy: req.user.name || "staff", expiresAt: new Date(at.getTime() + 7 * DAY_MS) }], { session });
      const sent = await queueInstagramMessage({ tenantId, thread, text, buttons: [{ title: "Check out", url }], tag, sentBy: req.user.name || "staff", session });
      await InstagramThread.updateOne({ _id: thread._id }, { $set: { contextCodes: [...new Set(body.items.map((item) => item.code))], contextAt: at, contextMediaId: mediaId, cardsSentAt: at } }, { session });
      await scheduleNudge({ thread, at, session });
      return sent;
    });
    await audit({ req, action: "instagram.order_link", targetType: "instagram_thread", targetId: thread._id, meta: { items: body.items.length } });
    res.status(202).json({ id: String(message._id), url });
  }));

  router.post("/api/instagram/threads/:id/messages", ...write, route(async (req, res) => {
    const thread = await loadThread(req);
    const body = parseBody(z.object({ text: z.string().trim().min(1).max(1000) }), req);
    const tag = await replyTag(thread);
    const message = await withTransaction((session) => queueInstagramMessage({ tenantId, thread, text: body.text, tag, sentBy: req.user.name || "staff", session }));
    await audit({ req, action: "instagram.reply", targetType: "instagram_thread", targetId: thread._id, meta: tag ? { tag } : undefined });
    res.status(202).json({ id: String(message._id) });
  }));

  router.post("/api/instagram/threads/:id/read", ...read, route(async (req, res) => {
    const thread = await loadThread(req);
    await InstagramThread.updateOne({ _id: thread._id }, { $set: { unread: 0 } });
    res.json({ ok: true });
  }));

  router.patch("/api/instagram/threads/:id", ...write, route(async (req, res) => {
    const thread = await loadThread(req);
    const body = parseBody(z.object({ status: z.enum(["open", "closed"]).optional(), phone: z.string().trim().max(20).optional(), assistant: z.enum(["on", "off"]).optional() }), req);
    const set = {};
    if (body.status) set.status = body.status;
    // The automatic replies in this thread: off for 30 days, or back on now.
    if (body.assistant) Object.assign(set, body.assistant === "off" ? { assistantOffUntil: new Date(Date.now() + 30 * DAY_MS), assistantNote: `turned off by ${req.user.name || "staff"}` } : { assistantOffUntil: null, assistantNote: "" });
    if (body.phone !== undefined) {
      if (!body.phone) Object.assign(set, { phone: "", contactId: null });
      else {
        const waId = waIdFromPhone(body.phone);
        if (!waId) throw httpError(400, "That does not look like a mobile number.", "BAD_PHONE");
        const contact = await Contact.findOne({ tenantId, waId });
        Object.assign(set, { phone: waId, contactId: contact?._id || null });
      }
    }
    await InstagramThread.updateOne({ _id: thread._id }, { $set: set });
    await audit({ req, action: "instagram.thread_updated", targetType: "instagram_thread", targetId: thread._id, meta: { status: body.status, linked: Boolean(set.contactId), assistant: body.assistant } });
    res.json({ thread: view(await InstagramThread.findById(thread._id)) });
  }));

  router.get("/api/instagram/comments", ...read, route(async (req, res) => {
    const comments = await InstagramComment.find({ tenantId }).sort({ at: -1 }).limit(100).lean();
    res.json({ connected, comments: comments.map((comment) => ({ id: String(comment._id), username: comment.username, text: comment.text, at: comment.at, keyword: comment.keyword, mediaId: comment.mediaId, privateReply: comment.privateReply, publicReply: comment.publicReply })) });
  }));

  // Posts and reels: staff tag the pieces in each, so comments and DMs about it are answered with them.
  router.get("/api/instagram/posts", ...read, route(async (req, res) => {
    const tags = await MediaTag.find({ tenantId }).sort({ postedAt: -1, updatedAt: -1 }).limit(200).lean();
    const byId = new Map(tags.map((tag) => [tag.mediaId, tag]));
    let posts = [];
    let error = "";
    if (client) {
      try {
        const media = await client.media();
        posts = (Array.isArray(media?.data) ? media.data : []).map((item) => ({
          mediaId: String(item.id),
          mediaType: String(item.media_type || ""),
          permalink: String(item.permalink || ""),
          caption: String(item.caption || "").slice(0, 300),
          thumbnail: String(item.thumbnail_url || item.media_url || ""),
          postedAt: item.timestamp || null,
          codes: byId.get(String(item.id))?.codes || [],
        }));
      } catch (failure) {
        error = String(failure.message || failure).slice(0, 300);
      }
    }
    // Tagged ones no longer in the latest 30 (older posts, ads) stay listed after them.
    const listed = new Set(posts.map((post) => post.mediaId));
    for (const tag of tags) if (!listed.has(tag.mediaId) && tag.codes.length) posts.push({ mediaId: tag.mediaId, mediaType: tag.mediaType, permalink: tag.permalink, caption: tag.caption, thumbnail: tag.thumbnail, postedAt: tag.postedAt, codes: tag.codes });
    // Suggestions for untagged ones: what the AI saw in the cover, else codes and piece names in the caption.
    const live = await Style.find({ tenantId, status: "live" }).select("code name").lean();
    const liveCodes = new Set(live.map((style) => style.code));
    const fromCaption = (caption) => {
      const words = String(caption || "").toLowerCase();
      const codes = detectIntent(caption).codes.filter((code) => liveCodes.has(code));
      for (const style of live) if (style.name.length >= 8 && words.includes(style.name.toLowerCase()) && !codes.includes(style.code)) codes.push(style.code);
      return codes.slice(0, 4);
    };
    for (const post of posts) {
      const tag = byId.get(post.mediaId);
      const ai = (tag?.suggested || []).filter((code) => liveCodes.has(code));
      post.suggested = post.codes.length ? [] : ai.length ? ai : fromCaption(post.caption);
      post.suggestedBy = post.codes.length || !post.suggested.length ? "" : ai.length ? "ai" : "caption";
      post.suggestedAt = tag?.suggestedAt || null;
    }
    res.json({ connected, error, posts, canSuggest: Boolean(matcher) });
  }));

  /** The AI looks at the covers of these untagged reels and posts, and suggests their pieces (a job). */
  router.post("/api/instagram/posts/suggest", ...manage, route(async (req, res) => {
    if (!matcher) throw httpError(409, "The AI is not set up on the server (GEMINI_API_KEY).", "NO_AI");
    const body = parseBody(
      z.object({
        posts: z
          .array(z.object({ mediaId: z.string().regex(/^\d{1,30}$/), mediaType: z.string().max(30).default(""), permalink: z.string().max(500).default(""), caption: z.string().max(300).default(""), thumbnail: z.url().max(2000), postedAt: z.string().max(40).optional() }))
          .min(1)
          .max(12),
      }),
      req,
    );
    await enqueue("instagram.suggestTags", { posts: body.posts }, { dedupeKey: `igsuggest:${body.posts.map((post) => post.mediaId).sort().join(",")}:${Math.floor(Date.now() / 600_000)}` });
    await audit({ req, action: "instagram.tags_suggested", meta: { posts: body.posts.length } });
    res.status(202).json({ queued: body.posts.length });
  }));

  // ---- Posting a style on Instagram ------------------------------------------------------------
  const rupees = (paise) => `₹${(paise / 100).toLocaleString("en-IN")}`;

  /** The caption offered for a style: the studio's caption, price and sizes, how to buy, hashtags. */
  async function captionFor(style) {
    const settings = await getSettings(tenantId);
    const sizes = (await Sku.find({ tenantId, styleId: style._id }).lean()).map((sku) => sku.size);
    const link = config.PUBLIC_STORE_URL ? `${config.PUBLIC_STORE_URL.replace(/\/$/, "")}/p/${style.code.toLowerCase()}` : "";
    const tags = (style.social?.hashtags || []).map((tag) => `#${String(tag).replace(/^#/, "")}`).join(" ");
    return [
      style.social?.instagramCaption || style.name,
      "",
      `${style.name} · ${rupees(style.pricePaise)}${sizes.length === 1 && sizeLabel(sizes[0]) === "Free size" ? " · Free size" : sizes.length ? ` · Sizes ${sizes.map(sizeLabel).join(", ")}` : ""}`,
      link ? `Shop: ${link} (link in bio)` : "",
      `Comment or DM "${style.code}" for sizes and price${settings.brandName ? ` at ${settings.brandName}` : ""}.`,
      tags ? `\n${tags}` : "",
    ].filter((line, index) => line || index === 1).join("\n").slice(0, 2200);
  }

  async function styleFor(req) {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(404, "Style not found", "NOT_FOUND");
    const style = await Style.findOne({ _id: req.params.id, tenantId }).lean();
    if (!style) throw httpError(404, "Style not found", "NOT_FOUND");
    return style;
  }

  router.get("/api/styles/:id/instagram-posts", requireAuth(), requirePermission("catalog:read"), route(async (req, res) => {
    const style = await styleFor(req);
    const posts = await InstagramPost.find({ tenantId, styleId: style._id }).sort({ createdAt: -1 }).limit(10).lean();
    res.json({ connected, caption: await captionFor(style), posts: posts.map((post) => ({ id: String(post._id), status: post.status, images: post.images, permalink: post.permalink, error: post.error, by: post.by, createdAt: post.createdAt, postedAt: post.postedAt })) });
  }));

  router.post("/api/styles/:id/instagram-posts", ...manage, route(async (req, res) => {
    if (!connected) throw httpError(409, "Instagram is not connected on the server.", "NOT_CONNECTED");
    const style = await styleFor(req);
    const body = parseBody(z.object({ images: z.array(z.string().max(500)).min(1).max(10), caption: z.string().trim().min(1).max(2200) }), req);
    if (style.status !== "live") throw httpError(409, "Put the style live first, so the shop link in the post works.", "NOT_LIVE");
    const images = [...new Set(body.images)];
    if (images.some((url) => !style.images.includes(url))) throw httpError(400, "Choose photos of this style.", "BAD_IMAGES");
    if (await InstagramPost.exists({ tenantId, styleId: style._id, status: "queued" })) throw httpError(409, "A post of this style is already on its way.", "BUSY");
    const post = await withTransaction(async (session) => {
      const [created] = await InstagramPost.create([{ tenantId, styleId: style._id, code: style.code, images, caption: body.caption, by: req.user?.name || "" }], { session });
      await enqueue("instagram.publish", { postId: String(created._id) }, { session, dedupeKey: `igpost:${created._id}` });
      return created;
    });
    await audit({ req, action: "instagram.post", meta: { styleId: style._id, code: style.code, photos: images.length } });
    res.status(201).json({ post: { id: String(post._id), status: post.status } });
  }));

  router.put("/api/instagram/posts/:mediaId", ...manage, route(async (req, res) => {
    const mediaId = String(req.params.mediaId || "");
    if (!/^[0-9_]{3,60}$/.test(mediaId)) throw httpError(400, "That is not an Instagram post or ad id.", "BAD_MEDIA");
    const body = parseBody(
      z.object({
        codes: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,23}$/, "a style code like DRS-015")).max(10),
        mediaType: z.string().trim().max(30).default(""),
        permalink: z.string().trim().max(300).default(""),
        caption: z.string().max(300).default(""),
        thumbnail: z.string().trim().max(1000).default(""),
        postedAt: z.string().trim().max(40).optional(),
      }),
      req,
    );
    const codes = [...new Set(body.codes)];
    const known = codes.length ? await Style.find({ tenantId, code: mongoose.trusted({ $in: codes }) }).select("code").lean() : [];
    const unknown = codes.filter((code) => !known.some((style) => style.code === code));
    if (unknown.length) throw httpError(400, `Not in the catalogue: ${unknown.join(", ")}`, "UNKNOWN_STYLE");
    const postedAt = body.postedAt && !Number.isNaN(Date.parse(body.postedAt)) ? new Date(body.postedAt) : null;
    const tag = await MediaTag.findOneAndUpdate(
      { tenantId, mediaId },
      { $set: { codes, mediaType: body.mediaType, permalink: body.permalink, caption: body.caption, thumbnail: body.thumbnail, taggedBy: req.user.name || "staff", ...(postedAt ? { postedAt } : {}) } },
      { upsert: true, new: true },
    );
    await audit({ req, action: "instagram.post_tagged", targetType: "instagram_media", targetId: mediaId, meta: { codes } });
    res.json({ post: { mediaId: tag.mediaId, codes: tag.codes } });
  }));

  // What the automatic replies did: answered by each layer, handed to staff, not understood.
  router.get("/api/replies/stats", ...read, route(async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    res.json(await replyStats({ tenantId, days }));
  }));

  return router;
}
