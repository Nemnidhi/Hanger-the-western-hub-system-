import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getInfo, getStyle, siteUrl } from "@/lib/server";
import { ProductCard } from "@/components/ProductCard";
import { Gallery } from "@/components/Gallery";
import { BuyBox } from "@/components/BuyBox";
import { ShareButton } from "@/components/ShareButton";
import { rupees, titleCase } from "@/lib/format";
import { brandOf } from "@/lib/brand";
import { getShowcase, ringCount, ringOfPiece } from "@/lib/showcase";
import { ReadMore } from "@/components/ReadMore";
import { returnsLine, shippingLine } from "@/lib/policy";
import { breadcrumbs, ldJson, offerTerms } from "@/lib/seo";
import { gaItem } from "@/lib/analytics";
import { TrackView } from "@/components/Track";

export const revalidate = 60;

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ size?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const data = await getStyle(slug);
  if (!data) return { title: "Not found" };
  const { style } = data;
  const description = (style.description || `${style.name} in ${style.colour || style.category}.`).slice(0, 160);
  return {
    title: style.name,
    description,
    alternates: { canonical: `/p/${style.slug}` },
    openGraph: { title: style.name, description, images: style.images.slice(0, 1), type: "website" },
  };
}

export default async function ProductPage({ params, searchParams }: Props) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const [data, info] = await Promise.all([getStyle(slug), getInfo()]);
  if (!data) notFound();
  const { style, pairs, sizeChart } = data;
  const brand = brandOf(info).name;
  // The piece's model photos staff chose, standing in a ring that turns: the gallery's first slide.
  const look = (await getShowcase(style.code)).looks.find((row) => row.key === style.code && ringCount(row) > 1);

  // Google's product data: one offer per size, in stock or not, with the delivery and exchange terms.
  const terms = offerTerms(info);
  const crumbs = breadcrumbs(siteUrl(), [
    { name: "Shop", path: "/shop" },
    { name: titleCase(style.category), path: `/shop?category=${encodeURIComponent(style.category)}` },
    { name: style.name, path: `/p/${style.slug}` },
  ]);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    name: style.name,
    description: style.description || style.name,
    productGroupID: style.code,
    brand: { "@type": "Brand", name: brand },
    variesBy: ["https://schema.org/size"],
    image: style.images,
    url: `${siteUrl()}/p/${style.slug}`,
    hasVariant: style.sizes.map((size) => ({
      "@type": "Product",
      sku: size.code,
      name: `${style.name} - ${size.size}`,
      size: size.size,
      color: style.colour || undefined,
      material: style.fabric || undefined,
      image: style.images[0],
      offers: {
        "@type": "Offer",
        url: `${siteUrl()}/p/${style.slug}?size=${encodeURIComponent(size.size)}`,
        priceCurrency: "INR",
        price: (size.pricePaise / 100).toFixed(2),
        availability: size.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        itemCondition: "https://schema.org/NewCondition",
        ...terms,
      },
    })),
  };

  // The fitting room opens with this piece on the form and what the staff pair it with.
  const lookCodes = [style.code, ...pairs.filter((pair) => pair.part !== style.part).map((pair) => pair.code)].slice(0, 3).join(",");
  const canTry = ["dress", "top", "bottom", "layer"].includes(style.part) && style.inStock;

  return (
    <div className="wrap">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(jsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(crumbs) }} />
      <TrackView item={gaItem({ code: style.code, name: style.name, category: style.category, colour: style.colour, pricePaise: style.pricePaise })} />
      <nav className="small muted crumbs" aria-label="Breadcrumb">
        <Link href="/shop">Shop</Link> / <Link href={`/shop?category=${encodeURIComponent(style.category)}`}>{titleCase(style.category)}</Link> / {style.name}
      </nav>
      <div className="pdp">
        <Gallery code={style.code} images={style.images} alt={style.imageAlt || style.name} name={style.name} ring={look ? ringOfPiece(look) : undefined} />
        <div>
          <div className="eyebrow">
            {titleCase(style.category)}
            {style.isNew ? " · New" : ""}
          </div>
          <div className="title-row">
            <h1>{style.name}</h1>
            <ShareButton path={`/p/${style.slug}`} name={style.name} price={rupees(style.pricePaise)} brand={info?.brandName || ""} />
          </div>
          <div className="big-price">
            {rupees(style.pricePaise)}
            {style.listPaise > 0 && <s>{rupees(style.listPaise)}</s>}
            {style.offPct > 0 && <span className="tag wine">{style.offPct}% off</span>}
          </div>
          <div className="small muted">Price includes GST</div>
          <BuyBox style={style} sizeChart={sizeChart} startSize={query.size || ""} whatsapp={info?.whatsapp || ""} shippingNote={info?.shippingNote || ""} />
          {canTry && (
            <Link className="try-on" href={`/fitting-room?look=${lookCodes}`}>
              <span aria-hidden="true">✦</span> Put it on the form with what goes with it <span aria-hidden="true">→</span>
            </Link>
          )}
          <div className="notes">
            <div>
              <span aria-hidden="true">✦</span>
              <span>{shippingLine(info)}</span>
            </div>
            <div>
              <span aria-hidden="true">✦</span>
              <span>{returnsLine(info)}</span>
            </div>
            {info?.loyalty.enabled && (
              <div>
                <span aria-hidden="true">✦</span>
                <span>Members earn points on this piece. Sign in with your WhatsApp number at checkout.</span>
              </div>
            )}
          </div>
          {style.description && <ReadMore text={style.description} />}
          <details className="pdp-more">
            <summary>Fabric, fit &amp; details</summary>
            {style.highlights.length > 0 && (
              <ul className="highlights">
                {style.highlights.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <p className="small muted">
              {[style.fabric && `Fabric: ${style.fabric}`, style.fit && `Fit: ${style.fit}`, style.pattern && `Pattern: ${style.pattern}`, `Style code ${style.code}`].filter(Boolean).join(" · ")}
            </p>
          </details>
        </div>
      </div>
      {pairs.length > 0 && (
        <section className="block" style={{ paddingTop: 0 }}>
          <div className="sec-head">
            <div>
              <div className="eyebrow">Wear it with</div>
              <h2>
                Finish <em>the look</em>
              </h2>
            </div>
            {canTry && (
              <Link className="btn ghost" href={`/fitting-room?look=${lookCodes}`}>
                See it together in the fitting room
              </Link>
            )}
          </div>
          <div className="grid">
            {pairs.map((pair) => (
              <ProductCard key={pair.code} style={pair} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
