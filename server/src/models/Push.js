import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

// A phone or computer where a staff member turned notifications on (web push). The endpoint is the
// push service's address for that one browser; the keys encrypt what is sent to it, so only that
// browser can read it. A device the push service says is gone is deleted.
const pushDeviceSchema = new mongoose.Schema(
  {
    ...tenantField,
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    endpoint: { type: String, required: true, maxlength: 1000 },
    keys: {
      p256dh: { type: String, required: true, maxlength: 200 },
      auth: { type: String, required: true, maxlength: 100 },
    },
    // "Chrome on Android", for the person's own list of devices.
    label: { type: String, default: "", maxlength: 80 },
    lastSentAt: { type: Date, default: null },
  },
  { timestamps: true },
);

pushDeviceSchema.index({ tenantId: 1, endpoint: 1 }, { unique: true });
pushDeviceSchema.index({ tenantId: 1, userId: 1 });

export const PushDevice = mongoose.models.PushDevice || mongoose.model("PushDevice", pushDeviceSchema);
