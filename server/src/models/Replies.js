import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

// The automatic replies.
//
// MediaTag: the styles shown in one of the shop's Instagram posts, reels or ads, picked by staff. A
// comment on that post, a DM that replies to it or a WhatsApp chat that starts from its ad is then
// answered about those pieces.
const mediaTagSchema = new mongoose.Schema(
  {
    ...tenantField,
    mediaId: { type: String, required: true, trim: true, maxlength: 60 },
    mediaType: { type: String, default: "" },
    permalink: { type: String, default: "" },
    caption: { type: String, default: "", maxlength: 300 },
    thumbnail: { type: String, default: "" },
    postedAt: { type: Date, default: null },
    codes: { type: [String], default: [] },
    taggedBy: { type: String, default: "" },
    // What the AI (or the caption) thinks is in it, for staff to confirm with one tap; not used to
    // answer anyone until staff save it as codes.
    suggested: { type: [String], default: [] },
    suggestedBy: { type: String, default: "" },
    suggestedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
mediaTagSchema.index({ tenantId: 1, mediaId: 1 }, { unique: true });

// ReplyLog: one line per message the engine looked at and did not leave quietly: which layer answered
// (or that nobody could), the intent, and whether it went to staff. The Reports counters read this.
const replyLogSchema = new mongoose.Schema(
  {
    ...tenantField,
    channel: { type: String, enum: ["whatsapp", "instagram", "comment"], required: true },
    // flow (the owner's rules), context (a tagged post / a code), intent (the patterns), handoff (to
    // staff), none (not understood: the AI or staff), ai (phase 2).
    layer: { type: String, enum: ["flow", "context", "intent", "handoff", "none", "ai"], required: true },
    intent: { type: String, default: "" },
    handoff: { type: Boolean, default: false },
    ref: { type: String, default: "" },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);
replyLogSchema.index({ tenantId: 1, at: -1 });
replyLogSchema.index({ tenantId: 1, ref: 1 });

export const MediaTag = mongoose.models.MediaTag || mongoose.model("MediaTag", mediaTagSchema);
export const ReplyLog = mongoose.models.ReplyLog || mongoose.model("ReplyLog", replyLogSchema);
