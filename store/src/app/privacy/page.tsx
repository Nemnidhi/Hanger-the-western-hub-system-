import type { Metadata } from "next";
import { getInfo } from "@/lib/server";
import { Grievance, PolicyLinks, PolicyPage, businessName } from "@/components/Policy";

export const metadata: Metadata = { title: "Privacy policy", description: "What we collect, why, who we share it with and your rights.", alternates: { canonical: "/privacy" } };
export const revalidate = 300;

export default async function Privacy() {
  const info = await getInfo();
  const who = businessName(info);
  return (
    <PolicyPage eyebrow="Legal" title="Privacy" em="policy">
      <p>
        {who} collects only what it needs to sell you clothes, deliver them and look after you. This page explains what that is, under the Information Technology Act, 2000 and the Digital Personal Data Protection Act, 2023.
      </p>
      <h2>What we collect</h2>
      <ul>
        <li>Your name, mobile number, delivery address and, if you give it, your email.</li>
        <li>Your orders, returns and payment status. Card, UPI and bank details stay with Razorpay; we never receive them.</li>
        <li>Your sizes and the styles you choose, if you tell us, so we can suggest pieces that fit.</li>
        <li>Messages you send us on WhatsApp or Instagram.</li>
        <li>On your own device, this website keeps your bag, your saved looks and which link brought you here. They stay in your browser.</li>
        {info?.ga4Id && (
          <li>
            Only if you agree in the cookie banner: Google Analytics cookies, which tell us how visitors use the site (the pages seen, the pieces looked at and added to the
            bag). You can change your mind any time under Cookie choices at the bottom of every page.
          </li>
        )}
      </ul>
      <h2>Why we use it</h2>
      <ul>
        <li>To sign you in, take and deliver your orders, issue GST invoices, handle returns and answer you.</li>
        <li>To send order updates on WhatsApp, or by SMS if WhatsApp fails.</li>
        <li>To send offers and new arrivals, only if you agree. Reply STOP on WhatsApp or switch offers off under Your account at any time.</li>
        <li>To prevent fraud, for example on cash on delivery orders.</li>
      </ul>
      <h2>Who we share it with</h2>
      <ul>
        <li>Courier partners: your name, phone and address, to deliver.</li>
        <li>Razorpay: to take payments and refunds.</li>
        <li>Meta (WhatsApp and Instagram): to carry our messages. If we advertise on Facebook or Instagram, we may share a coded record of a purchase so Meta can tell us which ads worked.</li>
        {info?.ga4Id && (
          <li>
            Google (Analytics): the visits above if you agreed to cookies, and a record of each website order and return (the order number, the pieces and the amounts: never your
            name, phone or address), so our sales and our ads can be measured.
          </li>
        )}
        <li>Government authorities, when the law requires it.</li>
      </ul>
      <p>We do not sell your data.</p>
      <h2>Where it is kept and for how long</h2>
      <p>On our own servers in India, over encrypted connections, with access limited to staff who need it and who sign in with two-step login. Orders and invoices are kept as long as tax law requires; the rest is deleted when you ask or when we no longer need it.</p>
      <h2>Your rights</h2>
      <p>You may ask to see the data we hold about you, correct it, have it deleted (except what tax law makes us keep), withdraw your consent to offers, or nominate someone to act for you. Write to us or message us on WhatsApp.</p>
      <Grievance info={info} />
      <PolicyLinks />
    </PolicyPage>
  );
}
