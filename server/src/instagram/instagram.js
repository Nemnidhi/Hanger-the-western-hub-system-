import express from "express";
import mongoose from "mongoose";
import { InstagramComment, InstagramMessage, InstagramPost, InstagramThread, Job, MediaTag, Order, ReplyLog, WebhookEvent, getSettings } from "../models/index.js";
import { instagramPhoto } from "./photos.js";
import { cardFor, loadPieces } from "../replies/engine.js";
import { detectIntent } from "../replies/intents.js";
import { waIdFromPhone } from "../commerce/picks.js";
import { enqueue, RetryableError } from "../jobs/queue.js";
import { queuePush } from "../push/push.js";
import { isDuplicateKeyError, withTransaction } from "../db.js";
import { isValidMetaSignature } from "../whatsapp/signature.js";
import { igRef, newLinkToken, trackLink } from "./links.js";
import { recordLink } from "../chat/links.js";
import { sheetTiles } from "./matcher.js";

// Instagram direct messages and comments on the brand's own professional account (Instagram API with
// Facebook Login through the shop's Page, or with Instagram Login). Meta's webhook is saved first and processed by the worker, like WhatsApp's.
// Instagram allows a reply to a DM within 24 hours of her last message, and one private reply to a
// comment (within 7 days of it).

const DAY_MS = 24 * 60 * 60 * 1000;
export const igReplyWindowOpen = (thread, now = new Date()) => Boolean(thread?.lastInboundAt && now - new Date(thread.lastInboundAt) < DAY_MS);

// The nudge: this long before the reply window closes, staff hear that pieces were sent and no order came.
export const NUDGE_BEFORE_MS = 4 * 60 * 60 * 1000;
// The AI's confidence for its answer to be sent on its own; below it, staff choose from its guesses.
export const SURE_MATCH = 0.8;

/** After pieces are sent in a chat: the nudge job, timed for 4 hours before her reply window closes. */
export async function scheduleNudge({ thread, at = new Date(), session }) {
  if (!thread.lastInboundAt) return;
  const end = new Date(thread.lastInboundAt).getTime() + DAY_MS;
  if (end <= at.getTime()) return;
  const dedupeKey = `ignudge:${thread._id}:${end}`;
  if (await Job.exists({ dedupeKey }).session(session || null)) return;
  await enqueue("instagram.nudge", { threadId: String(thread._id) }, { session, dedupeKey, runAt: new Date(Math.max(at.getTime(), end - NUDGE_BEFORE_MS)) });
}

/** The live pieces and tagged reels as tiles for the photo matcher's sheet. */
export async function catalogueTiles({ tenantId, settings }) {
  const pieces = await loadPieces({ tenantId, settings });
  const tags = await MediaTag.find({ tenantId, "codes.0": mongoose.trusted({ $exists: true }), thumbnail: mongoose.trusted({ $ne: "" }) }).sort({ postedAt: -1 }).limit(15).lean();
  return { pieces, tiles: sheetTiles(pieces.filter((piece) => piece.inStock.length).sort((a, b) => b.since - a.since), tags) };
}

/** Meta's Instagram webhook body as events to store: one per message and per comment. */
export function extractInstagramEvents(body, { accountId }) {
  if (body?.object !== "instagram") return [];
  const events = [];
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    for (const item of Array.isArray(entry.messaging) ? entry.messaging : []) {
      const message = item.message;
      if (!message?.mid || message.is_deleted) continue;
      events.push({ key: `ig:${message.mid}`, kind: "instagram", field: "messages", payload: { ...item, accountId: String(entry.id || accountId || "") } });
    }
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      if (change.field !== "comments" || !change.value?.id) continue;
      events.push({ key: `igc:${change.value.id}`, kind: "instagram", field: "comments", payload: { ...change.value, accountId: String(entry.id || accountId || "") } });
    }
  }
  return events;
}

export function createInstagramWebhookRouter({ config, logger }) {
  const router = express.Router();
  router.get("/webhooks/instagram", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (mode === "subscribe" && typeof token === "string" && token === config.WHATSAPP_VERIFY_TOKEN && typeof challenge === "string") return res.status(200).type("text/plain").send(challenge);
    return res.sendStatus(403);
  });
  router.post("/webhooks/instagram", express.raw({ type: () => true, limit: "2mb" }), async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!isValidMetaSignature(rawBody, req.get("x-hub-signature-256"), config.INSTAGRAM_APP_SECRET || config.WHATSAPP_APP_SECRET)) {
      logger?.warn({ ip: req.ip }, "instagram webhook refused: bad signature");
      return res.sendStatus(401);
    }
    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return res.sendStatus(400);
    }
    try {
      for (const event of extractInstagramEvents(body, { accountId: config.INSTAGRAM_ACCOUNT_ID })) {
        try {
          await withTransaction(async (session) => {
            const [saved] = await WebhookEvent.create([{ tenantId: config.TENANT_ID, ...event }], { session });
            await enqueue("instagram.event", { eventId: String(saved._id) }, { session, dedupeKey: `event:${config.TENANT_ID}:${event.key}` });
          });
        } catch (error) {
          if (!isDuplicateKeyError(error)) throw error;
        }
      }
    } catch (error) {
      logger?.error({ err: { message: error?.message } }, "instagram webhook could not be stored; Meta will retry");
      return res.sendStatus(503);
    }
    return res.sendStatus(200);
  });
  return router;
}

const PAGE_TTL_MS = 60 * 60 * 1000;

/**
 * Talks to the Graph API for the brand's account. Messages go out from the Instagram account with
 * our key. With a Facebook-login key (a system user that manages the shop's Facebook Page) Meta looks
 * up a customer's name only with the Page's own key: the Page linked to our Instagram account is found
 * once an hour. With an Instagram-login key there is no Page and our own key is used.
 */
export function createInstagramClient({ config, fetchImpl = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!config.INSTAGRAM_ACCOUNT_ID || !config.INSTAGRAM_ACCESS_TOKEN) return null;
  const root = `${config.INSTAGRAM_GRAPH_BASE.replace(/\/$/, "")}/${config.META_GRAPH_VERSION}`;
  let page = { at: 0, id: "", token: "" };

  async function request(path, { method = "GET", body, token }) {
    let response;
    try {
      response = await fetchImpl(`${root}/${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new RetryableError(`Could not reach Instagram: ${error?.message || error}`);
    }
    return { response, data: await response.json().catch(() => ({})) };
  }

  /** The Facebook Page linked to our Instagram account, with its key ({ id: "" } when there is none). */
  async function linkedPage() {
    if (Date.now() - page.at < PAGE_TTL_MS) return page;
    const { response, data } = await request("me/accounts?fields=id,access_token,instagram_business_account&limit=100", { token: config.INSTAGRAM_ACCESS_TOKEN });
    if (response.status === 429 || response.status >= 500) throw new RetryableError(`Instagram is busy (HTTP ${response.status})`);
    const found = response.ok ? (data.data || []).find((entry) => String(entry.instagram_business_account?.id || "") === String(config.INSTAGRAM_ACCOUNT_ID)) : null;
    page = { at: Date.now(), id: String(found?.id || ""), token: String(found?.access_token || "") };
    return page;
  }

  async function call(path, { method = "GET", body, asPage = false } = {}) {
    const pageToken = asPage ? (await linkedPage()).token : "";
    const { response, data } = await request(path, { method, body, token: pageToken || config.INSTAGRAM_ACCESS_TOKEN });
    if (response.ok) return data;
    // An expired or revoked Page key: look the Page up again on the next call.
    if (pageToken && data?.error?.code === 190) page = { at: 0, id: "", token: "" };
    // Code 10 means "no permission": on a message the reply window has closed; on a post the key
    // lacks the instagram_content_publish permission.
    const messaging = String(path).includes("/messages");
    const outsideWindow = messaging && (data?.error?.code === 10 || data?.error?.error_subcode === 2534022);
    const noPublish = !messaging && method === "POST" && data?.error?.code === 10 && /\/media(_publish)?$/.test(String(path));
    const message = outsideWindow
      ? "Instagram refused: outside the reply window (code 10). Replies are allowed within 24 hours of her last message, or up to 7 days with Human Agent once Meta approves it."
      : noPublish
        ? "Instagram refused: the Instagram key is not allowed to post (code 10). Make a new key with the instagram_content_publish permission and put it on the server."
        : `Instagram refused (HTTP ${response.status}${data?.error?.code ? `, code ${data.error.code}` : ""}): ${data?.error?.message || "no details"}`;
    if (response.status === 429 || response.status >= 500) throw new RetryableError(message);
    throw Object.assign(new Error(message), { permanent: true });
  }
  const send = (recipientId, message, { tag = "" } = {}) =>
    call(`${config.INSTAGRAM_ACCOUNT_ID}/messages`, { method: "POST", body: { recipient: { id: recipientId }, ...(tag ? { messaging_type: "MESSAGE_TAG", tag } : {}), message } });
  return {
    sendText: (recipientId, text, options) => send(recipientId, { text }, options),
    /** Text with tap-to-answer buttons; the tap comes back as a message with quick_reply.payload. */
    sendQuickReplies: (recipientId, text, replies) => send(recipientId, { text, quick_replies: replies.slice(0, 13).map((reply) => ({ content_type: "text", title: reply.title.slice(0, 20), payload: reply.payload })) }),
    /** Product cards (photo, name, price and sizes, Buy now / Order on WhatsApp), swiped sideways. */
    sendCards: (recipientId, cards, options) => send(recipientId, cardsMessage(cards), options),
    /** Text with up to three link buttons (an order link's "Check out"). */
    sendButtons: (recipientId, text, buttons, options) => send(recipientId, buttonsMessage(text, buttons), options),
    sendImage: (recipientId, url) => send(recipientId, { attachment: { type: "image", payload: { url } } }),
    /** The account's recent posts and reels, for tagging the pieces in them. */
    media: () => call(`${config.INSTAGRAM_ACCOUNT_ID}/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp&limit=30`),
    privateReply: (commentId, text) => call(`${config.INSTAGRAM_ACCOUNT_ID}/messages`, { method: "POST", body: { recipient: { comment_id: commentId }, message: { text } } }),
    /** A private reply that is a template: product cards, or text with link buttons. */
    privateReplyMessage: (commentId, message) => call(`${config.INSTAGRAM_ACCOUNT_ID}/messages`, { method: "POST", body: { recipient: { comment_id: commentId }, message } }),
    publicReply: (commentId, text) => call(`${encodeURIComponent(commentId)}/replies`, { method: "POST", body: { message: text } }),
    profile: (igsid) => call(`${encodeURIComponent(igsid)}?fields=name,username`, { asPage: true }),

    /**
     * Publishes photos (public JPEG links) as one post on the account, a carousel when there are
     * several, and returns { id, permalink }. Meta fetches the photos first; we wait until it is ready.
     */
    async publish({ imageUrls, caption }) {
      const account = config.INSTAGRAM_ACCOUNT_ID;
      let creationId;
      if (imageUrls.length === 1) {
        creationId = (await call(`${account}/media`, { method: "POST", body: { image_url: imageUrls[0], caption } })).id;
      } else {
        const children = [];
        for (const url of imageUrls.slice(0, 10)) children.push((await call(`${account}/media`, { method: "POST", body: { image_url: url, is_carousel_item: true } })).id);
        creationId = (await call(`${account}/media`, { method: "POST", body: { media_type: "CAROUSEL", children: children.join(","), caption } })).id;
      }
      for (let attempt = 1; ; attempt += 1) {
        const { status_code: status = "FINISHED" } = await call(`${creationId}?fields=status_code`);
        if (status === "FINISHED") break;
        if (status === "ERROR" || status === "EXPIRED") throw Object.assign(new Error(`Instagram could not take the photos (${status}). Check they open in a browser, then post again.`), { permanent: true });
        if (attempt >= 20) throw new RetryableError("Instagram is still preparing the photos; trying again shortly");
        await wait(3000);
      }
      const { id } = await call(`${account}/media_publish`, { method: "POST", body: { creation_id: creationId } });
      const { permalink = "" } = await call(`${id}?fields=permalink`).catch(() => ({}));
      return { id: String(id), permalink };
    },
  };
}

/** Product cards as Instagram's generic template: photo, name, price and sizes, Buy now / Order on WhatsApp. */
export function cardsMessage(cards) {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "generic",
        elements: cards.slice(0, 10).map((card) => ({
          title: card.title.slice(0, 80),
          subtitle: card.subtitle.slice(0, 80),
          ...(card.image ? { image_url: card.image } : {}),
          ...(card.buyUrl ? { default_action: { type: "web_url", url: card.buyUrl } } : {}),
          buttons: [
            card.buyUrl && { type: "web_url", url: card.buyUrl, title: "Buy now" },
            card.waUrl && { type: "web_url", url: card.waUrl, title: "Order on WhatsApp" },
            card.lookUrl && { type: "web_url", url: card.lookUrl, title: "Buy the whole look" },
          ].filter(Boolean),
        })),
      },
    },
  };
}

/** Text with up to three link buttons (Instagram's button template). The links are the buttons, so they leave the text. */
export function buttonsMessage(text, buttons) {
  const words = String(text || "").replace(/[ \t]*https?:\/\/\S+/g, "").replace(/\n{3,}/g, "\n\n").trim() || "Tap below to shop.";
  return {
    attachment: {
      type: "template",
      payload: { template_type: "button", text: words.slice(0, 640), buttons: buttons.slice(0, 3).map((button) => ({ type: "web_url", url: button.url, title: button.title.slice(0, 20) })) },
    },
  };
}

/** The keyword rule a comment matches: the whole word, any case ("price?" matches "price"). */
export function matchRule(text, rules) {
  const words = String(text || "").toLowerCase();
  const specific = (rules || []).find((rule) => rule.keyword && rule.keyword !== "*" && new RegExp(`(^|[^\\p{L}\\p{N}])${rule.keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(words));
  // A "*" rule answers any comment, after the keyword rules.
  return specific || (words.trim() ? (rules || []).find((rule) => rule.keyword === "*") : null) || null;
}

/** Saves a reply from staff (or a private reply to a comment) with its sending job. */
export async function queueInstagramMessage({ tenantId, thread, text, kind = "dm", commentId = "", sentBy = "", cards = [], images = [], quickReplies = [], buttons = [], tag = "", replyTo = null, session }) {
  const [message] = await InstagramMessage.create([{ tenantId, threadId: thread._id, direction: "out", kind, text, commentId, cards, images, quickReplies, buttons, tag, replyTo, status: "queued", sentBy, at: new Date() }], { session });
  await InstagramThread.updateOne({ _id: thread._id }, { $set: { lastMessageAt: message.at } }, { session });
  await enqueue("instagram.send", { messageId: String(message._id) }, { session, dedupeKey: `igsend:${message._id}` });
  return message;
}

export function createInstagramHandlers({ config, fetchImpl = fetch, now = () => new Date(), matcher = null }) {
  const tenantId = config.TENANT_ID;
  const client = createInstagramClient({ config, fetchImpl });

  async function storeMessage(item) {
    const ours = String(item.accountId || config.INSTAGRAM_ACCOUNT_ID || "");
    const echo = Boolean(item.message.is_echo) || String(item.sender?.id) === ours;
    const igsid = String(echo ? item.recipient?.id : item.sender?.id);
    if (!igsid) return;
    const mid = String(item.message.mid);
    // The echo of a part our own reply sent (cards, photos): already ours, not a reply from staff.
    if (echo && (await InstagramMessage.exists({ tenantId, partMids: mid }))) return;
    const at = item.timestamp ? new Date(Number(item.timestamp)) : now();
    const attachments = (Array.isArray(item.message.attachments) ? item.message.attachments : []).map((attachment) => ({
      type: String(attachment.type || "file"),
      url: String(attachment.payload?.url || ""),
      // A shared reel or post: Instagram's id for it, to find the pieces tagged in it.
      mediaId: String(attachment.payload?.reel_video_id || attachment.payload?.ig_post_media_id || attachment.payload?.media_id || ""),
      title: String(attachment.payload?.title || "").slice(0, 200),
    }));
    const kind = item.message.reply_to?.story ? "story_reply" : attachments.some((attachment) => attachment.type === "story_mention") ? "story_mention" : "dm";
    // A photo she sent (no reel or post attached): the AI looks for our pieces in it, when the owner has it on.
    const photo = !echo && kind === "dm" && attachments.some((attachment) => attachment.type === "image" && attachment.url && !attachment.mediaId);
    const matching = photo && matcher && (await getSettings(tenantId)).instagram?.matchScreenshots;
    try {
      await withTransaction(async (session) => {
        const update = echo ? { $max: { lastMessageAt: at } } : { $max: { lastInboundAt: at, lastMessageAt: at }, $inc: { unread: 1 }, $set: { status: "open" } };
        const thread = await InstagramThread.findOneAndUpdate({ tenantId, igsid }, update, { upsert: true, new: true, session });
        const [saved] = await InstagramMessage.create(
          [
            {
              tenantId,
              threadId: thread._id,
              direction: echo ? "out" : "in",
              mid,
              kind,
              text: String(item.message.text || "").slice(0, 4000),
              attachments,
              payload: String(item.message.quick_reply?.payload || "").slice(0, 200),
              replyToMediaId: String(item.message.reply_to?.story?.id || item.message.reply_to?.post?.id || ""),
              status: echo ? "sent" : "received",
              sentBy: echo ? "Instagram app" : "",
              matchStatus: matching ? "pending" : "",
              at,
            },
          ],
          { session },
        );
        if (matching) await enqueue("instagram.match", { messageId: String(saved._id) }, { session, dedupeKey: `igmatch:${saved._id}` });
        // Her name and @username; a lookup that failed is tried again after 6 hours.
        const profileDue = !thread.profileAt || (!thread.username && at - new Date(thread.profileAt) > 6 * 60 * 60 * 1000);
        const profileKey = `igprofile:${thread._id}:${thread.profileAt ? new Date(thread.profileAt).getTime() : 0}`;
        if (profileDue && !(await Job.exists({ dedupeKey: profileKey }).session(session))) await enqueue("instagram.profile", { threadId: String(thread._id) }, { session, dedupeKey: profileKey });
        if (!echo) await queuePush("instagram", saved._id, { session });
        if (!echo && (await getSettings(tenantId, session)).replies?.instagram) await enqueue("replies.instagram", { messageId: String(saved._id) }, { session, dedupeKey: `reply-ig:${saved._id}` });
      });
    } catch (error) {
      // Our own reply comes back as an echo with the id we already saved: nothing to add.
      if (!isDuplicateKeyError(error)) throw error;
    }
  }

  // Comments that ask about a piece ("price", "pp", "details", "available in M?").
  const BUYING = new Set(["price", "availability", "photo", "colours", "fabric", "size_chart", "delivery", "how_to_buy", "greeting"]);

  async function storeComment(value) {
    const settings = await getSettings(tenantId);
    const fromId = String(value.from?.id || "");
    if (fromId && fromId === String(value.accountId || config.INSTAGRAM_ACCOUNT_ID)) return;
    const mediaId = String(value.media?.id || "");
    const parentId = String(value.parent_id || "");
    const text = String(value.text || "");
    let keyword = "";
    // Guard rails: never inside a reply thread under another comment; once per person per post in 24 hours.
    if (settings.instagram?.commentReplies && !parentId && fromId) {
      const rule = matchRule(text, settings.instagram.rules);
      const tag = mediaId ? await MediaTag.findOne({ tenantId, mediaId }).lean() : null;
      const intent = detectIntent(text).intent;
      keyword = rule?.keyword || (tag?.codes?.length && BUYING.has(intent) ? `auto:${intent}` : "");
      const since = new Date(now().getTime() - DAY_MS);
      if (keyword && (await InstagramComment.exists({ tenantId, fromId, mediaId, "privateReply.status": mongoose.trusted({ $ne: "" }), at: mongoose.trusted({ $gte: since }) }))) keyword = "";
    }
    try {
      await withTransaction(async (session) => {
        const [comment] = await InstagramComment.create(
          [{ tenantId, commentId: String(value.id), mediaId, parentId, fromId, username: String(value.from?.username || ""), text: text.slice(0, 2000), at: now(), keyword }],
          { session },
        );
        await queuePush("comment", comment._id, { session });
        if (keyword && client) await enqueue("instagram.commentReply", { commentId: String(comment._id) }, { session, dedupeKey: `igcomment:${comment._id}` });
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
  }

  /** Saves Instagram's id for a part we sent, and drops the echo row if the echo got here first. */
  async function recordPart(message, mid, first) {
    if (!mid) return InstagramMessage.updateOne({ _id: message._id }, { $inc: { sentParts: 1 } });
    await InstagramMessage.deleteMany({ tenantId, mid, _id: mongoose.trusted({ $ne: message._id }), direction: "out", sentBy: "Instagram app" });
    return InstagramMessage.updateOne({ _id: message._id }, { $inc: { sentParts: 1 }, $push: { partMids: mid }, ...(first ? { $set: { mid } } : {}) });
  }

  return {
    async "instagram.event"({ eventId }) {
      const event = await WebhookEvent.findById(eventId);
      if (!event || event.processedAt) return;
      if (event.field === "messages") await storeMessage(event.payload);
      else if (event.field === "comments") await storeComment(event.payload);
      await WebhookEvent.updateOne({ _id: event._id }, { $set: { processedAt: now() } });
    },

    async "instagram.send"({ messageId }) {
      const message = await InstagramMessage.findById(messageId);
      if (!message || message.status !== "queued") return;
      if (!client) {
        await InstagramMessage.updateOne({ _id: message._id }, { $set: { status: "failed", error: "Instagram is not connected on the server" } });
        return;
      }
      const thread = await InstagramThread.findById(message.threadId);
      const markComment = (status, error = "") =>
        message.kind === "comment_reply" ? InstagramComment.updateOne({ tenantId, commentId: message.commentId }, { $set: { privateReply: { status, at: now(), error } } }) : null;
      // The parts, in order: the text (with its buttons when there are no cards), the cards, the photos,
      // and the buttons after the cards. A retry starts at the first part not yet sent.
      const parts = [];
      const buttonsAfter = message.quickReplies.length && message.cards.length;
      // A private reply is one message only (Instagram's rule): the cards, else text with link buttons. If
      // Instagram refuses the template, the same answer goes as text with the links, and the note says why.
      let note = "";
      if (message.kind === "comment_reply") {
        const rich = message.cards.length ? cardsMessage(message.cards) : message.buttons.length ? buttonsMessage(message.text, message.buttons) : null;
        parts.push(async () => {
          if (!rich) return client.privateReply(message.commentId, message.text);
          try {
            return await client.privateReplyMessage(message.commentId, rich);
          } catch (error) {
            if (error instanceof RetryableError) throw error;
            note = `Sent as text with links: ${String(error.message).slice(0, 250)}`;
            return client.privateReply(message.commentId, message.text);
          }
        });
      } else {
        const linkButtons = message.buttons.length && !message.cards.length;
        if (message.text || linkButtons) {
          parts.push(() =>
            linkButtons
              ? client.sendButtons(thread.igsid, message.text, message.buttons, { tag: message.tag })
              : message.quickReplies.length && !buttonsAfter
                ? client.sendQuickReplies(thread.igsid, message.text, message.quickReplies)
                : client.sendText(thread.igsid, message.text, { tag: message.tag }),
          );
        }
        if (message.cards.length) parts.push(() => client.sendCards(thread.igsid, message.cards, { tag: message.tag }));
        for (const url of message.images) parts.push(() => client.sendImage(thread.igsid, url));
        if (buttonsAfter) parts.push(() => client.sendQuickReplies(thread.igsid, "Anything else?", message.quickReplies));
      }
      try {
        for (let index = message.sentParts || 0; index < parts.length; index += 1) {
          const result = await parts[index]();
          await recordPart(message, result?.message_id ? String(result.message_id) : "", index === 0);
        }
        await InstagramMessage.updateOne({ _id: message._id }, { $set: { status: "sent", error: note } });
        await markComment("sent", note);
      } catch (error) {
        if (error instanceof RetryableError) throw error;
        await InstagramMessage.updateOne({ _id: message._id }, { $set: { status: "failed", error: String(error.message).slice(0, 300) } });
        await markComment("failed", String(error.message).slice(0, 300));
      }
    },

    /**
     * A comment with a keyword (or any comment for a "*" rule, or a question on a post tagged with
     * pieces): one private reply in her DMs with the pieces, and the short public reply.
     */
    async "instagram.commentReply"({ commentId }) {
      const comment = await InstagramComment.findById(commentId);
      if (!comment || comment.privateReply?.status || !client) return;
      const settings = await getSettings(tenantId);
      const auto = comment.keyword.startsWith("auto:");
      const rule = auto ? null : (settings.instagram?.rules || []).find((entry) => entry.keyword === comment.keyword);
      if (!rule && !auto) return;
      const tag = comment.mediaId ? await MediaTag.findOne({ tenantId, mediaId: comment.mediaId }).lean() : null;
      const pieces = tag?.codes?.length ? (await loadPieces({ tenantId, settings, codes: tag.codes })).slice(0, 4) : [];
      const waNumber = waIdFromPhone(settings.shop?.whatsappNumber || "") || "";
      // Her chat with us (made now if this is the first time): the links carry it and the post.
      const thread = await InstagramThread.findOneAndUpdate({ tenantId, igsid: comment.fromId }, { $setOnInsert: { username: comment.username, status: "open" } }, { upsert: true, new: true });
      // Every website link in the reply carries one token, so the chat sees it opened and ordered.
      const token = newLinkToken();
      const track = { ref: igRef(config, thread._id), mediaId: comment.mediaId, link: token };
      const cards = pieces.map((piece) => cardFor(piece, { storeUrl: config.PUBLIC_STORE_URL, waNumber, track }));
      const lines = cards.map((card) => `• ${card.title}: ${card.subtitle}${card.buyUrl ? `\n  ${card.buyUrl}` : ""}`).join("\n");
      const store = String(config.PUBLIC_STORE_URL || "").replace(/\/$/, "");
      const shopUrl = store ? trackLink(`${store}/shop`, track) : "";
      const link = shopUrl || settings.shop?.instagram || "";
      const name = comment.username ? `@${comment.username}` : "";
      let text = rule
        ? rule.reply.replaceAll("{link}", link).replaceAll("{name}", name).replaceAll("{pieces}", lines).trim()
        : `Hi ${name}! Here are the details:\n${lines}\n\nReply here with your size and I'll check it for you.`.replace("Hi !", "Hi!");
      if (rule && lines && !rule.reply.includes("{pieces}")) text = `${text}\n\n${lines}`;
      const publicReply = rule ? rule.publicReply : settings.instagram?.publicReply || "";
      // Buttons: the pieces as cards (Buy now / Order on WhatsApp); with no piece, Shop now and WhatsApp.
      const buttons = cards.length
        ? []
        : [
            shopUrl && { title: "Shop now", url: shopUrl },
            waNumber && { title: "Order on WhatsApp", url: `https://wa.me/${waNumber}?text=${encodeURIComponent("Hi, I saw your post on Instagram")}` },
          ].filter(Boolean);
      await withTransaction(async (session) => {
        if (pieces.length) await InstagramThread.updateOne({ _id: thread._id }, { $set: { contextCodes: pieces.map((piece) => piece.code), contextAt: now(), contextMediaId: comment.mediaId } }, { session });
        const sentBy = rule ? `comment rule "${rule.keyword}"` : "assistant (comment)";
        const sent = await queueInstagramMessage({ tenantId, thread, text: text.slice(0, 1000), kind: "comment_reply", commentId: comment.commentId, cards, buttons, sentBy, session });
        if (store) await recordLink({ tenantId, token, channel: "instagram", kind: "pieces", threadId: thread._id, messageId: sent._id, codes: pieces.map((piece) => piece.code), mediaId: comment.mediaId, commentId: comment.commentId, sentBy, at: now(), session });
        await InstagramComment.updateOne({ _id: comment._id }, { $set: { privateReply: { status: "queued", at: now(), error: "" } } }, { session });
        await ReplyLog.create([{ tenantId, channel: "comment", layer: rule ? "flow" : "context", intent: auto ? comment.keyword.slice(5) : "rule", ref: String(comment._id), at: now() }], { session });
      });
      if (publicReply) {
        try {
          await client.publicReply(comment.commentId, publicReply);
          await InstagramComment.updateOne({ _id: comment._id }, { $set: { publicReply: { status: "sent", at: now(), error: "" } } });
        } catch (error) {
          await InstagramComment.updateOne({ _id: comment._id }, { $set: { publicReply: { status: "failed", at: now(), error: String(error.message).slice(0, 300) } } });
        }
      }
    },

    async "instagram.publish"({ postId }) {
      const post = await InstagramPost.findOne({ _id: postId, tenantId });
      if (!post || post.status !== "queued") return;
      try {
        if (!client) throw Object.assign(new Error("Instagram is not connected on the server"), { permanent: true });
        const settings = await getSettings(tenantId);
        const imageUrls = [];
        for (const url of post.images) imageUrls.push(await instagramPhoto(config, url, { backdrop: settings.studio?.backdrop }));
        const published = await client.publish({ imageUrls, caption: post.caption });
        await withTransaction(async (session) => {
          await InstagramPost.updateOne({ _id: post._id }, { $set: { status: "posted", mediaId: published.id, permalink: published.permalink, postedAt: now(), error: "" } }, { session });
          // Tagged with the piece: a comment or DM about this post is answered with it.
          await MediaTag.updateOne(
            { tenantId, mediaId: published.id },
            { $set: { mediaType: post.images.length > 1 ? "CAROUSEL_ALBUM" : "IMAGE", permalink: published.permalink, caption: post.caption.slice(0, 300), thumbnail: post.images[0] || "", postedAt: now(), codes: [post.code], taggedBy: `posted from the staff app${post.by ? ` by ${post.by}` : ""}` }, $setOnInsert: { tenantId, mediaId: published.id } },
            { upsert: true, session },
          );
        });
      } catch (error) {
        if (error instanceof RetryableError) throw error;
        await InstagramPost.updateOne({ _id: post._id }, { $set: { status: "failed", error: String(error.message || error).slice(0, 300) } });
      }
    },

    /**
     * A photo she sent: which of our pieces it shows. Sure (one or more at 0.8 or more): the chat is about
     * those pieces, and the assistant answers. Not sure: the guesses wait for staff in the inbox, and the
     * assistant hands the chat to a person. Then the assistant looks at her latest message.
     */
    async "instagram.match"({ messageId }) {
      const message = await InstagramMessage.findOne({ _id: messageId, tenantId, direction: "in" });
      if (!message || message.matchStatus !== "pending") return;
      const settings = await getSettings(tenantId);
      const photo = message.attachments.find((attachment) => attachment.type === "image" && attachment.url && !attachment.mediaId);
      let result = null;
      let error = "";
      if (!matcher || !photo) error = "The photo matcher is not set up on the server.";
      else {
        try {
          const { tiles } = await catalogueTiles({ tenantId, settings });
          result = await matcher.match({ photo: photo.url, tiles, note: message.text });
        } catch (caught) {
          if (caught instanceof RetryableError) throw caught;
          error = String(caught.message || caught).slice(0, 300);
        }
      }
      const top = (result?.matches || []).slice(0, 3);
      const sure = top.filter((match) => match.confidence >= SURE_MATCH);
      const status = error ? "failed" : sure.length ? "sure" : top.length ? "unsure" : "none";
      await withTransaction(async (session) => {
        await InstagramMessage.updateOne({ _id: message._id }, { $set: { matchStatus: status, matches: top, matchError: error, matchUsage: result?.usage || { input: 0, output: 0 } } }, { session });
        if (sure.length) await InstagramThread.updateOne({ _id: message.threadId }, { $set: { contextCodes: sure.map((match) => match.code), contextAt: message.at, contextMediaId: "" } }, { session });
        if (!settings.replies?.instagram) return;
        const latest = await InstagramMessage.findOne({ tenantId, threadId: message.threadId, direction: "in" }).sort({ at: -1 }).session(session);
        const dedupeKey = `reply-ig-photo:${latest._id}`;
        if (!(await Job.exists({ dedupeKey }).session(session))) await enqueue("replies.instagram", { messageId: String(latest._id) }, { session, dedupeKey });
      });
    },

    /** Pieces were sent, no order came, and her reply window closes in 4 hours: a push to staff. */
    async "instagram.nudge"({ threadId }) {
      const thread = await InstagramThread.findOne({ _id: threadId, tenantId }).lean();
      if (!thread?.cardsSentAt || !thread.lastInboundAt || thread.status === "closed") return;
      if (thread.orderedAt && thread.orderedAt >= thread.cardsSentAt) return;
      if (thread.contactId && (await Order.exists({ tenantId, contactId: thread.contactId, status: mongoose.trusted({ $ne: "draft" }), createdAt: mongoose.trusted({ $gte: thread.cardsSentAt }) }))) return;
      const settings = await getSettings(tenantId);
      if (settings.instagram?.nudge === false) return;
      const at = now();
      const end = new Date(thread.lastInboundAt).getTime() + DAY_MS;
      if (end <= at.getTime()) return;
      // She wrote again since: the window moved, and so does the nudge.
      if (end - at.getTime() > NUDGE_BEFORE_MS + 60_000) return withTransaction((session) => scheduleNudge({ thread, at, session }));
      await queuePush("ignudge", thread._id, { key: `${thread._id}:${new Date(thread.cardsSentAt).getTime()}` });
    },

    /** Staff asked for suggestions: the AI looks at each untagged reel's cover (and its caption). */
    async "instagram.suggestTags"({ posts = [] }) {
      if (!matcher) return;
      const settings = await getSettings(tenantId);
      const { tiles } = await catalogueTiles({ tenantId, settings });
      let failure = "";
      for (const post of posts.slice(0, 12)) {
        const existing = await MediaTag.findOne({ tenantId, mediaId: post.mediaId }).lean();
        if (existing?.codes?.length || !post.thumbnail) continue;
        try {
          const found = await matcher.match({ photo: post.thumbnail, tiles: tiles.filter((tile) => tile.url !== post.thumbnail), note: post.caption });
          const suggested = found.matches.filter((match) => match.confidence >= 0.5).slice(0, 4).map((match) => match.code);
          await MediaTag.updateOne(
            { tenantId, mediaId: post.mediaId },
            { $set: { suggested, suggestedBy: "ai", suggestedAt: now() }, $setOnInsert: { tenantId, mediaId: post.mediaId, mediaType: post.mediaType || "", permalink: post.permalink || "", caption: String(post.caption || "").slice(0, 300), thumbnail: post.thumbnail, postedAt: post.postedAt ? new Date(post.postedAt) : null } },
            { upsert: true },
          );
        } catch (error) {
          failure = String(error.message || error);
          // No credit or a refused key: the rest would fail the same way.
          if (error.permanent && /credit|refused|key/i.test(failure)) break;
        }
      }
      if (failure) throw Object.assign(new Error(`Some suggestions failed: ${failure}`.slice(0, 300)), { permanent: true });
    },

    async "instagram.profile"({ threadId }) {
      if (!client) return;
      const thread = await InstagramThread.findById(threadId);
      if (!thread || (thread.profileAt && thread.username)) return;
      try {
        const profile = await client.profile(thread.igsid);
        await InstagramThread.updateOne({ _id: thread._id }, { $set: { username: String(profile.username || thread.username || ""), name: String(profile.name || ""), profileAt: now() } });
      } catch (error) {
        if (error instanceof RetryableError) throw error;
        await InstagramThread.updateOne({ _id: thread._id }, { $set: { profileAt: now() } });
      }
    },
  };
}
