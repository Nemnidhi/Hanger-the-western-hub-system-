import type { Metadata } from "next";
import { getInfo } from "@/lib/server";
import { PolicyLinks, PolicyPage } from "@/components/Policy";

export const metadata: Metadata = { title: "Refunds and cancellation", description: "Cancelling an order, exchanges, returns and how refunds are paid.", alternates: { canonical: "/refunds" } };
export const revalidate = 300;

export default async function Refunds() {
  const info = await getInfo();
  const hold = info?.holdMinutes || 30;
  const confirmHours = info?.codConfirmHours || 12;
  return (
    <PolicyPage eyebrow="Help" title="Refunds and" em="cancellation">
      <h2>Cancelling an order</h2>
      <ul>
        <li>You can cancel any time before your order ships: message us on WhatsApp or write to us with the order number. A prepaid order cancelled this way is refunded in full.</li>
        <li>Once it has shipped it cannot be cancelled, but you can return or exchange it as below.</li>
        <li>An online payment that is not completed within {hold} minutes lapses: the order is cancelled and the pieces go back on sale. Nothing is charged.</li>
        <li>For cash on delivery we may ask you to confirm the order on WhatsApp. An order not confirmed within {confirmHours} hours is cancelled.</li>
        <li>We may cancel an order if a piece turns out to be unavailable or wrongly priced, and refund anything paid in full.</li>
      </ul>
      <h2>Exchanges and returns</h2>
      {info?.returnsNote && <p>{info.returnsNote}</p>}
      <ul>
        <li>To start one, message us on WhatsApp with your order number and the piece. We tell you how to send it back or bring it to the store.</li>
        <li>Pieces must be unworn, unwashed and with their tags.</li>
        <li>If we sent the wrong piece or it arrived damaged or defective, tell us within 48 hours of delivery with photos. We replace it or refund it in full, including any shipping charge.</li>
      </ul>
      <h2>How refunds are paid</h2>
      <ul>
        <li>Online payments: back to the card, UPI or account you paid with, started within 2 working days of our approving the refund. Banks usually take 5 to 7 working days to show it.</li>
        <li>Cash on delivery: to your UPI ID or bank account, within 7 working days of our approving the refund. You may choose store credit instead.</li>
        <li>Purchases at the store are exchanged or refunded at the store.</li>
      </ul>
      <PolicyLinks />
    </PolicyPage>
  );
}
