"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CONSENT_KEY, CONSENT_OPEN, readConsent, track, type Consent } from "@/lib/analytics";

// Google Analytics 4 and the cookie banner (Google Consent Mode v2, basic: nothing of Google's loads
// until she agrees). With no measurement id set (Settings > Website), there is no banner and nothing
// loads at all. "Cookie choices" in the footer opens the banner again.

let loaded = false;

function loadGoogle(id: string) {
  if (loaded) return;
  loaded = true;
  window.dataLayer = window.dataLayer || [];
  // gtag must push the arguments object itself, as Google's own snippet does.
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag("consent", "default", { analytics_storage: "granted", ad_storage: "granted", ad_user_data: "granted", ad_personalization: "granted" });
  window.gtag("js", new Date());
  window.gtag("config", id);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(script);
}

export function Analytics({ id }: { id: string }) {
  const [choice, setChoice] = useState<Consent | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!id) return;
    const saved = readConsent();
    setChoice(saved);
    if (saved === "granted") loadGoogle(id);
    const reopen = () => setOpen(true);
    window.addEventListener(CONSENT_OPEN, reopen);
    // Taps that start a conversation or a visit: WhatsApp, and directions to the store.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link) return;
      const href = link.href;
      // A piece tapped in a grid (its card carries the piece): select_item, with the page as the list.
      const piece = link.getAttribute("data-ga-item");
      if (piece) {
        try {
          const list = document.title.split(" · ")[0] || window.location.pathname;
          track("select_item", { item_list_name: list, items: [{ ...JSON.parse(piece), item_list_name: list }] });
        } catch {
          // (a card without its data: nothing sent)
        }
        return;
      }
      if (/wa\.me\/|api\.whatsapp\.com\//.test(href)) track("whatsapp_click", { link_url: href.split("?")[0], page_location: window.location.pathname });
      else if (/google\.[a-z.]+\/maps|maps\.app\.goo\.gl|maps\.google\./.test(href)) track("directions_click", { page_location: window.location.pathname });
    };
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener(CONSENT_OPEN, reopen);
      document.removeEventListener("click", onClick);
    };
  }, [id]);

  if (!id || choice === null || (choice && !open)) return null;
  const decide = (value: Exclude<Consent, "">) => {
    try {
      window.localStorage.setItem(CONSENT_KEY, value);
    } catch {
      // Storage blocked: asked again next visit.
    }
    setChoice(value);
    setOpen(false);
    if (value === "granted") loadGoogle(id);
    else {
      // Turning it off: Google's cookies go, and if it was running it stops with a fresh page load.
      for (const row of document.cookie.split("; ")) {
        const name = row.split("=")[0];
        if (name === "_ga" || name.startsWith("_ga_")) {
          for (const domain of ["", `; domain=.${window.location.hostname.replace(/^www\./, "")}`]) document.cookie = `${name}=; Max-Age=0; path=/${domain}`;
        }
      }
      if (loaded) window.location.reload();
    }
  };
  return (
    <div className="consent" role="dialog" aria-live="polite" aria-label="Cookies">
      <p>
        We use cookies from Google Analytics to see how the site is used and to improve it, and to measure our ads. They are set only if you agree. Read more in our{" "}
        <Link href="/privacy">privacy policy</Link>.
      </p>
      <div className="consent-buttons">
        <button type="button" className="btn" onClick={() => decide("denied")}>
          Only necessary
        </button>
        <button type="button" className="btn dark" onClick={() => decide("granted")}>
          Accept
        </button>
      </div>
    </div>
  );
}

/** The footer's "Cookie choices": opens the banner again. */
export function CookieChoices() {
  return (
    <button type="button" className="link-button" onClick={() => window.dispatchEvent(new Event(CONSENT_OPEN))}>
      Cookie choices
    </button>
  );
}
