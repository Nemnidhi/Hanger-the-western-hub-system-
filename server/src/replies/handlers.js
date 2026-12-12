import mongoose from "mongoose";
import { Contact, Conversation, InstagramMessage, InstagramThread, Message, ReplyLog, getSettings } from "../models/index.js";
import { withTransaction } from "../db.js";
import { enqueue } from "../jobs/queue.js";
import { queuePush } from "../push/push.js";
import { queueOutbound } from "../whatsapp/outbound.js";
import { queueInstagramMessage, scheduleNudge, SURE_MATCH } from "../instagram/instagram.js";
import { igRef, newLinkToken } from "../instagram/links.js";
import { recordLink } from "../chat/links.js";
import { decideReply, introFor, logReply } from "./engine.js";

// The reply engine's jobs: "replies.whatsapp" and "replies.instagram", one per new customer message.
// Each decides with the same engine, then sends in the channel's own form. Safe to run twice: a
// message is answered once (the answer carries replyTo), inside one transaction.

const HOUR_MS = 60 * 60 * 1000;
const LATE_MS = 30 * 60 * 1000;
// How long a photo the AI is still looking at keeps the assistant waiting (then it answers anyway).
const PHOTO_WAIT_MS = 5 * 60 * 1000;
// A photo the AI could not place, this recent: the chat goes to a person, not "send me the reel".
const PHOTO_RECENT_MS = 30 * 60 * 1000;

/** Why the assistant stays quiet for this message ("" = it may answer). Shared by both channels. */
export function quietBecause({ offUntil, messageAt, newer, answered, staffRecent, todayCount, setup, at }) {
  if (offUntil && new Date(offUntil) > at) return "handed over to staff";
  if (at - new Date(messageAt) > LATE_MS) return "the message is more than 30 minutes old";
  if (newer) return "she has written again since";
  if (answered) return "already answered";
  if (staffRecent) return "staff replied recently";
  if (todayCount >= (setup.dailyLimit ?? 20)) return "the daily limit for this chat";
  return "";
}

/** The answer as a WhatsApp message: products from the catalogue, else lines with links; buttons for the menu. */
export function whatsappContent({ decision, text, catalogId, brandName }) {
  const skus = decision.cards.map((card) => card.skuCode).filter(Boolean);
  if (skus.length && catalogId) {
    return { purpose: "assistant", text, products: { header: "For you", footer: String(brandName || "").slice(0, 60), catalogId, sections: [{ title: "In stock", productRetailerIds: skus.slice(0, 30) }] } };
  }
  const lines = decision.cards.map((card) => `• ${card.title}: ${card.subtitle}${card.buyUrl ? `\n  ${card.buyUrl}` : ""}`);
  const body = [text, lines.join("\n")].filter(Boolean).join("\n\n").slice(0, 4000);
  if (decision.buttons.length && !lines.length) return { purpose: "assistant", text: body.slice(0, 1024), buttons: decision.buttons.slice(0, 3) };
  return { purpose: "assistant", text: body };
}

export function createReplyHandlers({ config, now = () => new Date() }) {
  const tenantId = config.TENANT_ID;

  return {
    async "replies.whatsapp"({ messageId }) {
      const message = await Message.findOne({ _id: messageId, tenantId, direction: "in" }).lean();
      if (!message) return;
      const settings = await getSettings(tenantId);
      const setup = settings.replies || {};
      if (!setup.whatsapp) return;
      const at = now();
      const conversation = await Conversation.findOne({ _id: message.conversationId, tenantId }).lean();
      const contact = await Contact.findOne({ _id: message.contactId, tenantId }).lean();
      if (!conversation || !contact) return;
      const base = { tenantId, conversationId: conversation._id };
      const quiet = quietBecause({
        offUntil: conversation.stylistOffUntil,
        messageAt: message.at || message.createdAt,
        newer: await Message.exists({ ...base, direction: "in", at: mongoose.trusted({ $gt: message.at }) }),
        answered: await Message.exists({ tenantId, replyTo: message._id }),
        staffRecent: setup.pauseMinutes ? await Message.exists({ ...base, direction: "out", purpose: "chat", createdAt: mongoose.trusted({ $gte: new Date(at.getTime() - setup.pauseMinutes * 60_000) }) }) : false,
        todayCount: await Message.countDocuments({ ...base, direction: "out", purpose: "assistant", createdAt: mongoose.trusted({ $gte: new Date(at.getTime() - 24 * HOUR_MS) }) }),
        setup,
        at,
      });
      if (quiet) return;

      // Every website link in the answer carries this token, so the chat sees it opened and ordered.
      const token = newLinkToken();
      const decision = await decideReply({
        tenantId,
        config,
        settings,
        channel: "whatsapp",
        track: { channel: "whatsapp", link: token },
        text: message.text,
        payload: message.type === "interactive" ? String(message.data?.id || "") : "",
        // She came from a click-to-WhatsApp ad: the pieces tagged in that ad or post.
        mediaIds: [contact.adReferral?.sourceId].filter(Boolean),
        remembered: conversation.contextCodes,
        rememberedAt: conversation.contextAt,
        customer: { contactId: contact._id },
        now: at,
      });

      // Not understood: the stylist (Claude) may take it when the owner has it on; else staff.
      if (decision.layer === "none") {
        await withTransaction(async (session) => {
          if (decision.intent !== "ack") await logReply({ tenantId, channel: "whatsapp", decision, ref: message._id, at, session });
          if (decision.intent !== "ack" && message.type === "text" && settings.stylist?.enabled) await enqueue("stylist.reply", { messageId: String(message._id) }, { session, dedupeKey: `stylist:${message._id}` });
        });
        return;
      }

      await withTransaction(async (session) => {
        if (await Message.exists({ tenantId, replyTo: message._id }).session(session)) return;
        const fresh = await Conversation.findById(conversation._id).session(session);
        if (fresh.stylistOffUntil && fresh.stylistOffUntil > at) return;
        const intro = introFor({ brand: settings.brandName || "The shop", introAt: fresh.assistantIntroAt, now: at });
        const text = `${decision.text}${decision.handoff ? "" : intro}`.trim();
        if (text || decision.cards.length) {
          const content = whatsappContent({ decision, text: text || "Here you go:", catalogId: config.META_CATALOG_ID, brandName: settings.brandName });
          const sent = await queueOutbound({ tenantId, session }, { conversationId: conversation._id, content: { ...content, replyTo: message._id } });
          if (!content.products && decision.cards.some((card) => card.buyUrl)) {
            await recordLink({ tenantId, token, channel: "whatsapp", kind: "pieces", conversationId: conversation._id, messageId: sent._id, codes: decision.cards.map((card) => card.code), sentBy: "assistant", at, session });
          }
        }
        const set = {};
        if (intro && !decision.handoff) set.assistantIntroAt = at;
        if (decision.codes.length) Object.assign(set, { contextCodes: decision.codes, contextAt: at });
        const update = { $set: set };
        if (decision.handoff) {
          Object.assign(set, { stylistOffUntil: new Date(at.getTime() + (setup.handoffHours ?? 24) * HOUR_MS), stylistNote: `${String(decision.reason).replace(/_/g, " ")}: ${decision.note}`.slice(0, 300), status: "open" });
          update.$inc = { unread: 1 };
        }
        await Conversation.updateOne({ _id: conversation._id }, update, { session });
        if (decision.handoff) await queuePush("handover", conversation._id, { session, key: `${conversation._id}:${set.stylistOffUntil.getTime()}` });
        await logReply({ tenantId, channel: "whatsapp", decision, ref: message._id, at, session });
      });
    },

    async "replies.instagram"({ messageId }) {
      const message = await InstagramMessage.findOne({ _id: messageId, tenantId, direction: "in" }).lean();
      if (!message) return;
      const settings = await getSettings(tenantId);
      const setup = settings.replies || {};
      if (!setup.instagram || !config.INSTAGRAM_ACCOUNT_ID) return;
      const at = now();
      const thread = await InstagramThread.findOne({ _id: message.threadId, tenantId }).lean();
      if (!thread) return;
      const base = { tenantId, threadId: thread._id };
      // Staff: anything sent by a person (the staff app, or the Instagram app itself), not by the assistant or a comment rule.
      const staffFilter = { ...base, direction: "out", sentBy: mongoose.trusted({ $not: /^(assistant|comment rule)/ }) };
      const quiet = quietBecause({
        offUntil: thread.assistantOffUntil,
        messageAt: message.at,
        newer: await InstagramMessage.exists({ ...base, direction: "in", at: mongoose.trusted({ $gt: message.at }) }),
        answered: await InstagramMessage.exists({ tenantId, replyTo: message._id }),
        staffRecent: setup.pauseMinutes ? await InstagramMessage.exists({ ...staffFilter, at: mongoose.trusted({ $gte: new Date(at.getTime() - setup.pauseMinutes * 60_000) }) }) : false,
        todayCount: await InstagramMessage.countDocuments({ ...base, direction: "out", sentBy: "assistant", at: mongoose.trusted({ $gte: new Date(at.getTime() - 24 * HOUR_MS) }) }),
        setup,
        at,
      });
      if (quiet) return;
      // The AI is still looking at a photo she sent: the look-up answers her when it is done.
      const photos = await InstagramMessage.find({ ...base, direction: "in", matchStatus: mongoose.trusted({ $ne: "" }), at: mongoose.trusted({ $gte: new Date(at.getTime() - PHOTO_RECENT_MS) }) }).sort({ at: -1 }).lean();
      if (photos.some((photo) => photo.matchStatus === "pending" && at - new Date(photo.at) < PHOTO_WAIT_MS)) return;
      const ownPhoto = message.matchStatus === "sure" ? message.matches.filter((match) => match.confidence >= SURE_MATCH).map((match) => match.code) : [];
      const photoUnsure = Boolean(photos[0] && photos[0].matchStatus !== "sure" && !(thread.contextAt && new Date(thread.contextAt) > new Date(photos[0].at)));

      const token = newLinkToken();
      const decision = await decideReply({
        tenantId,
        config,
        settings,
        channel: "instagram",
        photoCodes: ownPhoto,
        photoUnsure,
        track: { ref: igRef(config, thread._id), link: token },
        text: message.text || message.attachments.map((attachment) => attachment.title).join(" "),
        payload: message.payload,
        mediaIds: [message.replyToMediaId, ...message.attachments.map((attachment) => attachment.mediaId)].filter(Boolean),
        remembered: thread.contextCodes,
        rememberedAt: thread.contextAt,
        rememberedMediaId: thread.contextMediaId,
        customer: thread.contactId ? { contactId: thread.contactId } : null,
        now: at,
      });

      if (decision.layer === "none") {
        if (decision.intent === "ack") return;
        // Not understood: a person answers, so staff hear about it (with the assistant on, a new message does not buzz).
        await withTransaction(async (session) => {
          await logReply({ tenantId, channel: "instagram", decision, ref: message._id, at, session });
          await queuePush("igstaff", message._id, { session });
        });
        return;
      }

      await withTransaction(async (session) => {
        if (await InstagramMessage.exists({ tenantId, replyTo: message._id }).session(session)) return;
        const fresh = await InstagramThread.findById(thread._id).session(session);
        if (fresh.assistantOffUntil && fresh.assistantOffUntil > at) return;
        const intro = introFor({ brand: settings.brandName || "The shop", introAt: fresh.assistantIntroAt, now: at });
        const text = `${decision.text}${decision.handoff ? "" : intro}`.trim().slice(0, 1000);
        if (text || decision.cards.length) {
          const sent = await queueInstagramMessage({
            tenantId,
            thread: fresh,
            text,
            cards: decision.cards.map(({ code, title, subtitle, image, buyUrl, waUrl, lookUrl }) => ({ code, title, subtitle, image, buyUrl, waUrl, lookUrl })),
            images: decision.images,
            quickReplies: decision.buttons.map((button) => ({ title: button.title, payload: button.id })),
            replyTo: message._id,
            sentBy: "assistant",
            session,
          });
          if (decision.cards.some((card) => card.buyUrl)) {
            await recordLink({ tenantId, token, channel: "instagram", kind: "pieces", threadId: thread._id, messageId: sent._id, codes: decision.cards.map((card) => card.code), mediaId: decision.mediaId || "", sentBy: "assistant", at, session });
          }
        }
        const set = {};
        if (intro && !decision.handoff) set.assistantIntroAt = at;
        if (decision.codes.length) Object.assign(set, { contextCodes: decision.codes, contextAt: at, contextMediaId: decision.mediaId || "" });
        if (decision.link) Object.assign(set, { contactId: decision.link.contactId, phone: decision.link.waId });
        // Pieces went out: staff get a nudge if no order comes before her reply window closes.
        if (decision.cards.length && !decision.handoff) {
          set.cardsSentAt = at;
          await scheduleNudge({ thread: fresh, at, session });
        }
        const update = { $set: set };
        if (decision.handoff) {
          Object.assign(set, { assistantOffUntil: new Date(at.getTime() + (setup.handoffHours ?? 24) * HOUR_MS), assistantNote: `${String(decision.reason).replace(/_/g, " ")}: ${decision.note}`.slice(0, 300), status: "open" });
          update.$inc = { unread: 1 };
        }
        await InstagramThread.updateOne({ _id: thread._id }, update, { session });
        if (decision.handoff) await queuePush("ighandover", thread._id, { session, key: `${thread._id}:${set.assistantOffUntil.getTime()}` });
        await logReply({ tenantId, channel: "instagram", decision, ref: message._id, at, session });
      });
    },
  };
}

/** Counters for Reports: what the automatic replies did over the last `days` days. */
export async function replyStats({ tenantId, days = 7, now = new Date() }) {
  const since = new Date(now.getTime() - days * 24 * HOUR_MS);
  const rows = await ReplyLog.aggregate([
    { $match: { tenantId, at: { $gte: since } } },
    { $group: { _id: { channel: "$channel", layer: "$layer", intent: "$intent" }, count: { $sum: 1 } } },
  ]);
  const byLayer = {};
  const byIntent = {};
  const byChannel = {};
  let total = 0;
  for (const row of rows) {
    total += row.count;
    byLayer[row._id.layer] = (byLayer[row._id.layer] || 0) + row.count;
    byChannel[row._id.channel] = (byChannel[row._id.channel] || 0) + row.count;
    if (row._id.intent) byIntent[row._id.intent] = (byIntent[row._id.intent] || 0) + row.count;
  }
  const automatic = (byLayer.flow || 0) + (byLayer.context || 0) + (byLayer.intent || 0) + (byLayer.ai || 0);
  return { days, total, automatic, handedOver: byLayer.handoff || 0, notUnderstood: byLayer.none || 0, byLayer, byChannel, byIntent };
}
