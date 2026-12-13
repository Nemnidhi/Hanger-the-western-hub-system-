import mongoose from "mongoose";
import { tenantField } from "./tenant.js";

const { ObjectId } = mongoose.Schema.Types;

// The photo studio: staff upload plain photos of a piece (front, and back if they have it); the system
// makes the shop's photos from them (clean white front and back, brand backdrop, and on request several
// AI model shots and a ghost-mannequin shot) and writes the
// website description and Instagram caption. Staff check it, pick, edit and apply it to a style.
export const STUDIO_KINDS = ["white", "studio", "model", "ghost", "product"];

const outputSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: STUDIO_KINDS, required: true },
    // Which photo this one is, when a job makes several of a kind ("white-back", "model-3"); "" = the kind.
    key: { type: String, default: "" },
    // Which uploaded photo it is made from: 0 = the front, 1 = the back.
    source: { type: Number, default: 0 },
    label: { type: String, default: "" },
    // The model's pose for an AI model shot (Photoroom's virtualModel.pose).
    pose: { type: String, default: "" },
    // For a product photo (no model): "top", "bottom" or "detail" (a close-up of the design and fabric).
    part: { type: String, default: "" },
    // Who makes an AI model shot: "gemini" or "photoroom" ("" = the photo's usual route).
    engine: { type: String, default: "" },
    // What making this photo cost, in US dollars (0 when its cut-out was already paid for).
    costUsd: { type: Number, default: 0 },
    status: { type: String, enum: ["queued", "done", "failed", "skipped"], default: "queued" },
    url: { type: String, default: "" },
    // AI-generated (a model or mannequin that was not in the photo): staff check the piece matches.
    generated: { type: Boolean, default: false },
    // "Add colours": the live piece's own photo this one recolours (our /media URL), and how close the
    // made photo's colour came to the supplier's box (swatch, the colour found, delta E, verdict).
    ref: { type: String, default: "" },
    colourCheck: {
      type: new mongoose.Schema(
        { swatch: String, found: String, deltaE: Number, share: Number, accent: String, accentFound: String, accentDeltaE: Number, verdict: { type: String, enum: ["close", "check", "off"] } },
        { _id: false },
      ),
      default: null,
    },
    error: { type: String, default: "" },
  },
  { _id: false },
);

const copySchema = new mongoose.Schema(
  {
    name: String,
    category: String,
    outfitPart: String,
    colour: String,
    pattern: String,
    fabricLooksLike: String,
    neckline: String,
    sleeve: String,
    fit: String,
    occasion: [String],
    websiteDescription: String,
    highlights: [String],
    instagramCaption: String,
    hashtags: [String],
    altText: String,
    // What staff must confirm before it goes out (fabric, lining, how it fits...).
    toCheck: [String],
    writtenBy: String,
  },
  { _id: false },
);

const studioJobSchema = new mongoose.Schema(
  {
    ...tenantField,
    sources: { type: [String], default: [] },
    notes: { type: String, default: "", maxlength: 600 },
    styleId: { type: ObjectId, ref: "Style", default: null },
    outputs: { type: [outputSchema], default: [] },
    copyStatus: { type: String, enum: ["queued", "done", "failed", "skipped"], default: "queued" },
    copyError: { type: String, default: "" },
    copy: { type: copySchema, default: null },
    copyCostUsd: { type: Number, default: 0 },
    // Made from a supplier's catalogue photo, before the pieces arrive: the style it makes is a pre-order.
    preorder: { type: Boolean, default: false },
    // Bulk import from a supplier's pictures: when every part is made, the job makes a draft style by
    // itself (state waiting -> making -> made, or failed) with these sizes and a placeholder Rs 1 price;
    // staff then set the price, quantity, sizes and colour in the catalogue before it goes live.
    draft: {
      type: new mongoose.Schema(
        {
          sizes: { type: [String], default: [] },
          // A picture showing the design in several colours makes one piece per colour: this one's colour,
          // and the design code they share (the website shows them as colour choices of one piece).
          colour: { type: String, default: "", maxlength: 40 },
          design: { type: String, default: "", maxlength: 24 },
          state: { type: String, enum: ["waiting", "making", "made", "failed"], default: "waiting" },
          styleId: { type: ObjectId, ref: "Style", default: null },
          error: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: null,
    },
    // "Add colours" to a live piece: the piece its photos are recoloured from, and the main and accent
    // colours read from the supplier's box (sources[0]) for the colour check.
    recolour: {
      type: new mongoose.Schema(
        {
          fromStyleId: { type: ObjectId, ref: "Style", required: true },
          fromCode: { type: String, default: "" },
          swatch: { type: String, default: "" },
          accent: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: null,
    },
    // What staff said the piece is (New piece): "top", "bottom", "dress", "set" (a co-ord) or "layer" (a
    // jacket, shrug...). The model photos dress the model to suit (a top over plain bottoms, a set worn
    // whole) and the write-up's category follows it. "" = not said (older jobs, bulk import).
    pieceType: { type: String, enum: ["", "top", "bottom", "dress", "set", "layer"], default: "" },
    // How to style this piece's model photos, from staff ("blue jeans and white sneakers"): ahead of the
    // shop's styling guide.
    styling: { type: String, default: "", maxlength: 300 },
    // Other colours of the same design, given with the New piece: each a name and a photo of that colour.
    // When the piece is applied to a style, one "Add colours" job per colour starts from its photos.
    colours: {
      type: [new mongoose.Schema({ colour: { type: String, required: true, maxlength: 40 }, image: { type: String, required: true, maxlength: 500 } }, { _id: false })],
      default: [],
    },
    colourJobs: { type: [ObjectId], default: [] },
    colourError: { type: String, default: "" },
    appliedTo: { type: ObjectId, ref: "Style", default: null },
    appliedAt: { type: Date, default: null },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);
studioJobSchema.index({ tenantId: 1, createdAt: -1 });

/** "working" while any part is queued, else "ready" (some parts may have failed or been skipped). */
studioJobSchema.virtual("status").get(function status() {
  const making = this.draft && ["waiting", "making"].includes(this.draft.state);
  return making || this.copyStatus === "queued" || this.outputs.some((output) => output.status === "queued") ? "working" : "ready";
});
studioJobSchema.set("toJSON", { virtuals: true });

export const StudioJob = mongoose.models.StudioJob || mongoose.model("StudioJob", studioJobSchema);
