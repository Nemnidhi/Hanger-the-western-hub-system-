"use client";

import { useLayoutEffect, useRef, useState } from "react";

// A piece's description, cut to its first three lines with "Read more" when it runs longer.
export function ReadMore({ text }: { text: string }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && !open) setLong(element.scrollHeight > element.clientHeight + 2);
  }, [text, open]);
  return (
    <div className="read-more">
      <p ref={box} className={open ? "" : "clamped"}>
        {text}
      </p>
      {(long || open) && (
        <button type="button" className="read-more-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </div>
  );
}
