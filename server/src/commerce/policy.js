import { rupees } from "./gst.js";

// The shop's promises in words, from its settings (Settings > Delivery and charges, and the owner's
// shipping and returns notes), for every place a customer reads them: auto-replies, the AI stylist,
// picks and order messages. The website has the same rules in store/src/lib/policy.ts.

/** "Free delivery across India", "Free delivery above ₹1,999 (₹99 below)" or "Delivery ₹99". */
export function deliveryWords(settings) {
  const charge = settings.delivery?.chargePaise || 0;
  if (!charge) return "Free delivery across India";
  if (settings.delivery?.freeAbovePaise) return `Free delivery above ${rupees(settings.delivery.freeAbovePaise)} (${rupees(charge)} below)`;
  return `Delivery ${rupees(charge)}`;
}

/** The owner's shipping note, unless it promises free delivery the settings no longer give. */
export function shippingLine(settings) {
  const note = settings.shop?.shippingNote || "";
  if (!note || ((settings.delivery?.chargePaise || 0) > 0 && /free delivery|free shipping/i.test(note))) return `${deliveryWords(settings)}.`;
  return note;
}

export function codLine(settings) {
  if (!settings.cod?.enabled) return "";
  return settings.cod.feePaise ? `Cash on delivery has a ${rupees(settings.cod.feePaise)} charge, paid online when ordering; the rest is paid on delivery.` : "Cash on delivery is available on most pincodes.";
}

export const EXCHANGE_WORDS = "Size exchange only, within 2 working days of delivery. Unworn, with tags.";
export const CLAIM_WORDS = "A wrong, damaged or defective piece is refunded or exchanged only with an unedited, uncut video of opening the parcel and photos, sent within 48 hours of delivery; a damaged piece is refunded in full.";

export function returnsLine(settings) {
  return settings.shop?.returnsNote || EXCHANGE_WORDS;
}

/** Everything a customer may be told about delivery, payment, exchanges and refunds. */
export function policyNotes(settings) {
  const fee = settings.refunds?.feePct ? ` (${settings.refunds.feePct}%)` : "";
  return [
    shippingLine(settings),
    codLine(settings),
    `Online payment must be completed within ${settings.paymentHoldMinutes || 10} minutes or the order is cancelled.`,
    `A prepaid order the customer cancels is refunded less the payment gateway's transaction charge${fee}.`,
    returnsLine(settings),
    "No returns or refunds for a change of mind.",
    CLAIM_WORDS,
  ]
    .filter(Boolean)
    .join(" ");
}
