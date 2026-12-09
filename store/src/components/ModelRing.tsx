"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { rupees, photo, photoSet } from "@/lib/format";
import "./showcase.css";

// The models standing in a ring that turns a full circle, as on a turntable: the one in front large
// and sharp, the ones going round the back smaller, higher and lost in the studio's fog. It turns on
// its own, stops under the pointer, spins with a drag, and a tap on someone at the side brings them
// round to the front. Used in the home page's hero (every look) and on a piece's page (one piece, in
// its several model photos).

export type { RingFigure } from "@/lib/showcase";
import type { RingFigure } from "@/lib/showcase";

const TURN_SECONDS = 46;
export function ModelRing({ figures, label, compact = false, caption = true }: { figures: RingFigure[]; label: string; compact?: boolean; caption?: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const nodes = useRef<(HTMLButtonElement | null)[]>([]);
  const turn = useRef(0);
  const target = useRef<number | null>(null);
  const spin = useRef(0);
  const held = useRef<{ x: number; turn: number; last: number; t: number; v: number; moved: boolean } | null>(null);
  const hovering = useRef(false);
  const [size, setSize] = useState({ w: 1000, h: 640 });
  const [front, setFront] = useState(0);
  const n = figures.length;
  const router = useRouter();
  const here = usePathname();

  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize({ w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const phone = size.w < 700;
  const figH = size.h * (compact ? 0.86 : phone ? 0.8 : 0.84);
  const radius = Math.min(size.w * (phone ? 0.34 : compact ? 0.3 : 0.27), 560);

  useEffect(() => {
    if (!n) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let last = performance.now();
    let visible = true;
    let shown = -1;
    const step = (Math.PI * 2) / n;
    const tick = (now: number) => {
      frame = 0;
      const dt = Math.min(64, now - last);
      last = now;
      if (target.current !== null) {
        const gap = target.current - turn.current;
        turn.current += gap * 0.09;
        if (Math.abs(gap) < 0.0008) target.current = null;
      } else if (!held.current) {
        if (Math.abs(spin.current) > 0.00001) {
          turn.current += spin.current * dt;
          spin.current *= 0.94;
        } else if (!still && !hovering.current) {
          turn.current += ((Math.PI * 2) / (TURN_SECONDS * 1000)) * dt;
        }
      }
      let best = 0;
      let bestDepth = -2;
      for (let k = 0; k < n; k++) {
        const element = nodes.current[k];
        const angle = k * step - turn.current;
        const across = Math.sin(angle);
        const depth = Math.cos(angle);
        const near = (depth + 1) / 2;
        if (depth > bestDepth) {
          bestDepth = depth;
          best = k;
        }
        if (!element) continue;
        const scale = 0.46 + 0.54 * Math.pow(near, 1.2);
        const lift = (1 - near) * size.h * 0.13;
        element.style.transform = `translateX(calc(-50% + ${(across * radius).toFixed(1)}px)) translateY(${(-lift).toFixed(1)}px) scale(${scale.toFixed(4)})`;
        // The ones going round the back: a little soft and paler, as if further into the studio's
        // fog, but always solid. Fading them see-through let the models behind show through their
        // clothes, white and cream pieces worst of all.
        const far = 1 - near;
        element.style.filter =
          near > 0.97
            ? "none"
            : `blur(${(Math.pow(far, 1.6) * 3.5).toFixed(2)}px) brightness(${(1 + 0.12 * far).toFixed(3)}) contrast(${(1 - 0.3 * far).toFixed(3)}) saturate(${(1 - 0.3 * far).toFixed(3)})`;
        element.style.zIndex = String(Math.round(near * 100));
      }
      if (best !== shown) {
        shown = best;
        setFront(best);
      }
      if (visible) frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    });
    if (stage.current) observer.observe(stage.current);
    frame = requestAnimationFrame(tick);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [n, radius, size.h]);

  // Bring figure k round to the front by the shorter way.
  const bringRound = (k: number) => {
    const step = (Math.PI * 2) / n;
    let gap = (k * step - turn.current) % (Math.PI * 2);
    if (gap > Math.PI) gap -= Math.PI * 2;
    if (gap < -Math.PI) gap += Math.PI * 2;
    spin.current = 0;
    target.current = turn.current + gap;
  };

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    target.current = null;
    spin.current = 0;
    held.current = { x: event.clientX, turn: turn.current, last: event.clientX, t: event.timeStamp, v: 0, moved: false };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = held.current;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 6) {
      drag.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (!drag.moved) return;
    turn.current = drag.turn - dx / (radius * 1.1);
    const dt = Math.max(1, event.timeStamp - drag.t);
    drag.v = -(event.clientX - drag.last) / (radius * 1.1) / dt;
    drag.last = event.clientX;
    drag.t = event.timeStamp;
  };
  const up = () => {
    const drag = held.current;
    held.current = null;
    if (drag?.moved) spin.current = Math.max(-0.006, Math.min(0.006, drag.v));
  };

  if (!n) return null;
  const lead = figures[front];
  return (
    <div
      className={`mr${compact ? " compact" : ""}`}
      ref={stage}
      aria-label={label}
      role="group"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerEnter={() => (hovering.current = true)}
      onPointerLeave={() => {
        hovering.current = false;
        up();
      }}
    >
      <div className="mr-floor" aria-hidden="true" />
      {figures.map((figure, k) => (
        <button
          key={figure.key}
          type="button"
          className={`mr-figure${figure.clear ? " cut" : ""}`}
          ref={(element) => void (nodes.current[k] = element)}
          style={{ width: figH * 0.8, height: figH }}
          aria-label={k !== front ? `Turn to ${figure.title}` : figure.href === here ? figure.title : `See ${figure.title}`}
          onClick={() => {
            if (held.current?.moved) return;
            if (k !== front) bringRound(k);
            else if (figure.href !== here) router.push(figure.href);
          }}
        >
          {/* The model in front loads first (the page's largest picture); the rest after it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo(figure.clear || figure.src, 960)} srcSet={photoSet(figure.clear || figure.src)} sizes={`${Math.round(figH * 0.8)}px`} alt="" draggable={false} loading={k < 4 ? "eager" : "lazy"} decoding="async" fetchPriority={k === 0 ? "high" : "low"} />
        </button>
      ))}
      <div className="mr-fog" aria-hidden="true" />
      {caption && lead && (
        <Link className="mr-caption" href={lead.href} key={lead.key} onPointerDown={(event) => event.stopPropagation()}>
          <span className="mr-title">{lead.title}</span>
          {lead.pricePaise ? <span className="mr-price">{rupees(lead.pricePaise)}</span> : null}
          <span className="mr-go" aria-hidden="true">
            →
          </span>
        </Link>
      )}
    </div>
  );
}
