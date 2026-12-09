import webpush from "web-push";
import mongoose from "mongoose";
import { Contact, Conversation, InstagramComment, InstagramMessage, InstagramThread, Message, Order, PushDevice, User, getSettings, orderLabel } from "../models/index.js";
import { can } from "../auth/permissions.js";
import { enqueue } from "../jobs/queue.js";

// Notifications on staff phones and computers (web push), sent by the worker:
//   chats      a customer wrote on WhatsApp in a chat no assistant is answering
//   handover   the WhatsApp stylist or the automatic replies handed a chat to a person
//   instagram  a new Instagram message (no assistant answering) or comment (no automatic reply)
//   orders     a new online order is confirmed and waiting to be packed
//   cod        a cash-on-delivery order is waiting for staff to confirm it
// Each goes to the active staff whose role may open it and who have that kind switched on, except in
// their quiet hours. A chat assigned to someone goes to that person only. Nothing is sent when the
// server has no push keys.

export const PUSH_KINDS = ["chats", "handover", "instagram", "orders", "cod"];

// The permission each kind needs, so a packer is never told about chats.
export const KIND_PERMISSION = { chats: "inbox:read", handover: "inbox:read", instagram: "inbox:read", orders: "orders:read", cod: "orders:write" };

// The job's own kinds, and the person's setting each one follows.
const JOB_KINDS = { chat: "chats", handover: "handover", ighandover: "handover", instagram: "instagram", igstaff: "instagram", ignudge: "instagram", comment: "instagram", order: "orders", cod: "cod" };

// Older than this when the worker gets to it (a backlog after downtime): not worth a buzz any more.
const STALE_MS = 2 * 60 * 60 * 1000;

// The push services browsers use. An endpoint is an address a browser gave us; the server only ever
// posts to these (Chrome/Edge on Android and computers, Firefox, Edge's own, Safari on iPhone and Mac).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function pushEndpointAllowed(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

/** Queues a notification in the caller's transaction; `key` makes each one happen once. */
export function queuePush(kind, ref, { session, key = ref } = {}) {
  return enqueue("push.send", { kind, ref: String(ref) }, { session, dedupeKey: `push:${kind}:${key}` });
}

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Inside this person's quiet hours (India time)? "22:00" to "09:00" runs over midnight. */
export function isQuiet(notify, at = new Date()) {
  const from = notify?.quietFrom;
  const to = notify?.quietTo;
  if (!from || !to || from === to) return false;
  const ist = new Date(at.getTime() + 330 * 60 * 1000);
  const now = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const start = minutes(from);
  const end = minutes(to);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Who gets a notification of this kind: active, allowed to open it, switched on, not in quiet hours. */
export async function recipients({ tenantId, kind, assignedTo = "", at = new Date() }) {
  const users = await User.find({ tenantId, status: "active" }).lean();
  const allowed = users.filter((user) => can(user.role, KIND_PERMISSION[kind]));
  const assignee = assignedTo ? allowed.find((user) => String(user._id) === assignedTo) : null;
  const pool = assignee ? [assignee] : allowed;
  return pool.filter((user) => (user.notify?.[kind] ?? true) && !isQuiet(user.notify, at));
}

const rupees = (paise) => `Rs ${((paise || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const clip = (text, max = 140) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const CHANNEL_WORDS = { whatsapp: "WhatsApp", website: "Website", phone: "Phone", marketplace: "Marketplace", store: "Store" };

function messageWords(message) {
  const text = String(message.text || message.media?.caption || "").trim();
  if (text) return clip(text);
  const kind = String(message.type || message.kind || "");
  if (kind === "image") return "Sent a photo";
  if (kind === "video") return "Sent a video";
  if (kind === "audio") return "Sent a voice note";
  if (kind === "document") return "Sent a file";
  if (kind === "location") return "Sent a location";
  if (kind === "story_reply") return "Replied to your story";
  if (kind === "story_mention") return "Mentioned you in a story";
  if (message.attachments?.length) return "Sent a post or reel";
  return "Sent a message";
}

async function contactName(contactId) {
  const contact = contactId ? await Contact.findById(contactId).lean() : null;
  return contact?.name || contact?.profileName || (contact?.waId ? `+${contact.waId}` : "A customer");
}

/** What to say for one queued notification, and to whom; null when nothing should be sent. */
export async function compose({ tenantId, kind, ref, at = new Date() }) {
  if (!mongoose.isValidObjectId(ref)) return null;
  const fresh = (when) => when && at.getTime() - new Date(when).getTime() < STALE_MS;

  if (kind === "chat") {
    const message = await Message.findOne({ _id: ref, tenantId, direction: "in" }).lean();
    if (!message || !fresh(message.createdAt)) return null;
    // Button taps belong to the ordering and menu steps, which answer them.
    if (["interactive", "button"].includes(message.type)) return null;
    const conversation = await Conversation.findOne({ _id: message.conversationId, tenantId }).lean();
    if (!conversation) return null;
    const settings = await getSettings(tenantId);
    const assistantOn = Boolean(settings.stylist?.enabled || settings.replies?.whatsapp);
    const handedOver = conversation.stylistOffUntil && new Date(conversation.stylistOffUntil) > at;
    if (assistantOn && !handedOver) return null;
    return {
      kind: "chats",
      assignedTo: conversation.assignedTo || "",
      title: await contactName(conversation.contactId),
      body: messageWords(message),
      url: `/#inbox/${conversation._id}`,
      tag: `chat-${conversation._id}`,
      ttl: 6 * 60 * 60,
    };
  }

  if (kind === "handover") {
    const conversation = await Conversation.findOne({ _id: ref, tenantId }).lean();
    if (!conversation || !(conversation.stylistOffUntil && new Date(conversation.stylistOffUntil) > at)) return null;
    const note = String(conversation.stylistNote || "").trim();
    return {
      kind: "handover",
      assignedTo: conversation.assignedTo || "",
      title: `${await contactName(conversation.contactId)} needs a person`,
      body: note ? clip(note.charAt(0).toUpperCase() + note.slice(1)) : "The assistant handed this chat over.",
      url: `/#inbox/${conversation._id}`,
      tag: `chat-${conversation._id}`,
      ttl: 12 * 60 * 60,
    };
  }

  if (kind === "ighandover") {
    const thread = await InstagramThread.findOne({ _id: ref, tenantId }).lean();
    if (!thread || !(thread.assistantOffUntil && new Date(thread.assistantOffUntil) > at)) return null;
    const note = String(thread.assistantNote || "").trim();
    return {
      kind: "handover",
      title: `${thread.name || (thread.username ? `@${thread.username}` : "Someone")} needs a person · Instagram`,
      body: note ? clip(note.charAt(0).toUpperCase() + note.slice(1)) : "The assistant handed this chat over.",
      url: `/#instagram/${thread._id}`,
      tag: `ig-${thread._id}`,
      ttl: 12 * 60 * 60,
    };
  }

  // "igstaff": the assistant is on but could not answer this message, so a person should.
  if (kind === "instagram" || kind === "igstaff") {
    const message = await InstagramMessage.findOne({ _id: ref, tenantId, direction: "in" }).lean();
    if (!message || !fresh(message.createdAt)) return null;
    const thread = await InstagramThread.findOne({ _id: message.threadId, tenantId }).lean();
    if (!thread) return null;
    const settings = await getSettings(tenantId);
    const handedOver = thread.assistantOffUntil && new Date(thread.assistantOffUntil) > at;
    if (kind === "instagram" && settings.replies?.instagram && !handedOver) return null;
    return {
      kind: "instagram",
      title: `${thread.name || (thread.username ? `@${thread.username}` : "Someone")} · Instagram`,
      body: messageWords(message),
      url: `/#instagram/${thread._id}`,
      tag: `ig-${thread._id}`,
      ttl: 6 * 60 * 60,
    };
  }

  // Pieces were sent in this chat, no order came, and the reply window closes soon.
  if (kind === "ignudge") {
    const thread = await InstagramThread.findOne({ _id: ref, tenantId }).lean();
    if (!thread?.lastInboundAt || !thread.cardsSentAt || (thread.orderedAt && thread.orderedAt >= thread.cardsSentAt)) return null;
    const left = new Date(thread.lastInboundAt).getTime() + 24 * 60 * 60 * 1000 - at.getTime();
    if (left <= 0) return null;
    const hours = Math.floor(left / 3_600_000);
    const minutes = Math.round((left % 3_600_000) / 60_000);
    const pieces = (thread.contextCodes || []).slice(0, 3).join(", ");
    return {
      kind: "instagram",
      title: `${thread.name || (thread.username ? `@${thread.username}` : "Someone")}: no order yet · Instagram`,
      body: `${pieces ? `Sent ${pieces}. ` : ""}Replies close in ${hours ? `${hours} h ` : ""}${minutes} min: a quick follow-up, or send her an order link.`,
      url: `/#instagram/${thread._id}`,
      tag: `ig-${thread._id}`,
      ttl: Math.max(60, Math.floor(left / 1000)),
    };
  }

  if (kind === "comment") {
    const comment = await InstagramComment.findOne({ _id: ref, tenantId }).lean();
    if (!comment || !fresh(comment.createdAt) || comment.keyword) return null;
    return {
      kind: "instagram",
      title: `${comment.username ? `@${comment.username}` : "Someone"} commented`,
      body: clip(String(comment.text || "").trim() || "A new comment"),
      url: "/#instagram",
      tag: `igc-${comment._id}`,
      ttl: 12 * 60 * 60,
    };
  }

  if (kind === "order" || kind === "cod") {
    const order = await Order.findOne({ _id: ref, tenantId }).lean();
    if (!order || order.channel === "store") return null;
    if (kind === "order" && order.status !== "confirmed") return null;
    if (kind === "cod" && order.status !== "awaiting_confirmation") return null;
    const settings = await getSettings(tenantId);
    const label = orderLabel(order, settings.orderPrefix);
    const pieces = (order.lines || []).reduce((total, line) => total + (line.qty || 1), 0);
    const who = order.customer?.name || order.shipTo?.name || "";
    const paid = order.payment?.method === "prepaid" ? "paid online" : "cash on delivery";
    return kind === "order"
      ? {
          kind: "orders",
          title: `New order ${label} · ${rupees(order.totals?.totalPaise)}`,
          body: `${CHANNEL_WORDS[order.channel] || "Online"} · ${paid} · ${pieces} piece${pieces === 1 ? "" : "s"}${who ? ` · ${who}` : ""}. Ready to pack.`,
          url: `/#orders/${order._id}`,
          tag: `order-${order._id}`,
          ttl: 24 * 60 * 60,
        }
      : {
          kind: "cod",
          title: `COD to confirm: ${label} · ${rupees(order.totals?.totalPaise)}`,
          body: `${who || "A customer"} chose cash on delivery. Call or message before it is packed.`,
          url: `/#orders/${order._id}`,
          tag: `order-${order._id}`,
          ttl: 24 * 60 * 60,
        };
  }
  return null;
}

/** The sender's keys, or null when the server has none (push is off). */
export function vapidFrom(config) {
  if (!config.WEB_PUSH_PUBLIC_KEY || !config.WEB_PUSH_PRIVATE_KEY) return null;
  const store = config.PUBLIC_STORE_URL && config.PUBLIC_STORE_URL.startsWith("https://") ? config.PUBLIC_STORE_URL : "";
  return { subject: config.WEB_PUSH_SUBJECT || store || "mailto:staff@hanger.invalid", publicKey: config.WEB_PUSH_PUBLIC_KEY, privateKey: config.WEB_PUSH_PRIVATE_KEY };
}

/**
 * Sends one notification to these people's devices. A device the push service no longer knows
 * (404/410) is deleted; other failures are reported but do not stop the rest.
 */
export async function deliver({ tenantId, userIds, note, vapid, send, at = new Date(), logger }) {
  if (!userIds.length) return { sent: 0, failed: 0, removed: 0 };
  const devices = await PushDevice.find({ tenantId, userId: mongoose.trusted({ $in: userIds }) }).lean();
  const payload = JSON.stringify({ title: note.title, body: note.body, url: note.url, tag: note.tag, kind: note.kind });
  const results = await Promise.allSettled(
    devices.map((device) => send({ endpoint: device.endpoint, keys: device.keys }, payload, { vapidDetails: vapid, TTL: note.ttl || 3600, urgency: "high", timeout: 10_000 })),
  );
  let sent = 0;
  let failed = 0;
  let removed = 0;
  for (const [index, result] of results.entries()) {
    const device = devices[index];
    if (result.status === "fulfilled") {
      sent += 1;
      await PushDevice.updateOne({ _id: device._id }, { $set: { lastSentAt: at } });
    } else if ([404, 410].includes(result.reason?.statusCode)) {
      removed += 1;
      await PushDevice.deleteOne({ _id: device._id });
    } else {
      failed += 1;
      logger?.warn({ status: result.reason?.statusCode, err: { message: String(result.reason?.message || result.reason).slice(0, 200) } }, "a notification could not be sent");
    }
  }
  return { sent, failed, removed };
}

export const sendWebPush = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options);

/** The worker's job: work out the notification, then send it. Run twice, it is skipped by its key. */
export function createPushHandlers({ config, now = () => new Date(), send = sendWebPush, logger }) {
  const tenantId = config.TENANT_ID;
  const vapid = vapidFrom(config);
  async function run(kind, ref) {
    if (!vapid || !JOB_KINDS[kind]) return;
    const at = now();
    const note = await compose({ tenantId, kind, ref, at });
    if (!note) return;
    const users = await recipients({ tenantId, kind: note.kind, assignedTo: note.assignedTo, at });
    await deliver({ tenantId, userIds: users.map((user) => user._id), note, vapid, send, at, logger });
  }
  return {
    "push.send": ({ kind, ref }) => run(kind, ref),
    // Queued with every new WhatsApp message, in the same transaction (see whatsapp/handlers.js).
    "push.chat": ({ messageId }) => run("chat", messageId),
  };
}
