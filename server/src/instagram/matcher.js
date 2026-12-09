import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { RetryableError } from "../jobs/queue.js";
import { mediaFile } from "../studio/studio.js";

// Which of our pieces is in a photo: a screenshot of a reel she sends in a chat, or a reel's cover when
// staff tag their reels. Gemini (the shop's own key, the cheap "flash" model) gets two pictures: her
// photo, and one contact sheet of the live pieces (each tile numbered), plus the covers of reels
// already tagged. It answers with the tile numbers it sees and how sure it is. About two thousand
// tokens a photo: well under a rupee. Every answer is a suggestion: it is only sent on its own when it
// is sure, and staff see the rest.

const TILE_W = 220;
const TILE_H = 275;
const COLUMNS = 6;
const MAX_TILES = 48;
const MAX_BYTES = 8 * 1024 * 1024;

const PROMPT = [
  "You help a women's fashion boutique answer customers on Instagram.",
  "The FIRST image is a photo a customer sent us, usually a screenshot of one of our reels or posts (it may show Instagram's buttons, text, a caption or a model wearing the clothes).",
  "The SECOND image is a sheet of our pieces for sale, each tile numbered in its top-left corner. A tile shows a piece on a model or on its own, or the cover of one of our reels.",
  "Which numbered tiles show the same piece the customer's photo shows: the same design, colour, print and details, not just a similar style? A photo may show several pieces (a top and a separate bottom, or a set).",
  "Give each a confidence from 0 to 1: 0.9 or more only when you are certain it is the same garment. Leave out tiles that only look alike. If nothing matches, return an empty list.",
].join("\n");

const SCHEMA = {
  type: "object",
  properties: {
    matches: {
      type: "array",
      items: { type: "object", properties: { number: { type: "integer" }, confidence: { type: "number" } }, required: ["number", "confidence"] },
    },
  },
  required: ["matches"],
};

/** The tiles for the sheet: each live piece's first photo, then the covers of tagged reels and posts. */
export function sheetTiles(pieces, tags = []) {
  const tiles = pieces.filter((piece) => piece.images[0]).map((piece) => ({ url: piece.images[0], codes: [piece.code] }));
  const live = new Set(pieces.map((piece) => piece.code));
  for (const tag of tags) {
    const codes = (tag.codes || []).filter((code) => live.has(code));
    if (tag.thumbnail && codes.length) tiles.push({ url: tag.thumbnail, codes });
  }
  return tiles.slice(0, MAX_TILES);
}

/** Turns the AI's tile numbers into style codes, best first, each with its highest confidence. */
export function codesFromTiles(found, tiles) {
  const best = new Map();
  for (const { number, confidence } of found || []) {
    const tile = tiles[Number(number) - 1];
    if (!tile) continue;
    const sure = Math.max(0, Math.min(1, Number(confidence) || 0));
    for (const code of tile.codes) best.set(code, Math.max(best.get(code) || 0, sure));
  }
  return [...best.entries()].map(([code, confidence]) => ({ code, confidence: Math.round(confidence * 100) / 100 })).sort((a, b) => b.confidence - a.confidence);
}

const badge = (number) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><rect width="64" height="40" rx="6" fill="#111"/><text x="32" y="29" font-family="Arial, Helvetica, sans-serif" font-size="26" font-weight="700" fill="#fff" text-anchor="middle">${number}</text></svg>`);

/** One JPEG with every tile in a grid, numbered from 1. A tile whose photo could not be read stays blank. */
export async function buildSheet(buffers) {
  const rows = Math.ceil(buffers.length / COLUMNS);
  const layers = [];
  for (let index = 0; index < buffers.length; index += 1) {
    const left = (index % COLUMNS) * TILE_W;
    const top = Math.floor(index / COLUMNS) * TILE_H;
    if (buffers[index]) {
      const tile = await sharp(buffers[index]).rotate().resize(TILE_W - 6, TILE_H - 6, { fit: "contain", background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer().catch(() => null);
      if (tile) layers.push({ input: tile, left: left + 3, top: top + 3 });
    }
    layers.push({ input: badge(index + 1), left: left + 4, top: top + 4 });
  }
  return sharp({ create: { width: COLUMNS * TILE_W, height: Math.max(1, rows) * TILE_H, channels: 3, background: "#ffffff" } }).composite(layers).jpeg({ quality: 84 }).toBuffer();
}

export function matcherFromConfig(config, fetchImpl = fetch) {
  if (!config.GEMINI_API_KEY) return null;
  return createPhotoMatcher({ config, apiKey: config.GEMINI_API_KEY, base: config.GEMINI_API_BASE, model: config.GEMINI_COPY_MODEL, fetchImpl });
}

export function createPhotoMatcher({ config, apiKey, base = "https://generativelanguage.googleapis.com", model = "gemini-3.8-flash", fetchImpl = fetch }) {
  const url = `${base.replace(/\/$/, "")}/v1beta/models/${model}:generateContent`;
  let cached = { key: "", at: 0, sheet: null };

  /** Our own uploads from disk; anything else over https, at most 8 MB. */
  async function loadImage(link, { ownFiles = true } = {}) {
    const own = ownFiles ? mediaFile(config, link) : null;
    if (own) return readFile(own.file);
    const parsed = new URL(link);
    if (parsed.protocol !== "https:") throw new Error("not an https photo");
    const response = await fetchImpl(parsed.toString(), { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_BYTES) throw new Error("photo too large");
    return buffer;
  }

  async function sheetFor(tiles) {
    const key = tiles.map((tile) => tile.url).join("|");
    // The same catalogue for 30 minutes: built once, not for every photo.
    if (cached.key === key && Date.now() - cached.at < 30 * 60_000) return cached.sheet;
    const buffers = await Promise.all(tiles.map((tile) => loadImage(tile.url).catch(() => null)));
    const sheet = await buildSheet(buffers);
    cached = { key, at: Date.now(), sheet };
    return sheet;
  }

  return {
    name: "gemini",
    /**
     * The tiles (from sheetTiles) a photo shows: { matches: [{ code, confidence }], usage }.
     * `photo` is a link (her photo on Instagram's servers, or a reel cover); `note` adds words (a caption).
     */
    async match({ photo, tiles, note = "" }) {
      if (!tiles.length) return { matches: [], usage: { input: 0, output: 0 } };
      let image;
      try {
        image = await loadImage(photo, { ownFiles: false });
      } catch (error) {
        throw Object.assign(new Error(`Could not open the photo (${error.message})`), { permanent: true });
      }
      const small = await sharp(image).rotate().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer().catch(() => null);
      if (!small) throw Object.assign(new Error("The photo could not be read"), { permanent: true });
      const sheet = await sheetFor(tiles);
      const body = {
        contents: [
          {
            role: "user",
            parts: [
              { inline_data: { mime_type: "image/jpeg", data: small.toString("base64") } },
              { inline_data: { mime_type: "image/jpeg", data: sheet.toString("base64") } },
              { text: `${PROMPT}${note ? `\n\nWords that came with the first image: ${String(note).slice(0, 500)}` : ""}\n\nThe sheet has tiles 1 to ${tiles.length}.` },
            ],
          },
        ],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: SCHEMA, maxOutputTokens: 2000 },
      };
      let response;
      try {
        response = await fetchImpl(url, { method: "POST", headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      } catch (error) {
        throw new RetryableError(`Gemini could not be reached (${error.message})`);
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data?.error?.message || `HTTP ${response.status}`;
        if (response.status === 402) throw Object.assign(new Error(`Google needs credit on the Gemini project (${detail})`), { permanent: true });
        if (response.status === 429 || response.status >= 500) throw new RetryableError(`Gemini is busy (${detail})`);
        throw Object.assign(new Error(`Gemini could not look at the photo: ${detail}`), { permanent: true });
      }
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts || []).filter((part) => !part.thought && typeof part.text === "string").map((part) => part.text).join("");
      let found = [];
      try {
        found = JSON.parse(text).matches || [];
      } catch {
        found = [];
      }
      const usage = data.usageMetadata || {};
      return { matches: codesFromTiles(found, tiles), usage: { input: usage.promptTokenCount || 0, output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0) } };
    },
  };
}
