import type { Metadata } from "next";
import { getInfo } from "@/lib/server";
import { brandOf } from "@/lib/brand";
import { PolicyLinks, PolicyPage } from "@/components/Policy";
import { rupees } from "@/lib/format";
import { deliveryWords, shippingLine } from "@/lib/policy";

export const metadata: Metadata = { title: "Shipping and delivery", description: "Where we deliver, how long it takes, what it costs and how to track your order.", alternates: { canonical: "/shipping" } };
export const revalidate = 300;

export default async function Shipping() {
  const info = await getInfo();
  const { city } = brandOf(info);
  return (
    <PolicyPage eyebrow="Help" title="Shipping and" em="delivery">
      <p>{shippingLine(info)}</p>
      <h2>What delivery costs</h2>
      <ul>
        <li>{info?.deliveryPaise ? `${deliveryWords(info)}.${info.freeDeliveryAbovePaise ? ` Below that, delivery is ${rupees(info.deliveryPaise)} an order.` : ""}` : "Delivery is free."} Checkout shows it before you pay.</li>
        {info?.cod.enabled && (info?.codFeePaise || 0) > 0 && <li>Cash on delivery has a {rupees(info!.codFeePaise)} charge, paid online when you order. The rest is paid to the courier in cash or UPI.</li>}
      </ul>
      <h2>Where we deliver</h2>
      <p>We deliver to addresses in India only. Cash on delivery depends on the courier serving your pincode; checkout tells you before you order.</p>
      <h2>How it works</h2>
      <ul>
        <li>Your order is packed at our store{city ? ` in ${city}` : ""} and handed to one of our courier partners.</li>
        <li>When it ships, we send you the courier name and tracking link on WhatsApp.</li>
        <li>Delivery times are counted from the day the parcel ships and can be longer for remote pincodes, during sales and festivals, or for reasons outside our control such as weather.</li>
      </ul>
      <h2>If something goes wrong</h2>
      <ul>
        <li>Please give a complete address with the right pincode and a phone number that can take the courier's call.</li>
        <li>If the courier cannot deliver after its attempts, the parcel comes back to us and we contact you to send it again or cancel it. A prepaid order cancelled this way is refunded as in our refunds policy.</li>
        <li>Please record a video while you open your parcel, starting before the seal is broken, unedited and uncut. We need it, with photos, for any wrong, damaged or defective piece.</li>
        <li>If the parcel looks opened or damaged, please do not accept it, or tell us within 48 hours of delivery with the opening video and photos. A damaged piece is refunded in full.</li>
      </ul>
      <PolicyLinks />
    </PolicyPage>
  );
}
