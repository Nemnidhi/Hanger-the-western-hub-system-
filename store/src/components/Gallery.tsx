"use client";

import { useRef, useState, type CSSProperties } from "react";
import { backdrop, photo, photoSet } from "@/lib/format";
import { ModelRing } from "@/components/ModelRing";
import type { RingFigure } from "@/lib/showcase";

// A piece's photos. When staff have put up model photos for it, the first slide is those models
// standing in a ring that turns, so the piece is seen all the way round before anything else.
export function Gallery({ code, images, alt, name, ring }: { code: string; images: string[]; alt: string; name: string; ring?: RingFigure[] }) {
  const hasRing = Boolean(ring && ring.length > 1);
  const [index, setIndex] = useState(0);
  const showRing = hasRing && index === 0;
  const at = hasRing ? index - 1 : index;
  const style = { "--bg": backdrop(code) } as CSSProperties;
  const ringThumb = hasRing ? ring![0].clear || ring![0].src : "";
  const slides = images.length + (hasRing ? 1 : 0);
  // A sideways swipe on a photo goes to the next or the one before (the ring turns under its own drag).
  const swipe = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className="gallery" style={style}>
      <div className="thumbs">
        {hasRing && (
          <button className={`thumb ring${showRing ? " on" : ""}`} aria-label="On the model, all the way round" aria-pressed={showRing} onClick={() => setIndex(0)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo(ringThumb, 320)} alt="" loading="lazy" />
            <span aria-hidden="true">360°</span>
          </button>
        )}
        {(hasRing || images.length > 1) &&
          images.map((image, i) => {
            const slide = hasRing ? i + 1 : i;
            return (
              <button key={image} className={`thumb${slide === index ? " on" : ""}`} aria-label={`Photo ${i + 1}`} aria-pressed={slide === index} onClick={() => setIndex(slide)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo(image, 320)} alt="" loading="lazy" />
              </button>
            );
          })}
      </div>
      {showRing ? (
        <div className="stage ring">
          <ModelRing compact caption={false} figures={ring!} label={`${name} on the model, turning`} />
          <div className="ring-hint" aria-hidden="true">
            <span>360°</span> On the model · drag to turn
          </div>
        </div>
      ) : (
        <div
          className="stage"
          onPointerDown={(event) => (swipe.current = { x: event.clientX, y: event.clientY })}
          onPointerCancel={() => (swipe.current = null)}
          onPointerUp={(event) => {
            const start = swipe.current;
            swipe.current = null;
            if (!start) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) setIndex((index + (dx < 0 ? 1 : -1) + slides) % slides);
          }}
        >
          {hasRing && (
            <button type="button" className="to-ring" onClick={() => setIndex(0)}>
              <span aria-hidden="true">360°</span> See it on the model
            </button>
          )}
          {images[at] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img draggable={false} src={photo(images[at], 960)} srcSet={photoSet(images[at])} sizes="(max-width: 900px) 100vw, 50vw" alt={at === 0 ? alt : `${name}, photo ${at + 1}`} />
          ) : (
            <div className="none" aria-hidden="true">
              {name.charAt(0)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
