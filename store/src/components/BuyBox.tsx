"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useBag } from "@/lib/bag";
import { swatch, isFreeSize, sizeName, sizeWithWord, rupees } from "@/lib/format";
import type { SizeChart, Style } from "@/lib/types";
import { SizeChartTable } from "./SizeChartTable";

const SIZING_WORDS: Record<string, string> = { runs_small: "Runs small: take one size up.", runs_large: "Runs large: take one size down." };

/** "3 to 7 days" in the shipping note, as the dates it means from today: "Thu 11 Dec - Mon 15 Dec". */
export function deliveryWindow(note: string, from = new Date()): string {
  const match = note.match(/(\d{1,2})\s*(?:to|-|–)\s*(\d{1,2})\s*(?:working\s+|business\s+)?days/i);
  if (!match) return "";
  const [low, high] = [Number(match[1]), Number(match[2])];
  if (!(low > 0 && high >= low && high <= 30)) return "";
  const day = (add: number) => new Date(from.getTime() + add * 86400000).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return `${day(low)} - ${day(high)}`;
}

/** Pick a size (only sizes in stock online), see the size chart, add to the bag. */
export function BuyBox({ style, sizeChart, startSize, whatsapp = "", shippingNote = "" }: { style: Style; sizeChart: SizeChart | null; startSize: string; whatsapp?: string; shippingNote?: string }) {
  const { add } = useBag();
  const startsIn = style.sizes.find((size) => size.size === startSize.toUpperCase() && size.inStock);
  const [chosen, setChosen] = useState(startsIn?.code || (style.sizes.filter((size) => size.inStock).length === 1 ? style.sizes.find((size) => size.inStock)!.code : ""));
  const [chart, setChart] = useState(false);
  const [nudge, setNudge] = useState(false);
  const size = style.sizes.find((row) => row.code === chosen);
  // Every size a free size: no size chart, nothing to choose between.
  const oneSize = style.sizes.length > 0 && style.sizes.every((row) => isFreeSize(row.size));
  const reserveNumber = whatsapp.replace(/\D/g, "");
  useEffect(() => setNudge(false), [chosen]);

  // Delivery dates are worked out in the browser, so a page cached yesterday never shows yesterday's dates.
  const [arrives, setArrives] = useState("");
  useEffect(() => setArrives(deliveryWindow(shippingNote)), [shippingNote]);

  // On a phone, from the first scroll, a bar with the price and Add to bag stays at the bottom of the
  // screen whenever the main Add to bag button is not in view (not reached yet, or scrolled past).
  const mainButton = useRef<HTMLDivElement>(null);
  const sizesRef = useRef<HTMLDivElement>(null);
  const [buttonInView, setButtonInView] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const node = mainButton.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(([entry]) => setButtonInView(entry.isIntersecting), { threshold: 0 });
    watch.observe(node);
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      watch.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  const pinned = scrolled && !buttonInView;

  const askText = `Hi, I have a question about ${style.name} (${style.code})${size ? (isFreeSize(size.size) ? " in free size" : ` in size ${size.size}`) : ""}.`;
  const stockLine = size?.last ? `Last one${isFreeSize(size.size) ? "" : ` in ${size.size}`}` : size?.few ? `Only a few left${isFreeSize(size.size) ? "" : ` in ${size.size}`}` : "";

  const addToBag = () => {
    if (!size) {
      setNudge(true);
      sizesRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    add({ skuCode: size.code, slug: style.slug, name: style.name, size: size.size, colour: style.colour, image: style.images[0] || "", pricePaise: size.pricePaise });
  };

  return (
    <div>
      {style.colour && (
        <div className="colour-row">
          <span className="swatch" style={{ "--sw": swatch(style.colour) } as CSSProperties} />
          <span>
            <b style={{ textTransform: "capitalize" }}>{style.colour}</b>
            {style.fabric ? ` · ${style.fabric}` : ""}
          </span>
        </div>
      )}
      <div className="size-head">
        <b>{size ? sizeWithWord(size.size) : oneSize ? "Free size: one size fits most" : "Choose your size"}</b>
        {sizeChart && !oneSize ? (
          <button className="link small" onClick={() => setChart(true)}>
            Size guide
          </button>
        ) : (
          <Link className="link small" href="/size-guide">
            Size guide
          </Link>
        )}
      </div>
      <div className="sizes" role="radiogroup" aria-label="Size" ref={sizesRef}>
        {style.sizes.map((row) => (
          <button key={row.code} role="radio" aria-checked={row.code === chosen} className={`size${row.code === chosen ? " on" : ""}`} disabled={!row.inStock && !style.preorder} onClick={() => setChosen(row.code)} title={row.inStock || style.preorder ? "" : "Sold out in this size"}>
            {sizeName(row.size)}
          </button>
        ))}
      </div>
      <div className="small" style={{ minHeight: 22 }}>
        {stockLine ? <span className="low">{stockLine}</span> : SIZING_WORDS[style.sizing] ? <span className="muted">{SIZING_WORDS[style.sizing]}</span> : null}
        {nudge && <span className="low">Choose a size first.</span>}
      </div>
      <div ref={mainButton} style={{ display: "grid", gap: 10, marginTop: 12 }}>
        {style.preorder ? (
          <>
            <p className="small muted" style={{ margin: 0 }}>
              Coming soon: this piece is on its way to the shop. Message us to reserve yours{size ? ` in ${size.size}` : ""}.
            </p>
            {reserveNumber ? (
              <a className="btn wine block" href={`https://wa.me/${reserveNumber}?text=${encodeURIComponent(`Hi, I'd like to reserve ${style.name} (${style.code})${size ? (isFreeSize(size.size) ? " in free size" : ` in size ${size.size}`) : ""}.`)}`} target="_blank" rel="noopener noreferrer">
                DM to reserve on WhatsApp
              </a>
            ) : (
              <button className="btn wine block" disabled>
                Coming soon
              </button>
            )}
          </>
        ) : (
          <button className="btn wine block" onClick={addToBag} disabled={!style.inStock}>
            {style.inStock ? "Add to bag" : "Sold out"}
          </button>
        )}
        {reserveNumber && !style.preorder && (
          <a className="btn ghost block ask-wa" href={`https://wa.me/${reserveNumber}?text=${encodeURIComponent(askText)}`} target="_blank" rel="noopener noreferrer">
            Ask about this piece on WhatsApp
          </a>
        )}
        {arrives && style.inStock && !style.preorder && (
          <p className="small arrives">
            Delivery by <b>{arrives}</b> <span className="muted">· exact date once it ships</span>
          </p>
        )}
      </div>
      {pinned && style.inStock && !style.preorder && (
        <div className="buy-bar" role="region" aria-label="Add to bag">
          <div className="buy-bar-text">
            <b>{style.name}</b>
            <span>
              {rupees(size?.pricePaise || style.pricePaise)}
              {size ? ` · ${sizeName(size.size)}` : ""}
            </span>
          </div>
          {reserveNumber && (
            <a className="buy-bar-wa" href={`https://wa.me/${reserveNumber}?text=${encodeURIComponent(askText)}`} target="_blank" rel="noopener noreferrer" aria-label="Ask on WhatsApp">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path fill="currentColor" d="M12 2a9.9 9.9 0 0 0-8.5 15l-1.4 5 5.1-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Z" />
              </svg>
            </a>
          )}
          <button className="btn wine" onClick={addToBag}>
            {size ? "Add to bag" : "Choose size"}
          </button>
        </div>
      )}
      {chart && sizeChart && !oneSize && (
        <div className="dialog-back" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setChart(false)}>
          <div className="dialog" role="dialog" aria-modal="true" aria-label="Size chart">
            <h2>Size chart</h2>
            <SizeChartTable chart={sizeChart} highlight={size?.size || ""} />
            <button className="btn ghost" style={{ marginTop: 16 }} onClick={() => setChart(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
