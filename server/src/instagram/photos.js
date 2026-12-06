import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import sharp from "sharp";
import { mediaBase, mediaFile } from "../studio/studio.js";

// Instagram publishes only JPEG photos between 4:5 (portrait) and 1.91:1 (landscape). A style's photos
// can be PNG or taller than 4:5 (the AI model shots are 2:3), so each one is made into a 1080 x 1350
// JPEG first: the whole photo kept, the space around it filled with the shop's backdrop colour (never
// cropped, so the piece is never cut). The copies sit beside the uploads and Meta fetches them by link.

const WIDTH = 1080;
const HEIGHT = 1350;

/** A public link to a 4:5 JPEG of one of the shop's photos, made once and then reused. */
export async function instagramPhoto(config, url, { backdrop = "FFFFFF" } = {}) {
  const media = mediaFile(config, url);
  if (!media) throw Object.assign(new Error("Only the shop's own photos can be posted"), { permanent: true });
  const colour = `#${/^[0-9a-f]{6}$/i.test(String(backdrop)) ? backdrop : "FFFFFF"}`;
  const name = `ig-${createHash("sha1").update(`${media.name}|${colour}`).digest("hex").slice(0, 20)}.jpg`;
  const file = path.join(path.resolve(config.UPLOAD_DIR), name);
  if (!(await stat(file).catch(() => null))) {
    const buffer = await readFile(media.file).catch(() => null);
    if (!buffer) throw Object.assign(new Error("A photo of this style is missing on the server"), { permanent: true });
    const jpeg = await sharp(buffer).rotate().resize(WIDTH, HEIGHT, { fit: "contain", background: colour }).flatten({ background: colour }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, jpeg);
  }
  return `${mediaBase(config)}/media/${name}`;
}
