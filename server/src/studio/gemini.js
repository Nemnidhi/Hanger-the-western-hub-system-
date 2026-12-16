import sharp from "sharp";
import { RetryableError } from "../jobs/queue.js";

// AI model photos through Google's Gemini image model (Nano Banana, the shop's own API key), about a
// third of Photoroom's price per photo. Gemini gets the front (and back) photo and is asked to show
// that exact piece worn by a model in the pose asked for, as a 4:5 JPEG on pure white (so the website
// can stand the model in its own white studio, as in "Try the Look"). It is a general image model,
// so staff check every photo matches the piece before it is used (the studio marks them "AI").

// Poses with some life in them (a lookbook, not a passport photo), each keeping the garment in view.
const POSE_WORDS = {
  standing: "standing tall and at ease, weight on one leg, shoulders relaxed, one hand lightly at her side and the other resting near the hip, facing the camera",
  // (standing still: "turned" alone gave a twisted mid-step with legs too long and crossed, CRD-005)
  "34turn": "standing still, body turned three-quarters to the side, both feet planted on the floor and her weight evenly balanced, an easy, confident posture, looking at the camera",
  walkingforward: "walking towards the camera mid-stride with energy, arms moving naturally",
  handinpocket: "one hand on the hip, the other relaxed, a confident, playful stance",
  overtheshoulder: "turned away and looking back over the shoulder with a smile",
  powerstance: "a strong, confident stance, feet apart, chin slightly up",
  back: "seen from behind, showing the back of the garment, head turned slightly to the side",
};

// Who wears it, when the shop has not described its own model (Settings > Photo studio > Model look).
const DEFAULT_LOOK =
  "a stylish, confident young Indian woman model with a warm, natural smile and lively eyes, polished fresh makeup (defined eyes and brows, soft blush, a rosy-nude lip), glowing healthy skin, and softly styled hair (open soft waves, or a sleek low bun for formal pieces)";

/** When the supplier's picture shows the design in several colours: which one to make. */
const colourLine = (colour) => (colour ? `The reference may show this design in several colours: show only the ${colour} version, exactly as that one looks in the reference.` : "");

// How the model is dressed around the piece for sale, when the shop has not written its own guide
// (Settings > Photo studio > Styling guide). Specific, because "stylish footwear" alone gave loafers with
// a skirt and a sweater (TOP-006).
export const DEFAULT_STYLE_GUIDE =
  "Polished, modern Indian boutique styling with good taste; the piece for sale is always the hero. Shoes: clean white sneakers with casual pieces (tops, sweaters, denim, co-ords, tracksuits, knits); nude or tan block heels or strappy heeled sandals with dresses, gowns and evening or party pieces; never loafers, boots, flip-flops or sports shoes. Anything else the model wears is plain and solid in a quiet neutral (white, beige, black, or blue denim), simple and modern, and never competes with the piece. Jewellery: small earrings, at most a fine chain. No hats, scarves, belts, bags or sunglasses.";

// What the piece is, as staff said: a top sold alone must not look as if it came with bottoms, and a
// co-ord set is worn whole, every part exactly as photographed.
const PIECE_LINES = {
  top: "The piece for sale is a TOP only. Style the model in plain, simple bottoms in a quiet neutral (plain off-white, beige or black trousers, or blue jeans) that do not draw attention, unless the shop's styling below names them; nothing that could look like part of the piece.",
  bottom: "The piece for sale is a BOTTOM only (jeans, trousers, skirt or shorts). Style the model in a plain, simple fitted top in a quiet neutral that does not draw attention, unless the shop's styling below names it; nothing that could look like part of the piece.",
  dress: "The piece for sale is a dress (one piece): the model wears just this dress, nothing over it.",
  set: "The piece for sale is a CO-ORD SET: every garment in the reference (the top and the bottom, and any jacket or shrug) belongs to it. The model wears all of them together, each exactly as in the reference, and nothing else over them.",
  layer: "The piece for sale is an outer layer (a jacket, shrug, cardigan or cape). The model wears it over a plain, simple top and trousers or jeans in a quiet neutral that do not draw attention, unless the shop's styling below names them.",
};

export function modelPrompt({ pose = "standing", hasBack = false, notes = "", look = "", colour = "", piece = "", styling = "", guide = "" }) {
  return [
    `The reference photo${hasBack ? "s show" : " shows"} one garment from a women's fashion boutique${hasBack ? " (first photo: the front, second: the back)" : ""}.`,
    PIECE_LINES[piece] || "",
    colourLine(colour),
    `Create a photorealistic, high-end fashion e-commerce photo, the kind a premium Indian fashion label puts on its website, of this exact garment worn by ${look || DEFAULT_LOOK}, full length, ${POSE_WORDS[pose] || POSE_WORDS.standing}.`,
    `Keep the garment exactly as in the reference: the same colour${colour ? ` (${colour})` : ""}, print or pattern, fabric texture, neckline, sleeves, length, buttons, trims and fit. Do not add or remove any detail.`,
    "The model looks alive and engaging, not stiff or blank: a natural expression, relaxed hands, good posture. Nothing that hides the garment.",
    "Natural, true-to-life body proportions and anatomy: legs, arms, hands and feet in proportion to her height, hips and shoulders lined up naturally, her weight balanced on her feet. Never twisted, stretched or off balance.",
    `The shop's styling guide, for everything the piece itself does not decide (the shoes, any other garment, jewellery): ${guide || DEFAULT_STYLE_GUIDE}`,
    styling ? `Styling for this photo, from the shop (it comes first: follow it exactly for the other garments and the shoes): ${styling}` : "",
    "The whole figure from head to toe, centred, with a little white space above the head and below the feet.",
    "Bright, clean high-key studio lighting: a large soft key light from the front-side with gentle fill, a subtle rim light separating the model from the background, flattering light on the face. Crisp, vibrant and true-to-life colour, good contrast, never grey, flat or washed out.",
    "A seamless pure white (#FFFFFF) studio background with nothing else in it, and only a soft contact shadow under the feet; sharp focus on the garment and the face. No text, no logos, no watermark.",
    notes ? `Notes from the shop about the piece: ${notes}` : "",
  ].filter(Boolean).join("\n");
}

const PART_WORDS = {
  piece: "the WHOLE piece exactly as sold (every garment of it: a dress, a jacket, or a set's top and bottom together, the top above the bottom)",
  top: "only the TOP (the upper garment: jacket, shirt, top or kurta). Leave out the bottom completely",
  bottom: "only the BOTTOM (the lower garment: trousers, skirt, shorts or palazzo). Leave out the top completely",
};

// "The piece alone" by what staff said the piece is: the shop's photo may be someone wearing it with
// other clothes, and "the whole piece" alone gave a cardigan with the wearer's trousers (CRD-005).
const PIECE_ALONE = {
  top: "only the TOP for sale (the upper garment). Leave out the trousers, skirt, jeans or anything else worn with it, and any other garment in the reference",
  layer: "only the outer layer for sale (the jacket, cardigan, shrug or cape). Leave out the top under it, the trousers, skirt or jeans, and any other garment in the reference",
  bottom: "only the BOTTOM for sale (the trousers, jeans, skirt or shorts). Leave out the top and any other garment in the reference",
  dress: "only the DRESS for sale, on its own. Leave out any jacket, shrug or other garment in the reference",
};

/** The prompt for a product photo with no model: one part of a set on its own, or a close-up. */
export function productPrompt({ part = "top", hasBack = false, notes = "", colour = "", piece = "" }) {
  const reference = `The reference photo${hasBack ? "s show" : " shows"} clothing from a women's fashion boutique${hasBack ? " (first photo: the front, second: the back)" : ""}, photographed by the shop on a hanger, laid flat, or worn by someone.`;
  const keep = "Keep everything exactly as in the reference: the same colour and shade, print or pattern, fabric texture and knit, buttons, braid, embroidery, trims, pockets, collar, zip and proportions. Do not add, remove or restyle any detail.";
  const lines = part === "detail"
    ? [
        reference,
        "Create a sharp, photorealistic close-up product photo of the most distinctive design detail of this garment (for example its buttons, braid, embroidery, print or trim), with the fabric's texture and weave clearly visible.",
        keep,
        "Fill the frame with the detail, soft even studio light that shows the true colour, shallow depth of field. No model, no hands, no mannequin. No text, no logos, no watermark.",
      ]
    : [
        reference,
        `Create a clean e-commerce product photo of ${(part === "piece" && PIECE_ALONE[piece]) || PART_WORDS[part] || PART_WORDS.top}.`,
        "Show it front-on, neatly shaped as if on an invisible mannequin (ghost mannequin), the whole garment in frame and centred, smoothed of creases, on a plain pure white background with a soft natural shadow.",
        keep,
        "No model, no hanger, no clips, no hands, no visible mannequin, nothing else from the reference photo. Accurate colour under soft even studio light. No text, no logos, no watermark.",
      ];
  if (colour) lines.splice(1, 0, colourLine(colour));
  if (notes) lines.push(`Notes from the shop about the piece: ${notes}`);
  return lines.join("\n");
}

/**
 * "Add colours": the shop's own photo of a live piece (first image) recoloured to another colourway of
 * the same design, as the supplier's hanger photo of it shows (second image). Everything but the colour
 * stays: the same model, pose, light and framing, so the colours look like one shoot.
 */
export function recolourPrompt({ colour, accent = "", alone = false }) {
  return [
    `There are two reference images. The FIRST is our shop's photo of ${alone ? "an outfit shown on its own (no model)" : "a model wearing an outfit"}. The SECOND is the supplier's photo of the SAME design in another colourway, on hangers.`,
    `Edit the FIRST image: recolour the outfit to the ${colour} colourway exactly as it looks in the SECOND image - the same main colour and shade, and the same colours for the stripes, trims, ribbing and any contrast parts${accent ? ` (the second colour, for stripes or trims, is about ${accent})` : ""}. If a part is a different colour from the rest in the second image, make it that colour.`,
    `Change nothing else: keep ${alone ? "the garments' shapes, layout" : "the same model, face, hair, makeup, expression, pose, hands, shoes, jewellery"}, background, lighting, shadows, framing and crop, and the same garment shapes, fit, folds, knit texture, stripe positions and widths, buttons and details.`,
    "Photorealistic, with true-to-life colour under the same light as the first image. No text, no logos, no watermark (ignore any watermark in the second image).",
  ].join("\n");
}

/** The first image in Gemini's answer, wherever it sits (output_image, or a step's content block). */
function findImage(node) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "image" && typeof node.data === "string" && node.data.length > 100) return node;
  if (node.output_image?.data) return node.output_image;
  for (const value of Array.isArray(node) ? node : Object.values(node)) {
    const found = findImage(value);
    if (found) return found;
  }
  return null;
}

export function geminiFromConfig(config, fetchImpl = fetch) {
  if (!config.GEMINI_API_KEY) return null;
  const url = `${config.GEMINI_API_BASE.replace(/\/$/, "")}/v1beta/interactions`;
  return {
    name: "gemini",
    /** Returns { buffer, mediaType } for one model photo from `images` ([front, back?]). */
    model({ images, pose, notes = "", look = "", colour = "", piece = "", styling = "", guide = "" }) {
      return generate(modelPrompt({ pose, hasBack: images.length > 1, notes, look, colour, piece, styling, guide }), images);
    },
    /** A product photo with no model: part "top" / "bottom" of a set on its own, or "detail" (a close-up). */
    product({ images, part = "top", notes = "", colour = "", piece = "" }) {
      return generate(productPrompt({ part, hasBack: images.length > 1, notes, colour, piece }), images);
    },
    /** "Add colours": `base` (the shop's photo) recoloured to the colourway in `swatch` (the supplier's box). */
    recolour({ base, swatch, colour, accent = "", alone = false }) {
      return generate(recolourPrompt({ colour, accent, alone }), [base, swatch]);
    },
  };

  async function generate(prompt, images) {
    const input = [{ type: "text", text: prompt }];
    for (const image of images.slice(0, 2)) {
      // A smaller copy is plenty for the model to see the piece, and keeps the request light.
      const data = await sharp(image.buffer).rotate().resize(1536, 1536, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      input.push({ type: "image", mime_type: "image/jpeg", data: data.toString("base64") });
    }
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { "x-goog-api-key": config.GEMINI_API_KEY, "Content-Type": "application/json", "Api-Revision": "2026-05-20" },
        body: JSON.stringify({ model: config.GEMINI_IMAGE_MODEL, input, response_format: { type: "image", aspect_ratio: "4:5", image_size: config.GEMINI_IMAGE_SIZE, mime_type: "image/jpeg" } }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new RetryableError(`Gemini could not be reached (${error.message})`);
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      const image = findImage(data);
      if (image) return { buffer: Buffer.from(image.data, "base64"), mediaType: image.mime_type || image.mimeType || "image/jpeg" };
      throw Object.assign(new Error("Gemini sent no photo back (it may have declined this one). Try again, or use another photo of the piece."), { permanent: true });
    }
    const detail = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 429 || response.status >= 500) throw new RetryableError(`Gemini is busy (${detail}); trying again shortly`);
    if (response.status === 402) throw Object.assign(new Error(`Google needs credit on the Gemini project (${detail})`), { permanent: true });
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error("Google refused the Gemini API key. Check GEMINI_API_KEY on the server."), { permanent: true });
    throw Object.assign(new Error(`Gemini could not make this photo: ${detail}`), { permanent: true });
  }
}
