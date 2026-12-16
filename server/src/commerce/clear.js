import { rename, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { outlineMask } from "../studio/outline.js";

// The see-through copy itself (see clearImage in showcase.js). It runs on its own thread
// (clear-worker.js): the flood fills are plain loops that would hold the shop's requests for
// seconds at a time on the server's one processor.
// With `frame` the copy keeps the photo's whole frame (a model photo in the ring stands where the
// photo stood); without it, it is trimmed to the piece.
// With `guard` (the model's rough outline from Gemini, see studio/outline.js) nothing inside it is
// cleared: a white piece on a white wall has no edge the colour steps can stop at.
export async function makeClear(file, out, none, { frame = false, guard = null } = {}) {
  const { data, info } = await sharp(file).rotate().removeAlpha().resize({ width: 900, withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const protect = guard ? await outlineMask(guard, w, h) : null;
  // First as the photo is. A backdrop that is tinted (warm grey) or darker than studio white reads as
  // "colour" or "too dark" and nothing is cleared: then once more on a copy evened out to a neutral
  // white by the backdrop's own colour (the middle value of each channel along the photo's edges). The
  // cut is found on that copy; the colours kept are the photo's own. A photo that clears the first
  // time is never evened out, so its result stays as it was.
  // A backdrop with a tint (an AI recolour often leaves studio white faintly pink or violet, deeper
  // towards a corner) is tried with that tint taken off as well: as it is, the clearing stops where
  // the tint shows and leaves white islands (TOP-003's recoloured photos). Only the tint is taken off,
  // nothing brightened, and only islands of backdrop are taken from that try: what it clears where the
  // piece is on one side (a white shoulder against the white backdrop) stays, as the first try left it.
  const first = findBackdrop(data, w, h, { protect });
  const evened = first ? null : evenedOut(data, w, h);
  let found = evened ? findBackdrop(evened, w, h, { floor: true, protect }) : first;
  if (found === first && first) {
    const balanced = tintRemoved(data, w, h);
    const second = balanced ? findBackdrop(balanced, w, h, { protect }) : null;
    if (second) first.cleared += backdropIslands(first, second.clear, w, h);
  }
  // A photo whose edges are not a plain backdrop (a room, a street): leave it to the blend.
  if (!found) {
    await writeFile(none, "");
    return;
  }
  let made = await finish(found, data, w, h);
  // A patch of backdrop left behind (a white blotch beside the model on the website): a shadow or a
  // corner the colour change left faintly tinted (COR-029: pink-grey, deeper towards the bottom left)
  // that the steps above take for the piece. Once more with those corners taken too; and if a patch
  // still shows, no copy at all: the website keeps the blend for that photo, which shows no blotch.
  let rescued = 0;
  if (made.patch >= PATCH) {
    rescued = tintedCorners(found, w, h);
    if (rescued) made = await finish(found, data, w, h);
  }
  if (made.patch >= PATCH) {
    await writeFile(none, "");
    return { patch: made.patch, rescued, gaveUp: true };
  }
  const { colour, edge } = made;
  const tmp = `${out}.${process.pid}.tmp`;
  await sharp(colour, { raw: { width: w, height: h, channels: 3 } })
    .joinChannel(edge, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer()
    .then((png) => (frame ? sharp(png) : sharp(png).trim({ threshold: 1 })).resize({ height: 1100, withoutEnlargement: true }).png({ compressionLevel: 9 }).toFile(tmp))
    .then(() => rename(tmp, out));
  return { patch: made.patch, rescued };
}

/**
 * The patch a see-through copy already made kept (leftoverPatch on the copy itself). `guard`: the
 * model's outline the copy was made with (a ring copy keeps its whole frame, so it lines up).
 */
export async function measureCopy(file, guard = null) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const colour = Buffer.alloc(w * h * 3);
  const alpha = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) {
    colour[i * 3] = data[i * 4];
    colour[i * 3 + 1] = data[i * 4 + 1];
    colour[i * 3 + 2] = data[i * 4 + 2];
    alpha[i] = data[i * 4 + 3];
  }
  return { patch: leftoverPatch(colour, alpha, w, h, guard ? await outlineMask(guard, w, h) : null) };
}

/** Over this share of the photo, a patch of backdrop left behind shows as a white blotch on the website. */
export const PATCH = 0.003;

/** Steps 2 to 4 on what findBackdrop found: the copy's colours and its see-through edge, and the patch left. */
async function finish(found, data, w, h) {
  const { clear, queue, grey, close, neighbours, at, lo, chroma, protect } = found;
  let { cleared } = found;
  // 2. Enclosed gaps (between a sleeve and the body, between the legs): backdrop grey that no step above
  // could reach, if big enough to be a gap and not so big it could be a grey piece itself.
  // A gap shows the backdrop itself, so it is about as light as the backdrop: evenly lit white or grey
  // fabric is colourless and smooth too, but darker (COR-015's white tracksuit, 15 to 25 below its
  // backdrop, came out full of holes). The backdrop's lightness is the middle of what step 1 cleared.
  // In the bottom tenth a darker gap is the floor's shadow between the feet, and still goes.
  const sample = [];
  for (let k = 0; k < cleared; k += 53) sample.push(lo(queue[k]));
  sample.sort((a, b) => a - b);
  const backdrop = sample[sample.length >> 1] ?? 255;
  const seen = new Uint8Array(w * h);
  const minGap = Math.round(w * h * 0.0015);
  const maxGap = Math.round(w * h * 0.06);
  for (let start = 0; start < w * h; start++) {
    if (clear[start] || seen[start] || !grey(start)) continue;
    let n0 = 0;
    seen[start] = 1;
    queue[n0++] = start;
    for (let head = 0; head < n0; head++) {
      const i = queue[head];
      for (const n of neighbours(i)) if (n >= 0 && !seen[n] && !clear[n] && grey(n) && close(i, n)) (seen[n] = 1), (queue[n0++] = n);
    }
    if (n0 < minGap || n0 > maxGap) continue;
    let below = 0;
    let rows = 0;
    for (let k = 0; k < n0; k++) {
      if (lo(queue[k]) < backdrop - 10) below++;
      rows += Math.floor(queue[k] / w);
    }
    if (below * 2 > n0 && rows / n0 < h * 0.9) continue; // mostly darker than the backdrop: the piece itself
    for (let k = 0; k < n0; k++) clear[queue[k]] = 1;
    cleared += n0;
  }
  // Inside the model's outline nothing is backdrop, whichever step (or a rescue of a tinted corner) took it.
  if (protect) for (let i = 0; i < w * h; i++) if (protect[i] && clear[i]) (clear[i] = 0), cleared--;
  // 3. The edge. Its pixels are part piece, part white backdrop (a light rim on the wall if kept as they
  // are): each takes the colour of the piece just inside it, and shows as much as it is not white.
  // Against a piece too pale to tell from the white, the edge is just pulled in a pixel.
  const far = new Uint8Array(w * h).fill(255);
  let n1 = 0;
  for (let i = 0; i < w * h; i++) if (clear[i]) (far[i] = 0), (queue[n1++] = i);
  for (let head = 0; head < n1; head++) {
    const i = queue[head];
    if (far[i] >= 3) continue;
    for (const n of neighbours(i)) if (n >= 0 && far[n] === 255) (far[n] = far[i] + 1), (queue[n1++] = n);
  }
  const alpha = Buffer.alloc(w * h, 255);
  const colour = Buffer.from(data);
  const own = (i, c) => data[i * 3 + c];
  for (let i = 0; i < w * h; i++) {
    if (clear[i]) {
      alpha[i] = 0;
      continue;
    }
    if (far[i] > 2) continue;
    const x = i % w;
    const y = (i - x) / w;
    const inside = [0, 0, 0];
    const kept = [0, 0, 0];
    let count = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || far[yy * w + xx] <= 2) continue;
        for (let c = 0; c < 3; c++) (inside[c] += at(yy * w + xx, c)), (kept[c] += own(yy * w + xx, c));
        count++;
      }
    }
    const piece = inside.map((sum) => sum / Math.max(count, 1));
    const telling = [0, 1, 2].filter((c) => 255 - piece[c] >= 24);
    if (!count || !telling.length) {
      if (far[i] === 1) alpha[i] = 0;
      continue;
    }
    const share = telling.reduce((sum, c) => sum + (255 - at(i, c)) / (255 - piece[c]), 0) / telling.length;
    // (mostly piece: kept whole, or the lighter bumps of a pale knit would read as part white)
    if (share >= 0.75) continue;
    alpha[i] = Math.round(255 * Math.max(0, share));
    for (let c = 0; c < 3; c++) colour[i * 3 + c] = Math.round(kept[c] / count);
  }
  // 4. Within three pixels of the cut, what is still light and grey (a backdrop rim, the edge of a
  // shadow) fades out by how light it is; colour and anything darker stay as they are.
  for (let i = 0; i < w * h; i++) {
    if (far[i] > 0 && far[i] <= 3 && chroma(i) <= 8 && lo(i) >= 220) alpha[i] = Math.min(alpha[i], Math.max(0, (252 - lo(i)) * 8));
  }
  // (blur hands back three channels: keep one, or the rows no longer line up with the photo)
  // Softened inwards only: spread outwards, it would show the cleared white pixels as a faint rim.
  const edge = await sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).blur(0.6).extractChannel(0).raw().toBuffer();
  for (let i = 0; i < w * h; i++) edge[i] = Math.min(edge[i], alpha[i]);
  return { colour, edge, patch: leftoverPatch(colour, edge, w, h, found.protect) };
}

/**
 * Tinted corners of the backdrop: light, smooth stretches with little colour (up to 14, where the
 * steps above stop at 6) that run out to the photo's edge and are edged mostly by backdrop already
 * cleared or by the edge itself, not by the piece; and tinted gaps the piece encloses, as light as
 * the backdrop. Fabric has texture, so a pale piece breaks up into
 * small bits edged by more of itself and stays; a piece never runs out to the frame of a full-length
 * or product photo. Adds them to `found`'s backdrop; returns how many pixels.
 */
export function tintedCorners(found, w, h) {
  const { clear, at, lo, chroma, neighbours } = found;
  const smooth = (i) => {
    const x = i % w;
    const y = (i - x) / w;
    let min = 255;
    let max = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const v = lo(yy * w + xx);
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return max - min <= 5;
  };
  // The backdrop's lightness: the middle of what is cleared already.
  const sample = [];
  for (let i = 0; i < w * h; i += 97) if (clear[i]) sample.push(lo(i));
  sample.sort((a, b) => a - b);
  const backdrop = sample[sample.length >> 1] ?? 250;
  const candidate = new Uint8Array(w * h);
  let kept = 0;
  for (let i = 0; i < w * h; i++) {
    if (clear[i]) continue;
    kept++;
    if (lo(i) >= 200 && chroma(i) <= 14 && smooth(i)) candidate[i] = 1;
  }
  const seen = new Uint8Array(w * h);
  const patch = new Int32Array(w * h);
  const take = [];
  let added = 0;
  for (let start = 0; start < w * h; start++) {
    if (!candidate[start] || seen[start]) continue;
    let n = 0;
    let open = 0;
    let solid = 0;
    let frame = 0;
    seen[start] = 1;
    patch[n++] = start;
    for (let head = 0; head < n; head++) {
      for (const next of neighbours(patch[head])) {
        if (next < 0) (open++, frame++);
        else if (candidate[next]) {
          if (!seen[next]) (seen[next] = 1), (patch[n++] = next);
        } else if (clear[next]) open++;
        else solid++;
      }
    }
    // A corner: out to the frame, edged mostly by backdrop. Or a gap the piece encloses (between the
    // legs, under a sleeve), as step 2 takes them but tinted: gap-sized, and as light as the backdrop.
    const corner = frame && open > solid * 1.5 && n >= w * h * 0.001;
    let light = 0;
    for (let k = 0; k < n; k++) if (lo(patch[k]) >= backdrop - 18) light++;
    const gap = !frame && n >= w * h * 0.0015 && n <= w * h * 0.06 && light * 4 >= n * 3;
    if (!corner && !gap) continue;
    take.push([patch.slice(0, n), n]);
    added += n;
  }
  // (taking a large part of what is left would be taking the piece: leave it all as it was)
  if (!added || added > kept * 0.35) return 0;
  for (const [pixels] of take) for (const i of pixels) clear[i] = 1;
  found.cleared += added;
  return added;
}

/**
 * The share of the photo taken by the biggest patch of backdrop left behind: kept, light and colourless,
 * and edged mostly by what was cleared (or the photo's edge) rather than by the piece. Studio white the
 * clearing could not reach shows on the website's wall as a white blotch beside the model (TOP-003);
 * over 0.3% of the photo, the shop is told (clearImage in showcase.js). 0 when there is none.
 * Inside the model's outline (`protect`) light is her white piece, never a patch.
 */
export function leftoverPatch(colour, alpha, w, h, protect = null) {
  const light = (i) => {
    if (alpha[i] <= 200 || protect?.[i]) return false;
    const r = colour[i * 3];
    const g = colour[i * 3 + 1];
    const b = colour[i * 3 + 2];
    return Math.min(r, g, b) >= 225 && Math.max(r, g, b) - Math.min(r, g, b) <= 14;
  };
  const seen = new Uint8Array(w * h);
  const patch = new Int32Array(w * h);
  let worst = 0;
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || !light(start)) continue;
    let n = 0;
    let open = 0;
    let solid = 0;
    seen[start] = 1;
    patch[n++] = start;
    for (let head = 0; head < n; head++) {
      const i = patch[head];
      const x = i % w;
      for (const next of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]) {
        if (next < 0) open++;
        else if (light(next)) {
          if (!seen[next]) (seen[next] = 1), (patch[n++] = next);
        } else if (alpha[next] <= 200) open++;
        else solid++;
      }
    }
    if (n >= w * h * 0.002 && open > solid * 1.5) worst = Math.max(worst, n / (w * h));
  }
  return worst;
}

/** Steps 1 to 1c on the pixels `px`: what is backdrop, or null when too little of it is (not a plain backdrop). */
function findBackdrop(px, w, h, { floor = false, protect = null } = {}) {
  const at = (i, c) => px[i * 3 + c];
  // (inside the model's outline, when there is one, nothing is backdrop: no step walks into it)
  const open = protect ? (i) => !protect[i] : () => true;
  const lo = (i) => Math.min(at(i, 0), at(i, 1), at(i, 2));
  const chroma = (i) => Math.max(at(i, 0), at(i, 1), at(i, 2)) - lo(i);
  // Only the studio white itself: a cream, ivory or off-white piece sits below this (its brightest
  // channel may reach 250, its weakest stays lower), so the clearing stops at its edge and never
  // walks into it through small steps, as the looser "pale" rule of onWhite does.
  const pale = (i) => open(i) && lo(i) >= 246 && chroma(i) <= 6;
  const near = (a, b) => Math.abs(at(a, 0) - at(b, 0)) <= 4 && Math.abs(at(a, 1) - at(b, 1)) <= 4 && Math.abs(at(a, 2) - at(b, 2)) <= 4;
  const clear = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const neighbours = (i) => {
    const x = i % w;
    return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1];
  };
  // 1. The backdrop, from the edges in.
  let tail = 0;
  const seed = (i) => {
    if (!clear[i] && pale(i)) (clear[i] = 1), (queue[tail++] = i);
  };
  for (let x = 0; x < w; x++) (seed(x), seed((h - 1) * w + x));
  for (let y = 0; y < h; y++) (seed(y * w), seed(y * w + w - 1));
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && pale(n) && near(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  // 1b. A floor that shades softly to grey, and a soft floor shadow: from what is cleared, on through
  // colourless pixels that change hardly at all from one to the next. A piece's edge is a sharp step and
  // a cream piece has colour, so neither is crossed.
  // Smooth, too: a floor or a shadow has no texture over a few pixels, where knit or woven fabric does.
  const smooth = (i, r = 2, most = 5) => {
    const x = i % w;
    const y = (i - x) / w;
    let min = 255;
    let max = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const v = lo(yy * w + xx);
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    return max - min <= most;
  };
  const soft = (i) => open(i) && lo(i) >= 200 && chroma(i) <= 6 && smooth(i);
  const gentle = (a, b) => Math.abs(at(a, 0) - at(b, 0)) <= 2 && Math.abs(at(a, 1) - at(b, 1)) <= 2 && Math.abs(at(a, 2) - at(b, 2)) <= 2;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && soft(n) && gentle(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  // 1c. Shaded backdrop next to the piece and the core of a floor shadow: grey with no colour at all,
  // where even a cream or ivory piece has a little. A pure white piece is grey with no colour too: if
  // this would take away a large part of what is left, it is the piece, and the step is undone.
  const before = tail;
  // (smooth here too, over a smaller patch: the lit edge of an ivory piece can be as grey, but it is never flat)
  // A shadow can also fall off steeply, but evenly: a ramp with no bumps along it.
  const ramp = (i) => {
    const x = i % w;
    if (x < 1 || x >= w - 1 || i < w || i >= w * (h - 1)) return false;
    return Math.abs(lo(i - 1) + lo(i + 1) - 2 * lo(i)) <= 3 && Math.abs(lo(i - w) + lo(i + w) - 2 * lo(i)) <= 3;
  };
  const grey = (i) => open(i) && lo(i) >= 150 && chroma(i) <= 4 && (smooth(i, 1, 6) || ramp(i));
  const close = (a, b) => Math.abs(lo(a) - lo(b)) <= 6;
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const n of neighbours(i)) if (n >= 0 && !clear[n] && grey(n) && close(i, n)) (clear[n] = 1), (queue[tail++] = n);
  }
  if (tail - before > (w * h - before) * 0.2) {
    for (let k = before; k < tail; k++) clear[queue[k]] = 0;
    tail = before;
  }
  // 1d. (Second try only) A studio floor of its own, concrete or the like: textured, so step 1b's
  // smoothness never lets it through. In the lower third, from what is cleared and from the bottom edge,
  // on through grey with no more colour than the floor's own, a step at a time; shoes, skin and the piece
  // have colour of their own and stop it.
  if (floor) {
    const top = Math.floor(h * 0.62) * w;
    // The floor may have a tint of its own (warm concrete): colour is judged against it, from the bottom edge.
    const tint = [0, 1, 2].map((c) => {
      const values = [];
      for (let x = 0; x < w; x++) values.push(at((h - 1) * w + x, c));
      return values.sort((a, b) => a - b)[w >> 1];
    });
    const base = Math.min(...tint);
    const off = (i) => Math.max(...[0, 1, 2].map((c) => Math.abs(at(i, c) - lo(i) - (tint[c] - base))));
    const ground = (i) => open(i) && i >= top && lo(i) >= 150 && off(i) <= 10;
    const step = (a, b) => Math.abs(lo(a) - lo(b)) <= 14;
    const floorFrom = tail;
    for (let x = 0; x < w; x++) {
      const i = (h - 1) * w + x;
      if (!clear[i] && ground(i)) (clear[i] = 1), (queue[tail++] = i);
    }
    for (let head = 0; head < tail; head++) {
      const i = queue[head];
      for (const n of neighbours(i)) if (n >= 0 && !clear[n] && ground(n) && step(i, n)) (clear[n] = 1), (queue[tail++] = n);
    }
    // A pale piece standing on the floor (off-white trousers, a white gown's hem) is as grey as the floor
    // once evened out: the fill walks up into it and stops only at the lower third's line, cutting the
    // piece straight across (COR-022's tracksuit went to shorts). Where the fill was stopped by the line
    // itself (what lies just above it would have passed, and is not cleared), it was either a strip of
    // floor shadow beside the feet (a few hundred pixels: COR-038) or the piece, running on up.
    // How much of that goes on above the line: a shadow beside the feet is a thin strip, a piece's legs
    // run on up to its waist.
    const above = new Uint8Array(w * h);
    const reach = [];
    for (let x = 0; x < w; x++) {
      const i = top + x;
      const up = i - w;
      if (up >= 0 && clear[i] && !clear[up] && !above[up] && lo(up) >= 150 && off(up) <= 10 && step(i, up)) (above[up] = 1), reach.push(up);
    }
    for (let k = 0; k < reach.length && reach.length < w * h * 0.05; k++) {
      const i = reach[k];
      for (const n of neighbours(i)) if (n >= 0 && n < top && !clear[n] && !above[n] && lo(n) >= 150 && off(n) <= 10 && step(i, n)) (above[n] = 1), reach.push(n);
    }
    if (reach.length > w * h * 0.02) {
      for (let k = floorFrom; k < tail; k++) clear[queue[k]] = 0;
      tail = floorFrom;
    }
  }
  if (tail < w * h * 0.2) return null;
  return { clear, queue, grey, close, neighbours, at, lo, chroma, protect, cleared: tail };
}

/**
 * Adds to `found`'s backdrop the patches that `more` clears and it does not, where a patch is mostly
 * edged by backdrop already cleared or by the photo's edge (an island, or a tinted floor, the clearing
 * could not reach): a patch edged as much by
 * the piece is a bite out of it, and stays. A patch low in the photo is the floor, and goes. Returns how many pixels were added.
 */
function backdropIslands({ clear, neighbours }, more, w, h) {
  const seen = new Uint8Array(w * h);
  const patch = new Int32Array(w * h);
  let added = 0;
  for (let start = 0; start < w * h; start++) {
    if (!more[start] || clear[start] || seen[start]) continue;
    let n = 0;
    let open = 0;
    let piece = 0;
    let rows = 0;
    seen[start] = 1;
    patch[n++] = start;
    for (let head = 0; head < n; head++) {
      rows += Math.floor(patch[head] / w);
      for (const next of neighbours(patch[head])) {
        if (next < 0) open++; // (the photo's own edge: a floor patch runs out to it)
        else if (more[next] && !clear[next]) {
          if (!seen[next]) (seen[next] = 1), (patch[n++] = next);
        } else if (clear[next]) open++;
        else piece++;
      }
    }
    // (a floor, low in the photo, is speckled with what neither try cleared, so it is judged by where it is)
    if (piece > open * 0.25 && rows / n < h * 0.85) continue;
    for (let k = 0; k < n; k++) clear[patch[k]] = 1;
    added += n;
  }
  return added;
}

/**
 * The photo with its backdrop's tint taken off: each channel raised by how far its edge middle sits
 * below the brightest channel's, so the backdrop reads neutral and everything keeps its own colour
 * against it. null when the backdrop has no tint to speak of (under 3), or is not light.
 */
function tintRemoved(data, w, h) {
  const middle = edgeMiddles(data, w, h);
  const top = Math.max(...middle);
  if (top < 200 || top - Math.min(...middle) < 3) return null;
  const lift = middle.map((value) => top - value);
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = Math.min(255, data[i] + lift[i % 3]);
  return out;
}

/** The middle value of each channel along the photo's edges. */
function edgeMiddles(data, w, h) {
  const edge = [[], [], []];
  const add = (i) => {
    for (let c = 0; c < 3; c++) edge[c].push(data[i * 3 + c]);
  };
  for (let x = 0; x < w; x++) (add(x), add((h - 1) * w + x));
  for (let y = 1; y < h - 1; y++) (add(y * w), add(y * w + w - 1));
  return edge.map((values) => values.sort((a, b) => a - b)[values.length >> 1]);
}

/**
 * The photo evened out to a neutral white by its backdrop's colour: each channel scaled so the middle
 * of its edge pixels is 250. null when the edges are not a light, plain backdrop.
 */
function evenedOut(data, w, h) {
  const edge = [[], [], []];
  const add = (i) => {
    for (let c = 0; c < 3; c++) edge[c].push(data[i * 3 + c]);
  };
  for (let x = 0; x < w; x++) (add(x), add((h - 1) * w + x));
  for (let y = 1; y < h - 1; y++) (add(y * w), add(y * w + w - 1));
  // Only a light, plain backdrop: a room or a dark photo, scaled up, would blow out to white and look
  // like one. Its edges' middle value 160 or more, and most of them within 50 of each other.
  let plain = true;
  const gain = edge.map((values) => {
    values.sort((a, b) => a - b);
    const middle = values[values.length >> 1];
    if (middle < 160 || values[Math.floor(values.length * 0.9)] - values[Math.floor(values.length * 0.1)] > 50) plain = false;
    return 250 / Math.max(1, middle);
  });
  if (!plain) return null;
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = Math.min(255, Math.round(data[i] * gain[i % 3]));
  return out;
}
