import type { CSSProperties } from "react";
import type { ShopInfo } from "./types";

// How the shop presents itself, from the owner's settings, with neutral words when the API is away.
export function brandOf(info: ShopInfo | null | undefined) {
  return {
    name: info?.brandName || "Our shop",
    line: info?.brand?.line || "Fashion",
    city: info?.brand?.city || "",
    about: info?.brand?.about || "",
    colour: info?.brand?.colour || "",
  };
}

/** The shop's own colour in place of the design's wine (and a deeper shade of it for hover). */
export function brandColours(hex: string): CSSProperties | undefined {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return undefined;
  const deep = [0, 2, 4].map((at) => Math.round(parseInt(hex.slice(at, at + 2), 16) * 0.75).toString(16).padStart(2, "0")).join("");
  return { "--wine": `#${hex}`, "--wine-deep": `#${deep}` } as CSSProperties;
}
