import { randomInt } from "node:crypto";
import mongoose from "mongoose";
import { Invoice, Order, Style, getSettings } from "../models/index.js";
import { RetryableError } from "../jobs/queue.js";
import { SALE_STATUSES } from "./meta.js";

// Google Analytics 4, from the server (the Measurement Protocol). A website order's purchase is sent
// once it is confirmed, and every credit note on it (a cancellation, a parcel back, a return) as a
// refund, so GA4's sales match the shop's own: a cash on delivery order, or a UPI payment that never
// came back to the website, still counts. The browser sends nothing of its own for these.
// Only website orders: WhatsApp and store sales are not website visits (the Ads page counts them).
// Nothing personal leaves: the order number, the pieces and the amounts, and her GA4 browser id when
// she agreed to cookies (else a random one, so the sale counts without being tied to her visit).

const DAY_MS = 24 * 60 * 60 * 1000;
const rupees = (paise) => Math.round(paise) / 100;
const trusted = (filter) => mongoose.trusted(filter);

/** GA4's measurement id from Settings, and whether the server can send (the API secret is set). */
export function ga4Ready(config, settings) {
  return Boolean(config.GA4_API_SECRET && /^G-[A-Z0-9]{4,16}$/.test(settings?.shop?.ga4Id || ""));
}

/** The items of an order or a credit note, GA4's way, with the category and colour from the catalogue. */
async function itemsOf({ tenantId, lines }) {
  const codes = [...new Set(lines.map((line) => line.styleCode).filter(Boolean))];
  const styles = codes.length ? await Style.find({ tenantId, code: trusted({ $in: codes }) }, { code: 1, category: 1, design: 1, "attributes.colour": 1 }).lean() : [];
  const byCode = new Map(styles.map((style) => [style.code, style]));
  return lines.map((line, index) => {
    const style = byCode.get(line.styleCode);
    return {
      item_id: line.styleCode,
      item_name: line.name,
      item_variant: line.size,
      ...(style?.category ? { item_category: style.category } : {}),
      ...(style?.attributes?.colour ? { item_category2: style.attributes.colour } : {}),
      price: rupees(line.unitPaise),
      ...(line.listUnitPaise > line.unitPaise ? { discount: rupees(line.listUnitPaise - line.unitPaise) } : {}),
      quantity: line.qty,
      index,
    };
  });
}

/** The purchase event for one confirmed website order (GA4's format). */
export async function purchasePayload({ order, settings }) {
  const prefix = settings.orderPrefix || "";
  const attribution = order.attribution || {};
  const discount = (order.discount?.codePaise || 0) + (order.discount?.pointsPaise || 0);
  return {
    client_id: attribution.gaClientId || `${randomInt(1e9)}.${Math.floor(new Date(order.createdAt || Date.now()).getTime() / 1000)}`,
    timestamp_micros: new Date(order.confirmedAt || order.createdAt || Date.now()).getTime() * 1000,
    consent: attribution.consent === "granted" ? { ad_user_data: "GRANTED", ad_personalization: "GRANTED" } : { ad_user_data: "DENIED", ad_personalization: "DENIED" },
    events: [
      {
        name: "purchase",
        params: {
          transaction_id: `${prefix}${prefix ? "-" : ""}${order.number}`,
          currency: "INR",
          value: rupees(order.totals?.totalPaise || 0),
          shipping: rupees((order.totals?.deliveryPaise || 0) + (order.totals?.codFeePaise || 0)),
          ...(order.discount?.code ? { coupon: order.discount.code } : {}),
          ...(discount ? { discount: rupees(discount) } : {}),
          payment_type: order.payment?.method === "cod" ? "cod" : "online",
          ...(attribution.gaSessionId ? { session_id: attribution.gaSessionId } : {}),
          items: await itemsOf({ tenantId: order.tenantId, lines: order.lines || [] }),
        },
      },
    ],
  };
}

/** The refund event for one credit note on a website order: the pieces it took back, or the whole order. */
export async function refundPayload({ order, note, settings }) {
  const prefix = settings.orderPrefix || "";
  const pieces = (note.lines || []).filter((line) => !line.charge && line.skuCode);
  const whole = !note.returnId;
  const lines = whole
    ? order.lines || []
    : pieces.map((line) => {
        const own = (order.lines || []).find((row) => row.skuCode === line.skuCode);
        return { styleCode: own?.styleCode || line.skuCode, name: own?.name || line.description, size: own?.size || "", qty: line.qty, unitPaise: own?.unitPaise ?? line.unitPaise, listUnitPaise: own?.listUnitPaise || 0 };
      });
  return {
    client_id: order.attribution?.gaClientId || `${randomInt(1e9)}.${Math.floor(Date.now() / 1000)}`,
    events: [
      {
        name: "refund",
        params: {
          transaction_id: `${prefix}${prefix ? "-" : ""}${order.number}`,
          currency: "INR",
          value: rupees(note.totals?.totalPaise || 0),
          items: await itemsOf({ tenantId: order.tenantId, lines }),
        },
      },
    ],
  };
}

async function send({ config, fetchImpl, measurementId, payload }) {
  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(config.GA4_API_SECRET)}`;
  let response;
  try {
    response = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new RetryableError(`Google Analytics could not be reached (${error.message})`);
  }
  if (response.status === 429 || response.status >= 500) throw new RetryableError(`Google Analytics is busy (HTTP ${response.status})`);
  // GA4 answers 204 to anything it takes; a 4xx is a request it never will.
  if (response.status >= 400) throw Object.assign(new Error(`Google Analytics refused (HTTP ${response.status})`), { permanent: true });
}

export function createGa4Handlers({ config, fetchImpl = fetch, now = () => new Date() }) {
  const tenantId = config.TENANT_ID;
  return {
    /** A confirmed website order to GA4, once. Nothing until the API secret and the measurement id are set. */
    async "ga4.purchase"({ orderId }) {
      const settings = await getSettings(tenantId);
      if (!ga4Ready(config, settings)) return;
      const order = await Order.findOne({ _id: orderId, tenantId }).lean();
      if (!order || order.channel !== "website" || order.gaEvent?.status === "sent") return;
      const skip = (why) => Order.updateOne({ _id: order._id }, { $set: { "gaEvent.status": "skipped", "gaEvent.at": now(), "gaEvent.error": why } });
      if (!SALE_STATUSES.includes(order.status) && !["returned", "rto"].includes(order.status)) return skip(`order is ${order.status}`);
      // GA4 takes events up to 72 hours old.
      if (now() - new Date(order.confirmedAt || order.createdAt) > 3 * DAY_MS - 60_000) return skip("older than 3 days");
      try {
        await send({ config, fetchImpl, measurementId: settings.shop.ga4Id, payload: await purchasePayload({ order, settings }) });
        await Order.updateOne({ _id: order._id }, { $set: { "gaEvent.status": "sent", "gaEvent.at": now(), "gaEvent.error": "" } });
      } catch (error) {
        if (error instanceof RetryableError) throw error;
        await Order.updateOne({ _id: order._id }, { $set: { "gaEvent.status": "failed", "gaEvent.at": now(), "gaEvent.error": String(error.message).slice(0, 300) } });
      }
    },
    /** A credit note on a website order whose purchase went to GA4: the refund, once. */
    async "ga4.refund"({ invoiceId }) {
      const settings = await getSettings(tenantId);
      if (!ga4Ready(config, settings)) return;
      const note = await Invoice.findOne({ _id: invoiceId, tenantId, kind: "credit_note" }).lean();
      if (!note) return;
      const order = await Order.findOne({ _id: note.orderId, tenantId }).lean();
      if (!order || order.channel !== "website" || (order.gaEvent?.refunds || []).includes(String(note._id))) return;
      // The purchase first: a refund GA4 has no sale for would count against nothing.
      if (!order.gaEvent?.status) throw new RetryableError("the purchase has not gone to Google Analytics yet");
      if (order.gaEvent.status !== "sent") return;
      await send({ config, fetchImpl, measurementId: settings.shop.ga4Id, payload: await refundPayload({ order, note, settings }) });
      await Order.updateOne({ _id: order._id }, { $addToSet: { "gaEvent.refunds": String(note._id) } });
    },
  };
}
