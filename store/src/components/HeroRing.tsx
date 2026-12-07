"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ModelRing, type RingFigure } from "./ModelRing";

// The home page's hero when the studio has looks: the shop's words on the left, and behind them every
// look standing in a ring that turns a full circle in a light studio.

function greeting(hour: number) {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Up late?";
}

export function HeroRing({ text, note, figures }: { text: ReactNode; note: string; figures: RingFigure[] }) {
  const [hello, setHello] = useState("Hello");
  useEffect(() => setHello(greeting(new Date().getHours())), []);
  return (
    <section className="hero hero-ring" aria-label="The looks">
      <div className="hero-ring-stage">
        <ModelRing figures={figures} label="Every look, turning" />
      </div>
      <div className="wrap hero-ring-text">
        <span className="greet">
          <span className="dot" aria-hidden="true" />
          {hello} · {note}
        </span>
        {text}
      </div>
    </section>
  );
}
