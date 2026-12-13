import type { Metadata } from "next";
import Link from "next/link";
import { getCatalog, getInfo, siteUrl } from "@/lib/server";
import { brandOf } from "@/lib/brand";
import { ProductCard } from "@/components/ProductCard";
import { SortSelect } from "@/components/SortSelect";
import { occasionWords, titleCase } from "@/lib/format";
import { deliveryWords } from "@/lib/policy";
import { gaItem } from "@/lib/analytics";
import { TrackList } from "@/components/Track";
import { breadcrumbs, ldJson } from "@/lib/seo";

export const revalidate = 60;

type Params = { category?: string; size?: string; occasion?: string; sale?: string; sort?: string };

export async function generateMetadata({ searchParams }: { searchParams: Promise<Params> }): Promise<Metadata> {
  const params = await searchParams;
  const title = params.sale ? "Sale" : params.category ? titleCase(params.category) : params.occasion ? `${occasionWords(params.occasion).title} outfits` : "Shop all";
  const info = await getInfo();
  const { name, line, city } = brandOf(info);
  return { title, description: `${title}: ${line.toLowerCase()} from ${[name, city].filter(Boolean).join(", ")}. ${deliveryWords(info)}.`, alternates: { canonical: params.category ? `/shop?category=${params.category}` : "/shop" } };
}

export default async function Shop({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const catalog = await getCatalog({ category: params.category, size: params.size, occasion: params.occasion, sale: params.sale, sort: params.sort, group: "1" });
  const styles = catalog?.styles || [];
  const facets = catalog?.facets;
  const link = (changes: Partial<Params>) => {
    const next = new URLSearchParams(Object.entries({ ...params, ...changes }).filter((entry): entry is [string, string] => Boolean(entry[1])));
    const text = next.toString();
    return text ? `/shop?${text}` : "/shop";
  };
  const heading = params.sale ? "Sale" : params.category ? titleCase(params.category) : params.occasion ? occasionWords(params.occasion).title : "Shop all";

  return (
    <div className="wrap">
      {params.category && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(breadcrumbs(siteUrl(), [{ name: "Shop", path: "/shop" }, { name: heading, path: `/shop?category=${encodeURIComponent(params.category)}` }])) }} />}
      <TrackList id={params.category || params.occasion || (params.sale ? "sale" : "shop")} name={heading} items={styles.map((style) => gaItem({ code: style.code, name: style.name, category: style.category, colour: style.colour, pricePaise: style.pricePaise }))} />
      <div className="shop-head">
        <div className="eyebrow">
          {styles.length} {styles.length === 1 ? "design" : "designs"}
        </div>
        <h1>{params.sale ? <em>{heading}</em> : heading}</h1>
      </div>
      <div className="filters" aria-label="Filters">
        <Link className={`chip${!params.category ? " on" : ""}`} href={link({ category: undefined })}>
          Everything
        </Link>
        {facets?.categories.map((category) => (
          <Link key={category} className={`chip${params.category === category ? " on" : ""}`} href={link({ category: params.category === category ? undefined : category })}>
            {titleCase(category)}
          </Link>
        ))}
        {facets?.sale && (
          <Link className={`chip${params.sale ? " on" : ""}`} href={link({ sale: params.sale ? undefined : "1" })}>
            Sale
          </Link>
        )}
      </div>
      <div className="filters">
        {/* "In my size" only when there is more than one size to choose between (or one is chosen). */}
        {((facets?.sizes.length || 0) > 1 || params.size) && <span className="small muted">In my size:</span>}
        {((facets?.sizes.length || 0) > 1 || params.size ? facets?.sizes || [] : []).map((size) => (
          <Link key={size} className={`chip${params.size === size ? " on" : ""}`} href={link({ size: params.size === size ? undefined : size })}>
            {size}
          </Link>
        ))}
        {facets?.occasions.length ? <span className="small muted for-label">For:</span> : null}
        {facets?.occasions.map((occasion) => (
          <Link key={occasion} className={`chip${params.occasion === occasion ? " on" : ""}`} href={link({ occasion: params.occasion === occasion ? undefined : occasion })}>
            {occasionWords(occasion).title}
          </Link>
        ))}
        <span className="spacer" />
        <SortSelect value={params.sort || "new"} />
      </div>
      {styles.length ? (
        <div className="grid" style={{ paddingBottom: 60 }}>
          {styles.map((style, index) => (
            <ProductCard key={style.code} style={style} priority={index < 4} />
          ))}
        </div>
      ) : (
        <div className="empty">
          <p>Nothing here in that combination right now.</p>
          <Link className="btn ghost" href="/shop">
            See everything
          </Link>
        </div>
      )}
    </div>
  );
}
