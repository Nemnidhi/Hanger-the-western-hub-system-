import type { Metadata } from "next";
import { getInfo } from "@/lib/server";
import { brandOf } from "@/lib/brand";
import { Grievance, PolicyLinks, PolicyPage, ShopDetails, waLink } from "@/components/Policy";

export const metadata: Metadata = { title: "Contact us", description: "How to reach the shop: address, email, phone and WhatsApp.", alternates: { canonical: "/contact" } };
export const revalidate = 300;

export default async function Contact() {
  const info = await getInfo();
  const { city } = brandOf(info);
  const wa = waLink(info);
  return (
    <PolicyPage eyebrow="Help" title="Contact" em="us">
      <p>
        Questions about a piece, your size or an order? {wa ? "WhatsApp is the quickest way to reach us." : "Write or call us."}
        {city ? ` You are also welcome at the store in ${city}.` : ""}
      </p>
      <ShopDetails info={info} />
      <h2>About an order</h2>
      <p>Please tell us your order number (on your WhatsApp confirmation and under Your orders). We reply the same working day.</p>
      <h2>Complaints</h2>
      <Grievance info={info} />
      <PolicyLinks />
    </PolicyPage>
  );
}
