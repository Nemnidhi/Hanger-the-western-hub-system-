import { rupees } from "./format";
import type { ShopInfo } from "./types";

// The shop's delivery and exchange promises, from the owner's own settings (Settings > Payments and
// delivery), so the site never says "free delivery" when it is not.

/** "Free delivery across India", "Free delivery above ₹1,999" or "Delivery ₹99". */
export function deliveryWords(info: ShopInfo | null | undefined): string {
  const charge = info?.deliveryPaise || 0;
  if (!charge) return "Free delivery across India";
  if (info?.freeDeliveryAbovePaise) return `Free delivery above ${rupees(info.freeDeliveryAbovePaise)}`;
  return `Delivery ${rupees(charge)}`;
}

/** The short form for the strip at the top of the page. */
export function deliveryShort(info: ShopInfo | null | undefined): string {
  const charge = info?.deliveryPaise || 0;
  if (!charge) return "Free delivery";
  if (info?.freeDeliveryAbovePaise) return `Free delivery over ${rupees(info.freeDeliveryAbovePaise)}`;
  return `Delivery ${rupees(charge)}`;
}

/** The owner's shipping note, unless it promises free delivery the settings no longer give. */
export function shippingLine(info: ShopInfo | null | undefined): string {
  const note = info?.shippingNote || "";
  if (!note) return deliveryWords(info);
  if ((info?.deliveryPaise || 0) > 0 && /free delivery|free shipping/i.test(note)) return deliveryWords(info);
  return note;
}

export const EXCHANGE_WORDS = "Size exchange within 2 working days of delivery";

export function returnsLine(info: ShopInfo | null | undefined): string {
  return info?.returnsNote || EXCHANGE_WORDS;
}
