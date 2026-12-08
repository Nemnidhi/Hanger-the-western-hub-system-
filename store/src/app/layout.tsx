import type { Metadata, Viewport } from "next";
import { Fraunces, Inter_Tight, Manrope } from "next/font/google";
import "./globals.css";
import { BagProvider } from "@/lib/bag";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { AddedToast } from "@/components/AddedToast";
import { AttributionKeeper } from "@/components/Attribution";
import { getCatalog, getInfo, siteUrl } from "@/lib/server";
import { brandOf, brandColours } from "@/lib/brand";

const serif = Fraunces({ subsets: ["latin"], variable: "--font-serif", style: ["normal", "italic"], display: "swap" });
const sans = Manrope({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
// The home page showcase (the rail, Try the Look): a tight grotesk, as on a studio's lookbook.
const grotesk = Inter_Tight({ subsets: ["latin"], variable: "--font-grotesk", weight: ["400", "500", "700", "800"], display: "swap" });

export async function generateMetadata(): Promise<Metadata> {
  const info = await getInfo();
  const { name: brand, line, city, about } = brandOf(info);
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: `${brand} · ${[line, city].filter(Boolean).join(", ")}`, template: `%s · ${brand}` },
    description: about || `${brand}: ${line.toLowerCase()}${city ? ` from ${city}` : ""}. Free delivery across India, cash on delivery, free size exchange.`,
    openGraph: { siteName: brand, type: "website", locale: "en_IN" },
    twitter: { card: "summary_large_image" },
    alternates: { canonical: "/" },
  };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#fbf7f2" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [info, catalog] = await Promise.all([getInfo(), getCatalog()]);
  const brand = brandOf(info);
  const facets = catalog?.facets;
  return (
    <html lang="en-IN" className={`${serif.variable} ${sans.variable} ${grotesk.variable}`} style={brandColours(brand.colour)}>
      <body>
        <BagProvider>
          <AttributionKeeper />
          <div className="ticker" aria-hidden="true">
            <div className="ticker-track">
              {[0, 1].map((copy) => (
                <span key={copy} style={{ display: "inline-flex", gap: 48 }}>
                  {info?.demo && <span>Demo shop: orders here are not real</span>}
                  <span>{info?.shippingNote || "Free delivery across India"}</span>
                  <span>{info?.returnsNote || "Free size exchange"}</span>
                  <span>Members get points on every piece they keep</span>
                </span>
              ))}
            </div>
          </div>
          <Header brand={brand.name} tagline={[brand.line, brand.city].filter(Boolean).join(" · ")} sale={Boolean(facets?.sale)} categories={facets?.categories || []} />
          <main>{children}</main>
          <Footer info={info} sale={Boolean(facets?.sale)} />
          <AddedToast />
        </BagProvider>
      </body>
    </html>
  );
}
