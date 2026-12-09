import sharp from "sharp";

// Colour check for "Add colours": the main colour of a supplier's hanger photo (the box staff drew round
// one colour), and how close a photo the AI made comes to it. Colours are compared in CIE Lab, where a
// distance (delta E) of about 2 is just visible and 10 is clearly a different shade. The two photos are
// lit differently (the supplier's wall, our white studio), so the bands are generous; the check guides
// staff, who still see the box beside every photo before they tick "Use".

const CLOSE = 14;
const CHECK = 24;

function toLab([r, g, b]) {
  const lin = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function fromLab([L, a, b]) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const [x, y, z] = [inv(fx) * 0.95047, inv(fy), inv(fz) * 1.08883];
  const gamma = (c) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
  return [gamma(x * 3.2406 - y * 1.5372 - z * 0.4986), gamma(-x * 0.9689 + y * 1.8758 + z * 0.0415), gamma(x * 0.0557 - y * 0.204 + z * 1.057)];
}

export const deltaE = (one, two) => Math.hypot(one[0] - two[0], one[1] - two[1], one[2] - two[2]);
const chroma = ([, a, b]) => Math.hypot(a, b);
export const hexOf = (lab) => `#${fromLab(lab).map((value) => value.toString(16).padStart(2, "0")).join("")}`;
export function labOf(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return toLab([(value >> 16) & 255, (value >> 8) & 255, value & 255]);
}

/** The photo as Lab pixels, small (a few thousand pixels is plenty for its colours), with its size. */
async function pixels(buffer, size) {
  const { data, info } = await sharp(buffer).rotate().resize(size, size, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = [];
  for (let at = 0; at < data.length; at += 3) out.push(toLab([data[at], data[at + 1], data[at + 2]]));
  return { lab: out, width: info.width, height: info.height };
}

/**
 * k-means on Lab pixels, started from evenly spread lightness, so the same photo gives the same answer.
 * Returns the groups, largest first: { lab, share, members (pixel indexes) }.
 */
function clusters(lab, k) {
  if (!lab.length) return [];
  const order = lab.map((_, index) => index).sort((one, two) => lab[one][0] - lab[two][0]);
  let centres = Array.from({ length: k }, (_, index) => lab[order[Math.min(order.length - 1, Math.floor(((index + 0.5) / k) * order.length))]]);
  let groups = [];
  for (let round = 0; round < 12; round += 1) {
    groups = centres.map(() => []);
    lab.forEach((pixel, at) => {
      let best = 0;
      for (let index = 1; index < centres.length; index += 1) if (deltaE(pixel, centres[index]) < deltaE(pixel, centres[best])) best = index;
      groups[best].push(at);
    });
    centres = groups.map((group, index) => (group.length ? [0, 1, 2].map((axis) => group.reduce((sum, at) => sum + lab[at][axis], 0) / group.length) : centres[index]));
  }
  return centres.map((centre, index) => ({ lab: centre, share: groups[index].length / lab.length, members: groups[index] })).filter((group) => group.share > 0).sort((one, two) => two.share - one.share);
}

/**
 * The colours of the piece in a supplier's hanger box. Staff box the piece, so it fills the middle and
 * the wall shows round the edges: a colour that sits mostly at the edges is the wall (even when it is
 * close to the piece's own colour, as cream on an off-white wall). Of the rest, the colour covering most
 * of the middle is the main one; the next, when it covers a fair part, the accent (stripes, trims).
 * Returns { main, accent } as hex, accent "" when there is none.
 */
export async function swatchOf(buffer) {
  const { lab, width, height } = await pixels(buffer, 120);
  const edgeBand = Math.max(2, Math.round(Math.min(width, height) * 0.06));
  const where = lab.map((_, at) => {
    const x = at % width;
    const y = Math.floor(at / width);
    if (x < edgeBand || y < edgeBand || x >= width - edgeBand || y >= height - edgeBand) return "edge";
    return x >= width * 0.25 && x < width * 0.75 && y >= height * 0.2 && y < height * 0.8 ? "middle" : "";
  });
  const edges = where.filter((place) => place === "edge").length || 1;
  const middles = where.filter((place) => place === "middle").length || 1;
  const groups = clusters(lab, 5).map((group) => {
    const edge = group.members.filter((at) => where[at] === "edge").length / edges;
    const middle = group.members.filter((at) => where[at] === "middle").length / middles;
    return { ...group, edge, middle };
  });
  const piece = groups.filter((group) => !(group.edge >= 0.12 && group.middle < group.edge * 0.6) && !(group.lab[0] > 96 && chroma(group.lab) < 4)).sort((one, two) => two.middle - one.middle);
  const main = piece[0] || [...groups].sort((one, two) => two.middle - one.middle)[0];
  const accent = piece.slice(1).find((group) => group.middle >= 0.12 && deltaE(group.lab, main.lab) > 15);
  return { main: hexOf(main.lab), accent: accent ? hexOf(accent.lab) : "" };
}

/**
 * How close a made photo comes to the box's colours: the photo's background is left out, its colours
 * grouped, and the group nearest the main colour (covering at least a tenth of what is left: a button
 * the right colour is not the piece) measured. With an accent (stripes, trims), that is looked for too:
 * a wine piece with cream stripes made for "cream with black stripes" has the cream but not the black.
 * verdict: "close", "check" or "off".
 */
export async function colourCheck(buffer, swatch, accent = "") {
  const target = labOf(swatch);
  if (!target) return null;
  const { lab, width, height } = await pixels(buffer, 160);
  // The photo's own background (the studio wall, read from its edges) is not the piece: a cream piece
  // must not "match" an off-white wall.
  const edge = [];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (x < 3 || y < 3 || x >= width - 3) edge.push(lab[y * width + x]);
  const wall = [0, 1, 2].map((axis) => edge.map((pixel) => pixel[axis]).sort((one, two) => one - two)[Math.floor(edge.length / 2)]);
  const figure = lab.filter((pixel) => deltaE(pixel, wall) > 8 && !(pixel[0] > 93 && chroma(pixel) < 5));
  const all = clusters(figure.length > 50 ? figure : lab, 6);
  const groups = all.filter((group) => group.share >= 0.1);
  if (!groups.length) return null;
  const nearestTo = (lab, list) => list.reduce((best, group) => (deltaE(group.lab, lab) < deltaE(best.lab, lab) ? group : best));
  const nearest = nearestTo(target, groups);
  const distance = Math.round(deltaE(nearest.lab, target) * 10) / 10;
  const rank = (value) => (value <= CLOSE ? 0 : value <= CHECK ? 1 : 2);
  let level = rank(distance);
  const result = { swatch: hexOf(target), found: hexOf(nearest.lab), deltaE: distance, share: Math.round(nearest.share * 100) / 100 };
  const second = labOf(accent);
  if (second) {
    const stripes = all.filter((group) => group.share >= 0.03);
    const match = nearestTo(second, stripes);
    const away = Math.round(deltaE(match.lab, second) * 10) / 10;
    Object.assign(result, { accent: hexOf(second), accentFound: hexOf(match.lab), accentDeltaE: away });
    // The stripes missing: at least "check"; far off: "off".
    level = Math.max(level, away > CHECK + 10 ? 2 : away > CHECK ? 1 : 0);
    // Main and stripe colours swapped (the main colour found only as a small part, the stripe colour large).
    if (match !== nearest && nearest.share < match.share * 0.6) level = Math.max(level, 1);
  }
  return { ...result, verdict: ["close", "check", "off"][level] };
}
