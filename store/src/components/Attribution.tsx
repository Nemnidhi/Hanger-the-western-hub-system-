"use client";

import { useEffect } from "react";

// Where she came from: an ad's link carries utm_* tags; Meta adds fbclid, Google gclid. The latest such visit is
// kept in this browser for 30 days and sent with her order, so the Ads page can count the sale for the
// campaign (and Meta, through the Conversions API, for the ad). Nothing is sent anywhere until she orders.

const KEY = "hanger-attr-v1";
const DAYS_30 = 30 * 24 * 60 * 60 * 1000;

// ig: from a link we sent in an Instagram chat, the chat it came from (signed by the shop). cl: the very
// link we sent her in a chat (Instagram or WhatsApp): opening it tells the chat she looked.
export interface Attribution { source: string; medium: string; campaign: string; content: string; fbclid: string; gclid?: string; ig?: string; cl?: string; landedAt: string }

export function readAttribution(): Attribution | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) || "null") as Attribution | null;
    if (!saved || Date.now() - new Date(saved.landedAt).getTime() > DAYS_30) return null;
    return saved;
  } catch {
    return null;
  }
}

export function AttributionKeeper() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = (name: string, max: number) => (params.get(name) || "").trim().slice(0, max);
    const found: Attribution = {
      source: value("utm_source", 60).toLowerCase(),
      medium: value("utm_medium", 60).toLowerCase(),
      campaign: value("utm_campaign", 120),
      content: value("utm_content", 120),
      fbclid: /^[\w-]{1,500}$/.test(params.get("fbclid") || "") ? String(params.get("fbclid")) : "",
      gclid: /^[\w-]{1,500}$/.test(params.get("gclid") || "") ? String(params.get("gclid")) : "",
      ig: /^[a-f0-9]{24}\.[\w-]{12}$/.test(params.get("ig") || "") ? String(params.get("ig")) : "",
      cl: /^[\w-]{16}$/.test(params.get("cl") || "") ? String(params.get("cl")) : "",
      landedAt: new Date().toISOString(),
    };
    if (found.cl) {
      // Staff see "opened" in the chat. Once per visit (a reload does not count again).
      const seen = `hanger-cl-${found.cl}`;
      try {
        if (!window.sessionStorage.getItem(seen)) {
          window.sessionStorage.setItem(seen, "1");
          void fetch(`/api/shop/links/${found.cl}/open`, { method: "POST", headers: { "x-hanger-app": "1" }, keepalive: true }).catch(() => undefined);
        }
      } catch {
        // Storage blocked: the open is simply not counted.
      }
    }
    if (!found.source && !found.campaign && !found.fbclid && !found.gclid) return;
    if (found.fbclid && !found.source) found.source = "meta";
    if (found.gclid && !found.source) found.source = "google";
    try {
      window.localStorage.setItem(KEY, JSON.stringify(found));
    } catch {
      // Storage blocked (private window): the sale simply counts as direct.
    }
  }, []);
  return null;
}
