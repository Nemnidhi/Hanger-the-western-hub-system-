import type { Metadata } from "next";
import { getInfo } from "@/lib/server";
import { rupees } from "@/lib/format";
import { PolicyLinks, PolicyPage } from "@/components/Policy";

export const metadata: Metadata = { title: "Refunds and cancellation", description: "Cancelling an order, size exchanges, wrong or damaged pieces and how refunds are paid.", alternates: { canonical: "/refunds" } };
export const revalidate = 300;

export default async function Refunds() {
  const info = await getInfo();
  const hold = info?.holdMinutes || 10;
  const confirmHours = info?.codConfirmHours || 12;
  const codFee = info?.codFeePaise || 0;
  const feePct = info?.refundFeePct || 0;
  const charge = feePct ? `the payment gateway's transaction charge (${feePct.toLocaleString("en-IN", { maximumFractionDigits: 2 })}% of the amount)` : "the payment gateway's transaction charge";
  return (
    <PolicyPage eyebrow="Help" title="Refunds and" em="cancellation">
      <h2>Cancelling an order</h2>
      <ul>
        <li>You can cancel any time before your order ships: message us on WhatsApp or write to us with the order number.</li>
        <li>A prepaid order you cancel is refunded after deducting {charge}.</li>
        <li>Once it has shipped it cannot be cancelled.</li>
        <li>An online payment must be completed within {hold} minutes. After that the order is cancelled, the payment link stops working and the pieces go back on sale. Nothing is charged.</li>
        {codFee > 0 ? (
          <li>Cash on delivery has a {rupees(codFee)} charge, paid online when you order. Paying it confirms your order; the rest is paid on delivery. If it is not paid within {hold} minutes, the order is cancelled.</li>
        ) : (
          <li>For cash on delivery we may ask you to confirm the order on WhatsApp. An order not confirmed within {confirmHours} hours is cancelled.</li>
        )}
        <li>If we cancel an order, for example because a piece turns out to be unavailable or wrongly priced, we refund anything paid in full.</li>
      </ul>
      <h2>Size exchange</h2>
      <ul>
        <li>We exchange for size only: the same piece in another size, within 2 working days of delivery. Message us on WhatsApp with your order number and the size you need.</li>
        <li>Pieces must be unworn, unwashed and with their tags.</li>
        <li>We do not take back or refund pieces for a change of mind.</li>
      </ul>
      <h2>A wrong, damaged or defective piece</h2>
      <ul>
        <li>Please record a video while you open the parcel, starting before the seal is broken. The video must be unedited and uncut.</li>
        <li>Tell us on WhatsApp within 48 hours of delivery and send the opening video with photos of the piece.</li>
        <li>We refund or exchange a wrong, damaged or defective piece only with that video and the photos.</li>
        <li>A damaged piece is refunded in full.</li>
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
