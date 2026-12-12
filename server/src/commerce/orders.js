import mongoose from "mongoose";
import { Contact, Conversation, Location, Order, OPEN_STATUSES, Sku, Style, getSettings, nextNumber } from "../models/index.js";
import { enqueue } from "../jobs/queue.js";
import { queuePush } from "../push/push.js";
import { queueOutbound } from "../whatsapp/outbound.js";
import { rateForPiece } from "./gst.js";
import { findPincode, stateForAddress } from "./pincode.js";
import { codBand, codRiskScore } from "./codRisk.js";
import { commitStock, holdStock, releaseStock, restock } from "./stock.js";
import { issueInvoice } from "./invoices.js";
import * as say from "./messages.js";
import { applyDiscount, contactForPhone, earnPoints, quoteDiscount, redeemPoints } from "./loyalty.js";
import { memberPrices } from "./buying.js";

// The life of an order. Every function runs inside the caller's transaction (`session`), so the
// order, its stock, its invoice, its customer message and its follow-up jobs change together or not at all.

const DAY_MS = 24 * 60 * 60 * 1000;
export const httpError = (status, message, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const who = (by) => (typeof by === "string" ? by : by?.name || by?.email || "staff");

export function historyEntry(by, event, note = "", at = new Date()) {
  return { at, by: who(by), event, note };
}

/** Sends an order message to the customer: free text inside the 24-hour window, else the template. */
export async function tellCustomer({ tenantId, order, content, settings, session, now = new Date() }) {
  if (!order.conversationId) return null;
  const conversation = await Conversation.findById(order.conversationId).session(session);
  const tags = { purpose: "order", orderId: order._id };
  if (conversation?.lastInboundAt && now - conversation.lastInboundAt < DAY_MS) {
    return queueOutbound({ tenantId, session }, { conversationId: order.conversationId, content: { ...content, ...tags } });
  }
  const template = settings.templates?.orderUpdate;
  if (template?.name) {
    const contact = await Contact.findById(order.contactId).session(session);
    const params = [(contact?.name || contact?.profileName || "there").split(" ")[0], `${settings.orderPrefix}-${order.number}`, say.statusWords(order)];
    return queueOutbound(
      { tenantId, session },
      { conversationId: order.conversationId, content: { template: { name: template.name, language: template.language || "en", components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] }, ...tags } },
    );
  }
  order.history.push(historyEntry("system", "message_not_sent", "More than 24 hours since the customer's last message and no order-update template is set."));
  return null;
}

/**
 * Prices a cart from our own catalogue: [{ skuCode, qty }] -> order lines. Online, only live styles
 * sell; at the counter a draft sells too (the piece is in her hands before it is photographed).
 */
export async function priceLines({ tenantId, items, settings, session, statuses = ["live"] }) {
  const wanted = new Map();
  for (const item of items) {
    const code = String(item.skuCode || "").toUpperCase();
    const qty = Number(item.qty);
    if (!code || !Number.isInteger(qty) || qty < 1) throw httpError(400, "Each item needs a size code and a quantity", "BAD_ITEM");
    wanted.set(code, (wanted.get(code) || 0) + qty);
  }
  if (!wanted.size) throw httpError(400, "The cart is empty", "EMPTY_CART");
  const skus = await Sku.find({ tenantId, code: mongoose.trusted({ $in: [...wanted.keys()] }) }).session(session);
  const styles = await Style.find({ _id: mongoose.trusted({ $in: skus.map((sku) => sku.styleId) }) }).session(session);
  const styleById = new Map(styles.map((style) => [String(style._id), style]));
  const unknown = [...wanted.keys()].filter((code) => {
    const sku = skus.find((row) => row.code === code);
    return !sku || !statuses.includes(styleById.get(String(sku.styleId))?.status);
  });
  if (unknown.length) throw httpError(404, `Not in the current collection: ${unknown.join(", ")}`, "UNKNOWN_ITEMS", { unknown });
  return [...wanted.entries()].map(([code, qty]) => {
    const sku = skus.find((row) => row.code === code);
    const style = styleById.get(String(sku.styleId));
    if (qty > 20) throw httpError(400, `At most 20 pieces of ${code} in one order`, "TOO_MANY");
    return {
      skuId: sku._id,
      skuCode: sku.code,
      styleCode: style.code,
      name: style.name,
      size: sku.size,
      qty,
      unitPaise: sku.pricePaise,
      gstRate: rateForPiece(sku.pricePaise, settings.gstSlabs),
      hsn: style.hsn || settings.defaultHsn,
    };
  });
}

const totalsOf = (lines) => {
  const itemsPaise = lines.reduce((total, line) => total + line.unitPaise * line.qty, 0);
  return { itemsPaise, deliveryPaise: 0, codFeePaise: 0, totalPaise: itemsPaise };
};

/**
 * What an online order adds to its pieces (Settings > Payments and delivery): the delivery charge, unless
 * the pieces come to the free-delivery value, and the cash on delivery charge when paying on delivery.
 */
export function chargesFor(itemsPaise, settings, method = "") {
  const delivery = settings.delivery || {};
  const free = !delivery.chargePaise || (delivery.freeAbovePaise > 0 && itemsPaise >= delivery.freeAbovePaise);
  const deliveryPaise = free ? 0 : delivery.chargePaise;
  const codFeePaise = method === "cod" ? settings.cod?.feePaise || 0 : 0;
  return { deliveryPaise, codFeePaise };
}

/** An online order's totals for the way it pays: the pieces, delivery and any COD charge. */
export function setTotals(order, settings, method = order.payment?.method || "") {
  const itemsPaise = order.lines.reduce((total, line) => total + line.unitPaise * line.qty, 0);
  const { deliveryPaise, codFeePaise } = chargesFor(itemsPaise, settings, method);
  order.totals = { itemsPaise, deliveryPaise, codFeePaise, totalPaise: itemsPaise + deliveryPaise + codFeePaise };
  return order.totals;
}

/** A payment link asks for the whole order, or for a COD order only its COD charge. */
export const linkAmount = (order) => (order.payment?.method === "cod" ? order.totals.codFeePaise || 0 : order.totals.totalPaise);
/** What the customer pays the courier: a COD order's total, less the COD charge paid when ordering. */
export const dueOnDelivery = (order) => (order.payment?.method === "cod" && order.payment?.status !== "paid" ? order.totals.totalPaise - (order.cod?.feePaidAt ? order.totals.codFeePaise || 0 : 0) : 0);

/** The refund for a paid prepaid order: all of it when the shop is at fault, else less the gateway's charge. */
export function refundFor(paidPaise, settings, { shopFault = false } = {}) {
  const feePaise = shopFault ? 0 : Math.round((paidPaise * (settings.refunds?.feePct || 0)) / 100);
  return { amountPaise: paidPaise - feePaise, feePaise };
}

// Waiting for the delivery address (WhatsApp): at least 30 minutes, however short the payment window is.
const ADDRESS_HOLD_MINUTES = 30;

export async function onlineLocation({ tenantId, settings, session }) {
  const location = settings.onlineLocationCode
    ? await Location.findOne({ tenantId, code: settings.onlineLocationCode, active: true }).session(session)
    : await Location.findOne({ tenantId, active: true }).sort({ createdAt: 1 }).session(session);
  if (!location) throw httpError(409, "No location is set up to ship online orders (Settings > online location).", "NO_ONLINE_LOCATION");
  return location;
}

export async function scheduleExpiry(order, session) {
  await enqueue("order.holdExpiry", { orderId: String(order._id), holdUntil: order.holdUntil.toISOString() }, { session, runAt: order.holdUntil });
}

/** A cart from WhatsApp (or the website): prices it, holds the stock, and asks for the address. */
export async function placeOnlineOrder({ tenantId, channel, contact, conversationId, items, session, now = new Date() }) {
  const settings = await getSettings(tenantId, session);
  const location = await onlineLocation({ tenantId, settings, session });
  const lines = await priceLines({ tenantId, items, settings, session });
  await holdStock({ tenantId, locationId: location._id, lines, session });
  const order = new Order({
    tenantId,
    number: await nextNumber(`order:${tenantId}`, session),
    channel,
    contactId: contact?._id || null,
    conversationId: conversationId || null,
    customer: { name: contact?.name || contact?.profileName || "", phone: contact?.waId || "" },
    locationId: location._id,
    lines,
    totals: totalsOf(lines),
    // She tapped a Click-to-WhatsApp ad in the last 7 days: the sale is that ad's.
    attribution: adAttribution(contact, now),
    status: "draft",
    chatStep: "awaiting_address",
    stockState: "held",
    holdUntil: new Date(now.getTime() + Math.max(ADDRESS_HOLD_MINUTES, settings.paymentHoldMinutes) * 60_000),
    history: [historyEntry("customer", "placed", `${lines.reduce((total, line) => total + line.qty, 0)} piece(s) via ${channel}`, now)],
  });
  setTotals(order, settings, "");
  await scheduleExpiry(order, session);
  const saved = contact?.lastAddress?.address ? contact.lastAddress : null;
  await tellCustomer({ tenantId, order, content: saved ? say.askSavedAddress(order, settings.orderPrefix, saved) : say.askAddress(order, settings.orderPrefix), settings, session, now });
  await order.save({ session });
  return order;
}

function adAttribution(contact, now) {
  const referral = contact?.adReferral;
  if (!referral?.at || now - new Date(referral.at) > 7 * 24 * 60 * 60 * 1000 || !(referral.sourceId || referral.ctwaClid)) return undefined;
  return { source: "meta", medium: "whatsapp ad", campaign: referral.headline || "", adId: referral.sourceType === "ad" || !referral.sourceType ? referral.sourceId : "", ctwaClid: referral.ctwaClid, landedAt: referral.at };
}

/** Records the delivery address (typed in chat or the saved one) and asks how to pay. */
export async function setAddress({ tenantId, order, address, name = "", razorpayReady, session, now = new Date() }) {
  const settings = await getSettings(tenantId, session);
  const pincode = findPincode(address);
  if (!pincode) throw httpError(400, "The address needs a 6-digit pincode", "NO_PINCODE");
  const state = stateForAddress({ pincode, text: address });
  // "Asha Jain, Flat 12, ..." - a first part of only letters (1-4 words) is the name for delivery.
  const parts = String(address).trim().split(/\s*,\s*/);
  if (parts.length > 2 && /^[A-Za-z][A-Za-z.' ]{1,40}$/.test(parts[0]) && parts[0].split(/\s+/).length <= 4) {
    name = parts.shift();
    address = parts.join(", ");
  }
  order.shipTo = { name: String(name || order.customer.name || "").slice(0, 80), address: String(address).trim().slice(0, 400), pincode, stateCode: state.stateCode, state: state.state, stateSure: state.sure };
  if (order.contactId) await Contact.updateOne({ _id: order.contactId }, { $set: { lastAddress: { name: order.shipTo.name, address: order.shipTo.address, pincode } } }, { session });
  order.chatStep = "awaiting_payment_choice";
  order.history.push(historyEntry("customer", "address", `${pincode}${state.state ? `, ${state.state}` : ""}`, now));
  const options = paymentOptions(order, settings, razorpayReady);
  await tellCustomer({ tenantId, order, content: options.codAllowed || options.prepaidAllowed ? say.askPayment(order, { ...options, codFeePaise: settings.cod?.feePaise || 0 }) : say.noPaymentOption(), settings, session, now });
  await order.save({ session });
  return order;
}

export function paymentOptions(order, settings, razorpayReady) {
  const piecesPaise = order.totals.itemsPaise ?? order.totals.totalPaise;
  const codAllowed = settings.cod.enabled && (!settings.cod.maxOrderPaise || piecesPaise <= settings.cod.maxOrderPaise);
  return { codAllowed, prepaidAllowed: Boolean(razorpayReady) };
}

/** The COD risk score from the customer's and the pincode's own record. */
export async function scoreCod({ tenantId, order, session, now = new Date() }) {
  const count = (filter) => Order.countDocuments({ tenantId, ...filter }).session(session);
  const deliveredStates = mongoose.trusted({ $in: ["delivered", "returned"] });
  // One after another: operations inside one transaction must not run in parallel.
  const delivered = order.contactId ? await count({ contactId: order.contactId, "payment.method": "cod", status: deliveredStates }) : 0;
  const refused = order.contactId ? await count({ contactId: order.contactId, "payment.method": "cod", status: "rto" }) : 0;
  const pinDelivered = await count({ "shipTo.pincode": order.shipTo.pincode, status: deliveredStates });
  const pinRto = await count({ "shipTo.pincode": order.shipTo.pincode, status: "rto" });
  return codRiskScore({
    history: { delivered, refused },
    pincode: { delivered: pinDelivered, rto: pinRto },
    order: { valuePaise: order.totals.totalPaise, pieces: order.lines.reduce((total, line) => total + line.qty, 0), address: order.shipTo.address, at: now },
  });
}

/** The customer chose how to pay. Prepaid: a payment link. COD: scored, then shipped, confirmed first, or prepaid only. */
export async function choosePayment({ tenantId, order, method, razorpayReady, by = "customer", session, now = new Date() }) {
  if (!OPEN_STATUSES.includes(order.status) || order.stockState !== "held") throw httpError(409, "This order can no longer change its payment.", "NOT_OPEN");
  if (!order.shipTo?.pincode) throw httpError(409, "The delivery address is needed first.", "NO_ADDRESS");
  const settings = await getSettings(tenantId, session);
  const options = paymentOptions(order, settings, razorpayReady);

  if (method === "prepaid") {
    if (!options.prepaidAllowed) throw httpError(409, "Online payment is not set up.", "NO_PAYMENTS");
    // (from cash on delivery: its charge comes off, and a link made for the charge is no longer used)
    if (order.payment.linkId && order.payment.method === "cod") await enqueue("payment.cancelLink", { linkId: order.payment.linkId }, { session });
    order.payment.method = "prepaid";
    order.payment.status = "pending";
    order.payment.linkId = "";
    order.payment.url = "";
    setTotals(order, settings, "prepaid");
    order.status = "awaiting_payment";
    order.chatStep = "";
    order.holdUntil = new Date(now.getTime() + settings.paymentHoldMinutes * 60_000);
    order.history.push(historyEntry(by, "payment_chosen", "prepaid", now));
    await scheduleExpiry(order, session);
    await enqueue("payment.createLink", { orderId: String(order._id) }, { session, dedupeKey: `paylink:${order._id}` });
    await order.save({ session });
    return order;
  }

  if (method !== "cod") throw httpError(400, "Payment must be prepaid or cod", "BAD_METHOD");
  if (!options.codAllowed) throw httpError(409, "Cash on delivery is not available for this order.", "NO_COD");
  const { score, reasons } = await scoreCod({ tenantId, order, session, now });
  const band = codBand(score, settings.cod);
  order.payment.method = "cod";
  order.cod = { score, band, reasons, confirmedAt: null, feePaidAt: null };
  setTotals(order, settings, "cod");
  order.history.push(historyEntry(by, "payment_chosen", `cash on delivery, risk ${score} (${band}): ${reasons.join("; ")}`, now));

  // A COD charge: paid online now (a payment link), which confirms the order; the rest on delivery.
  if (band !== "high" && order.totals.codFeePaise > 0) {
    if (!options.prepaidAllowed) throw httpError(409, "The cash on delivery charge is paid online, and online payment is not set up.", "NO_PAYMENTS");
    return askCodFee({ order, settings, session, now });
  }
  if (band === "low") return confirmOrder({ tenantId, order, by: "system", session, now });

  order.status = "awaiting_confirmation";
  order.chatStep = "awaiting_cod_confirm";
  order.holdUntil = new Date(now.getTime() + settings.cod.confirmHours * 3600_000);
  await scheduleExpiry(order, session);
  await queuePush("cod", order._id, { session });
  const content = band === "high" ? say.codPrepayOnly(order, settings.orderPrefix) : say.codConfirm(order, settings.orderPrefix);
  if (!options.prepaidAllowed) content.buttons = content.buttons.filter((button) => button.id !== "pay_prepaid");
  await tellCustomer({ tenantId, order, content, settings, session, now });
  await order.save({ session });
  return order;
}

/** The COD charge's payment link: the order waits for it like a prepaid one (the payment window). */
export async function askCodFee({ order, settings, session, now = new Date() }) {
  order.status = "awaiting_payment";
  order.chatStep = "";
  order.payment.status = "none";
  order.holdUntil = new Date(now.getTime() + settings.paymentHoldMinutes * 60_000);
  await scheduleExpiry(order, session);
  await enqueue("payment.createLink", { orderId: String(order._id) }, { session, dedupeKey: `paylink:${order._id}:cod:${now.getTime()}` });
  await order.save({ session });
  return order;
}

/** The order is final: stock leaves the shelf, the GST invoice is written, the customer is told. */
export async function confirmOrder({ tenantId, order, by, session, now = new Date() }) {
  if (!OPEN_STATUSES.includes(order.status) || order.stockState !== "held") throw httpError(409, "Only an open order can be confirmed.", "NOT_OPEN");
  if (!order.shipTo?.pincode && order.channel !== "store") throw httpError(409, "The delivery address is needed first.", "NO_ADDRESS");
  if (order.payment.method === "prepaid" && order.payment.status !== "paid") throw httpError(409, "This order is waiting for its payment.", "NOT_PAID");
  if (order.payment.method === "cod" && order.cod.band === "high" && who(by) === "customer") throw httpError(409, "This order needs online payment.", "PREPAY_ONLY");
  // The COD charge is paid online first; staff can still confirm by hand (e.g. it was paid by UPI).
  if (order.payment.method === "cod" && order.totals.codFeePaise > 0 && !order.cod?.feePaidAt && who(by) === "customer") throw httpError(409, "Please pay the cash on delivery charge first: the link is on this chat.", "COD_FEE_DUE");
  const settings = await getSettings(tenantId, session);
  await commitStock({ tenantId, locationId: order.locationId, lines: order.lines, orderId: order._id, by: who(by), session, at: now });
  order.stockState = "committed";
  order.status = "confirmed";
  order.chatStep = "";
  order.holdUntil = null;
  order.confirmedAt = now;
  if (order.payment.method === "cod") order.cod.confirmedAt = now;
  order.history.push(historyEntry(by, "confirmed", "", now));
  try {
    const invoice = await issueInvoice({ tenantId, order, settings, session, at: now });
    order.invoiceId = invoice._id;
  } catch (error) {
    if (error.code !== "STATE_UNSURE") throw error;
    order.history.push(historyEntry("system", "invoice_waiting", error.message, now));
  }
  await tellCustomer({ tenantId, order, content: say.confirmed(order, settings.orderPrefix), settings, session, now });
  await order.save({ session });
  // The sale to Meta's Conversions API (nothing happens there unless a pixel is set on the server).
  await enqueue("meta.purchase", { orderId: String(order._id) }, { session, dedupeKey: `capi:${order._id}`, runAt: new Date(now.getTime() + 60_000) });
  // And a website sale to Google Analytics (nothing until GA4 is set up: Settings > Website and the server's secret).
  if (order.channel === "website") await enqueue("ga4.purchase", { orderId: String(order._id) }, { session, dedupeKey: `ga4:${order._id}`, runAt: new Date(now.getTime() + 60_000) });
  // A new online order to pack, on staff phones.
  if (order.channel !== "store") await queuePush("order", order._id, { session });
  return order;
}

/** Staff fix the delivery state when the pincode was ambiguous; the invoice follows. */
export async function setDeliveryState({ tenantId, order, stateCode, state, by, session, now = new Date() }) {
  order.shipTo.stateCode = stateCode;
  order.shipTo.state = state;
  order.shipTo.stateSure = true;
  order.history.push(historyEntry(by, "state_set", state, now));
  if (order.stockState === "committed" && !order.invoiceId) {
    const settings = await getSettings(tenantId, session);
    order.invoiceId = (await issueInvoice({ tenantId, order, settings, session, at: now }))._id;
  }
  await order.save({ session });
  return order;
}

/** A payment arrived for an order waiting for it. A repeat (or a late one) changes nothing. */
export async function paymentReceived({ tenantId, order, by = "razorpay", session, now = new Date() }) {
  if (order.payment.status === "paid") return order;
  // A COD order's charge: paid online, so the order is confirmed; the rest is paid on delivery.
  if (order.payment.method === "cod") {
    if (order.cod?.feePaidAt) return order;
    order.cod.feePaidAt = now;
    order.history.push(historyEntry(by, "cod_fee_paid", `COD charge ₹${(order.totals.codFeePaise / 100).toFixed(2)} paid online`, now));
    if (order.status === "awaiting_payment" && order.stockState === "held") return confirmOrder({ tenantId, order, by, session, now });
    order.history.push(historyEntry(by, "paid_late", "The COD charge arrived after the order was cancelled: refund it or place the order again by hand.", now));
    await order.save({ session });
    return order;
  }
  order.payment.status = "paid";
  order.payment.paidAt = now;
  if (order.status === "awaiting_payment" && order.stockState === "held") return confirmOrder({ tenantId, order, by, session, now });
  // Paid after the hold ran out and the order was cancelled: staff must refund or re-place it.
  order.history.push(historyEntry(by, "paid_late", "Payment arrived after the order was cancelled: refund it or place it again by hand.", now));
  await order.save({ session });
  return order;
}

/** Cancels an order that has not shipped: held stock is released, taken stock goes back on the shelf. */
export async function cancelOrder({ tenantId, order, by, reason = "", shopFault = false, session, now = new Date() }) {
  if (["shipped", "delivered", "rto", "returned", "cancelled"].includes(order.status)) throw httpError(409, "A shipped, delivered or cancelled order cannot be cancelled.", "NOT_CANCELLABLE");
  if (order.shipment?.providerOrderId) throw httpError(409, "A courier is booked for this order. Cancel the courier booking first.", "COURIER_BOOKED");
  const settings = await getSettings(tenantId, session);
  if (order.stockState === "held") {
    await releaseStock({ tenantId, locationId: order.locationId, lines: order.lines, session });
    order.stockState = "released";
  } else if (order.stockState === "committed") {
    await restock({ tenantId, locationId: order.locationId, lines: order.lines, orderId: order._id, kind: "cancel", by: who(by), note: reason, session, at: now });
    order.stockState = "released";
    if (order.invoiceId) order.creditNoteId = (await issueInvoice({ tenantId, order, settings, kind: "credit_note", session, at: now }))?._id || null;
  }
  // An unpaid payment link is cancelled at Razorpay too, so nobody pays for an order that is gone
  // (Razorpay keeps a link open at least 15 minutes, longer than a short payment window).
  const paid = order.payment.status === "paid" || Boolean(order.cod?.feePaidAt);
  if (order.payment.linkId && !paid) await enqueue("payment.cancelLink", { linkId: order.payment.linkId }, { session });
  // Paid online: what to refund (Razorpay), less the gateway's charge unless the shop cancelled.
  if (order.payment.method === "prepaid" && order.payment.status === "paid") {
    order.refundDue = refundFor(order.totals.totalPaise, settings, { shopFault });
    order.history.push(historyEntry(by, "refund_due", `Refund ₹${(order.refundDue.amountPaise / 100).toFixed(2)} from Razorpay${order.refundDue.feePaise ? ` (₹${(order.refundDue.feePaise / 100).toFixed(2)} transaction charge kept)` : " (in full)"}`, now));
  } else if (order.cod?.feePaidAt) {
    order.history.push(historyEntry(by, "cod_fee_paid_before_cancel", `The COD charge of ₹${(order.totals.codFeePaise / 100).toFixed(2)} was paid online.`, now));
  }
  order.status = "cancelled";
  order.chatStep = "";
  order.holdUntil = null;
  order.cancelReason = String(reason || "").slice(0, 200);
  order.history.push(historyEntry(by, "cancelled", order.cancelReason, now));
  await tellCustomer({ tenantId, order, content: say.cancelled(order, settings.orderPrefix), settings, session, now });
  await order.save({ session });
  return order;
}

/** The hold ran out: an order still open is cancelled. An old job for an extended hold does nothing. */
export async function expireHold({ tenantId, order, session, now = new Date() }) {
  if (!OPEN_STATUSES.includes(order.status) || order.stockState !== "held" || !order.holdUntil || order.holdUntil > now) return order;
  const reason = order.status === "awaiting_payment" ? "payment not received in time" : order.status === "awaiting_confirmation" ? "not confirmed in time" : "no address received";
  return cancelOrder({ tenantId, order, by: "system", reason, session, now });
}

export async function markPacked({ tenantId, order, by, session, now = new Date() }) {
  if (order.status !== "confirmed") throw httpError(409, "Only a confirmed order can be packed.", "NOT_CONFIRMED");
  if (!order.invoiceId) throw httpError(409, "Make the invoice first: confirm the delivery state.", "NO_INVOICE");
  order.status = "packed";
  order.history.push(historyEntry(by, "packed", "", now));
  await order.save({ session });
  return order;
}

/** Handed to the courier. `notify: false` when a late tracking update already says it is further along. */
export async function markShipped({ tenantId, order, courier, awb, by, notify = true, session, now = new Date() }) {
  if (order.status !== "packed") throw httpError(409, "Pack the order before shipping it.", "NOT_PACKED");
  if (!courier || !awb) throw httpError(400, "Courier and tracking number are needed.", "NO_TRACKING");
  const settings = await getSettings(tenantId, session);
  order.status = "shipped";
  order.shipment.courier = String(courier).slice(0, 40);
  order.shipment.awb = String(awb).slice(0, 40);
  order.shipment.shippedAt = now;
  order.history.push(historyEntry(by, "shipped", `${order.shipment.courier} ${order.shipment.awb}`, now));
  if (notify) await tellCustomer({ tenantId, order, content: say.shipped(order, settings.orderPrefix), settings, session, now });
  await order.save({ session });
  return order;
}

export async function markDelivered({ tenantId, order, by, session, now = new Date() }) {
  if (order.status !== "shipped") throw httpError(409, "Only a shipped order can be delivered.", "NOT_SHIPPED");
  const settings = await getSettings(tenantId, session);
  order.status = "delivered";
  order.shipment.deliveredAt = now;
  if (order.payment.method === "cod") {
    order.payment.status = "paid";
    order.payment.paidAt = now;
  }
  order.history.push(historyEntry(by, "delivered", "", now));
  await tellCustomer({ tenantId, order, content: say.delivered(order, settings.orderPrefix), settings, session, now });
  await order.save({ session });
  await earnPoints({ tenantId, order, settings, session, now });
  return order;
}

/** Refused or undeliverable: back on the shelf, credit note written. Feeds the COD score of customer and pincode. */
export async function markRto({ tenantId, order, by, note = "", session, now = new Date() }) {
  if (order.status !== "shipped") throw httpError(409, "Only a shipped order can come back undelivered.", "NOT_SHIPPED");
  const settings = await getSettings(tenantId, session);
  await restock({ tenantId, locationId: order.locationId, lines: order.lines, orderId: order._id, kind: "return", by: who(by), note: note || "returned to origin", session, at: now });
  order.status = "rto";
  order.stockState = "released";
  order.shipment.rtoAt = now;
  order.creditNoteId = (await issueInvoice({ tenantId, order, settings, kind: "credit_note", session, at: now }))?._id || null;
  order.history.push(historyEntry(by, "rto", note, now));
  await order.save({ session });
  return order;
}

/**
 * The customer sent the whole of a delivered order back (every piece not already returned). `reason`
 * is a reason code (too_small, quality...) or the staff's own words. Pieces can also come back one by
 * one with returnPieces (returns.js). The refund itself is made in the payment gateway or at the till.
 */
export async function markReturned({ tenantId, order, by, reason, session, now = new Date() }) {
  if (order.status !== "delivered") throw httpError(409, "Only a delivered order can be returned.", "NOT_DELIVERED");
  const text = String(reason || "").trim();
  if (!text) throw httpError(400, "Say why it came back (too small, too big, looks different, quality...).", "REASON_REQUIRED");
  const { returnPieces } = await import("./returns.js");
  const { RETURN_REASONS } = await import("../models/index.js");
  const code = RETURN_REASONS.includes(text) ? text : "other";
  const items = order.lines.filter((line) => line.qty > (line.returnedQty || 0)).map((line) => ({ skuCode: line.skuCode, qty: line.qty - (line.returnedQty || 0), reason: code }));
  const { order: saved } = await returnPieces({ tenantId, order, items, note: code === "other" ? text : "", by, session, now });
  return saved;
}

/**
 * A sale at the store counter: priced, taken off the shelf and invoiced in one step. With her phone
 * the bill joins her customer record (points, tier); `code` is a creator's or a friend's code and
 * `redeem` the points she pays with.
 */
/** What the store counter may sell: everything not archived. */
export const COUNTER_STATUSES = ["live", "draft"];

export async function storeSale({ tenantId, locationId, items, method, customer = {}, code = "", redeem = 0, by, session, now = new Date() }) {
  if (!["store_cash", "store_upi", "store_card"].includes(method)) throw httpError(400, "Payment must be store_cash, store_upi or store_card", "BAD_METHOD");
  const settings = await getSettings(tenantId, session);
  const location = await Location.findOne({ _id: locationId, tenantId, active: true }).session(session);
  if (!location) throw httpError(404, "Location not found", "NO_LOCATION");
  const lines = await priceLines({ tenantId, items, settings, session, statuses: COUNTER_STATUSES });
  const contact = customer.phone ? await contactForPhone({ tenantId, phone: customer.phone, name: customer.name, session }) : null;
  // A member (phone on the bill) pays the quiet markdown price on those styles.
  if (contact) await memberPrices({ tenantId, lines, settings, session, now });
  const gross = lines.reduce((sum, line) => sum + line.unitPaise * line.qty, 0);
  const quote = code || redeem ? await quoteDiscount({ tenantId, settings, contact, code, redeemPoints: redeem, grossPaise: gross, session }) : null;
  if (quote) applyDiscount(lines, quote.totalPaise, settings);
  await holdStock({ tenantId, locationId: location._id, lines, session });
  const order = new Order({
    tenantId,
    number: await nextNumber(`order:${tenantId}`, session),
    channel: "store",
    contactId: contact?._id || null,
    customer: { name: String(customer.name || "").slice(0, 80), phone: String(customer.phone || "").replace(/\D/g, "").slice(0, 15) },
    locationId: location._id,
    lines,
    totals: totalsOf(lines),
    discount: quote
      ? { code: quote.code?.code || "", kind: quote.code?.kind || "", creatorId: quote.code?.creatorId || null, referrerId: quote.code?.referrerId || null, codePaise: quote.code?.paise || 0, pointsUsed: quote.points.used, pointsPaise: quote.points.paise }
      : undefined,
    payment: { method, status: "paid", paidAt: now },
    status: "awaiting_payment",
    stockState: "held",
    history: [historyEntry(by, "store_sale", location.code, now)],
  });
  if (quote?.points.used) await redeemPoints({ tenantId, contact, order, points: quote.points.used, by: who(by), session, now });
  await confirmOrder({ tenantId, order, by, session, now });
  order.status = "delivered";
  order.shipment.deliveredAt = now;
  await order.save({ session });
  await earnPoints({ tenantId, order, settings, session, now });
  return order;
}
