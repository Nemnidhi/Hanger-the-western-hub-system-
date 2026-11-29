import type { Metadata } from "next";
import { getFitting, getInfo } from "@/lib/server";
import { FittingRoom } from "@/components/FittingRoom";
import { brandOf } from "@/lib/brand";
import "./fitting.css";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "Fitting room",
  description: "Put a dress, or a top and a bottom, and a layer together and see the whole look before you buy. Every piece is in stock today.",
  alternates: { canonical: "/fitting-room" },
};

export default async function FittingRoomPage({ searchParams }: { searchParams: Promise<{ look?: string }> }) {
  const [{ look }, fitting, info] = await Promise.all([searchParams, getFitting(), getInfo()]);
  const pieces = (fitting?.pieces || []).filter((style) => style.inStock);
  const start = String(look || "")
    .toUpperCase()
    .split(/[\s,+]+/)
    .filter((code) => /^[A-Z0-9-]{3,40}$/.test(code))
    .slice(0, 4);
  return <FittingRoom pieces={pieces} styled={fitting?.styled || []} start={start} whatsapp={info?.whatsapp || ""} brand={brandOf(info).name} />;
}
