import express from "express";
import path from "node:path";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { randomBytes } from "node:crypto";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { httpError, route } from "./validate.js";

// Product photos: staff upload them from the phone or computer; they are served at /media/<name> so the
// website and Meta's catalogue can fetch them. Only JPEG, PNG and WebP, checked by their first bytes.
const MAX_BYTES = 8 * 1024 * 1024;
// The website asks for photos at the width it shows them (/media/w/640/<name>): made once as WebP,
// kept in sized/ beside the originals. Originals stay for Meta, Instagram and zoom.
export const MEDIA_WIDTHS = [320, 640, 960, 1400];
const making = new Map();

function imageType(buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.length > 12 && buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return "";
}

export function createUploadsRouter({ config }) {
  const router = express.Router();
  const dir = path.resolve(config.UPLOAD_DIR);

  router.get("/media/w/:width/:name", async (req, res, next) => {
    try {
      const width = Number(req.params.width);
      const name = String(req.params.name);
      if (!MEDIA_WIDTHS.includes(width) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$/i.test(name) || name.includes("..")) return res.status(404).end();
      const source = path.join(dir, name);
      if (!(await stat(source).catch(() => null))) return res.status(404).end();
      const out = path.join(dir, "sized", `${width}-${name}.webp`);
      // Made again when the photo is newer than its sized copy (a see-through copy made again).
      const [from, sized] = await Promise.all([stat(source), stat(out).catch(() => null)]);
      if (!sized || sized.mtimeMs < from.mtimeMs) {
        if (!making.has(out)) {
          const tmp = `${out}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
          const work = mkdir(path.dirname(out), { recursive: true })
            .then(() => sharp(source, { limitInputPixels: 60_000_000 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toFile(tmp))
            .then(() => rename(tmp, out))
            .finally(() => making.delete(out));
          making.set(out, work);
        }
        await making.get(out);
      }
      res.set("Cross-Origin-Resource-Policy", "cross-origin");
      // The path is ours (checked name, fixed folder), so a dot in the upload folder's path is fine.
      res.sendFile(out, { maxAge: "30d", immutable: true, dotfiles: "allow", headers: { "Content-Type": "image/webp" } });
    } catch (error) {
      next(error);
    }
  });

  router.use("/media", express.static(dir, { maxAge: "30d", immutable: true, index: false, dotfiles: "deny", fallthrough: false, setHeaders: (res) => res.set("Cross-Origin-Resource-Policy", "cross-origin") }));

  router.post(
    "/api/uploads",
    requireAuth(),
    requirePermission("catalog:write", "studio:use"),
    express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: MAX_BYTES }),
    route(async (req, res) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const ext = imageType(body);
      if (!ext) throw httpError(400, "Upload a JPEG, PNG or WebP photo (up to 8 MB).", "NOT_AN_IMAGE");
      await mkdir(dir, { recursive: true });
      const name = `${randomBytes(12).toString("hex")}.${ext}`;
      await writeFile(path.join(dir, name), body, { flag: "wx" });
      const base = (config.PUBLIC_BASE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
      res.status(201).json({ url: `${base}/media/${name}` });
    }),
  );
  return router;
}
