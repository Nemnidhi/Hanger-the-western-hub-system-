import mongoose from "mongoose";
import { ChatLink, Contact, Conversation, InstagramComment, InstagramMessage, InstagramThread, Message, Order, getSettings } from "../models/index.js";
import { periodOf } from "../commerce/reports.js";
import { ORDER_STEPS } from "../commerce/chat.js";

// Reports > Chats: for Instagram messages, Instagram comments and WhatsApp, in a period: chats that came
// in, who answered (the assistant or staff) and how fast, the links sent and what she did with them, and
// the sales; plus the chats waiting for a reply now. A "turn" is her message(s) until we answer.

const { trusted } = mongoose;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Sales: orders that went ahead (not waiting for payment or confirmation, not cancelled or sent back).
const SALE_STATUSES = ["confirmed", "packed", "shipped", "delivered"];
// WhatsApp messages that answer her (order updates, offers and sign-in codes do not; the ordering
// steps' own replies do, by their sentBy).
const WA_REPLY = ["chat", "assistant", "stylist"];

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Her messages and our answers, in time order per chat: each turn (her first message after our last
 * answer) is answered by the next answer, by the assistant or by staff, or not yet.
 * `rows`: [{ chat, direction, at, auto (answer by the assistant), reply (counts as an answer) }].
 */
export function turnsOf(rows) {
  const byChat = new Map();
  for (const row of rows) {
    if (!byChat.has(row.chat)) byChat.set(row.chat, []);
    byChat.get(row.chat).push(row);
  }
  const turns = [];
  for (const [chat, list] of byChat) {
    list.sort((a, b) => a.at - b.at);
    let open = null;
    for (const row of list) {
      if (row.direction === "in") {
        if (!open) open = { chat, at: row.at, by: "", minutes: null };
      } else if (row.reply && open) {
        Object.assign(open, { by: row.auto ? "assistant" : "staff", minutes: (row.at - open.at) / 60_000 });
        turns.push(open);
        open = null;
      }
    }
    if (open) turns.push(open);
  }
  return turns;
}

function summary(turns, inbound) {
  const answered = turns.filter((turn) => turn.by);
  const minutes = answered.map((turn) => turn.minutes);
  const staffMinutes = answered.filter((turn) => turn.by === "staff").map((turn) => turn.minutes);
  return {
    chatsIn: new Set(inbound.map((row) => row.chat)).size,
    messagesIn: inbound.length,
    turns: turns.length,
    assistant: answered.filter((turn) => turn.by === "assistant").length,
    staff: staffMinutes.length,
    notAnswered: turns.length - answered.length,
    medianMinutes: median(minutes),
    staffMedianMinutes: median(staffMinutes),
    withinHour: answered.length ? answered.filter((turn) => turn.minutes <= 60).length / answered.length : null,
  };
}

export async function chatReport({ tenantId, from, to, now = new Date() }) {
  const period = periodOf({ from, to, now });
  const inPeriod = trusted({ $gte: period.start, $lt: period.end });
  // Answers up to a day after the period still answer her messages in it.
  const withTail = trusted({ $gte: period.start, $lt: new Date(period.end.getTime() + DAY) });
  const settings = await getSettings(tenantId);

  // ---- Instagram messages
  const igRows = (await InstagramMessage.find({ tenantId, at: withTail }, { threadId: 1, direction: 1, kind: 1, sentBy: 1, status: 1, at: 1 }).lean()).map((row) => ({
    chat: String(row.threadId),
    direction: row.direction,
    at: new Date(row.at),
    // A comment's private reply is the comment's answer, not an answer to her messages.
    reply: row.direction === "out" && row.status !== "failed" && row.kind !== "comment_reply",
    auto: row.sentBy === "assistant",
  }));
  const igInbound = igRows.filter((row) => row.direction === "in" && row.at < period.end);
  const igTurns = turnsOf(igRows).filter((turn) => turn.at >= period.start && turn.at < period.end);

  // ---- Instagram comments (top-level ones; the private reply is the answer)
  const comments = await InstagramComment.find({ tenantId, at: inPeriod, parentId: "" }, { at: 1, privateReply: 1, fromId: 1 }).lean();
  const commentTurns = comments.map((comment) => {
    const sent = comment.privateReply?.status === "sent";
    return { chat: String(comment._id), at: new Date(comment.at), by: sent ? "assistant" : "", minutes: sent && comment.privateReply.at ? (new Date(comment.privateReply.at) - new Date(comment.at)) / 60_000 : null };
  });

  // ---- WhatsApp
  const waRows = (await Message.find({ tenantId, at: withTail }, { conversationId: 1, direction: 1, purpose: 1, status: 1, sentBy: 1, at: 1 }).lean()).map((row) => ({
    chat: String(row.conversationId),
    direction: row.direction,
    at: new Date(row.at),
    reply: row.direction === "out" && row.status !== "failed" && (WA_REPLY.includes(row.purpose || "chat") || row.sentBy === ORDER_STEPS),
    auto: row.purpose === "assistant" || row.purpose === "stylist" || row.sentBy === ORDER_STEPS,
  }));
  const waInbound = waRows.filter((row) => row.direction === "in" && row.at < period.end);
  const waTurns = turnsOf(waRows).filter((turn) => turn.at >= period.start && turn.at < period.end);

  // ---- Links and sales
  const links = await ChatLink.find({ tenantId, sentAt: inPeriod }, { channel: 1, commentId: 1, openedAt: 1, orderId: 1, kind: 1, sentBy: 1 }).lean();
  const bucketOf = (link) => (link.channel === "whatsapp" ? "whatsapp" : link.commentId ? "comments" : "instagram");
  const orders = await Order.find(
    { tenantId, createdAt: inPeriod, status: trusted({ $in: SALE_STATUSES }), $or: trusted([{ "attribution.chatLinkId": trusted({ $ne: null }) }, { "attribution.igThreadId": trusted({ $ne: null }) }, { "attribution.waConversationId": trusted({ $ne: null }) }, { channel: "whatsapp" }]) },
    { "attribution.chatLinkId": 1, "attribution.igThreadId": 1, "attribution.waConversationId": 1, channel: 1, totals: 1 },
  ).lean();
  const orderLinks = new Map((await ChatLink.find({ _id: trusted({ $in: orders.map((order) => order.attribution?.chatLinkId).filter(Boolean) }) }, { channel: 1, commentId: 1 }).lean()).map((link) => [String(link._id), link]));
  const sales = { instagram: { orders: 0, salesPaise: 0 }, comments: { orders: 0, salesPaise: 0 }, whatsapp: { orders: 0, salesPaise: 0 } };
  for (const order of orders) {
    const link = order.attribution?.chatLinkId ? orderLinks.get(String(order.attribution.chatLinkId)) : null;
    const bucket = link ? bucketOf(link) : order.attribution?.igThreadId ? "instagram" : "whatsapp";
    sales[bucket].orders += 1;
    sales[bucket].salesPaise += order.totals?.totalPaise || 0;
  }
  const linkStats = (bucket) => {
    const mine = links.filter((link) => bucketOf(link) === bucket);
    return { sent: mine.length, byAssistant: mine.filter((link) => /assistant|comment rule/.test(link.sentBy)).length, opened: mine.filter((link) => link.openedAt).length, ordered: mine.filter((link) => link.orderId).length };
  };

  const channels = [
    { key: "instagram", name: "Instagram messages", automatic: Boolean(settings.replies?.instagram), ...summary(igTurns, igInbound), links: linkStats("instagram"), ...sales.instagram },
    { key: "comments", name: "Instagram comments", automatic: Boolean(settings.instagram?.commentReplies), ...summary(commentTurns, commentTurns), links: linkStats("comments"), ...sales.comments },
    { key: "whatsapp", name: "WhatsApp", automatic: Boolean(settings.replies?.whatsapp), ...summary(waTurns, waInbound), links: linkStats("whatsapp"), ...sales.whatsapp },
  ];
  return { fromDay: period.fromDay, toDay: period.toDay, channels, waiting: await waitingChats({ tenantId, settings, now }) };
}

/** Chats where she wrote last and nobody has answered yet (last 7 days), the longest wait first. */
export async function waitingChats({ tenantId, settings, now = new Date() }) {
  const since = trusted({ $gte: new Date(now.getTime() - 7 * DAY) });
  const out = [];

  const threads = await InstagramThread.find({ tenantId, lastInboundAt: since }, { username: 1, name: 1, lastInboundAt: 1, assistantOffUntil: 1 }).lean();
  for (const thread of threads) {
    const answer = await InstagramMessage.findOne({ threadId: thread._id, direction: "out", status: trusted({ $ne: "failed" }), kind: trusted({ $ne: "comment_reply" }) }, { at: 1 }).sort({ at: -1 }).lean();
    const first = await InstagramMessage.findOne({ threadId: thread._id, direction: "in", ...(answer ? { at: trusted({ $gt: answer.at }) } : {}) }, { at: 1, text: 1, attachments: 1 }).sort({ at: 1 }).lean();
    if (!first) continue;
    const last = await InstagramMessage.findOne({ threadId: thread._id, direction: "in" }, { text: 1, attachments: 1 }).sort({ at: -1 }).lean();
    // Instagram: 24 hours to answer (7 days with Meta's Human Agent tag).
    const closesAt = new Date(new Date(thread.lastInboundAt).getTime() + (settings.instagram?.humanAgent ? 7 * DAY : DAY));
    out.push({ channel: "instagram", id: String(thread._id), who: thread.username ? `@${thread.username}` : thread.name || "Instagram user", text: String(last?.text || (last?.attachments?.[0]?.type ? `[${last.attachments[0].type.replace(/_/g, " ")}]` : "")).slice(0, 140), since: first.at, closesAt, handedOver: Boolean(thread.assistantOffUntil && new Date(thread.assistantOffUntil) > now) });
  }

  const chats = await Conversation.find({ tenantId, lastInboundAt: since, codeOnly: trusted({ $ne: true }) }, { contactId: 1, lastInboundAt: 1, stylistOffUntil: 1 }).lean();
  const contacts = new Map((await Contact.find({ _id: trusted({ $in: chats.map((chat) => chat.contactId) }) }, { profileName: 1, waId: 1 }).lean()).map((contact) => [String(contact._id), contact]));
  for (const chat of chats) {
    const answer = await Message.findOne({ conversationId: chat._id, direction: "out", status: trusted({ $ne: "failed" }), $or: trusted([{ purpose: trusted({ $in: WA_REPLY }) }, { sentBy: ORDER_STEPS }]) }, { at: 1 }).sort({ at: -1 }).lean();
    const first = await Message.findOne({ conversationId: chat._id, direction: "in", ...(answer ? { at: trusted({ $gt: answer.at }) } : {}) }, { at: 1 }).sort({ at: 1 }).lean();
    if (!first) continue;
    const last = await Message.findOne({ conversationId: chat._id, direction: "in" }, { text: 1, type: 1 }).sort({ at: -1 }).lean();
    const contact = contacts.get(String(chat.contactId));
    out.push({ channel: "whatsapp", id: String(chat._id), who: contact?.profileName || (contact?.waId ? `+${contact.waId}` : "WhatsApp customer"), text: String(last?.text || (last?.type ? `[${last.type}]` : "")).slice(0, 140), since: first.at, closesAt: new Date(new Date(chat.lastInboundAt).getTime() + DAY), handedOver: Boolean(chat.stylistOffUntil && new Date(chat.stylistOffUntil) > now) });
  }
  return out.sort((a, b) => new Date(a.since) - new Date(b.since)).slice(0, 60);
}
