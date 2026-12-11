import type { Metadata } from "next";
import Link from "next/link";
import { getInfo, siteUrl } from "@/lib/server";
import { brandOf } from "@/lib/brand";
import { Grievance, PolicyLinks, PolicyPage, ShopDetails, businessName } from "@/components/Policy";

export const metadata: Metadata = { title: "Terms and conditions", description: "The terms for buying from this website.", alternates: { canonical: "/terms" } };
export const revalidate = 300;

export default async function Terms() {
  const info = await getInfo();
  const { city } = brandOf(info);
  const who = businessName(info);
  const site = siteUrl().replace(/^https?:\/\//, "");
  return (
    <PolicyPage eyebrow="Legal" title="Terms and" em="conditions">
      <p>
        These terms apply when you use {site} or buy from it. The website is run by {who}. By placing an order you agree to them.
      </p>
      <ShopDetails info={info} />
      <h2>Your account</h2>
      <ul>
        <li>You sign in with a code we send to your WhatsApp. Keep your phone secure: orders placed from your account are treated as yours.</li>
        <li>You must be 18 or over to place an order, or order with a parent's or guardian's consent.</li>
      </ul>
      <h2>Pieces and prices</h2>
      <ul>
        <li>Prices are in Indian rupees and include GST. A GST invoice comes with every order.</li>
        <li>We photograph every piece ourselves, but colours can look slightly different on screens.</li>
        <li>If a price is shown wrongly by mistake, we tell you before shipping and you may cancel for a full refund.</li>
      </ul>
      <h2>Orders and payment</h2>
      <ul>
        <li>An order is accepted when we confirm it on WhatsApp. We may decline or cancel an order, for example when a piece is no longer available or a cash on delivery order is not confirmed, and refund anything paid.</li>
        <li>Online payments are taken by Razorpay. Your card, UPI and bank details go to Razorpay and its banks; we never see or keep them.</li>
        <li>Cash on delivery is offered where the courier allows it and may be limited for some orders. Its charge, if any, is paid online when you order.</li>
        <li>Delivery and cash on delivery charges, if any, are shown at checkout and are part of the order&apos;s total on its GST invoice.</li>
        <li>An online payment must be completed within the time shown at checkout, or the order is cancelled.</li>
        <li>A prepaid order you cancel is refunded after deducting the payment gateway&apos;s transaction charge. An order we cancel is refunded in full.</li>
      </ul>
      <h2>Delivery, returns and refunds</h2>
      <p>
        These follow our <Link href="/shipping">shipping</Link> and <Link href="/refunds">refunds and cancellation</Link> policies.
      </p>
      <h2>Members&apos; points and offers</h2>
      <p>Points earned on purchases have no cash value, cannot be transferred and may be changed or ended with notice on this website. Offers cannot be combined unless we say so.</p>
      <h2>Using this website</h2>
      <p>The photos, text and designs on this website belong to {who}. Please do not copy them for commercial use, misuse the website or try to get into other people&apos;s accounts.</p>
      <h2>Liability</h2>
      <p>Our responsibility for any order is limited to the amount paid for it, except where the law does not allow such a limit.</p>
      <h2>Law and disputes</h2>
      <p>These terms are governed by the laws of India. Disputes are subject to the courts{city ? ` at ${city}` : " where we are registered"}, without affecting your rights under the Consumer Protection Act, 2019.</p>
      <Grievance info={info} />
      <p>We may update these terms; the version on this page when you order applies to that order.</p>
      <PolicyLinks />
    </PolicyPage>
  );
}
