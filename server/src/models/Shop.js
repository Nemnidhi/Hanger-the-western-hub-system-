import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

const { ObjectId } = mongoose.Schema.Types;

// The website's customers sign in with a code sent to their WhatsApp number: no passwords. A code is
// kept only as a hash, lives 10 minutes and allows 5 tries; a session lives 60 days from its last use.

const loginCodeSchema = new mongoose.Schema(
  {
    ...tenantField,
    waId: { type: String, required: true },
    codeHash: { type: String, required: true },
    tries: { type: Number, default: 0 },
    usedAt: { type: Date, default: null },
    ip: { type: String, default: "" },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
loginCodeSchema.index({ tenantId: 1, waId: 1, createdAt: -1 });
loginCodeSchema.index({ tenantId: 1, ip: 1, createdAt: -1 });
loginCodeSchema.index({ tenantId: 1, createdAt: -1 });
// Kept a day after expiry for the rate limits, then removed by MongoDB.
loginCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 3600 });

const customerSessionSchema = new mongoose.Schema(
  {
    ...tenantField,
    contactId: { type: ObjectId, ref: "Contact", required: true },
    tokenHash: { type: String, required: true, unique: true },
    userAgent: { type: String, default: "" },
    lastSeenAt: { type: Date, default: () => new Date() },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
customerSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// A look she put together in the website's fitting room and saved: up to four pieces (a dress, or a
// top and a bottom, and a layer), each with the size she chose. Staff see her saved looks on her record.
const savedLookSchema = new mongoose.Schema(
  {
    ...tenantField,
    contactId: { type: ObjectId, ref: "Contact", required: true },
    name: { type: String, default: "My look", maxlength: 60 },
    pieces: {
      type: [{ _id: false, styleCode: { type: String, required: true }, size: { type: String, default: "" } }],
      validate: [(list) => list.length >= 1 && list.length <= 4, "A look has one to four pieces"],
    },
    key: { type: String, required: true },
  },
  { timestamps: true },
);
savedLookSchema.index({ tenantId: 1, contactId: 1, key: 1 }, { unique: true });
savedLookSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });

export const LoginCode = mongoose.models.LoginCode || mongoose.model("LoginCode", loginCodeSchema);
export const SavedLook = mongoose.models.SavedLook || mongoose.model("SavedLook", savedLookSchema);
export const CustomerSession = mongoose.models.CustomerSession || mongoose.model("CustomerSession", customerSessionSchema);
