"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { hangPhoto, seeThrough, type Look, type RailPiece } from "@/lib/showcase";
import { useBag } from "@/lib/bag";
import { photo as sizedPhoto, rupees, sizeShort, sizeWithWord } from "@/lib/format";
import "./showcase.css";

// Try the Look: the looks stand in a row in a white studio, the one in front sharp and the rest
// further back, softer and smaller, as if in the fog. Drag (or scroll sideways) to walk through them;
// pins on the look in front name its pieces. Beside it, "In this look": every piece with its sizes,
// to add one piece or the whole look. A piece opens big, its pieces floating on an arc.

const PER_SCREEN = 7;
const AUTOPLAY_MS = 6500;
const PIN_AT: Record<RailPiece["part"], { x: number; y: number }> = {
  dress: { x: 0.5, y: 0.42 },
  top: { x: 0.47, y: 0.33 },
  layer: { x: 0.35, y: 0.37 },
  bottom: { x: 0.55, y: 0.67 },
  other: { x: 0.64, y: 0.52 },
};

const inStockSizes = (piece: RailPiece) => piece.sizes.filter((size) => size.inStock);
const wrap = (value: number, total: number) => ((value % total) + total) % total;
const pad = (value: number) => String(value).padStart(2, "0");

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

export function TryTheLook({ looks, city }: { looks: Look[]; city?: string }) {
  const n = looks.length;
  // Fewer looks than fill the studio: the row repeats (each repeat in the look's next photo).
  const slots = n >= PER_SCREEN ? n : n * Math.ceil(PER_SCREEN / Math.max(1, n));
  const [stageRef, stage] = useSize<HTMLDivElement>();
  const figures = useRef<(HTMLButtonElement | null)[]>([]);
  const cursor = useRef<HTMLDivElement>(null);
  const pos = useRef(0);
  const target = useRef(0);
  const drag = useRef<{ x: number; start: number; last: number; t: number; v: number; moved: boolean } | null>(null);
  const [slot, setSlot] = useState(0);
  const [settled, setSettled] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [cursorLabel, setCursorLabel] = useState("Drag");
  const [sizes, setSizes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState<number | null>(null);
  const { add } = useBag();

  const current = wrap(slot, slots) % Math.max(1, n);
  const look = looks[current];
  const phone = stage.w < 700;
  const figH = stage.h * (phone ? 0.9 : 0.94);
  const figW = figH * 0.8;
  const gap = phone ? stage.w * 0.44 : Math.min(stage.w * 0.2, figW * 0.62);

  // The studio: every frame, place each figure by how far it is from the front.
  useEffect(() => {
    if (!n) return;
    let frame = 0;
    let last = NaN;
    let calm = true;
    const tick = () => {
      if (!drag.current) pos.current += (target.current - pos.current) * 0.1;
      const p = pos.current;
      for (let k = 0; k < slots; k++) {
        const element = figures.current[k];
        if (!element) continue;
        let d = wrap(k - p, slots);
        if (d > slots / 2) d -= slots;
        const a = Math.min(Math.abs(d), 3.4);
        element.style.transform = `translateX(calc(-50% + ${(d * gap).toFixed(1)}px)) translateY(${(-a * stage.h * 0.05).toFixed(1)}px) scale(${(1 - a * 0.15).toFixed(4)})`;
        element.style.filter = a < 0.02 ? "none" : `blur(${(Math.pow(a, 1.15) * 4.6).toFixed(2)}px)`;
        element.style.opacity = Math.abs(d) > 3.3 ? "0" : (1 - a * 0.24).toFixed(3);
        element.style.zIndex = String(100 - Math.round(a * 10));
      }
      const nearest = Math.round(p);
      if (nearest !== last) {
        last = nearest;
        setSlot(nearest);
      }
      const still = !drag.current && Math.abs(target.current - p) < 0.01;
      if (still !== calm) {
        calm = still;
        setSettled(still);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [n, slots, gap, stage.h]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.35 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [stageRef]);

  const goTo = useCallback((next: number) => {
    target.current = next;
    setNotice("");
  }, []);
  const step = useCallback((direction: number) => goTo(Math.round(target.current) + direction), [goTo]);
  const toLook = (index: number) => {
    // The nearest slot that shows this look.
    const base = Math.round(target.current);
    let best = base;
    let bestAway = Infinity;
    for (let k = base - slots; k <= base + slots; k++) {
      if (wrap(k, slots) % n !== index) continue;
      const away = Math.abs(k - base);
      if (away < bestAway) {
        best = k;
        bestAway = away;
      }
    }
    goTo(best);
  };

  // Autoplay walks on to the next look while the studio is in view and nobody is using it.
  const still = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const running = playing && visible && !paused && detail === null && !open && !still && n > 1;
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => step(1), AUTOPLAY_MS);
    return () => window.clearTimeout(timer);
  }, [running, slot, step]);

  // The keyboard: Escape closes a piece; arrows walk through the pieces, or the looks.
  useEffect(() => {
    if (!visible && detail === null) return;
    const keys = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && /input|textarea|select/i.test(event.target.tagName);
      if (typing) return;
      if (detail !== null) {
        const count = looks[current]?.pieces.length || 1;
        if (event.key === "Escape") setDetail(null);
        if (event.key === "ArrowRight") setDetail((detail + 1) % count);
        if (event.key === "ArrowLeft") setDetail((detail - 1 + count) % count);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [visible, detail, looks, current]);

  // Drag through the studio; a click without a drag picks a figure.
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, start: pos.current, last: event.clientX, t: event.timeStamp, v: 0, moved: false };
  };
  const moveCursor = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (cursor.current) cursor.current.style.transform = `translate(${event.clientX - box.left}px, ${event.clientY - box.top}px)`;
    const held = drag.current;
    if (!held) return;
    const dx = event.clientX - held.x;
    if (Math.abs(dx) > 6 && !held.moved) {
      held.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (!held.moved) return;
    pos.current = held.start - dx / gap;
    const dt = Math.max(1, event.timeStamp - held.t);
    held.v = (event.clientX - held.last) / dt;
    held.last = event.clientX;
    held.t = event.timeStamp;
  };
  const up = () => {
    const held = drag.current;
    drag.current = null;
    if (!held?.moved) return;
    target.current = Math.round(pos.current - (held.v * 220) / gap);
  };
  const wheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.shiftKey ? event.deltaY : 0;
    if (!sideways) return;
    target.current += sideways / (gap * 1.6);
    window.clearTimeout((wheel as unknown as { timer?: number }).timer);
    (wheel as unknown as { timer?: number }).timer = window.setTimeout(() => (target.current = Math.round(target.current)), 140);
  };

  const pickFigure = (k: number) => {
    if (drag.current?.moved) return;
    let d = wrap(k - pos.current, slots);
    if (d > slots / 2) d -= slots;
    if (Math.abs(d) < 0.5) setDetail(0);
    else goTo(Math.round(pos.current + d));
  };

  if (!look) return null;
  const pieceSize = (piece: RailPiece) => {
    const open = inStockSizes(piece);
    return sizes[piece.code] || (open.length === 1 ? open[0].code : "");
  };
  const total = look.pieces.reduce((sum, piece) => sum + (piece.sizes.find((size) => size.code === pieceSize(piece))?.pricePaise ?? piece.pricePaise), 0);
  const missing = look.pieces.filter((piece) => !pieceSize(piece));

  const addPiece = (piece: RailPiece, quiet = false) => {
    const size = piece.sizes.find((row) => row.code === pieceSize(piece));
    if (!size) {
      setOpen(piece.code);
      return false;
    }
    add({ skuCode: size.code, slug: piece.slug, name: piece.name, size: size.size, colour: piece.colour, image: piece.images[0] || "", pricePaise: size.pricePaise }, 1, quiet);
    setAdded((rows) => ({ ...rows, [piece.code]: true }));
    return true;
  };
  // A look that is one piece (a dress, a co-ord set) reads as that piece, not as "all 1 piece".
  const single = look.pieces.length === 1;
  const addAll = () => {
    if (missing.length) {
      setOpen(missing[0].code);
      setNotice(`Choose a size for the ${missing.map((piece) => piece.name.toLowerCase()).join(" and the ")} first.`);
      return;
    }
    for (const piece of look.pieces) addPiece(piece, true);
    setNotice(single ? `In your bag: ${look.pieces[0].name}, ${rupees(total)}.` : `The whole look is in your bag: ${look.pieces.length} pieces, ${rupees(total)}.`);
  };

  const pins = look.pieces.map((piece, index) => {
    const at = PIN_AT[piece.part] || PIN_AT.other;
    const twin = look.pieces.slice(0, index).filter((row) => row.part === piece.part).length;
    return { piece, index, x: at.x + twin * 0.14, y: at.y + twin * 0.08 };
  });
  const shown = detail !== null ? look.pieces[detail] : null;

  return (
    <section className="tl" aria-label="Try the look" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="tl-grid">
        <div className="tl-main">
          <header className="tl-head">
            <h2>
              Try the <em>look.</em>
            </h2>
            <p>
              {n} look{n > 1 ? "s" : ""}, styled head to toe at our {city ? `${city} ` : ""}store. Drag through them; tap a pin to see the piece.
            </p>
          </header>

          <div
            className={`tl-stage${settled ? " settled" : ""}`}
            ref={stageRef}
            onPointerDown={down}
            onPointerMove={moveCursor}
            onPointerUp={up}
            onPointerCancel={up}
            onWheel={wheel}
          >
            <div className="tl-floor" aria-hidden="true" />
            {Array.from({ length: slots }, (_, k) => {
              const row = looks[k % n];
              const photo = row.photos[Math.floor(k / n) % row.photos.length] || row.figure;
              return (
                <button
                  key={k}
                  type="button"
                  className="tl-figure"
                  ref={(element) => void (figures.current[k] = element)}
                  style={{ width: figW, height: figH }}
                  onClick={() => pickFigure(k)}
                  onPointerEnter={() => setCursorLabel(wrap(k, slots) === wrap(slot, slots) ? "View" : "Drag")}
                  aria-label={wrap(k, slots) === wrap(slot, slots) ? `${row.title}: see the pieces` : `Show the look: ${row.title}`}
                  tabIndex={k < n ? 0 : -1}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sizedPhoto(photo, 960)} alt={k < n ? `${row.title}, worn by a model` : ""} draggable={false} loading={k < 4 ? "eager" : "lazy"} />
                </button>
              );
            })}
            <div className="tl-fog" aria-hidden="true" />

            <div className="tl-pins" style={{ width: figW, height: figH }}>
              {pins.map(({ piece, index, x, y }) => (
                <button
                  key={piece.code}
                  type="button"
                  className="tl-pin"
                  style={{ left: `${x * 100}%`, top: `${y * 100}%`, "--d": `${0.1 + index * 0.12}s` } as CSSProperties}
                  onClick={(event) => {
                    event.stopPropagation();
                    setDetail(index);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  onPointerEnter={() => setCursorLabel("")}
                  aria-label={`${index + 1}: ${piece.name}`}
                >
                  <span>{index + 1}</span>
                  <i>{piece.name}</i>
                </button>
              ))}
            </div>

            <div className={`tl-cursor${cursorLabel ? "" : " hide"}`} ref={cursor} aria-hidden="true">
              <span>{cursorLabel}</span>
            </div>
          </div>

          <nav className="tl-timeline" aria-label="Looks">
            <button type="button" className="tl-step" aria-label="The look before" onClick={() => step(-1)}>
              ←
            </button>
            <ol>
              {looks.map((row, index) => (
                <li key={row.key} className={index === current ? "on" : ""}>
                  <button type="button" onClick={() => toLook(index)} aria-current={index === current ? "step" : undefined}>
                    <span className="tl-bar">
                      <i key={`${slot}-${running}`} className={running && index === current ? "run" : ""} style={{ animationDuration: `${AUTOPLAY_MS}ms` }} />
                    </span>
                    <span className="tl-no">{pad(index + 1)}</span>
                    {index === current && <span className="tl-name">{row.title}</span>}
                  </button>
                </li>
              ))}
            </ol>
            <button type="button" className="tl-step play" aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying(!playing)}>
              {playing ? "❚❚" : "▶"}
            </button>
            <button type="button" className="tl-step" aria-label="The next look" onClick={() => step(1)}>
              →
            </button>
          </nav>
        </div>

        <aside className="tl-panel" aria-live="polite">
          <div className="tl-panel-head">
            <span>In this look</span>
            {!single && <span>{look.pieces.length} pieces</span>}
          </div>
          <h3>{look.title}</h3>
          {look.occasion && <p className="tl-for">For {look.occasion}</p>}
          <ol className="tl-pieces">
            {look.pieces.map((piece, index) => {
              const openSizes = inStockSizes(piece);
              const chosen = pieceSize(piece);
              const expanded = open === piece.code;
              return (
                <li key={piece.code} className={expanded ? "open" : ""}>
                  <button type="button" className="tl-thumb" onClick={() => setDetail(index)} aria-label={`See the ${piece.name}`}>
                    <sup>{index + 1}</sup>
                    {piece.isNew && <em>New</em>}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img className={seeThrough(piece) ? "" : "blend"} src={sizedPhoto(hangPhoto(piece), 320)} alt="" />
                  </button>
                  <div className="tl-piece-text">
                    <span className="tl-code">{piece.code}</span>
                    <button type="button" className="tl-name-link" onClick={() => setDetail(index)}>
                      {piece.name}
                    </button>
                    <span className="tl-price">
                      {piece.listPaise > 0 && <s>{rupees(piece.listPaise)}</s>} {rupees(piece.pricePaise)}
                    </span>
                    {expanded && (
                      <div className="tl-sizes" role="radiogroup" aria-label={`Size of the ${piece.name}`}>
                        {openSizes.map((size) => (
                          <button
                            key={size.code}
                            type="button"
                            role="radio"
                            aria-checked={chosen === size.code}
                            className={chosen === size.code ? "on" : ""}
                            onClick={() => {
                              setSizes({ ...sizes, [piece.code]: size.code });
                              setNotice("");
                            }}
                          >
                            {sizeShort(size.size)}
                            {size.few && <i aria-label="few left">•</i>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className={`tl-plus${added[piece.code] ? " done" : ""}`}
                    aria-label={added[piece.code] ? `${piece.name} is in your bag` : chosen ? `Add the ${piece.name}, ${sizeWithWord(piece.sizes.find((size) => size.code === chosen)?.size || "").toLowerCase()}` : `Choose a size for the ${piece.name}`}
                    onClick={() => (chosen && expanded ? addPiece(piece) : chosen && openSizes.length === 1 ? addPiece(piece) : setOpen(expanded ? null : piece.code))}
                  >
                    {added[piece.code] ? "✓" : chosen && expanded ? "Add" : "+"}
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="tl-total">
            <div>
              <b>{single ? "The price" : "Complete the look"}</b>
              {!single && <span>All {look.pieces.length} pieces</span>}
            </div>
            <strong>{rupees(total)}</strong>
          </div>
          <button type="button" className="tl-add-all" onClick={addAll}>
            {single ? "Add to bag" : "Add full look to bag"} <span aria-hidden="true">→</span>
          </button>
          {notice && (
            <p className="tl-notice" role="status">
              {notice} {(notice.startsWith("The whole") || notice.startsWith("In your bag")) && <Link href="/bag">See your bag</Link>}
            </p>
          )}
          <p className="tl-fine">The model photo is made from our own photo of the piece; colours can look a little different on your screen.</p>
        </aside>
      </div>

      {shown && detail !== null && (
        <div className="tl-detail" role="dialog" aria-label={shown.name}>
          <button type="button" className="tl-close" onClick={() => setDetail(null)}>
            Close <span aria-hidden="true">✕</span>
          </button>
          <div className="tl-detail-text">
            <span className="tl-count">
              {pad(detail + 1)} / {pad(look.pieces.length)}
            </span>
            <h3>{shown.name}</h3>
            <p className="tl-detail-price">
              {shown.listPaise > 0 && <s>{rupees(shown.listPaise)}</s>} {rupees(shown.sizes.find((size) => size.code === pieceSize(shown))?.pricePaise ?? shown.pricePaise)}
            </p>
            <span className="tl-label">Size</span>
            <div className="tl-size-grid">
              {shown.sizes.map((size) => (
                <button
                  key={size.code}
                  type="button"
                  disabled={!size.inStock}
                  className={pieceSize(shown) === size.code ? "on" : ""}
                  aria-pressed={pieceSize(shown) === size.code}
                  onClick={() => setSizes({ ...sizes, [shown.code]: size.code })}
                >
                  {sizeShort(size.size)}
                </button>
              ))}
            </div>
            <button type="button" className="tl-detail-add" disabled={!pieceSize(shown)} onClick={() => addPiece(shown) && setNotice(`${shown.name} is in your bag.`)}>
              {added[shown.code] ? "In your bag ✓" : pieceSize(shown) ? "Add to bag" : "Select a size"}
            </button>
            <Link className="tl-more" href={`/p/${shown.slug}`}>
              View full details <span aria-hidden="true">→</span>
            </Link>
          </div>
          <div className="tl-arc">
            {look.pieces.map((piece, index) => {
              const o = index - detail;
              const angle = o * 26;
              return (
                <button
                  key={piece.code}
                  type="button"
                  className={`tl-arc-piece${o === 0 ? " on" : ""}${seeThrough(piece) ? "" : " blend"}`}
                  style={{ "--x": `${Math.sin((angle * Math.PI) / 180) * 120}%`, "--y": `${(1 - Math.cos((angle * Math.PI) / 180)) * -160}%`, "--s": 1 - Math.min(Math.abs(o), 2) * 0.36, "--b": `${Math.abs(o) * 1.6}px`, zIndex: 10 - Math.abs(o) } as CSSProperties}
                  onClick={() => setDetail(index)}
                  aria-label={piece.name}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sizedPhoto(hangPhoto(piece), 640)} alt="" draggable={false} />
                </button>
              );
            })}
            {look.pieces.length > 1 && (
              <div className="tl-arc-nav">
                <button type="button" aria-label="The piece before" onClick={() => setDetail((detail - 1 + look.pieces.length) % look.pieces.length)}>
                  ←
                </button>
                <button type="button" aria-label="The next piece" onClick={() => setDetail((detail + 1) % look.pieces.length)}>
                  →
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
