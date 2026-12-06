import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { RetryableError } from "../jobs/queue.js";

// The write-up for a piece, from its photos: name, attributes for the catalogue and outfit picks,
// the website description, selling points, the Instagram caption and hashtags, and alt text.
// Written by Claude (Anthropic key) or Gemini (Google key) on the brand's own account. Only what the photo shows is stated as
// fact; anything else (fabric, lining, stretch) goes to "toCheck" for staff to confirm.

export const CATEGORIES = ["dresses", "tops", "shirts", "t-shirts", "trousers", "jeans", "skirts", "shorts", "co-ords", "jumpsuits", "jackets", "cardigans", "shrugs", "other"];

export const CopySchema = z.object({
  name: z.string().describe("Short product name, 2-5 words, e.g. 'Satin slip dress'"),
  category: z.enum(CATEGORIES),
  outfitPart: z.enum(["dress", "top", "bottom", "layer", "other"]).describe("dress = a whole look (dress, co-ord set, jumpsuit)"),
  colour: z.string().describe("Plain colour words a shopper would use, e.g. 'dusty rose'"),
  pattern: z.string().describe("solid, floral, stripes, checks, block print, ... or '' if unsure"),
  fabricLooksLike: z.string().describe("What the fabric looks like, e.g. 'satin-finish', 'linen-look'; '' if unsure"),
  neckline: z.string(),
  sleeve: z.string(),
  fit: z.string().describe("relaxed, fitted, bodycon, oversized, A-line, straight, ... or ''"),
  occasion: z.array(z.string()).describe("1-3 of: work, brunch, day out, date, party, festive, travel, college, vacation"),
  websiteDescription: z.string().describe("50-90 words for the product page"),
  highlights: z.array(z.string()).describe("3-5 short selling points, under 8 words each"),
  instagramCaption: z.string().describe("Caption without hashtags"),
  hashtags: z.array(z.string()).describe("8-12 hashtags without the # sign"),
  altText: z.string().describe("One plain sentence describing the photo for screen readers"),
  toCheck: z.array(z.string()).describe("Things staff must confirm before publishing"),
});

export const SYSTEM = `You write product listings for an Indian clothing shop that sells on its own website, Instagram and WhatsApp. Staff send you plain photos of one piece of clothing (on a hanger, flat, or on a person) with a few notes.

Rules:
- Describe only what the photos show. Fabric, composition, lining, stretch, care and measurements are facts only when the staff notes give them. Otherwise put your best reading in fabricLooksLike, write "looks like" or nothing in the copy, and add a line to toCheck such as "Fabric: looks like satin, please confirm".
- Never invent prices, discounts, stock counts, delivery promises or sizes. Use the sizes and price only when the notes give them.
- Indian English, warm and clear, like a stylist talking to a regular customer. No "best", "perfect", "must-have", "elevate" or other filler, and no claims about quality the photo cannot show.
- Website description: 50-90 words. What it is, how it sits, one or two ways to style it.
- Highlights: 3-5 short lines (cut or fit, fabric look, a detail, a styling idea).
- Instagram caption: a short hook on the first line, one or two lines on how to wear it, then a call to action to DM or WhatsApp to order (with the sizes if known). At most two emoji. No hashtags in the caption.
- Hashtags: 8-12 without the # sign, no spaces; include the brand's own hashtags you are given, then specific ones (the piece, the colour, the occasion, the city).
- If the photo shows more than one piece, write about the main piece and say so in toCheck.`;

/** Turns the SDK's errors into the job queue's terms: retry later, or stop with a reason. */
export function asJobError(error) {
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) {
    return new RetryableError(`Claude is busy (${error.message}); trying again shortly`);
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return Object.assign(new Error("The Anthropic API key was refused. Check ANTHROPIC_API_KEY on the server."), { permanent: true });
  }
  if (error instanceof Anthropic.BadRequestError) {
    return Object.assign(new Error(`Claude could not read this request: ${error.message}`), { permanent: true });
  }
  return error;
}

/** What the writer is told about the shop and the piece, one fact a line. */
export function copyFacts(context) {
  return [
    `Brand: ${context.brandName || "the boutique"}${context.city ? `, ${context.city}` : ""}.`,
    context.line ? `What the shop sells: ${context.line}.` : "",
    context.voice ? `The owner's notes on the brand's voice: ${context.voice}` : "",
    context.hashtags?.length ? `The brand's own hashtags (always include): ${context.hashtags.join(", ")}` : "",
    context.styleName ? `Catalogue name so far: ${context.styleName}` : "",
    context.price ? `Price: ${context.price}` : "",
    context.sizes?.length ? `Sizes: ${context.sizes.join(", ")}` : "",
    context.notes ? `Staff notes: ${context.notes}` : "Staff notes: none.",
  ].filter(Boolean);
}

/**
 * Who writes the listings. STUDIO_COPY_BY "claude" or "gemini" picks one; "auto" takes Claude when
 * its key is set, else Gemini on the same Google key as the model photos (a fraction of the price).
 */
export function copywriterFromConfig(config, fetchImpl = fetch) {
  const by = config.STUDIO_COPY_BY || "auto";
  if (config.ANTHROPIC_API_KEY && by !== "gemini") {
    return createClaudeCopywriter({ client: new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }), model: config.STUDIO_COPY_MODEL });
  }
  if (config.GEMINI_API_KEY && by !== "claude") {
    return createGeminiCopywriter({ apiKey: config.GEMINI_API_KEY, base: config.GEMINI_API_BASE, model: config.GEMINI_COPY_MODEL, fetchImpl });
  }
  return null;
}

// The listing's shape for Gemini's structured output (the same schema Claude fills).
const COPY_JSON_SCHEMA = (() => {
  const { $schema, ...schema } = z.toJSONSchema(CopySchema);
  return schema;
})();

export function createGeminiCopywriter({ apiKey, base = "https://generativelanguage.googleapis.com", model = "gemini-3.8-flash", fetchImpl = fetch }) {
  const url = `${base.replace(/\/$/, "")}/v1beta/models/${model}:generateContent`;
  return {
    name: "gemini",
    async write({ images, context }) {
      const body = {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: "user",
            parts: [
              ...images.map((image) => ({ inline_data: { mime_type: image.mediaType, data: image.base64 } })),
              { text: `${copyFacts(context).join("\n")}\n\nWrite the listing for this piece.` },
            ],
          },
        ],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: COPY_JSON_SCHEMA, maxOutputTokens: 16000 },
      };
      let response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        throw new RetryableError(`Gemini could not be reached (${error.message})`);
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data?.error?.message || `HTTP ${response.status}`;
        if (response.status === 402) throw Object.assign(new Error(`Google needs credit on the Gemini project before it writes (${detail})`), { permanent: true });
        if (response.status === 429 || response.status >= 500) throw new RetryableError(`Gemini is busy (${detail}); trying again shortly`);
        if (response.status === 401 || response.status === 403) throw Object.assign(new Error("Google refused the Gemini API key. Check GEMINI_API_KEY on the server."), { permanent: true });
        throw Object.assign(new Error(`Gemini could not write this listing: ${detail}`), { permanent: true });
      }
      const candidate = data.candidates?.[0];
      if (!candidate || ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "RECITATION"].includes(candidate.finishReason) || data.promptFeedback?.blockReason) {
        throw Object.assign(new Error("Gemini declined to describe this photo. Try a plainer photo of the piece."), { permanent: true });
      }
      const text = (candidate.content?.parts || []).filter((part) => !part.thought && typeof part.text === "string").map((part) => part.text).join("");
      let parsed;
      try {
        parsed = CopySchema.safeParse(JSON.parse(text));
      } catch {
        parsed = { success: false };
      }
      if (candidate.finishReason === "MAX_TOKENS" || !parsed.success) throw new RetryableError("The write-up came back incomplete; trying again");
      const usage = data.usageMetadata || {};
      return {
        ...parsed.data,
        writtenBy: data.modelVersion || model,
        usage: { input: usage.promptTokenCount || 0, output: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0), model },
      };
    },
  };
}

export function createClaudeCopywriter({ client, model = "claude-opus-5-5" }) {
  return {
    name: "claude",
    /**
     * images: [{ mediaType, base64 }], context: { brandName, city, line, voice, hashtags, notes, styleName, price, sizes }.
     * Returns the CopySchema object.
     */
    async write({ images, context }) {
      const facts = copyFacts(context);
      let response;
      try {
        response = await client.beta.messages.parse({
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          // If a safety check declines (rare for product photos), the API retries on its own fallback model.
          fallbacks: "default",
          output_config: { effort: "medium", format: betaZodOutputFormat(CopySchema) },
          system: SYSTEM,
          messages: [
            {
              role: "user",
              content: [
                ...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } })),
                { type: "text", text: `${facts.join("\n")}\n\nWrite the listing for this piece.` },
              ],
            },
          ],
        });
      } catch (error) {
        throw asJobError(error);
      }
      if (response.stop_reason === "refusal") {
        throw Object.assign(new Error(`Claude declined to describe this photo${response.stop_details?.explanation ? `: ${response.stop_details.explanation}` : ""}. Try a plainer photo of the piece.`), { permanent: true });
      }
      if (response.stop_reason === "max_tokens" || !response.parsed_output) {
        throw new RetryableError("The write-up came back incomplete; trying again");
      }
      return { ...response.parsed_output, writtenBy: response.model, usage: { input: response.usage?.input_tokens || 0, output: response.usage?.output_tokens || 0, model } };
    },
  };
}
