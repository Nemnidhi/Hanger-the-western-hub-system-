"use client";

import Link from "next/link";
import { useState, type CSSProperties } from "react";
import type { DesignColour, Style } from "@/lib/types";
import { gaItem } from "@/lib/analytics";
import { backdrop, rupees, swatch, photo, isFreeSize } from "@/lib/format";

/**
 * The grid's stock note, kept for when it is true news: "Last one", or "Last size: M" when one size is
 * left. "Only a few left" stays on the piece's own page - in a small boutique nearly every piece is a
 * few, and the same words on every card would read as noise.
 */
export function stockWords(style: Pick<Style, "inStock" | "sizes">): string {
  const left = style.sizes.filter((size) => size.inStock);
  if (!style.inStock || left.length !== 1) return "";
  const [only] = left;
  if (only.last) return "Last one";
  return isFreeSize(only.size) ? "" : `Last size: ${only.size}`;
}

// Dots shown on a card before "+2": past this many the row would wrap on a phone.
const DOTS = 5;

/**
 * A piece in a grid: photo on its backdrop, what is special about it, name, colour and price. A design
 * in several colours is one card with a dot a colour under it (the rail's rule: one article, its
 * colours inside): a dot shows that colour's photo and price, and the card then opens that colour.
 */
export function ProductCard({ style, priority = false }: { style: Style; priority?: boolean }) {
  const colours: DesignColour[] = style.variants && style.variants.length > 1 ? style.variants : [];
  const [chosen, setChosen] = useState(0);
  const shown: DesignColour = colours[chosen] || style;
  // One badge a card, the most telling: sold out or coming soon, then a price cut, then new; the
  // stock note ("Last one") only on a card with none of those, so no badge is on every card at once.
  const tag = !shown.inStock ? (shown.preorder ? "Coming soon" : "Sold out") : shown.offPct > 0 ? `${shown.offPct}% off` : shown.isNew ? "New" : "";
  const tagTone = !shown.inStock ? "" : shown.offPct > 0 ? " wine" : " gold";
  const stock = tag ? "" : stockWords(shown);
  return (
    <div className={`card${shown.inStock ? "" : " out"}`} style={{ "--bg": backdrop(style.code) } as CSSProperties}>
      <Link
        className="card-link"
        href={`/p/${shown.slug}`}
        data-ga-item={JSON.stringify(gaItem({ code: shown.code, name: shown.name, category: style.category, colour: shown.colour, pricePaise: shown.pricePaise }))}
      >
        <div className="frame">
          {shown.images[0] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photo(shown.images[0], 640)} alt={shown.imageAlt || shown.name} loading={priority ? "eager" : "lazy"} />
          ) : (
            <span className="none" aria-hidden="true">
              {shown.name.charAt(0)}
            </span>
          )}
          <div className="tags">{tag && <span className={`tag${tagTone}`}>{tag}</span>}</div>
        </div>
        {/* Name and price side by side on a wide screen; stacked on a phone, so long names never squeeze. */}
        <div className="info">
          <div className="name">{shown.name}</div>
          <div className="price">
            {shown.listPaise > 0 && <s>{rupees(shown.listPaise)}</s>}
            {rupees(shown.pricePaise)}
          </div>
          <div className="sub">
            {shown.colour && !colours.length && <span className="swatch" style={{ "--sw": swatch(shown.colour) } as CSSProperties} />}
            <span className="sub-colour">{colours.length ? `${shown.colour || style.category} · ${colours.length} colours` : shown.colour || style.category}</span>
            {stock && <span className="low">{stock}</span>}
          </div>
        </div>
      </Link>
      {colours.length > 0 && (
        <div className="card-colours" role="group" aria-label={`${style.name} comes in ${colours.length} colours`}>
          {colours.slice(0, DOTS).map((colour, index) => (
            <button
              key={colour.code}
              type="button"
              className={`dot${index === chosen ? " on" : ""}${colour.inStock ? "" : " gone"}`}
              style={{ "--sw": swatch(colour.colour) } as CSSProperties}
              aria-label={`${colour.colour || colour.code}${colour.inStock ? "" : colour.preorder ? ", coming soon" : ", sold out"}`}
              aria-pressed={index === chosen}
              title={colour.colour}
              onClick={() => setChosen(index)}
              onMouseEnter={() => setChosen(index)}
            />
          ))}
          {colours.length > DOTS && (
            <Link className="more" href={`/p/${shown.slug}`} aria-label={`See all ${colours.length} colours`}>
              +{colours.length - DOTS}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
