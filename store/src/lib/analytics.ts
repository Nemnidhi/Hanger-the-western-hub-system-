// Google Analytics 4 on the website. Nothing loads, and no Google cookie is set, until the visitor
// agrees in the cookie banner (Components/Analytics.tsx); "Only necessary" keeps it off for good, and
// every event here is then dropped in the browser. The purchase and refunds are sent by the server
// (so cash on delivery and UPI-app payments still count): the browser never sends a purchase.

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export const CONSENT_KEY = "hanger-consent-v1";
export const CONSENT_OPEN = "hanger-consent-open";
export type Consent = "granted" | "denied" | "";

export function readConsent(): Consent {
  try {
    const saved = window.localStorage.getItem(CONSENT_KEY);
    return saved === "granted" || saved === "denied" ? saved : "";
  } catch {
    return "";
  }
}

/**
 * An event once a page view, as Google loads (a moment after the page): `send` runs now if Google is
 * there, else after a short wait; `done` is set only once it ran, so a re-render never loses it.
 * Returns the effect's cleanup.
 */
export function trackOnce(done: { current: boolean }, send: () => void): (() => void) | undefined {
  if (done.current) return undefined;
  const run = () => {
    if (done.current) return;
    done.current = true;
    send();
  };
  if (typeof window !== "undefined" && window.gtag) {
    run();
    return undefined;
  }
  const timer = window.setTimeout(run, 1500);
  return () => window.clearTimeout(timer);
}

/** A GA4 event, when Google Analytics is loaded (she agreed); otherwise nothing. */
export function track(name: string, params: Record<string, unknown> = {}) {
  if (typeof window === "undefined" || !window.gtag) return;
  window.gtag("event", name, params);
}

export interface GaItem {
  item_id: string;
  item_name: string;
  item_variant?: string;
  item_category?: string;
  item_category2?: string;
  item_list_name?: string;
  price: number;
  quantity: number;
  index?: number;
}

/** One piece the way GA4 takes it: the style code as its id (as the server's purchase sends it). */
export function gaItem(piece: { code?: string; slug?: string; name: string; size?: string; category?: string; colour?: string; pricePaise: number; qty?: number }, extra: Partial<GaItem> = {}): GaItem {
  return {
    item_id: (piece.code || piece.slug || "").toUpperCase(),
    item_name: piece.name,
    ...(piece.size ? { item_variant: piece.size } : {}),
    ...(piece.category ? { item_category: piece.category } : {}),
    ...(piece.colour ? { item_category2: piece.colour } : {}),
    price: Math.round(piece.pricePaise) / 100,
    quantity: piece.qty || 1,
    ...extra,
  };
}

/** The value of some items, in rupees. */
export const gaValue = (items: GaItem[]) => Math.round(items.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100;

function cookie(name: string): string {
  const found = document.cookie.split("; ").find((row) => row.startsWith(`${name}=`));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : "";
}

/**
 * Her GA4 browser id and session, from Google's own cookies (only there when she agreed), for the
 * order: the purchase the server sends then joins her visit. "_ga" is GA1.1.<client id>; the
 * stream's own cookie holds the session (GS1.1.<session>.… or GS2.1.s<session>$…).
 */
export function gaIds(measurementId: string): { gaClientId: string; gaSessionId: string; consent: Consent } {
  const consent = typeof window === "undefined" ? "" : readConsent();
  if (consent !== "granted" || !measurementId) return { gaClientId: "", gaSessionId: "", consent };
  const client = /^GA\d\.\d\.(\d+\.\d+)$/.exec(cookie("_ga"))?.[1] || "";
  const stream = cookie(`_ga_${measurementId.replace(/^G-/, "")}`);
  const session = /^GS1\.\d\.(\d+)\./.exec(stream)?.[1] || /^GS2\.\d\.s(\d+)/.exec(stream)?.[1] || "";
  return { gaClientId: client, gaSessionId: session, consent };
}
