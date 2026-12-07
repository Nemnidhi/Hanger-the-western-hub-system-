import type { Style } from "./types";

// The home page's showcase from the platform's API: the rail of pieces (studio cut-outs that keep
// the hanger) and "Try the Look" (model photos staff chose, with the pieces in the look).

export type RailPiece = Style & {
  /** A see-through PNG of the piece on its hanger, trimmed so the hook is at the top; "" when there is none. */
  hang: string;
  /** The same from the back, when the studio had a back photo. */
  hangBack: string;
  /** Without a cut-out: a flat photo of the piece on white (shown blended into the rail); "" when none. */
  flat?: string;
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
  pieces: RailPiece[];
}

const API = (process.env.HANGER_API_URL || "http://localhost:4200").replace(/\/$/, "");

/** The home page's rail and looks; with a style code, only that piece's look (for its own page). */
export async function getShowcase(piece = ""): Promise<{ rail: RailPiece[]; looks: Look[] }> {
  try {
    const response = await fetch(`${API}/api/shop/showcase${piece ? `?piece=${encodeURIComponent(piece)}` : ""}`, { next: { revalidate: 60 } });
    if (!response.ok) throw new Error(`API ${response.status}`);
    const data = (await response.json()) as { rail?: RailPiece[]; looks?: Look[] };
    // A copy cached from before an update can have another shape: keep only whole pieces.
    const whole = (piece: RailPiece) => Boolean(piece && Array.isArray(piece.images) && Array.isArray(piece.sizes));
    const rail = (data.rail || []).filter(whole);
    const looks = (data.looks || [])
      .map((look) => ({ ...look, figure: look.figure || look.photos?.[0] || "", photos: look.photos?.length ? look.photos : [look.figure].filter(Boolean), pieces: (look.pieces || []).filter(whole) }))
      .filter((look) => look.figure && look.pieces.length);
    return { rail, looks };
  } catch (error) {
    console.error("storefront API /api/shop/showcase", error);
    return { rail: [], looks: [] };
  }
}

/** The photo a piece hangs as: its studio cut-out, else its first photo. */
export const hangPhoto = (piece: RailPiece, side: "front" | "back" = "front") => (side === "back" && piece.hangBack) || piece.hang || piece.flat || piece.images?.[0] || "";

/** One model in the turning ring: a photo, what it is and where a tap goes. */
export interface RingFigure {
  key: string;
  src: string;
  title: string;
  href: string;
  pricePaise?: number;
}

const MIN_FIGURES = 7;
const MAX_FIGURES = 12;

/** Enough figures for a full ring: every look first, then their other photos, then again. */
export function fillRing(figures: RingFigure[], extra: (index: number, round: number) => RingFigure | null): RingFigure[] {
  if (!figures.length) return [];
  const out = [...figures];
  for (let round = 1; out.length < MIN_FIGURES && round < 12; round++) {
    for (let index = 0; index < figures.length && out.length < MIN_FIGURES; index++) {
      const next = extra(index, round);
      if (next) out.push({ ...next, key: `${next.key}~${round}` });
    }
  }
  return out.slice(0, MAX_FIGURES);
}


/** The hero's ring: every look, then their other model photos, until the ring is full. */
export function ringOfLooks(looks: Look[]): RingFigure[] {
  const figureOf = (look: Look, photo: string): RingFigure => ({ key: `${look.key}:${photo}`, src: photo, title: look.title, href: `/p/${look.pieces[0]?.slug || look.key.toLowerCase()}`, pricePaise: look.pieces[0]?.pricePaise });
  return fillRing(
    looks.map((look) => figureOf(look, look.figure)),
    (index, round) => {
      const look = looks[index];
      return figureOf(look, look.photos[round % look.photos.length] || look.figure);
    },
  );
}

/** One piece's ring: its model photos, round and round. */
export function ringOfPiece(look: Look): RingFigure[] {
  const figureOf = (photo: string): RingFigure => ({ key: photo, src: photo, title: look.title, href: `/p/${look.pieces[0]?.slug || look.key.toLowerCase()}`, pricePaise: look.pieces[0]?.pricePaise });
  return fillRing(look.photos.map(figureOf), (index) => figureOf(look.photos[index]));
}
