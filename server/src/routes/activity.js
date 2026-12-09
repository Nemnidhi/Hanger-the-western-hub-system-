import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AuditLog } from "../models/index.js";
import { requireAuth, requirePermission } from "../auth/middleware.js";
import { parseBody, route } from "./validate.js";

// The owner's Activity page: who did what, from the audit log, in plain words. Read only; the log
// itself is never edited by the app.

const rs = (paise) => (Number.isFinite(paise) ? `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "");
const REFUND = { original: "to the original payment", cash: "in cash", upi: "by UPI", card: "to the card", exchange: "as an exchange", store_credit: "as store credit", none: "with no refund" };
const PAY = { store_cash: "cash", store_upi: "UPI", store_card: "card" };
const ORDER_ACTIONS = { cancel: "cancelled order", confirm: "confirmed order", pack: "packed order", ship: "shipped order", deliver: "marked delivered: order", return: "took back the whole order", rto: "marked came back (RTO): order", state: "set the delivery state of order", "payment-choice": "changed the payment of order" };

/** The group (for the filter) and the sentence for one log row. */
export function describe(row) {
  const m = row.meta || {};
  const order = m.number ? ` #${m.number}` : "";
  switch (row.action) {
    case "order.store_sale":
      return ["money", `billed${order} at the counter, ${rs(m.totalPaise)} by ${PAY[m.method] || "—"}${m.code ? `, code ${m.code}` : ""}${m.pointsUsed ? `, ${m.pointsUsed} points used` : ""}`];
    case "order.return":
      return ["money", `took back ${m.pieces || ""} piece${m.pieces === 1 ? "" : "s"} of order${order}${m.refundPaise ? `, ${rs(m.refundPaise)} back ${REFUND[m.refundMethod] || ""}` : ""}`];
    case "customer.points":
      return ["money", `${m.points >= 0 ? "added" : "took off"} ${Math.abs(m.points || 0)} points by hand`];
    case "creator.payout":
      return ["money", "recorded a creator payout"];
    case "style.update":
      if (m.priceFrom !== undefined) return ["prices", `changed the price of ${m.name || "a piece"} (${m.code || ""}) from ${rs(m.priceFrom)} to ${rs(m.priceTo)}`];
      if (m.statusTo) return ["catalogue", `set ${m.name || "a piece"} (${m.code || ""}) to ${m.statusTo}`];
      return ["catalogue", `edited ${m.name || "a piece"}${m.code ? ` (${m.code})` : ""}`];
    case "style.create":
      return ["catalogue", "added a piece"];
    case "markdown.start":
      return ["prices", "started a markdown"];
    case "markdown.end":
      return ["prices", "ended a markdown"];
    case "settings.update":
      return ["settings", `changed settings${Array.isArray(m.fields) && m.fields.length ? ` (${m.fields.slice(0, 4).join(", ")})` : ""}`];
    case "location.create":
    case "location.update":
      return ["settings", "changed a location"];
    case "user.created":
      return ["team", `added a team member (${m.role || ""})`];
    case "user.updated":
      return ["team", `changed a team member${m.role ? `: role ${m.role}` : ""}${m.status ? `: ${m.status}` : ""}`];
    case "user.password_reset":
      return ["team", "gave a team member a new password"];
    case "user.two_factor_reset":
      return ["team", "reset a team member's two-step login"];
    case "auth.login":
      return ["sign-in", "signed in"];
    case "auth.logout":
      return ["sign-in", "signed out"];
    case "auth.login_failed":
      return ["sign-in", m.reason === "unknown_email" ? "sign-in with an email that is not on the team" : m.reason === "disabled" ? "sign-in to a disabled account" : "wrong password"];
    case "auth.two_factor_failed":
    case "auth.recovery_code_failed":
      return ["sign-in", "wrong two-step code"];
    case "auth.two_factor_passed":
      return ["sign-in", "passed two-step login"];
    case "auth.recovery_code_used":
      return ["sign-in", "used a recovery code"];
    case "auth.password_changed":
      return ["sign-in", "changed their password"];
    case "auth.two_factor_enabled":
      return ["sign-in", "turned on two-step login"];
    case "auth.sessions_ended":
      return ["sign-in", m.others ? "signed out their other devices" : "signed out a device"];
    case "stock.receive":
      return ["stock", "received stock"];
    case "stock.count":
      return ["stock", "corrected stock after a count"];
    case "stock.transfer":
    case "transfer.update":
      return ["stock", "moved stock between locations"];
    case "broadcast.send":
      return ["messages", "sent a broadcast"];
    case "order.book_courier":
      return ["orders", `booked the courier${order}`];
    case "order.cancel_courier":
      return ["orders", `cancelled the courier booking${order}`];
    default: {
      if (WORDS[row.action]) return WORDS[row.action];
      const [area, act] = String(row.action).split(".");
      if (area === "order" && ORDER_ACTIONS[act]) return [act === "cancel" ? "money" : "orders", `${ORDER_ACTIONS[act]}${order}`];
      if (area === "po" || area === "purchase") return ["stock", "updated a supplier order or bill"];
      return ["other", String(row.action).replace(/[._]/g, " ")];
    }
  }
}

// The rest, in plain words: [group, sentence].
const WORDS = {
  "style.group": ["catalogue", "joined styles as colours of one design"],
  "style.ungroup": ["catalogue", "split a style out of its colour group"],
  "style.import": ["catalogue", "imported pieces from a sheet"],
  "studio.start": ["catalogue", "started photos in the studio"],
  "studio.remake": ["catalogue", "remade a studio photo"],
  "studio.piece": ["catalogue", "made studio photos of a piece"],
  "studio.colours": ["catalogue", "made colour photos in the studio"],
  "studio.apply": ["catalogue", "put studio photos on a piece"],
  "instagram.order_link": ["messages", "sent an order link on Instagram"],
  "instagram.reply": ["messages", "replied on Instagram"],
  "instagram.post": ["messages", "posted on Instagram"],
  "instagram.post_tagged": ["catalogue", "tagged pieces on an Instagram post"],
  "instagram.tags_suggested": ["catalogue", "asked for tag suggestions on a post"],
  "instagram.pieces_sent": ["messages", "sent pieces on Instagram"],
  "picks.send": ["messages", "sent picks to a customer"],
  "brief.send": ["messages", "sent the morning brief"],
  "broadcast.create": ["messages", "drafted a broadcast"],
  "broadcast.cancel": ["messages", "cancelled a broadcast"],
  "customer.update": ["other", "edited a customer"],
  "customer.sizes": ["other", "saved a customer's sizes"],
  "creator.create": ["money", "added a creator"],
  "creator.update": ["money", "changed a creator's terms"],
  "po.create": ["stock", "made a supplier order"],
  "po.send": ["stock", "sent a supplier order"],
  "po.receive": ["stock", "received a supplier order"],
  "po.cancel": ["stock", "cancelled a supplier order"],
  "purchase.update": ["stock", "updated a supplier bill"],
};

// Busy, low-value rows kept out of the page (still in the log).
const QUIET = ["message.queued", "media.viewed", "conversation.updated", "instagram.thread_updated", "push.device_added", "templates.sync_requested", "auth.two_factor_passed"];
export const GROUPS = ["money", "prices", "team", "sign-in", "settings", "stock", "orders", "catalogue", "messages", "other"];

export function createActivityRouter({ config }) {
  const router = express.Router();
  const tenantId = config.TENANT_ID;

  router.get("/api/activity", requireAuth(), requirePermission("activity:read"), route(async (req, res) => {
    const query = parseBody(z.object({ group: z.enum(GROUPS).optional(), person: z.string().regex(/^[0-9a-f]{24}$/i).optional(), before: z.iso.datetime().optional() }), { body: req.query });
    const filter = { tenantId, action: mongoose.trusted({ $nin: QUIET }) };
    if (query.person) filter.actorId = new mongoose.Types.ObjectId(query.person);
    if (query.before) filter.at = mongoose.trusted({ $lt: new Date(query.before) });
    // Groups are worked out from the action, so the page reads a few batches until it has enough rows.
    const rows = [];
    let cursorAt = filter.at;
    for (let batch = 0; batch < 6 && rows.length < 60; batch += 1) {
      const found = await AuditLog.find({ ...filter, ...(cursorAt ? { at: cursorAt } : {}) }).sort({ at: -1 }).limit(200).lean();
      for (const row of found) {
        const [group, text] = describe(row);
        if (!query.group || query.group === group) rows.push({ _id: row._id, at: row.at, who: row.actorName || (row.action === "auth.login_failed" ? "Someone" : "System"), actorId: row.actorId, group, text, ip: row.ip });
      }
      if (found.length < 200) {
        cursorAt = null;
        break;
      }
      cursorAt = mongoose.trusted({ $lt: found[found.length - 1].at });
    }
    const page = rows.slice(0, 60);
    res.json({ rows: page, more: rows.length > 60 || Boolean(cursorAt), groups: GROUPS });
  }));

  return router;
}
