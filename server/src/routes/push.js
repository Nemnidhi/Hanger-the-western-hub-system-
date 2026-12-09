import express from "express";
import { z } from "zod";
import { PushDevice, User, getSettings } from "../models/index.js";
import { requireAuth } from "../auth/middleware.js";
import { can } from "../auth/permissions.js";
import { audit } from "../audit.js";
import { httpError, parseBody, route } from "./validate.js";
import { KIND_PERMISSION, PUSH_KINDS, deliver, pushEndpointAllowed, sendWebPush, vapidFrom } from "../push/push.js";

// Notifications for the person signed in: the server's public key (for the browser to subscribe),
// their devices, which kinds they get and their quiet hours, and a test notification.
export function createPushRouter({ config, logger, send = sendWebPush }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;
  const vapid = vapidFrom(config);
  const time = z.union([z.literal(""), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time like 22:00")]);

  async function view(user) {
    const devices = await PushDevice.find({ tenantId, userId: user._id }).sort({ createdAt: -1 }).lean();
    const notify = user.notify || {};
    return {
      enabled: Boolean(vapid),
      publicKey: vapid?.publicKey || "",
      // Only the kinds this person's role may open.
      kinds: PUSH_KINDS.filter((kind) => can(user.role, KIND_PERMISSION[kind])),
      notify: { ...Object.fromEntries(PUSH_KINDS.map((kind) => [kind, notify[kind] ?? true])), quietFrom: notify.quietFrom || "", quietTo: notify.quietTo || "" },
      devices: devices.map((device) => ({ id: String(device._id), label: device.label, endpoint: device.endpoint, createdAt: device.createdAt, lastSentAt: device.lastSentAt })),
    };
  }

  // What a phone needs to install the staff app on its home screen, in the shop's own name.
  router.get("/manifest.webmanifest", route(async (req, res) => {
    const brand = (await getSettings(tenantId)).brandName || "Shop";
    res.set("Content-Type", "application/manifest+json; charset=utf-8");
    res.set("Cache-Control", "no-cache");
    res.send(
      JSON.stringify({
        name: `${brand} Staff`,
        short_name: `${brand.replace(/^the\s+/i, "")} Staff`.slice(0, 14),
        description: `Chats, orders, the counter and stock for ${brand}.`,
        id: "/",
        start_url: "/#today",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#f6f2ef",
        theme_color: "#7a2e4f",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
        shortcuts: [
          { name: "Counter sale", url: "/#counter", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
          { name: "Chats", url: "/#inbox", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
          { name: "Orders", url: "/#orders", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
        ],
      }),
    );
  }));

  router.get("/api/push", requireAuth(), route(async (req, res) => {
    res.json(await view(req.user));
  }));

  // This browser's subscription. A shared shop phone moves to whoever turns it on last.
  router.post("/api/push/devices", requireAuth(), route(async (req, res) => {
    if (!vapid) throw httpError(409, "Notifications are not set up on the server yet.", "PUSH_OFF");
    const body = parseBody(
      z.object({
        endpoint: z.string().max(1000),
        keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{40,200}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/) }),
        label: z.string().trim().max(80).optional().default(""),
      }),
      req,
    );
    if (!pushEndpointAllowed(body.endpoint)) throw httpError(400, "This browser's notification service is not one we know.", "BAD_ENDPOINT");
    await PushDevice.findOneAndUpdate(
      { tenantId, endpoint: body.endpoint },
      { $set: { userId: req.user._id, keys: body.keys, label: body.label }, $setOnInsert: { tenantId, endpoint: body.endpoint } },
      { upsert: true },
    );
    await audit({ req, action: "push.device_added", meta: { label: body.label } });
    res.json(await view(req.user));
  }));

  // Turned off on this browser (or signing out of it).
  router.post("/api/push/devices/remove", requireAuth(), route(async (req, res) => {
    const body = parseBody(z.object({ endpoint: z.string().max(1000).optional(), id: z.string().regex(/^[0-9a-f]{24}$/).optional() }), req);
    const filter = { tenantId, userId: req.user._id };
    if (body.id) filter._id = body.id;
    else if (body.endpoint) filter.endpoint = body.endpoint;
    else throw httpError(400, "Which device?", "NO_DEVICE");
    await PushDevice.deleteOne(filter);
    res.json(await view(req.user));
  }));

  router.put("/api/push/prefs", requireAuth(), route(async (req, res) => {
    const body = parseBody(z.object({ ...Object.fromEntries(PUSH_KINDS.map((kind) => [kind, z.boolean().optional()])), quietFrom: time.optional(), quietTo: time.optional() }), req);
    const set = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined).map(([key, value]) => [`notify.${key}`, value]));
    const user = await User.findOneAndUpdate({ _id: req.user._id, tenantId }, { $set: set }, { new: true, runValidators: true });
    res.json(await view(user));
  }));

  // A test to this person's own devices, so they can see it arrive.
  router.post("/api/push/test", requireAuth(), route(async (req, res) => {
    if (!vapid) throw httpError(409, "Notifications are not set up on the server yet.", "PUSH_OFF");
    const note = { kind: "test", title: "Notifications are on", body: "New chats and orders will show up here, even with the app closed.", url: "/#account", tag: "test", ttl: 600 };
    const result = await deliver({ tenantId, userIds: [req.user._id], note, vapid, send, logger });
    res.json({ ...result, ...(await view(req.user)) });
  }));

  return router;
}
