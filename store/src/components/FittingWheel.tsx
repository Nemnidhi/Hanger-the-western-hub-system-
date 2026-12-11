"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import { backdrop, photo, rupees } from "@/lib/format";
import type { Style } from "@/lib/types";

// On a phone: the pieces of one part (dresses, tops, layers…) turn on a half wheel beside the form.
// Swipe it up or down; the piece that stops in the middle, nearest the form, goes on. A tap on any
// piece turns it to the middle and puts it on. On a wide screen the rail does this and the wheel is hidden.

const STEP = 78; // px along the arc between two pieces
const ITEM = 60; // px, the middle piece's circle

export function FittingWheel({ pieces, on, onPut }: { pieces: Style[]; on: string; onPut: (style: Style) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 104, height: 420 });
  const startAt = Math.max(0, pieces.findIndex((style) => style.code === on));
  const [pos, setPos] = useState(startAt);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ y: number; pos: number; moved: boolean; lastY: number; lastT: number; speed: number } | null>(null);
  const wheelTimer = useRef(0);
  const posRef = useRef(pos);
  posRef.current = pos;

  useEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // When the piece on the form changes from the rail or a pick, the wheel turns to it.
  useEffect(() => {
    if (drag.current) return;
    const index = pieces.findIndex((style) => style.code === on);
    if (index >= 0) setPos(index);
  }, [on, pieces]);

  const last = pieces.length - 1;
  const clamp = (value: number, give = 0) => Math.min(last + give, Math.max(-give, value));

  /** Stop on the nearest piece and put it on (unless it already is). */
  const settle = (target: number) => {
    const index = Math.round(clamp(target));
    setPos(index);
    const style = pieces[index];
    if (style && style.code !== on) onPut(style);
  };

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    drag.current = { y: event.clientY, pos: posRef.current, moved: false, lastY: event.clientY, lastT: event.timeStamp, speed: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    if (!state) return;
    const dy = event.clientY - state.y;
    if (Math.abs(dy) > 6) state.moved = true;
    const dt = Math.max(1, event.timeStamp - state.lastT);
    state.speed = 0.7 * state.speed + 0.3 * ((event.clientY - state.lastY) / dt);
    state.lastY = event.clientY;
    state.lastT = event.timeStamp;
    setPos(clamp(state.pos - dy / STEP, 0.4));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    drag.current = null;
    setDragging(false);
    if (!state) return;
    if (state.moved) {
      // A flick carries on a little: px per ms, about a fifth of a second's worth.
      settle(posRef.current - (state.speed * 180) / STEP);
      return;
    }
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-index]");
    if (!hit) return settle(posRef.current);
    const index = Number(hit.dataset.index);
    const style = pieces[index];
    setPos(index);
    if (style) onPut(style); // the same piece again takes it off, as on the rail
  };
  const wheel = (event: WheelEvent<HTMLDivElement>) => {
    setPos((current) => clamp(current + event.deltaY / STEP / 2, 0.4));
    window.clearTimeout(wheelTimer.current);
    wheelTimer.current = window.setTimeout(() => settle(posRef.current), 220);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    settle(Math.round(posRef.current) + by);
  };
  useEffect(() => () => window.clearTimeout(wheelTimer.current), []);

  // The half wheel: its centre sits off the right edge, so the pieces run down a curve whose
  // nearest point to the form is the middle of the column; the far ones slide away to the right.
  const radius = Math.max(130, size.height * 0.5);
  const nearX = ITEM / 2 + 6;
  const cx = nearX + radius;
  const cy = size.height / 2;
  const angleStep = STEP / radius;
  const middle = pieces[Math.round(clamp(pos))];

  return (
    <div
      className={`fr-wheel${dragging ? " dragging" : ""}`}
      ref={box}
      role="listbox"
      tabIndex={0}
      aria-label="Turn to put a piece on"
      aria-activedescendant={middle ? `wheel-${middle.code}` : undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onWheel={wheel}
      onKeyDown={key}
    >
      <svg className="fr-wheel-arc" aria-hidden="true" width={size.width} height={size.height}>
        <circle cx={cx} cy={cy} r={radius} />
      </svg>
      {pieces.map((style, index) => {
        const angle = (index - pos) * angleStep;
        if (Math.abs(angle) > Math.PI / 2) return null;
        const x = cx - radius * Math.cos(angle);
        const y = cy + radius * Math.sin(angle);
        const away = Math.min(1, Math.abs(angle) / 0.9);
        const scale = 1 - away * 0.38;
        const isOn = style.code === on;
        return (
          <div
            key={style.code}
            id={`wheel-${style.code}`}
            role="option"
            aria-selected={isOn}
            aria-label={`${style.name}, ${rupees(style.pricePaise)}${isOn ? ", on the form" : ""}`}
            data-index={index}
            className={`fr-wheel-item${isOn ? " on" : ""}`}
            style={{ "--bg": backdrop(style.code), transform: `translate(${x - ITEM / 2}px, ${y - ITEM / 2}px) scale(${scale})`, opacity: 1 - away * 0.55, zIndex: 10 - Math.round(away * 9) } as CSSProperties}
          >
            {style.form || style.images[0] ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photo(style.form || style.images[0], 320)} alt="" draggable={false} className={style.form ? "cut" : ""} />
            ) : (
              <span>{style.name.charAt(0)}</span>
            )}
          </div>
        );
      })}
      {middle && (
        <div className="fr-wheel-name" aria-hidden="true">
          <b>{middle.name}</b>
          <span>{rupees(middle.pricePaise)}</span>
        </div>
      )}
    </div>
  );
}
