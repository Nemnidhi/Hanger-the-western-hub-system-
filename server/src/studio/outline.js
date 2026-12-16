import sharp from "sharp";

// Where the model stands in a photo, from Gemini: a rough outline of the whole figure as points. The
// ring's see-through copies (clear.js) never clear inside it. A white or cream piece on a white wall
// has no edge our colour steps can stop at (SHT-003's white shirt: 248-250 against a 247-253 wall), and
// the clearing ran into the shirt and cut a hole in it. The outline only has to be roughly right: it is
// pulled in a little from its edge, so it protects the body, and the colour steps still make the edge.
// Gemini's segmentation masks came back unusable (a garbled string, 15,000 tokens, 84 s); an outline
// is a short answer (about 3,000 tokens, 15 s).

const PROMPT =
  "Trace the outline of the person in this photo: the whole figure with hair, every garment, arms, hands and shoes. Give about 60 points going clockwise round the outside of the figure, as [y, x] pairs scaled 0 to 1000. Points only on the figure's own edge. Gaps between an arm and the body, or between the legs, are not part of the figure: leave them out of the outline by tracing in and out of them.";
const SCHEMA = { type: "object", properties: { outline: { type: "array", items: { type: "array", items: { type: "integer" } } } }, required: ["outline"] };

/**
 * A rough outline is a usable guard only if it is a real figure: enough points, inside the photo, and
 * covering a sensible share of it (not a dot, not the whole frame).
 */
export function usableOutline(points) {
  if (!Array.isArray(points) || points.length < 12 || points.length > 400) return null;
  const clean = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2) return null;
    const [y, x] = point.map(Number);
    if (!Number.isFinite(y) || !Number.isFinite(x) || y < 0 || x < 0 || y > 1000 || x > 1000) return null;
    clean.push([y, x]);
  }
  let twice = 0;
  for (let k = 0; k < clean.length; k++) {
    const [y1, x1] = clean[k];
    const [y2, x2] = clean[(k + 1) % clean.length];
    twice += x1 * y2 - x2 * y1;
  }
  const share = Math.abs(twice) / 2 / 1e6;
  return share >= 0.03 && share <= 0.7 ? clean : null;
}

/** The outliner, when the shop has a Gemini key; null without one (the copies are made as before). */
export function outlinerFromConfig(config, fetchImpl = fetch) {
  if (!config.GEMINI_API_KEY) return null;
  const url = `${config.GEMINI_API_BASE.replace(/\/$/, "")}/v1beta/models/${config.GEMINI_COPY_MODEL}:generateContent`;
  return {
    name: "gemini-outline",
    /** The figure's outline as [y, x] points 0-1000, or null when Gemini's answer is no usable outline; throws when Gemini does not answer. */
    async outline(file) {
      const small = await sharp(file).rotate().resize({ width: 768, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      const body = {
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: "image/jpeg", data: small.toString("base64") } }, { text: PROMPT }] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: SCHEMA, maxOutputTokens: 4000 },
      };
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "x-goog-api-key": config.GEMINI_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
      // (busy, out of credit, a refused key: no answer, so nothing is kept and the next copy asks again)
      if (!response.ok) throw new Error(`Gemini outline: HTTP ${response.status}`);
      const data = await response.json().catch(() => ({}));
      const text = (data.candidates?.[0]?.content?.parts || []).filter((part) => !part.thought && typeof part.text === "string").map((part) => part.text).join("");
      try {
        return usableOutline(JSON.parse(text).outline);
      } catch {
        return null;
      }
    },
  };
}

/**
 * The outline as a mask the size of the photo (1 = keep), pulled in from its edge by about 1.2% of the
 * photo's width: Gemini's points are rough, and a guard that spilled past the figure would keep a strip
 * of wall beside her, or the gap between an arm and the body.
 */
export async function outlineMask(points, w, h) {
  const at = points.map(([y, x]) => `${((x * w) / 1000).toFixed(1)},${((y * h) / 1000).toFixed(1)}`).join(" ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#000"/><polygon points="${at}" fill="#fff"/></svg>`;
  const grey = await sharp(Buffer.from(svg)).extractChannel(0).raw().toBuffer();
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = grey[i] >= 128 ? 1 : 0;
  // Pulled in: a pixel stays only if every pixel within r of it (along the row, then the column) does.
  const r = Math.max(2, Math.round(w * 0.012));
  const pass = (source, horizontal) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let all = 1;
        for (let d = -r; d <= r && all; d++) {
          const xx = horizontal ? x + d : x;
          const yy = horizontal ? y : y + d;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || !source[yy * w + xx]) all = 0;
        }
        out[y * w + x] = all;
      }
    }
    return out;
  };
  mask = pass(pass(mask, true), false);
  return mask;
}
