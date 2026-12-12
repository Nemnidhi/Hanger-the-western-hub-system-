import express from "express";
import mongoose from "mongoose";
import { Readable } from "node:stream";
import { z } from "zod";
import { Contact, Conversation, Message, Template, User, getSettings } from "../models/index.js";
import { cardFor, loadPieces } from "../replies/engine.js";
import { newLinkToken, trackLink } from "../instagram/links.js";
import { chatLinks, loadBag, orderLinkText, recordLink } from "../chat/links.js";
import { withTransaction } from "../db.js";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { queueOutbound } from "../whatsapp/outbound.js";
import { templatePayload } from "../whatsapp/templates.js";
import { describeMetaError } from "../whatsapp/metaErrors.js";
import { enqueue } from "../jobs/queue.js";
import { audit } from "../audit.js";
import { httpError, parseBody, route } from "./validate.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const idParam = (value) => {
  if (!mongoose.isValidObjectId(value)) throw httpError(404, "Not found.", "NOT_FOUND");
  return value;
};

/** Whether free-form replies are allowed (Meta's 24 hours after the customer's last message). */
export function replyWindow(lastInboundAt, now = new Date()) {
  if (!lastInboundAt) return { open: false, closesAt: null };
  const closesAt = new Date(new Date(lastInboundAt).getTime() + DAY_MS);
  return { open: closesAt > now, closesAt };
}

export function serializeMessage(message) {
  return {
    id: String(message._id),
    direction: message.direction,
    type: message.type,
    text: message.text,
    template: message.template ? { name: message.template.name } : null,
    media: message.media?.id ? { mimeType: message.media.mimeType, caption: message.media.caption, filename: message.media.filename } : null,
    location: message.type === "location" ? message.data : null,
    // A photo card or order link: the button's words and where it goes.
    link: message.type === "link" && message.data?.link ? { url: message.data.link.url, title: message.data.link.title, image: message.data.link.image || "" } : null,
    status: message.status,
    purpose: message.purpose || "chat",
    sentBy: message.sentBy || "",
    error: message.error?.text ? message.error : null,
    at: message.direction === "in" ? message.at : message.createdAt,
    sentAt: message.sentAt,
    // Voice notes: "done" when the text shown is Sarvam's transcript; "too_long"/"failed": listen to it.
    transcript: message.data?.transcriptStatus || null,
  };
}

function serializeConversation(conversation, contact, lastMessage, now) {
  return {
    id: String(conversation._id),
    contact: contact ? { id: String(contact._id), name: contact.profileName || "", waId: contact.waId } : null,
    status: conversation.status,
    assignedTo: conversation.assignedTo || "",
    unread: conversation.unread,
    lastMessageAt: conversation.lastMessageAt,
    window: replyWindow(conversation.lastInboundAt, now),
    // The WhatsApp stylist: quiet in this chat until this time (handed over or turned off), and why.
    stylistOffUntil: conversation.stylistOffUntil && conversation.stylistOffUntil > now ? conversation.stylistOffUntil : null,
    stylistNote: conversation.stylistOffUntil && conversation.stylistOffUntil > now ? conversation.stylistNote || "" : "",
    contextCodes: conversation.contextAt && now - conversation.contextAt < 3 * DAY_MS ? conversation.contextCodes || [] : [],
    lastMessage: lastMessage
      ? { direction: lastMessage.direction, type: lastMessage.type, text: String(lastMessage.text || "").slice(0, 140), status: lastMessage.status }
      : null,
  };
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createInboxRouter({ config, logger, client, realtime }) {
  const router = express.Router();
  const read = [requireAuth(), requirePermission("inbox:read")];
  const write = [requireAuth(), requirePermission("inbox:write")];

  router.get("/api/events", ...read, (req, res) => realtime.connect(req, res));

  // Names for the "assign to" list; the full team page (emails, resets) stays owner-only.
  router.get(
    "/api/team",
    ...read,
    route(async (req, res) => {
      const users = await User.find({ tenantId: req.tenantId, status: "active", role: mongoose.trusted({ $ne: "rider" }) }).sort({ name: 1 }).select("name role");
      res.json({ data: users.map((user) => ({ id: String(user._id), name: user.name, role: user.role })) });
    }),
  );

  router.get(
    "/api/conversations",
    ...read,
    route(async (req, res) => {
      const query = z
        .object({
          status: z.enum(["open", "waiting", "closed", "all"]).optional().default("all"),
          unread: z.enum(["1", "0"]).optional(),
          mine: z.enum(["1", "0"]).optional(),
          q: z.string().trim().max(60).optional(),
          before: z.iso.datetime().optional(),
          limit: z.coerce.number().int().min(1).max(100).optional().default(30),
        })
        .parse(req.query);
      // A chat made only for a website sign-in code (never used, she never wrote) stays out of the list.
      const filter = { tenantId: req.tenantId, codeOnly: mongoose.trusted({ $ne: true }) };
      if (query.status !== "all") filter.status = query.status;
      if (query.unread === "1") filter.unread = mongoose.trusted({ $gt: 0 });
      if (query.mine === "1") filter.assignedTo = String(req.user._id);
      if (query.before) filter.lastMessageAt = mongoose.trusted({ $lt: new Date(query.before) });
      if (query.q) {
        const pattern = new RegExp(escapeRegex(query.q), "i");
        const contacts = await Contact.find({ tenantId: req.tenantId, $or: [{ profileName: pattern }, { waId: pattern }] }).select("_id").limit(200);
        filter.contactId = mongoose.trusted({ $in: contacts.map((contact) => contact._id) });
      }
      const conversations = await Conversation.find(filter).sort({ lastMessageAt: -1, _id: -1 }).limit(query.limit + 1);
      const page = conversations.slice(0, query.limit);
      const [contacts, lastMessages] = await Promise.all([
        Contact.find({ _id: mongoose.trusted({ $in: page.map((row) => row.contactId) }) }),
        Promise.all(page.map((row) => Message.findOne({ conversationId: row._id }).sort({ at: -1, _id: -1 }))),
      ]);
      const contactById = new Map(contacts.map((contact) => [String(contact._id), contact]));
      const now = new Date();
      res.json({
        data: page.map((row, index) => serializeConversation(row, contactById.get(String(row.contactId)), lastMessages[index], now)),
        hasMore: conversations.length > query.limit,
      });
    }),
  );

  async function loadConversation(req) {
    const conversation = await Conversation.findOne({ _id: idParam(req.params.id), tenantId: req.tenantId });
    if (!conversation) throw httpError(404, "Chat not found.", "NOT_FOUND");
    return conversation;
  }

  router.get(
    "/api/conversations/:id",
    ...read,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const contact = await Contact.findById(conversation.contactId);
      res.json({ data: serializeConversation(conversation, contact, null, new Date()) });
    }),
  );

  router.get(
    "/api/conversations/:id/messages",
    ...read,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const query = z.object({ before: z.iso.datetime().optional(), limit: z.coerce.number().int().min(1).max(200).optional().default(50) }).parse(req.query);
      const filter = { conversationId: conversation._id };
      if (query.before) filter.at = mongoose.trusted({ $lt: new Date(query.before) });
      const rows = await Message.find(filter).sort({ at: -1, _id: -1 }).limit(query.limit + 1);
      const page = rows.slice(0, query.limit).reverse();
      res.json({ data: page.map(serializeMessage), hasMore: rows.length > query.limit });
    }),
  );

  router.post(
    "/api/conversations/:id/messages",
    ...write,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const body = parseBody(
        z.union([
          z.object({ text: z.string().trim().min(1).max(4096) }),
          z.object({ template: z.object({ name: z.string().min(1).max(512), language: z.string().min(2).max(15), params: z.array(z.string().max(1000)).max(20).optional().default([]) }) }),
        ]),
        req,
      );

      let content;
      if ("text" in body) {
        // Refused here, at once, rather than after a trip to Meta.
        if (!replyWindow(conversation.lastInboundAt).open) {
          const reason = describeMetaError(131047);
          throw httpError(409, `${reason.label}. ${reason.action}`, "WINDOW_CLOSED");
        }
        content = { text: body.text, sentBy: req.user.name || "staff" };
      } else {
        const template = await Template.findOne({ tenantId: req.tenantId, name: body.template.name, language: body.template.language });
        if (!template || template.status !== "APPROVED") throw httpError(409, "This template is not approved by Meta.", "TEMPLATE_NOT_APPROVED");
        if (body.template.params.length !== template.paramCount) throw httpError(400, `This template needs ${template.paramCount} value(s).`, "TEMPLATE_PARAMS");
        content = { template: templatePayload(template, body.template.params), sentBy: req.user.name || "staff" };
      }

      const message = await queueOutbound({ tenantId: req.tenantId }, { conversationId: conversation._id, content });
      await audit({ req, action: "message.queued", targetType: "conversation", targetId: conversation._id, meta: { messageId: String(message._id), type: message.type, template: content.template?.name }, logger });
      res.status(202).json({ data: serializeMessage(message) });
    }),
  );

  // ---- Pieces and order links in a WhatsApp chat (like Instagram's), every link tracked ---------------
  const storeUrl = String(config.PUBLIC_STORE_URL || "").replace(/\/$/, "");
  const codeList = z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "a style code"));

  /** Links and free-form messages need WhatsApp's 24 hours since her last message. */
  function mustBeOpen(conversation) {
    if (!storeUrl) throw httpError(409, "The website address is not set on the server (PUBLIC_STORE_URL).", "NO_STORE");
    if (!replyWindow(conversation.lastInboundAt).open) {
      const reason = describeMetaError(131047);
      throw httpError(409, `${reason.label}. ${reason.action}`, "WINDOW_CLOSED");
    }
  }

  /** A card for each piece: its photo, name, price and sizes in stock, and a Buy now button (her size picked). */
  router.post(
    "/api/conversations/:id/pieces",
    ...write,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const body = parseBody(z.object({ codes: codeList.min(1).max(5), size: z.string().trim().max(10).default(""), text: z.string().trim().max(600).default("") }), req);
      mustBeOpen(conversation);
      const settings = await getSettings(req.tenantId);
      const codes = [...new Set(body.codes)];
      const pieces = await loadPieces({ tenantId: req.tenantId, settings, codes });
      if (pieces.length !== codes.length) throw httpError(400, `Not live in the shop: ${codes.filter((code) => !pieces.some((piece) => piece.code === code)).join(", ")}`, "NOT_LIVE");
      const sentBy = req.user.name || "staff";
      const at = new Date();
      const ids = await withTransaction(async (session) => {
        const out = [];
        for (const [index, code] of codes.entries()) {
          const piece = pieces.find((entry) => entry.code === code);
          const token = newLinkToken();
          const card = cardFor(piece, { size: body.size, storeUrl, track: { channel: "whatsapp", link: token } });
          const text = [index === 0 ? body.text : "", `*${card.title}*`, card.subtitle].filter(Boolean).join("\n");
          const message = await queueOutbound({ tenantId: req.tenantId, session }, { conversationId: conversation._id, content: { text, link: { url: card.buyUrl, title: "Buy now", image: card.image, footer: String(settings.brandName || "").slice(0, 60) }, sentBy } });
          await recordLink({ tenantId: req.tenantId, token, channel: "whatsapp", kind: "pieces", conversationId: conversation._id, messageId: message._id, codes: [code], sentBy, at, session });
          out.push(String(message._id));
        }
        await Conversation.updateOne({ _id: conversation._id }, { $set: { contextCodes: codes, contextAt: at } }, { session });
        return out;
      });
      await audit({ req, action: "whatsapp.pieces_sent", targetType: "conversation", targetId: conversation._id, meta: { codes }, logger });
      res.status(202).json({ ids });
    }),
  );

  /** Her bag, ready at checkout: one Check out button that opens the website with these pieces and sizes. */
  router.post(
    "/api/conversations/:id/order-link",
    ...write,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const body = parseBody(
        z.object({
          items: z.array(z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/), size: z.string().trim().min(1).max(10), qty: z.number().int().min(1).max(5).default(1) })).min(1).max(8),
          text: z.string().trim().max(600).default(""),
        }),
        req,
      );
      mustBeOpen(conversation);
      const settings = await getSettings(req.tenantId);
      const { pieces, names } = await loadBag({ tenantId: req.tenantId, settings, items: body.items });
      const token = newLinkToken();
      const url = trackLink(`${storeUrl}/c/${token}`, { channel: "whatsapp", link: token });
      const first = pieces.find((piece) => piece.code === body.items[0].code);
      const sentBy = req.user.name || "staff";
      const at = new Date();
      const message = await withTransaction(async (session) => {
        const sent = await queueOutbound({ tenantId: req.tenantId, session }, { conversationId: conversation._id, content: { text: body.text || orderLinkText(names), link: { url, title: "Check out", image: first?.images[0] || "", footer: String(settings.brandName || "").slice(0, 60) }, sentBy } });
        await recordLink({ tenantId: req.tenantId, token, channel: "whatsapp", kind: "order", conversationId: conversation._id, messageId: sent._id, items: body.items, sentBy, at, session });
        await Conversation.updateOne({ _id: conversation._id }, { $set: { contextCodes: [...new Set(body.items.map((item) => item.code))], contextAt: at } }, { session });
        return sent;
      });
      await audit({ req, action: "whatsapp.order_link", targetType: "conversation", targetId: conversation._id, meta: { items: body.items.length }, logger });
      res.status(202).json({ id: String(message._id), url });
    }),
  );

  /** The links sent in this chat: when she opened them, and the order each led to. */
  router.get(
    "/api/conversations/:id/links",
    ...read,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      res.json({ links: await chatLinks({ tenantId: req.tenantId, conversationId: conversation._id }) });
    }),
  );

  // The shop's saved replies (Settings > Chats), for both chat screens.
  router.get(
    "/api/saved-replies",
    ...read,
    route(async (req, res) => {
      const settings = await getSettings(req.tenantId);
      // {link}: the website; {name} is put in by the chat screen (her first name).
      const shopLink = storeUrl ? `${storeUrl}/shop` : "";
      res.json({ replies: (settings.savedReplies || []).map((reply) => ({ title: reply.title, text: String(reply.text || "").replaceAll("{link}", shopLink) })) });
    }),
  );

  router.post(
    "/api/conversations/:id/read",
    ...read,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      await Conversation.updateOne({ _id: conversation._id }, { $set: { unread: 0 } });
      res.json({ ok: true });
    }),
  );

  router.patch(
    "/api/conversations/:id",
    ...write,
    route(async (req, res) => {
      const conversation = await loadConversation(req);
      const body = parseBody(z.object({ status: z.enum(["open", "waiting", "closed"]).optional(), assignedTo: z.string().max(40).optional(), stylist: z.enum(["on", "off"]).optional() }), req);
      if (body.assignedTo) {
        const assignee = mongoose.isValidObjectId(body.assignedTo) && (await User.findOne({ _id: body.assignedTo, tenantId: req.tenantId, status: "active" }));
        if (!assignee) throw httpError(400, "That person is not on the team.", "BAD_ASSIGNEE");
      }
      const { stylist, ...fields } = body;
      // Off: quiet in this chat for 30 days (staff are handling it); on: it may answer again now.
      if (stylist) Object.assign(fields, stylist === "off" ? { stylistOffUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), stylistNote: `turned off by ${req.user.name || "staff"}` } : { stylistOffUntil: null, stylistNote: "" });
      await Conversation.updateOne({ _id: conversation._id }, { $set: fields });
      await audit({ req, action: "conversation.updated", targetType: "conversation", targetId: conversation._id, meta: body, logger });
      const fresh = await Conversation.findById(conversation._id);
      const contact = await Contact.findById(fresh.contactId);
      res.json({ data: serializeConversation(fresh, contact, null, new Date()) });
    }),
  );

  // A customer's photo, document or voice note, streamed from Meta to the signed-in staff member.
  router.get(
    "/api/messages/:id/media",
    ...read,
    route(async (req, res) => {
      const message = await Message.findOne({ _id: idParam(req.params.id), tenantId: req.tenantId });
      if (!message?.media?.id) throw httpError(404, "No file on this message.", "NOT_FOUND");
      const media = await client.downloadMedia(message.media.id);
      await audit({ req, action: "media.viewed", targetType: "message", targetId: message._id, logger });
      res.set({ "Content-Type": media.mimeType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" });
      Readable.fromWeb(media.response.body).pipe(res);
    }),
  );

  router.get(
    "/api/templates",
    requireAuth(),
    requirePermission("templates:read"),
    route(async (req, res) => {
      const templates = await Template.find({ tenantId: req.tenantId, status: mongoose.trusted({ $ne: "DELETED" }) }).sort({ name: 1 });
      res.json({
        data: templates.map((template) => ({
          name: template.name,
          language: template.language,
          category: template.category,
          status: template.status,
          bodyText: template.bodyText,
          paramCount: template.paramCount,
          rejectedReason: template.rejectedReason,
        })),
        canSync: Boolean(config.WHATSAPP_BUSINESS_ACCOUNT_ID),
      });
    }),
  );

  router.post(
    "/api/templates/sync",
    requireAuth(),
    requirePermission("templates:sync"),
    route(async (req, res) => {
      if (!config.WHATSAPP_BUSINESS_ACCOUNT_ID) throw httpError(400, "Add WHATSAPP_BUSINESS_ACCOUNT_ID to the server settings first.", "NOT_CONFIGURED");
      await enqueue("whatsapp.syncTemplates", {});
      await audit({ req, action: "templates.sync_requested", logger });
      res.status(202).json({ ok: true });
    }),
  );

  return router;
}
