import sharp from "sharp";

// The white and backdrop photos, made on our own server from the piece's cut-out (a transparent PNG):
// the piece centred on the colour with a margin and a soft shadow under it, as a 4:5 JPEG. Free once
// the cut-out is paid for, so one cut-out gives both photos.

const SIZES = { white: [1200, 1500, 0.08], studio: [1080, 1350, 0.1] };

/** A 4:5 JPEG of the cut-out on `colour` (hex, no #). kind: "white" or "studio". */
export async function composeOnColour(cutout, { kind = "white", colour = "FFFFFF" } = {}) {
  const [width, height, margin] = SIZES[kind] || SIZES.white;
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
