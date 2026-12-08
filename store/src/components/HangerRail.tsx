"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { hangPhoto, seeThrough, type RailPiece } from "@/lib/showcase";
import { useBag } from "@/lib/bag";
import { rupees, sizeWithWord, sizeShort, photo } from "@/lib/format";
import { colourPaint, inkOn } from "@/lib/colours";
import "./showcase.css";

// The rail: the pieces in stock hanging side by side on one chrome rail against a studio wall, as in
// the store. Brushing past them with the mouse (or a finger) sets them swinging; a tap pulls one off
// the rail into the middle, where its price tag and size tags hang beside it and the rest of the rail
// goes soft behind. Below, a band of the shop's promises runs past.

type Side = "front" | "back";
const MAX = 32;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(1100);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function HangerRail({ pieces, promises, brand }: { pieces: RailPiece[]; promises: string[]; brand: string }) {
  const list = useMemo(() => pieces.slice(0, MAX), [pieces]);
  const n = list.length;
  const [stageRef, width] = useWidth<HTMLDivElement>();
  const swings = useRef<(HTMLSpanElement | null)[]>([]);
  const photos = useRef<(HTMLImageElement | null)[]>([]);
  const focusPhoto = useRef<HTMLImageElement>(null);
  const motion = useRef({ angle: new Float32Array(MAX), speed: new Float32Array(MAX), x: NaN, t: 0 });
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [turn, setTurn] = useState<1 | -1>(1);
  const [swapped, setSwapped] = useState(false);
  const [side, setSide] = useState<Side>("front");
  const [sizes, setSizes] = useState<Record<string, string>>({});
  // The colour shown for a piece on the rail (its own code, or another colour of the same design).
  const [colourOf, setColourOf] = useState<Record<string, string>>({});
  const [added, setAdded] = useState("");
  // Phones: a "swipe" cue at the rail's right edge until the shopper first moves the rail.
  const [swiped, setSwiped] = useState(false);
  const opened = useRef(false);
  const { add } = useBag();

  // Where each piece hangs: packed close as on a real rail, parted round the one under the pointer.
  const phone = width < 700;
  const itemW = phone ? Math.max(104, Math.min(150, width * 0.34)) : Math.min(212, Math.max(150, width * 0.165));
  const step = n > 1 ? Math.max(itemW * (phone ? 0.42 : 0.3), Math.min(itemW * 0.68, (width * 0.78 - itemW) / (n - 1))) : 0;
  const strip = step * Math.max(0, n - 1) + itemW;
  const inner = Math.max(width, strip + (phone ? 48 : 160));
  const left0 = (inner - strip) / 2;
  const railW = Math.min(inner - 24, Math.max(strip + (phone ? 40 : 150), width * 0.72));
  const push = Math.max(0, itemW * 0.7 - step) + 8;
  const centres = useMemo(() => list.map((_, index) => left0 + index * step + itemW / 2), [list, left0, step, itemW]);
  const shift = (index: number) => {
    if (hover === null || index === hover) return 0;
    const away = Math.abs(index - hover);
    return Math.sign(index - hover) * push * ([1, 0.5, 0.22][away - 1] ?? 0);
  };

  // The swing: a damped pendulum per piece, nudged by the pointer brushing past and a breath of sway.
  useEffect(() => {
    if (!n) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let visible = false;
    const tick = (time: number) => {
      frame = 0;
      if (!visible) return;
      const { angle, speed } = motion.current;
      for (let index = 0; index < n; index++) {
        const rest = still ? 0 : 0.55 * Math.sin(time / 1900 + index * 1.7);
        speed[index] += -(angle[index] - rest) * 0.011 - speed[index] * 0.04;
        angle[index] = Math.max(-16, Math.min(16, angle[index] + speed[index]));
        const element = swings.current[index];
        if (element) element.style.transform = `rotate(${angle[index].toFixed(3)}deg)`;
      }
      frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !frame) frame = requestAnimationFrame(tick);
    });
    if (stageRef.current) observer.observe(stageRef.current);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [n, stageRef]);

  const brush = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (focus !== null) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const now = event.timeStamp;
    const m = motion.current;
    if (!Number.isNaN(m.x) && now - m.t < 120) {
      const dx = Math.max(-40, Math.min(40, ((x - m.x) / Math.max(4, now - m.t)) * 16));
      const reach = itemW * 0.46;
      centres.forEach((centre, index) => {
        const near = Math.abs(centre + shift(index) - x);
        if (near < reach) m.speed[index] -= dx * 0.05 * (1 - near / reach);
      });
    }
    m.x = x;
    m.t = now;
  };

  // Pull a piece off the rail: it flies from its place on the rail to the middle.
  const open = (index: number) => {
    opened.current = true;
    setSwapped(false);
    setSide("front");
    setAdded("");
    setLeaving(false);
    setHover(null);
    setFocus(index);
  };
  const close = useCallback(() => {
    setLeaving(true);
    window.setTimeout(() => {
      setFocus(null);
      setLeaving(false);
    }, 420);
  }, []);
  const go = useCallback(
    (direction: 1 | -1) => {
      if (focus === null || !n) return;
      setTurn(direction);
      setSwapped(true);
      setSide("front");
      setAdded("");
      setFocus((focus + direction + n) % n);
    },
    [focus, n],
  );

  useLayoutEffect(() => {
    if (focus === null || !opened.current) return;
    opened.current = false;
    const from = photos.current[focus]?.getBoundingClientRect();
    const target = focusPhoto.current;
    const to = target?.getBoundingClientRect();
    if (!from || !target || !to || !to.width) return;
    const scale = from.height / to.height;
    target.style.animation = "none";
    target.style.transition = "none";
    target.style.transform = `translate(${from.left + from.width / 2 - (to.left + to.width / 2)}px, ${from.top - to.top}px) scale(${scale})`;
    target.getBoundingClientRect();
    target.style.transition = "";
    target.style.transform = "";
  }, [focus]);

  useEffect(() => {
    if (focus === null) return;
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      if (event.key === "ArrowRight") go(1);
      if (event.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [focus, close, go]);

  if (!n) return null;
  const base = focus !== null ? list[focus] : null;
  const colours = base?.colours?.length ? base.colours : [];
  const piece = base ? colours.find((row) => row.code === colourOf[base.code]) || base : null;
  const pickColour = (code: string) => {
    if (!base || code === piece?.code) return;
    setTurn(1);
    setSwapped(true);
    setSide("front");
    setAdded("");
    setColourOf({ ...colourOf, [base.code]: code });
  };
  const inStock = piece ? piece.sizes.filter((size) => size.inStock) : [];
  const chosen = piece ? sizes[piece.code] || (inStock.length === 1 ? inStock[0].code : "") : "";
  const chosenSize = piece?.sizes.find((size) => size.code === chosen);
  const buy = () => {
    if (!piece || !chosenSize) return;
    add({ skuCode: chosenSize.code, slug: piece.slug, name: piece.name, size: chosenSize.size, colour: piece.colour, image: piece.images[0] || "", pricePaise: chosenSize.pricePaise });
    setAdded(`${piece.name}, ${sizeWithWord(chosenSize.size).toLowerCase()}, is in your bag.`);
  };

  return (
    <section className="hr" aria-label="The rail">
      <h2 className="visually-hidden">The rail: every piece in stock</h2>
      <div className="hr-top">
        <span>
          The rail <b>{String(n).padStart(2, "0")}</b>
        </span>
        <span className="hr-hint">{phone ? "Swipe the rail · tap a piece" : "Brush past the rail · click a piece to take it off"}</span>
      </div>

      <div className={`hr-stage${focus !== null ? " focus" : ""}${leaving ? " leaving" : ""}`} ref={stageRef}>
        <div className="hr-scroll" onScroll={swiped ? undefined : (event) => event.currentTarget.scrollLeft > 24 && setSwiped(true)}>
          <div
            className="hr-items"
            style={{ width: inner, "--item": `${itemW}px` } as CSSProperties}
            onPointerMove={brush}
            onPointerLeave={() => {
              motion.current.x = NaN;
              setHover(null);
            }}
          >
            <div className="hr-tube" style={{ width: railW, left: (inner - railW) / 2 }} aria-hidden="true">
              <i className="hr-mount" />
              <i className="hr-mount end" />
            </div>
            {list.map((row, index) => (
              <button
                key={row.code}
                type="button"
                className={`hr-piece${seeThrough(row) ? "" : " blend"}${focus === index ? " picked" : ""}${hover === index ? " near" : ""}`}
                style={{ left: left0 + index * step + shift(index), zIndex: hover === index ? 60 : 20 + (index % 3) }}
                onPointerEnter={() => focus === null && setHover(index)}
                onFocus={() => focus === null && setHover(index)}
                onBlur={() => setHover(null)}
                onClick={() => (focus === null ? open(index) : setFocus(index))}
                aria-label={`${row.name}, ${rupees(row.pricePaise)}. Take it off the rail`}
                tabIndex={focus === null ? 0 : -1}
              >
                <span className="hr-swing" ref={(element) => void (swings.current[index] = element)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img ref={(element) => void (photos.current[index] = element)} src={photo(hangPhoto(row), 640)} alt="" loading={index < 8 ? "eager" : "lazy"} draggable={false} />
                </span>
                <span className="hr-label">
                  {row.isNew && <em>New</em>}
                  {row.preorder && <em>Soon</em>}
                  <span>{row.name}</span>
                  <b>{rupees(row.pricePaise)}</b>
                </span>
              </button>
            ))}
          </div>
        </div>
        {phone && !swiped && focus === null && inner > width + 24 && (
          <span className="hr-swipe" aria-hidden="true">
            Swipe <span>→</span>
          </span>
        )}

        {piece && (
          <div className="hr-focus" role="dialog" aria-label={piece.name}>
            <button type="button" className="hr-close" onClick={close}>
              Close <span aria-hidden="true">✕</span>
            </button>
            <button type="button" className="hr-arrow prev" aria-label="The piece before" onClick={() => go(-1)}>
              ←
            </button>
            <button type="button" className="hr-arrow next" aria-label="The next piece" onClick={() => go(1)}>
              →
            </button>

            <div className="hr-hang">
              <div className={`hr-figure${seeThrough(piece) ? "" : " blend"}${swapped ? " swap" : ""}`} key={`${piece.code}-${side}`} style={{ "--from": `${turn * 80}px` } as CSSProperties}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img ref={focusPhoto} src={photo(hangPhoto(piece, side), 960)} alt={piece.imageAlt || piece.name} draggable={false} />
              </div>

              {colours.length > 1 && (
                <div className="hr-tags colours" key={`colours-${base?.code}`} role="group" aria-label="Colours">
                  {colours.map((row, index) => {
                    const paint = colourPaint(row.colour);
                    return (
                      <div key={row.code} className="hr-tag colour" style={{ "--len": `${84 + ((index * 53) % 70)}px`, "--d": `${0.35 + index * 0.08}s` } as CSSProperties}>
                        <i className="hr-thread" />
                        <button
                          type="button"
                          className={`hr-card${row.code === piece.code ? " on" : ""}${paint ? "" : " photo"}`}
                          style={paint ? { background: paint, color: inkOn(paint) } : { backgroundImage: `url("${photo(hangPhoto(row), 320)}")` }}
                          aria-pressed={row.code === piece.code}
                          aria-label={`${row.colour || row.name}${row.inStock ? "" : ", sold out"}`}
                          onClick={() => pickColour(row.code)}
                        >
                          <span>{row.colour || "colour"}</span>
                          {!row.inStock && <small>sold out</small>}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="hr-tags" key={`tags-${piece.code}`}>
                <div className="hr-tag price" style={{ "--len": "96px", "--d": "0.2s" } as CSSProperties}>
                  <i className="hr-thread" />
                  <div className="hr-card">
                    <span className="hr-brand">{brand}</span>
                    <span className="hr-code">{piece.code}</span>
                    <b>{rupees(chosenSize?.pricePaise ?? piece.pricePaise)}</b>
                    {piece.listPaise > 0 && <s>{rupees(piece.listPaise)}</s>}
                    <span className="hr-bars" aria-hidden="true" />
                  </div>
                </div>
                {inStock.map((size, index) => (
                  <div key={size.code} className="hr-tag size" style={{ "--len": `${70 + ((index * 47) % 80)}px`, "--d": `${0.3 + index * 0.08}s` } as CSSProperties}>
                    <i className="hr-thread" />
                    <button type="button" className={`hr-card${chosen === size.code ? " on" : ""}`} aria-pressed={chosen === size.code} aria-label={`${sizeWithWord(size.size)}${size.few ? ", few left" : ""}`} onClick={() => setSizes({ ...sizes, [piece.code]: size.code })}>
                      {sizeShort(size.size)}
                      {size.few && <small>few</small>}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="hr-info">
              <h3>{piece.name}</h3>
              {colours.length > 1 && (
                <div className="hr-swatches" role="group" aria-label="Colours">
                  {colours.map((row) => {
                    const paint = colourPaint(row.colour);
                    return (
                      <button
                        key={row.code}
                        type="button"
                        className={row.code === piece.code ? "on" : ""}
                        style={paint ? { background: paint } : { backgroundImage: `url("${photo(hangPhoto(row), 320)}")` }}
                        aria-pressed={row.code === piece.code}
                        aria-label={row.colour || row.name}
                        title={row.colour || row.name}
                        onClick={() => pickColour(row.code)}
                      />
                    );
                  })}
                </div>
              )}
              <p>
                {rupees(chosenSize?.pricePaise ?? piece.pricePaise)}
                {piece.colour && <span> · {piece.colour}</span>}
                {piece.fabric && <span> · {piece.fabric}</span>}
              </p>
              {piece.hangBack && (
                <div className="hr-sides" role="group" aria-label="Front or back">
                  {(["front", "back"] as const).map((value) => (
                    <button key={value} type="button" className={side === value ? "on" : ""} aria-pressed={side === value} onClick={() => setSide(value)}>
                      {value === "front" ? "Front" : "Back"}
                    </button>
                  ))}
                </div>
              )}
              <div className="hr-buy">
                {inStock.length > 0 ? (
                  <button type="button" className="hr-add" disabled={!chosenSize} onClick={buy}>
                    {chosenSize ? `Add ${sizeWithWord(chosenSize.size).toLowerCase()} to bag` : "Pick a size tag"}
                  </button>
                ) : (
                  <Link className="hr-add" href={`/p/${piece.slug}`}>
                    Coming soon: reserve it
                  </Link>
                )}
                <Link className="hr-more" href={`/p/${piece.slug}`}>
                  See the piece <span aria-hidden="true">→</span>
                </Link>
              </div>
              {added && (
                <p className="hr-added" role="status">
                  {added} <Link href="/bag">See your bag</Link>
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {promises.length > 0 && (
        <div className="hr-band" aria-label={promises.join(". ")}>
          <div className="hr-band-track" aria-hidden="true">
            {[0, 1].map((copy) => (
              <span key={copy}>
                {promises.map((text) => (
                  <span key={text}>{text}</span>
                ))}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
