import { ChatLink } from "../models/index.js";
import { loadPieces } from "../replies/engine.js";
import { httpError } from "../routes/validate.js";

// The link log (models/ChatLink.js): saved with the message that carries the link, marked opened when
// the website loads with its token, and credited with the order placed from it.

const DAY_MS = 24 * 60 * 60 * 1000;
export const ORDER_LINK_DAYS = 7;

/** Saves one link we sent, with the message that carries it. */
export async function recordLink({ tenantId, token, channel, kind, threadId = null, conversationId = null, messageId = null, codes = [], items = [], mediaId = "", commentId = "", sentBy = "", at = new Date(), session }) {
  const [link] = await ChatLink.create(
    [
      {
        tenantId,
        token,
        channel,
        kind,
        threadId,
        conversationId,
        messageId,
        codes: [...new Set(codes.length ? codes : items.map((item) => item.code))].slice(0, 10),
        items,
        mediaId,
        commentId,
        sentBy,
        sentAt: at,
        expiresAt: kind === "order" ? new Date(at.getTime() + ORDER_LINK_DAYS * DAY_MS) : null,
      },
    ],
    { session },
  );
  return link;
}

/** The website opened with this link's token: count it (the first open is kept). */
export async function markOpened({ tenantId, token, at = new Date() }) {
  if (!/^[\w-]{16}$/.test(String(token || ""))) return false;
  const updated = await ChatLink.updateOne({ tenantId, token }, { $inc: { opens: 1 }, $set: { lastOpenedAt: at } });
  if (updated.matchedCount) await ChatLink.updateOne({ tenantId, token, openedAt: null }, { $set: { openedAt: at } });
  return Boolean(updated.matchedCount);
}

/** An order came from this link: the first order is kept on it. */
export async function creditOrder({ link, order, session }) {
  await ChatLink.updateOne(
    { _id: link._id, orderId: null },
    { $set: { orderId: order._id, orderedAt: order.createdAt || new Date(), orderNumber: order.number, orderTotalPaise: order.totals?.totalPaise || 0 } },
    { session },
  );
  // An order she placed without opening it on this device (a copied link) still counts as opened.
  await ChatLink.updateOne({ _id: link._id, openedAt: null }, { $set: { openedAt: order.createdAt || new Date() } }, { session });
}

/** What staff see under the message that carried a link. */
export function linkView(link, now = new Date()) {
  return {
    id: String(link._id),
    messageId: link.messageId ? String(link.messageId) : "",
    kind: link.kind,
    codes: link.codes || [],
    sentBy: link.sentBy,
    sentAt: link.sentAt,
    expired: Boolean(link.expiresAt && new Date(link.expiresAt) < now && !link.orderId),
    openedAt: link.openedAt,
    lastOpenedAt: link.lastOpenedAt,
    opens: link.opens || 0,
    order: link.orderId ? { id: String(link.orderId), number: link.orderNumber, totalPaise: link.orderTotalPaise, at: link.orderedAt } : null,
  };
}

/** The latest links of one chat (Instagram thread or WhatsApp conversation). */
export async function chatLinks({ tenantId, threadId = null, conversationId = null, limit = 100 }) {
  const filter = { tenantId };
  if (threadId) filter.threadId = threadId;
  else if (conversationId) filter.conversationId = conversationId;
  else return [];
  const rows = await ChatLink.find(filter).sort({ sentAt: -1 }).limit(limit).lean();
  const now = new Date();
  return rows.map((row) => linkView(row, now));
}


/**
 * The pieces of an order link, checked: each live in the shop and in stock online in that size.
 * Returns { pieces, names } (names: "Black Sequin Gown (M), ..." for the message).
 */
export async function loadBag({ tenantId, settings, items }) {
  const pieces = await loadPieces({ tenantId, settings, codes: [...new Set(items.map((item) => item.code))] });
  for (const item of items) {
    const piece = pieces.find((entry) => entry.code === item.code);
    if (!piece) throw httpError(400, `${item.code} is not live in the shop.`, "NOT_LIVE");
    if (!((piece.stock[item.size] || 0) >= item.qty)) throw httpError(409, `${item.code} in ${item.size} is not in stock online${piece.inStock.length ? ` (in stock: ${piece.inStock.join(", ")})` : ""}.`, "NO_STOCK");
  }
  const names = items.map((item) => `${pieces.find((piece) => piece.code === item.code).name} (${item.size}${item.qty > 1 ? ` x${item.qty}` : ""})`).join(", ");
  return { pieces, names };
}

/** The standard message with an order link. */
export const orderLinkText = (names) => `Your bag is ready: ${names}. Tap below to check out: add your address, then pay by UPI or card, or choose cash on delivery.`;
