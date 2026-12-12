"use client";

import { useEffect, useRef } from "react";
import { gaValue, track, trackOnce, type GaItem } from "@/lib/analytics";

// GA4 events for pages drawn on the server: a piece's own page (view_item) and a list of pieces
// (view_item_list). Sent once per page view, and only when Google Analytics is loaded.

export function TrackView({ item }: { item: GaItem }) {
  const done = useRef(false);
  const seen = useRef("");
  useEffect(() => {
    // (another piece, on the same page component: counted again)
    if (seen.current !== item.item_id) (seen.current = item.item_id), (done.current = false);
    return trackOnce(done, () => track("view_item", { currency: "INR", value: gaValue([item]), items: [item] }));
  }, [item]);
  return null;
}

export function TrackList({ id, name, items }: { id: string; name: string; items: GaItem[] }) {
  const done = useRef(false);
  const seen = useRef("");
  useEffect(() => {
    const key = `${id}:${items.map((item) => item.item_id).join(",")}`;
    if (seen.current !== key) (seen.current = key), (done.current = false);
    if (!items.length) return;
    return trackOnce(done, () => track("view_item_list", { item_list_id: id, item_list_name: name, items: items.slice(0, 50).map((item, index) => ({ ...item, index, item_list_name: name })) }));
  }, [id, name, items]);
  return null;
}
