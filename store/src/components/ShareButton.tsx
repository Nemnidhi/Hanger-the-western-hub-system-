"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Share a piece's page. On a phone it opens the phone's own share menu (WhatsApp, Instagram, Messages,
 * anything installed); elsewhere it offers WhatsApp and Copy link. The link shows the piece's photo,
 * name and description in the chat, from the page's own preview tags.
 */
export function ShareButton({ path, name, price, brand }: { path: string; name: string; price: string; brand: string }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const url = () => `${window.location.origin}${path}`;
  const text = `${name}, ${price}${brand ? ` at ${brand}` : ""}`;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => box.current && !box.current.contains(event.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const share = async () => {
    setNote("");
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: name, text, url: url() });
        return;
      } catch (failure) {
        // She closed the menu: nothing to do. Any other refusal falls through to our own choices.
        if ((failure as Error)?.name === "AbortError") return;
      }
    }
    setOpen((now) => !now);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url());
      setNote("Link copied.");
    } catch {
      setNote(url());
    }
  };

  return (
    <div className="share" ref={box}>
      <button type="button" className="btn ghost small share-btn" onClick={share} aria-expanded={open}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
          <path d="M16 6l-4-4-4 4" />
          <path d="M12 2v13" />
        </svg>
        Share
      </button>
      {open && (
        <div className="share-menu" role="menu">
          <a role="menuitem" href={`https://wa.me/?text=${encodeURIComponent(`${text}\n${url()}`)}`} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
            WhatsApp
          </a>
          <button type="button" role="menuitem" onClick={copy}>
            Copy link
          </button>
          {note && <span className="small muted share-note">{note}</span>}
        </div>
      )}
    </div>
  );
}
