import Link from "next/link";
import type { CSSProperties } from "react";
import { getCatalog, getInfo, siteUrl } from "@/lib/server";
import { ldJson, storeData } from "@/lib/seo";
import { ProductCard } from "@/components/ProductCard";
import { HeroLight } from "@/components/HeroLight";
import { backdrop, occasionWords, rupees, photo } from "@/lib/format";
import { brandOf } from "@/lib/brand";
import { getShowcase, ringOfLooks } from "@/lib/showcase";
import { HeroRing } from "@/components/HeroRing";
import { HangerRail } from "@/components/HangerRail";
import { TryTheLook } from "@/components/TryTheLook";

export const revalidate = 60;

// Hidden for now (9 Dec 2026): the owner found "Try the look" confusing on the home page. Set true to bring it back.
const SHOW_TRY_THE_LOOK = false;

export default async function Home() {
  const [catalog, info, showcase] = await Promise.all([getCatalog({ sort: "new", group: "1" }), getInfo(), getShowcase()]);
  const styles = catalog?.styles || [];
  const inStock = styles.filter((style) => style.inStock);
  const rail = inStock.filter((style) => style.images[0]).slice(0, 3);
  const newIn = inStock.slice(0, 8);
  const onSale = inStock.filter((style) => style.listPaise > 0).slice(0, 4);
  // Each mood card wears a photo of a piece for it, never the same piece twice: the pieces the owner
  // leads with (Settings > Website) first, in her order, then any other piece in stock, newest first,
  // so every mood with a piece in stock has a photo.
  const lead = info?.heroFirst || [];
  const leadRank = (code: string) => (lead.includes(code) ? lead.indexOf(code) : lead.length);
  const photoPool = inStock.filter((style) => style.images[0]).sort((a, b) => leadRank(a.code) - leadRank(b.code));
  const usedPhotos = new Set<string>();
  const moodPhoto: Record<string, string> = {};
  // The 4 moods with the most pieces in stock (a mood with one piece is a thin page to land on).
  const moodCount = (occasion: string) => inStock.filter((style) => style.occasion.includes(occasion)).length;
  const topMoods = [...(catalog?.facets.occasions || [])].filter((occasion) => moodCount(occasion) > 0).sort((a, b) => moodCount(b) - moodCount(a)).slice(0, 4);
  for (const occasion of topMoods) {
    const pick = photoPool.find((style) => style.occasion.includes(occasion) && !usedPhotos.has(style.code));
    if (!pick) continue;
    usedPhotos.add(pick.code);
    moodPhoto[occasion] = pick.images[0];
  }
  const occasions = topMoods.sort((a, b) => Number(Boolean(moodPhoto[b])) - Number(Boolean(moodPhoto[a])));
  const wa = (info?.whatsapp || "").replace(/\D/g, "");
  const phoneDigits = (info?.phone || info?.whatsapp || "").replace(/[^\d+]/g, "");
  const directions = info?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(info.address)}` : "";
  const { name: brand, line, city, about } = brandOf(info);

  const heroText = (
    <>
      <h1>
        <span className="line">
          <span>Dressed for</span>
        </span>
        <span className="line">
          <span>
            <em>wherever tonight goes.</em>
          </span>
        </span>
      </h1>
      <p className="lead">{about || `${line} picked piece by piece at our ${city ? `${city} ` : ""}store, ready to wear from head to toe.`}</p>
      {/* One button; the shop's promises are said once, in the strip at the very top. */}
      <div className="hero-ctas">
        <Link className="btn dark" href="/shop?sort=new">
          Shop new in <span aria-hidden="true">→</span>
        </Link>
      </div>
    </>
  );

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(storeData(siteUrl(), info, { name: brand, city, about })) }} />
      {showcase.looks.length > 0 ? (
        <HeroRing note={`${inStock.length} ${inStock.length === 1 ? "piece" : "pieces"} on the rail`} text={heroText} figures={ringOfLooks(showcase.hero)} />
      ) : (
        <HeroLight
          note={`${inStock.length} ${inStock.length === 1 ? "piece" : "pieces"} on the rail`}
          text={heroText}
          rail={
            <div className="rail-stage" aria-label="On the rail now">
              <div className="rail" />
              <div className="rail-items">
                {rail.map((style) => (
                  <Link key={style.code} className="rail-item" href={`/p/${style.slug}`} style={{ "--bg": backdrop(style.code) } as CSSProperties}>
                    <div className="hook" />
                    <div className="photo">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photo(style.images[0], 640)} alt={style.imageAlt || style.name} />
                    </div>
                  </Link>
                ))}
              </div>
              {rail[0] && (
                <Link className="rail-tag" href={`/p/${rail[0].slug}`}>
                  <span className="small muted">Just in</span>
                  <b>{rail[0].name}</b>
                  {rupees(rail[0].pricePaise)}
                </Link>
              )}
            </div>
          }
        />
      )}

      <HangerRail pieces={showcase.rail} promises={[]} brand={brand} />
      {SHOW_TRY_THE_LOOK && showcase.looks.length > 0 && <TryTheLook looks={showcase.looks} city={city} />}

      {occasions.length > 0 && (
        <section className="block moods" id="moods">
          <div className="wrap">
            <div className="sec-head">
              <div>
                <div className="eyebrow">Shop by mood</div>
                <h2>
                  Where are you <em>going?</em>
                </h2>
              </div>
            </div>
            <div className="mood-row">
              {occasions.map((occasion) => {
                const words = occasionWords(occasion);
                const pic = moodPhoto[occasion];
                return (
                  <Link key={occasion} className={`mood${pic ? " has-photo" : ""}`} href={`/shop?occasion=${encodeURIComponent(occasion)}`}>
                    {pic && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={photo(pic, 640)} alt="" loading="lazy" />
                    )}
                    <div className="mood-text">
                      <h3>{words.title}</h3>
                      <span>{words.line}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        </section>
      )}

      <section className="block">
        <div className="wrap">
          <div className="sec-head">
            <div>
              <div className="eyebrow">This week</div>
              <h2>
                New on <em>the rail</em>
              </h2>
            </div>
            <Link className="btn ghost" href="/shop?sort=new">
              See everything
            </Link>
          </div>
          {newIn.length ? (
            <div className="grid">
              {newIn.map((style, index) => (
                <ProductCard key={style.code} style={style} priority={index < 4} />
              ))}
            </div>
          ) : (
            <p className="empty">The new collection is on its way. Come back soon.</p>
          )}
        </div>
      </section>

      {onSale.length > 0 && (
        <section className="block" style={{ paddingTop: 0 }}>
          <div className="wrap">
            <div className="sec-head">
              <div>
                <div className="eyebrow">Last pieces</div>
                <h2>
                  Marked <em>down</em>
                </h2>
              </div>
              <Link className="btn ghost" href="/shop?sale=1">
                The whole sale
              </Link>
            </div>
            <div className="grid">
              {onSale.map((style) => (
                <ProductCard key={style.code} style={style} />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* The fitting room, the members' circle and the Instagram strip live in the menu and the footer, so
          the home page stays short on a phone: the looks, the rail, moods, what is new, the store. */}
      <section className="block" style={{ paddingTop: 0 }}>
        <div className="wrap center visit">
          <div className="eyebrow">Come and try it on</div>
          <h2 style={{ fontSize: "clamp(30px, 4vw, 48px)", margin: "10px 0" }}>
            {brand}
            {city && (
              <>
                , <em>{city}</em>
              </>
            )}
          </h2>
          {info?.address && <p className="muted">{info.address}</p>}
          {info?.storeHours && (
            <p className="visit-hours">
              <b>Open</b> {info.storeHours}
            </p>
          )}
          <div className="visit-ctas">
            {directions && (
              <a className="btn dark" href={directions} target="_blank" rel="noopener">
                Get directions
              </a>
            )}
            {wa && (
              <a className="btn ghost" href={`https://wa.me/${wa}?text=${encodeURIComponent(`Hi ${brand}, I'd like to visit the store.`)}`} target="_blank" rel="noopener">
                WhatsApp us
              </a>
            )}
            {phoneDigits && (
              <a className="btn ghost" href={`tel:${phoneDigits}`}>
                Call the store
              </a>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
