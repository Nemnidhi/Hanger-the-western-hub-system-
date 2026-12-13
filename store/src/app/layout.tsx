import type { Metadata, Viewport } from "next";
import { Fraunces, Manrope } from "next/font/google";
import "./globals.css";
import { BagProvider } from "@/lib/bag";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { AddedToast } from "@/components/AddedToast";
import { AttributionKeeper } from "@/components/Attribution";
import { Analytics } from "@/components/Analytics";
import { getCatalog, getInfo, siteUrl } from "@/lib/server";
import { brandOf, brandColours } from "@/lib/brand";
import { deliveryShort, deliveryWords, returnsLine, shippingLine } from "@/lib/policy";

const serif = Fraunces({ subsets: ["latin"], variable: "--font-serif", style: ["normal", "italic"], display: "swap" });
// Two families only (a phone downloads every one): Fraunces for the voice, Manrope for the facts and the
// showcase labels (--font-grotesk points at it in globals.css).
const sans = Manrope({ subsets: ["latin"], variable: "--font-sans", display: "swap" });

export async function generateMetadata(): Promise<Metadata> {
  const info = await getInfo();
  const { name: brand, line, city, about } = brandOf(info);
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: `${brand} · ${[line, city].filter(Boolean).join(", ")}`, template: `%s · ${brand}` },
    description: about || `${brand}: ${line.toLowerCase()}${city ? ` from ${city}` : ""}. ${deliveryWords(info)}, cash on delivery, size exchange.`,
    openGraph: { siteName: brand, type: "website", locale: "en_IN" },
    twitter: { card: "summary_large_image" },
    alternates: { canonical: "/" },
    ...(info?.searchConsole ? { verification: { google: info.searchConsole } } : {}),
  };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#fbf7f2" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [info, catalog] = await Promise.all([getInfo(), getCatalog({ group: "1" })]);
  const brand = brandOf(info);
  const facets = catalog?.facets;
  // Every category and how many designs it has (the same count the shop page shows), most first.
  const counts = new Map<string, number>();
  for (const style of catalog?.styles || []) if (style.category) counts.set(style.category, (counts.get(style.category) || 0) + 1);
  const menuCategories = [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  return (
    <html lang="en-IN" className={`${serif.variable} ${sans.variable}`} style={brandColours(brand.colour)}>
      <body>
        <BagProvider>
          <AttributionKeeper />
          {/* The shop's promises, once, standing still: the short line on a phone, the longer one on a
              computer. */}
          <div className="ticker">
            {info?.demo && <span className="ticker-demo">Demo shop: orders here are not real · </span>}
            <span className="ticker-short">
              {deliveryShort(info)} · Size exchange{info?.cod.enabled ? " · COD" : ""}
            </span>
            <span className="ticker-long">
              {shippingLine(info)} <i aria-hidden="true">✦</i> {returnsLine(info)}
            </span>
          </div>
          <Header brand={brand.name} tagline={[brand.line, brand.city].filter(Boolean).join(" · ")} sale={Boolean(facets?.sale)} categories={menuCategories} info={{ whatsapp: info?.whatsapp, address: info?.address, storeHours: info?.storeHours }} />
          <main>{children}</main>
          <Footer info={info} sale={Boolean(facets?.sale)} />
          <AddedToast />
          <Analytics id={info?.ga4Id || ""} />
        </BagProvider>
      </body>
    </html>
  );
}
