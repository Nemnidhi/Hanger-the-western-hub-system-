import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

const { ObjectId } = mongoose.Schema.Types;

// Instagram direct messages and comments on the brand's professional account. Kept apart from the
// WhatsApp chats: Instagram knows a person by an Instagram-scoped id, not a phone number. Staff can
// link a thread to a customer by her phone, so her orders show beside it.

const threadSchema = new mongoose.Schema(
  {
    ...tenantField,
    // Her Instagram-scoped id for our account.
    igsid: { type: String, required: true },
    username: { type: String, default: "" },
    name: { type: String, default: "" },
    contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", default: null },
    phone: { type: String, default: "" },
    status: { type: String, enum: ["open", "closed"], default: "open" },
    lastInboundAt: { type: Date, default: null },
    lastMessageAt: { type: Date, default: null },
    unread: { type: Number, default: 0 },
    profileAt: { type: Date, default: null },
    // The automatic replies: the pieces this thread is about (the reel she replied to, the post she
    // commented on, a code she sent), when the assistant last introduced itself, and until when it
    // stays quiet here (it handed over, or staff paused it), with the reason for staff.
    contextCodes: { type: [String], default: [] },
    contextAt: { type: Date, default: null },
    // The reel or post those pieces came from ("" when she named them), for the links' marks.
    contextMediaId: { type: String, default: "" },
    assistantIntroAt: { type: Date, default: null },
    assistantOffUntil: { type: Date, default: null },
    assistantNote: { type: String, default: "" },
    // The last time pieces (cards or an order link) were sent here, and her last order from a link we
    // sent: no order since the cards, and staff get a nudge before the 24-hour reply window closes.
    cardsSentAt: { type: Date, default: null },
    orderedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
threadSchema.index({ tenantId: 1, igsid: 1 }, { unique: true });
threadSchema.index({ tenantId: 1, lastMessageAt: -1 });

const messageSchema = new mongoose.Schema(
  {
    ...tenantField,
    threadId: { type: mongoose.Schema.Types.ObjectId, ref: "InstagramThread", required: true },
    direction: { type: String, enum: ["in", "out"], required: true },
    // Instagram's id for the message (inbound on arrival, outbound once sent).
    mid: { type: String },
    // dm; comment_reply (our private reply to her comment); story_reply / story_mention (hers).
    kind: { type: String, enum: ["dm", "comment_reply", "story_reply", "story_mention"], default: "dm" },
    text: { type: String, default: "" },
    attachments: { type: [{ _id: false, type: { type: String }, url: String, mediaId: String, title: String }], default: [] },
    // Inbound: the quick-reply button she tapped (its payload); the story or post her message replies to.
    payload: { type: String, default: "" },
    replyToMediaId: { type: String, default: "" },
    // Outbound from the assistant: product cards (Buy now / Order on WhatsApp), extra photos and
    // quick-reply buttons, sent after the text. sentParts counts the parts already sent, so a retry
    // never sends the text twice. tag HUMAN_AGENT: a staff reply after 24 hours (up to 7 days).
    cards: { type: [{ _id: false, code: String, title: String, subtitle: String, image: String, buyUrl: String, waUrl: String, lookUrl: String }], default: [] },
    images: { type: [String], default: [] },
    quickReplies: { type: [{ _id: false, title: String, payload: String }], default: [] },
    // A private reply to a comment with no piece to show: link buttons (Shop now / Order on WhatsApp).
    buttons: { type: [{ _id: false, title: String, url: String }], default: [] },
    sentParts: { type: Number, default: 0 },
    // Instagram's ids for every part sent (text, cards, photos): their echoes are ours, not staff's.
    partMids: { type: [String], default: [] },
    tag: { type: String, default: "" },
    // Inbound: the message the assistant answered with this one (outbound).
    replyTo: { type: mongoose.Schema.Types.ObjectId, default: null },
    // For a private reply: the comment it answers.
    commentId: { type: String, default: "" },
    status: { type: String, enum: ["received", "queued", "sent", "failed"], required: true },
    error: { type: String, default: "" },
    sentBy: { type: String, default: "" },
    // A photo she sent (a screenshot of a reel): the pieces the AI saw in it, best first. "pending"
    // while it looks; "sure" (the assistant may answer with them), "unsure" (staff choose), "none", "failed".
    matchStatus: { type: String, enum: ["", "pending", "sure", "unsure", "none", "failed"], default: "" },
    matches: { type: [{ _id: false, code: String, confidence: Number }], default: [] },
    matchError: { type: String, default: "" },
    matchUsage: { input: { type: Number, default: 0 }, output: { type: Number, default: 0 } },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
messageSchema.index({ tenantId: 1, mid: 1 }, { unique: true, partialFilterExpression: { mid: { $type: "string" } } });
messageSchema.index({ threadId: 1, at: 1 });
messageSchema.index({ tenantId: 1, partMids: 1 });
messageSchema.index({ tenantId: 1, replyTo: 1 }, { partialFilterExpression: { replyTo: { $type: "objectId" } } });

const commentSchema = new mongoose.Schema(
  {
    ...tenantField,
    commentId: { type: String, required: true },
    mediaId: { type: String, default: "" },
    // Set when the comment is a reply inside another comment's thread (never answered automatically).
    parentId: { type: String, default: "" },
    fromId: { type: String, default: "" },
    username: { type: String, default: "" },
    text: { type: String, default: "" },
    at: { type: Date, default: () => new Date() },
    // The keyword rule it matched ("" = none), and what was sent.
    keyword: { type: String, default: "" },
    privateReply: { status: { type: String, default: "" }, at: { type: Date, default: null }, error: { type: String, default: "" } },
    publicReply: { status: { type: String, default: "" }, at: { type: Date, default: null }, error: { type: String, default: "" } },
  },
  { timestamps: true },
);
commentSchema.index({ tenantId: 1, commentId: 1 }, { unique: true });
commentSchema.index({ tenantId: 1, at: -1 });
commentSchema.index({ tenantId: 1, fromId: 1, mediaId: 1, at: -1 });

// A post the staff app put on the shop's Instagram: a style's photos as one post (a carousel when there
// are several) with its caption. The post is then tagged with the style, so comments and DMs about it
// are answered with that piece.
const postSchema = new mongoose.Schema(
  {
    ...tenantField,
    styleId: { type: ObjectId, ref: "Style", required: true },
    code: { type: String, required: true },
    images: { type: [String], default: [] },
    caption: { type: String, default: "", maxlength: 2200 },
    status: { type: String, enum: ["queued", "posted", "failed"], default: "queued" },
    mediaId: { type: String, default: "" },
    permalink: { type: String, default: "" },
    error: { type: String, default: "" },
    by: { type: String, default: "" },
    postedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
postSchema.index({ tenantId: 1, styleId: 1, createdAt: -1 });

// An order link staff send in an Instagram chat: the pieces and sizes, made into her bag when she opens
// it on the website, straight to checkout. The token in the link is the only key; it lasts 7 days.
const cartLinkSchema = new mongoose.Schema(
  {
    ...tenantField,
    token: { type: String, required: true },
    threadId: { type: ObjectId, ref: "InstagramThread", default: null },
    mediaId: { type: String, default: "" },
    items: { type: [{ _id: false, code: String, size: String, qty: Number }], default: [] },
    createdBy: { type: String, default: "" },
    expiresAt: { type: Date, required: true },
    openedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
cartLinkSchema.index({ token: 1 }, { unique: true });

export const InstagramCartLink = mongoose.models.InstagramCartLink || mongoose.model("InstagramCartLink", cartLinkSchema);
export const InstagramPost = mongoose.models.InstagramPost || mongoose.model("InstagramPost", postSchema);
export const InstagramThread = mongoose.models.InstagramThread || mongoose.model("InstagramThread", threadSchema);
export const InstagramMessage = mongoose.models.InstagramMessage || mongoose.model("InstagramMessage", messageSchema);
export const InstagramComment = mongoose.models.InstagramComment || mongoose.model("InstagramComment", commentSchema);
