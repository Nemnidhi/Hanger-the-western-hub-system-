import type { Metadata } from "next";
import { QuickBag } from "@/components/QuickBag";

// An order link sent in an Instagram chat: the pieces and sizes staff picked, ready for checkout.
export const metadata: Metadata = { title: "Your bag is ready", robots: { index: false } };

export default async function CartLink({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <QuickBag path={`/cart-links/${encodeURIComponent(token)}`} title="Your bag is ready" lead="We picked these for you in our chat. Check the sizes, then check out." />;
}
