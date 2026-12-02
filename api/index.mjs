// Vercel: the API and the built staff app as one function, for a SALES DEMO only (DEMO_MODE=true).
// No worker runs here, so queued jobs (WhatsApp sends, the photo studio, broadcasts, follow-ups) wait.
// Photos added during a demo are kept in /tmp and go when Vercel recycles the function. Real shops run
// on a server of their own (deploy/vps). Settings: deploy/vercel/README.md.
import path from "node:path";
import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/src/config.js";
import { createLogger } from "../server/src/logger.js";
import { connectDb } from "../server/src/db.js";
import { createApp } from "../server/src/app.js";
import "../server/src/models/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.UPLOAD_DIR ||= "/tmp/hanger-uploads";
process.env.WEB_DIST_DIR ||= path.join(root, "web", "dist");

let ready;
function start() {
  ready ??= (async () => {
    const config = loadConfig();
    if (!config.DEMO_MODE) throw new Error("The Vercel entry is for demos only: set DEMO_MODE=true.");
    // The sample pieces' drawings ship with the function; uploads land next to them.
    await mkdir(config.UPLOAD_DIR, { recursive: true });
    await cp(path.join(root, "deploy", "vercel", "media"), config.UPLOAD_DIR, { recursive: true, force: false });
    const logger = createLogger({ level: config.LOG_LEVEL, name: "hanger-vercel" });
    await connectDb(config.MONGODB_URI, { logger });
    return createApp({ config, logger });
  })().catch((error) => {
    ready = undefined; // the next request tries again
    throw error;
  });
  return ready;
}

export default async function handler(req, res) {
  let app;
  try {
    app = await start();
  } catch (error) {
    console.error(error?.message || error);
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "NOT_READY" }));
    return;
  }
  return app(req, res);
}
