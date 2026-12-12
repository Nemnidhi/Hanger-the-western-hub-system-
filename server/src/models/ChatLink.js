import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

const { ObjectId } = mongoose.Schema.Types;

// Every link we send in a chat (Instagram or WhatsApp, by staff or the assistant): which chat, which
// message, the pieces, and what she did with it: opened it on the website (how often, when), and the
// order it led to. The token is in the link itself ("cl"); an order link also opens at /c/<token>.
// kind: "pieces" (cards with Buy now / the whole look) or "order" (her bag, ready at checkout).
const chatLinkSchema = new mongoose.Schema(
  {
    ...tenantField,
    token: { type: String, required: true },
    channel: { type: String, enum: ["instagram", "whatsapp"], required: true },
    kind: { type: String, enum: ["pieces", "order"], required: true },
    threadId: { type: ObjectId, ref: "InstagramThread", default: null },
    conversationId: { type: ObjectId, ref: "Conversation", default: null },
    // The message that carried it (InstagramMessage or Message), for the status under that message.
    messageId: { type: ObjectId, default: null },
    codes: { type: [String], default: [] },
    items: { type: [{ _id: false, code: String, size: String, qty: Number }], default: [] },
    mediaId: { type: String, default: "" },
    // Sent as the private reply to this Instagram comment.
    commentId: { type: String, default: "" },
    // A staff member's name, or "assistant".
    sentBy: { type: String, default: "" },
    sentAt: { type: Date, required: true },
    // Only order links expire (the bag in the link); a piece link keeps working.
    expiresAt: { type: Date, default: null },
    openedAt: { type: Date, default: null },
    lastOpenedAt: { type: Date, default: null },
    opens: { type: Number, default: 0 },
    // The first order placed from it.
    orderId: { type: ObjectId, ref: "Order", default: null },
    orderedAt: { type: Date, default: null },
    orderNumber: { type: Number, default: 0 },
    orderTotalPaise: { type: Number, default: 0 },
  },
  { timestamps: true },
);
chatLinkSchema.index({ token: 1 }, { unique: true });
chatLinkSchema.index({ tenantId: 1, threadId: 1, sentAt: -1 });
chatLinkSchema.index({ tenantId: 1, conversationId: 1, sentAt: -1 });
chatLinkSchema.index({ tenantId: 1, sentAt: -1 });

export const ChatLink = mongoose.models.ChatLink || mongoose.model("ChatLink", chatLinkSchema);
