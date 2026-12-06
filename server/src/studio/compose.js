import sharp from "sharp";

// The white and backdrop photos, made on our own server from the piece's cut-out (a transparent PNG):
// the piece centred on the colour with a margin and a soft shadow under it, as a 4:5 JPEG. Free once
// the cut-out is paid for, so one cut-out gives both photos.

// The smallest photo for each kind and its margin; a larger cut-out gets a larger photo (up to
// 2000 x 2500) so the piece is shown at its full sharpness and never blown up.
const SIZES = { white: [1200, 0.08], studio: [1080, 0.1] };
const MAX_WIDTH = 2000;

/** A 4:5 JPEG of the cut-out on `colour` (hex, no #). kind: "white" or "studio". */
export async function composeOnColour(cutout, { kind = "white", colour = "FFFFFF" } = {}) {
  const [minWidth, margin] = SIZES[kind] || SIZES.white;
  const native = await sharp(cutout).metadata();
  const inner = 1 - 2 * margin;
  const fits = Math.max((native.width || 0) / inner, (native.height || 0) / (1.25 * inner));
  const width = Math.round(Math.min(MAX_WIDTH, Math.max(minWidth, fits)) / 4) * 4;
  const height = width * 1.25;
  const hex = `#${/^[0-9a-f]{6}$/i.test(colour) ? colour : "FFFFFF"}`;
  const boxWidth = Math.round(width * (1 - 2 * margin));
  const boxHeight = Math.round(height * (1 - 2 * margin));
  const piece = await sharp(cutout).resize(boxWidth, boxHeight, { fit: "inside" }).png().toBuffer();
  const { width: pieceWidth, height: pieceHeight } = await sharp(piece).metadata();
  const left = Math.round((width - pieceWidth) / 2);
  const top = Math.round((height - pieceHeight) / 2);
  // A soft shadow: the piece's own outline, darkened and blurred, a little below it.
  const shadow = await sharp(piece)
    .ensureAlpha()
    .linear([0, 0, 0, 0.22], [0, 0, 0, 0])
    .blur(18)
    .png()
    .toBuffer()
    .catch(() => null);
  const layers = [...(shadow ? [{ input: shadow, left, top: Math.min(height - pieceHeight, top + 14) }] : []), { input: piece, left, top }];
  return sharp({ create: { width, height, channels: 3, background: hex } }).composite(layers).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}
