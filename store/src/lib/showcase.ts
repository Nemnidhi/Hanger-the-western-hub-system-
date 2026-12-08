import type { Style } from "./types";

// The home page's showcase from the platform's API: the rail of pieces (studio cut-outs that keep
// the hanger) and "Try the Look" (model photos staff chose, with the pieces in the look).

export type RailPiece = Style & {
  /** A see-through PNG of the piece on its hanger, trimmed so the hook is at the top; "" when there is none. */
  hang: string;
  /** The same from the back, when the studio had a back photo. */
  hangBack: string;
  /** Without a cut-out: a flat photo of the piece on white; "" when none. */
  flat?: string;
  /** A see-through copy of the photo it hangs as (its white backdrop cleared), shown as is, never blended. */
  clear?: string;
  /** The same design in every colour on sale, this one included ([] = one colour only). */
  colours?: RailPiece[];
};

export interface Look {
  key: string;
  title: string;
  occasion: string;
  /** The model photo the look stands in (a full-length studio photo staff chose). */
  figure: string;
  photos: string[];
  /** For a model photo: its see-through copy (the studio backdrop cleared), when one is ready. */
  clears?: Record<string, string>;
  pieces: RailPiece[];
  /** On a piece's own page: the same design's other colours with their model photos. */
  colours?: { code: string; name: string; slug: string; colour: string; pricePaise: number; photos: string[]; clears?: Record<string, string> }[];
}

const API = (process.env.HANGER_API_URL || "http://localhost:4200").replace(/\/$/, "");

/** The home page's rail and looks; with a style code, only that piece's look (for its own page). */
export async function getShowcase(piece = ""): Promise<{ rail: RailPiece[]; looks: Look[]; hero: Look[] }> {
  try {
    const response = await fetch(`${API}/api/shop/showcase${piece ? `?piece=${encodeURIComponent(piece)}` : ""}`, { next: { revalidate: 60 } });
    if (!response.ok) throw new Error(`API ${response.status}`);
    const data = (await response.json()) as { rail?: RailPiece[]; looks?: Look[]; hero?: Look[] };
    // A copy cached from before an update can have another shape: keep only whole pieces.
    const whole = (piece: RailPiece) => Boolean(piece && Array.isArray(piece.images) && Array.isArray(piece.sizes));
    const rail = (data.rail || []).filter(whole);
    const tidy = (rows: Look[] = []) =>
      rows
        .map((look) => ({ ...look, figure: look.figure || look.photos?.[0] || "", photos: look.photos?.length ? look.photos : [look.figure].filter(Boolean), pieces: (look.pieces || []).filter(whole) }))
        .filter((look) => look.figure && look.pieces.length);
    const looks = tidy(data.looks);
    // The hero's ring (staff picks, then the newest, at most HERO_MAX); from an older API, the first looks.
    const hero = data.hero ? tidy(data.hero) : looks.slice(0, HERO_MAX);
    return { rail, looks, hero };
  } catch (error) {
    console.error("storefront API /api/shop/showcase", error);
    return { rail: [], looks: [], hero: [] };
  }
}

/** The photo a piece hangs as: its studio cut-out, else its first photo. */
export const hangPhoto = (piece: RailPiece, side: "front" | "back" = "front") => (side === "back" && piece.hangBack) || piece.hang || piece.clear || piece.flat || piece.images?.[0] || "";

/**
 * Whether the photo it hangs as is see-through (a cut-out, or the white cleared). Only a photo still on
 * white is blended into the wall ("darken"), which greys out a piece lighter than the wall.
 */
export const seeThrough = (piece: RailPiece) => Boolean(piece.hang || piece.clear);

/** One rail of the wall: a category's pieces, under a sign. */
export interface RailSection {
  key: string;
  label: string;
  href: string;
  pieces: RailPiece[];
}

/**
 * The rail split into sections by category, as a shop hangs its wall: in the order the rail already
 * has (the first piece's category first), each keeping its own order. A category with a single piece
 * goes on a last "More" rail rather than hang on its own.
 */
export function railSections(pieces: RailPiece[]): RailSection[] {
  const byKey = new Map<string, RailPiece[]>();
  for (const piece of pieces) {
    const key = piece.category || "other";
    byKey.set(key, [...(byKey.get(key) || []), piece]);
  }
  const label = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);
  const sections: RailSection[] = [];
  const more: RailPiece[] = [];
  for (const [key, rows] of byKey) {
    if (rows.length > 1 && key !== "other") sections.push({ key, label: label(key), href: `/shop?category=${encodeURIComponent(key)}`, pieces: rows });
    else more.push(...rows);
  }
  if (more.length) sections.push({ key: "more", label: sections.length ? "More" : "The rail", href: "/shop", pieces: more });
  return sections;
}

/** One model in the turning ring: a photo, what it is and where a tap goes. */
export interface RingFigure {
  key: string;
  src: string;
  title: string;
  href: string;
  pricePaise?: number;
  /** A see-through copy of the photo: stands solid in front of the others instead of blending. */
  clear?: string;
}

const MIN_FIGURES = 7;
const MAX_FIGURES = 12;
/** The home page's ring holds at most this many models, so they stand apart (the server picks which). */
export const HERO_MAX = 8;

/** Enough figures for a full ring: every look first, then their other photos, then again. */
export function fillRing(figures: RingFigure[], extra: (index: number, round: number) => RingFigure | null, max = MAX_FIGURES): RingFigure[] {
  if (!figures.length) return [];
  const out = [...figures];
  for (let round = 1; out.length < MIN_FIGURES && round < 12; round++) {
    for (let index = 0; index < figures.length && out.length < MIN_FIGURES; index++) {
      const next = extra(index, round);
      if (next) out.push({ ...next, key: `${next.key}~${round}` });
    }
  }
  return out.slice(0, max);
}


/** The hero's ring: every look, then their other model photos, until the ring is full (HERO_MAX at most). */
export function ringOfLooks(looks: Look[]): RingFigure[] {
  const figureOf = (look: Look, photo: string): RingFigure => ({ key: `${look.key}:${photo}`, src: photo, clear: look.clears?.[photo] || undefined, title: look.title, href: `/p/${look.pieces[0]?.slug || look.key.toLowerCase()}`, pricePaise: look.pieces[0]?.pricePaise });
  return fillRing(
    looks.map((look) => figureOf(look, look.figure)),
    (index, round) => {
      const look = looks[index];
      return figureOf(look, look.photos[round % look.photos.length] || look.figure);
    },
    HERO_MAX,
  );
}

/**
 * One piece's ring: its model photos, and the same design's other colours in between (each one a tap
 * away from its own page), round and round.
 */
export function ringOfPiece(look: Look): RingFigure[] {
  const own = { title: look.title, href: `/p/${look.pieces[0]?.slug || look.key.toLowerCase()}`, pricePaise: look.pieces[0]?.pricePaise, photos: look.photos, clears: look.clears };
  const others = (look.colours || []).filter((row) => row.photos.length).map((row) => ({ title: `${row.name}${row.colour ? ` · ${row.colour}` : ""}`, href: `/p/${row.slug}`, pricePaise: row.pricePaise, photos: row.photos, clears: row.clears }));
  const groups = [own, ...others];
  // Turn by turn: this colour's first photo, each other colour's first, then the second photos, and so on.
  const figures: RingFigure[] = [];
  const longest = Math.max(...groups.map((group) => group.photos.length));
  for (let round = 0; round < longest; round++) {
    for (const group of groups) {
      const photo = group.photos[round];
      if (photo) figures.push({ key: photo, src: photo, clear: group.clears?.[photo] || undefined, title: group.title, href: group.href, pricePaise: group.pricePaise });
    }
  }
  return fillRing(figures, (index) => figures[index]);
}

/** How many model photos a piece's ring has, its other colours included. */
export const ringCount = (look: Look) => look.photos.length + (look.colours || []).reduce((sum, row) => sum + row.photos.length, 0);
