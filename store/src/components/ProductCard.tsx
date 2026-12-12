import Link from "next/link";
import type { CSSProperties } from "react";
import type { Style } from "@/lib/types";
import { gaItem } from "@/lib/analytics";
import { backdrop, rupees, swatch, photo, isFreeSize } from "@/lib/format";

/**
 * The grid's stock note, kept for when it is true news: "Last one", or "Last size: M" when one size is
 * left. "Only a few left" stays on the piece's own page - in a small boutique nearly every piece is a
 * few, and the same words on every card would read as noise.
 */
export function stockWords(style: Style): string {
  const left = style.sizes.filter((size) => size.inStock);
  if (!style.inStock || left.length !== 1) return "";
  const [only] = left;
  if (only.last) return "Last one";
  return isFreeSize(only.size) ? "" : `Last size: ${only.size}`;
}

/** A style in a grid: photo on its backdrop, what is special about it, name, colour and price. */
export function ProductCard({ style, priority = false }: { style: Style; priority?: boolean }) {
  // One badge a card, the most telling: sold out or coming soon, then a price cut, then new; the
  // stock note ("Last one") only on a card with none of those, so no badge is on every card at once.
  const tag = !style.inStock ? (style.preorder ? "Coming soon" : "Sold out") : style.offPct > 0 ? `${style.offPct}% off` : style.isNew ? "New" : "";
  const tagTone = !style.inStock ? "" : style.offPct > 0 ? " wine" : " gold";
  const stock = tag ? "" : stockWords(style);
  return (
    <Link
      className={`card${style.inStock ? "" : " out"}`}
      href={`/p/${style.slug}`}
      style={{ "--bg": backdrop(style.code) } as CSSProperties}
      data-ga-item={JSON.stringify(gaItem({ code: style.code, name: style.name, category: style.category, colour: style.colour, pricePaise: style.pricePaise }))}
    >
      <div className="frame">
        {style.images[0] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo(style.images[0], 640)} alt={style.imageAlt || style.name} loading={priority ? "eager" : "lazy"} />
        ) : (
          <span className="none" aria-hidden="true">
            {style.name.charAt(0)}
          </span>
        )}
        <div className="tags">{tag && <span className={`tag${tagTone}`}>{tag}</span>}</div>
      </div>
      {/* Name and price side by side on a wide screen; stacked on a phone, so long names never squeeze. */}
      <div className="info">
        <div className="name">{style.name}</div>
        <div className="price">
          {style.listPaise > 0 && <s>{rupees(style.listPaise)}</s>}
          {rupees(style.pricePaise)}
        </div>
        <div className="sub">
          {style.colour && <span className="swatch" style={{ "--sw": swatch(style.colour) } as CSSProperties} />}
          <span className="sub-colour">{style.colour || style.category}</span>
          {stock && <span className="low">{stock}</span>}
        </div>
      </div>
    </Link>
  );
}
