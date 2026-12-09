// Development and tests only (STUDIO_STAND_IN=true): the studio without the Anthropic and Photoroom
// accounts. Photos come back unchanged and the write-up is a template marked as such, so the screens,
// jobs and "apply to style" can be tried end to end. Never used in production (config refuses it).

import sharp from "sharp";
import { labOf } from "./colour.js";

/**
 * Development only (STUDIO_STAND_IN_GEMINI=true and no Gemini key): Gemini's place without the account.
 * Model and product photos come back as the photo given; a recolour tints the shop's photo towards the
 * box's main colour, so "Add colours" and its colour check can be tried on screen.
 */
export function createStandInGemini() {
  const same = async ({ images }) => ({ buffer: images[0].buffer, mediaType: images[0].mediaType });
  return {
    name: "stand-in",
    model: same,
    product: same,
    async recolour({ base, swatchHex = "" }) {
      const lab = labOf(swatchHex);
      if (!lab) return { buffer: base.buffer, mediaType: base.mediaType };
      const hex = swatchHex.replace("#", "");
      const rgb = { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
      return { buffer: await sharp(base.buffer).rotate().tint(rgb).jpeg({ quality: 90 }).toBuffer(), mediaType: "image/jpeg" };
    },
  };
}

export function createStandInImages() {
  return {
    name: "stand-in",
    async render({ image }) {
      return { buffer: image.buffer, mediaType: image.mediaType };
    },
  };
}

export function createStandInCopywriter() {
  return {
    name: "stand-in",
    async write({ context }) {
      const name = context.styleName || "New arrival";
      const sizes = context.sizes?.length ? ` Sizes ${context.sizes.join(", ")}.` : "";
      return {
        name,
        category: "other",
        outfitPart: "other",
        colour: "",
        pattern: "",
        fabricLooksLike: "",
        neckline: "",
        sleeve: "",
        fit: "",
        occasion: [],
        websiteDescription: `[Stand-in write-up: connect Claude for the real one] ${name} from ${context.brandName || "the boutique"}, picked by hand in small batches.${context.notes ? ` Notes: ${context.notes}` : ""}`,
        highlights: ["Picked by hand", "Small batch"],
        instagramCaption: `New in: ${name}.\nDM us or WhatsApp to order.${sizes}`,
        hashtags: [...(context.hashtags || []), "NewIn"],
        altText: `Photo of the ${name.toLowerCase()}`,
        toCheck: ["This is a stand-in write-up: connect Claude (ANTHROPIC_API_KEY) for a real one"],
        writtenBy: "stand-in",
      };
    },
  };
}
