import type { Metadata } from "next";
import { QuickBag } from "@/components/QuickBag";

// "Buy the whole look" from a reel's cards in an Instagram chat: every piece of it, her size in each.
export const metadata: Metadata = { title: "The whole look", robots: { index: false } };

export default async function Look({ searchParams }: { searchParams: Promise<{ codes?: string; size?: string }> }) {
  const params = await searchParams;
  const codes = String(params.codes || "").slice(0, 200);
  const size = String(params.size || "").slice(0, 10);
  return <QuickBag path={`/look?codes=${encodeURIComponent(codes)}${size ? `&size=${encodeURIComponent(size)}` : ""}`} title="The whole look" lead="Every piece from the reel. Pick your size in each, then check out." />;
}
