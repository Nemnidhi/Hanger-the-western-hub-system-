import express from "express";
import { Contact, Order, WebhookEvent, getSettings } from "../models/index.js";
import { RetryableError, enqueue } from "../jobs/queue.js";
import { isDuplicateKeyError, withTransaction } from "../db.js";
import { historyEntry, linkAmount, paymentReceived, tellCustomer } from "../commerce/orders.js";
import * as say from "../commerce/messages.js";
import { maybeAskOffers } from "../commerce/consent.js";
import { isValidRazorpaySignature } from "./razorpay.js";
import { raiseAlert } from "../alerts/alerts.js";

/** The job that creates a payment link for a prepaid order and sends it to the customer. */
export function createPaymentHandlers({ config, razorpay, now = () => new Date() }) {
  const tenantId = config.TENANT_ID;
  return {
    async "payment.createLink"({ orderId }) {
      const order = await Order.findById(orderId);
      if (!order || order.payment.linkId || order.payment.status === "paid" || order.status !== "awaiting_payment") return;
      if (order.payment.method === "cod" && (order.cod?.feePaidAt || !order.totals.codFeePaise)) return;
      if (!razorpay) throw new Error("Payment links are not set up (Razorpay settings missing)");
      const settings = await getSettings(tenantId);
      const contact = order.contactId ? await Contact.findById(order.contactId) : null;
      const reference = `${settings.orderPrefix}-${order.number}`;
      let link;
      try {
        link = await razorpay.createPaymentLink({
          amountPaise: linkAmount(order),
          // A fresh reference for a COD charge: Razorpay refuses a reference_id used before.
          referenceId: order.payment.method === "cod" ? `${reference}-COD` : reference,
          description: order.payment.method === "cod" ? `Cash on delivery charge, order ${reference}` : `Order ${reference}`,
          customerName: order.shipTo?.name || contact?.name || contact?.profileName,
          phone: contact?.waId,
          // Razorpay needs at least 15 minutes; the stock hold decides the real deadline.
          expiresAt: new Date(Math.max(order.holdUntil?.getTime() || 0, now().getTime() + 16 * 60_000)),
          // A website order comes back to its page on the website after paying.
          callbackUrl: order.channel === "website" && config.PUBLIC_STORE_URL ? `${config.PUBLIC_STORE_URL.replace(/\/$/, "")}/account/orders/${order._id}` : "",
        });
      } catch (error) {
        if (error.retryable) throw new RetryableError(error.message);
        throw error;
      }
      await withTransaction(async (session) => {
        const fresh = await Order.findById(orderId).session(session);
        if (fresh.payment.linkId || fresh.status !== "awaiting_payment" || fresh.payment.method !== order.payment.method) {
          // Not needed any more (cancelled, or the way to pay changed meanwhile): nobody should pay it.
          await enqueue("payment.cancelLink", { linkId: link.id }, { session });
          return;
        }
        fresh.payment.linkId = link.id;
        fresh.payment.url = link.url;
        fresh.history.push(historyEntry("system", "payment_link_created", "", now()));
        await tellCustomer({ tenantId, order: fresh, content: say.paymentLink(fresh, settings.orderPrefix, link.url, settings.paymentHoldMinutes), settings, session, now: now() });
        await fresh.save({ session });
      });
    },
    /** An unpaid link for an order that is gone: cancelled at Razorpay so it cannot be paid. */
    async "payment.cancelLink"({ linkId }) {
      if (!linkId || !razorpay?.cancelPaymentLink) return;
      try {
        await razorpay.cancelPaymentLink(linkId);
      } catch (error) {
        if (error.retryable) throw new RetryableError(error.message);
        // Already paid, expired or cancelled: nothing to do (a late payment is recorded as paid_late).
      }
    },
  };
}

/**
 * Razorpay's webhook. Signature checked on the raw body; each event is stored once (Razorpay retries),
 * and a payment is applied only to an order still waiting for it - so a repeat changes nothing.
 */
export function createRazorpayWebhookRouter({ config, logger, now = () => new Date() }) {
  const router = express.Router();
  router.post("/webhooks/razorpay", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!isValidRazorpaySignature(raw, req.get("x-razorpay-signature"), config.RAZORPAY_WEBHOOK_SECRET)) return res.sendStatus(401);
    let body;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      return res.sendStatus(400);
    }
    const linkId = body?.payload?.payment_link?.entity?.id;
    const eventId = req.get("x-razorpay-event-id") || `${body?.event}:${linkId}`;
    try {
      await withTransaction(async (session) => {
        await WebhookEvent.create([{ tenantId: config.TENANT_ID, key: `razorpay:${eventId}`, kind: "other", field: "razorpay", payload: body, processedAt: now() }], { session });
        if (body?.event !== "payment_link.paid" || !linkId) return;
        const order = await Order.findOne({ tenantId: config.TENANT_ID, "payment.linkId": linkId }).session(session);
        if (!order) return;
        // The link's amount is set by us, but the money that arrived is checked against the order too.
        const link = body.payload.payment_link.entity;
        const paidPaise = Number(link.amount_paid ?? body?.payload?.payment?.entity?.amount ?? NaN);
        const expected = linkAmount(order);
        if (Number.isFinite(paidPaise) && paidPaise < expected) {
          order.history.push(historyEntry("system", "payment_short", `Razorpay reported ₹${(paidPaise / 100).toFixed(2)} paid of ₹${(expected / 100).toFixed(2)}; not marked paid`, now()));
          await order.save({ session });
          await raiseAlert({ tenantId: config.TENANT_ID, key: `payment-short:${order._id}`, kind: "security", severity: "high", title: `Payment for order ${order.number} is short`, detail: `Razorpay reported ₹${(paidPaise / 100).toFixed(2)} paid against ₹${(expected / 100).toFixed(2)}. The order was not marked paid. Check the payment in Razorpay before packing.`, now: now() });
          return;
        }
        await paymentReceived({ tenantId: config.TENANT_ID, order, session, now: now() });
        // Paid: the moment to ask, once, about offers (only while her chat window is open).
        if (order.contactId) {
          const contact = await Contact.findOne({ _id: order.contactId, tenantId: config.TENANT_ID }).session(session);
          await maybeAskOffers({ tenantId: config.TENANT_ID, contact, brandName: (await getSettings(config.TENANT_ID, session)).brandName, session, now: now() });
        }
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        logger?.error({ err: { message: error?.message } }, "razorpay webhook could not be stored; Razorpay will retry");
        return res.sendStatus(503);
      }
    }
    return res.json({ ok: true });
  });
  return router;
}
