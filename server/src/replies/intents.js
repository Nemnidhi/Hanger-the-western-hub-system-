import { findPincode } from "../commerce/pincode.js";

// What a customer's message is asking, read with plain patterns (layer 2 of the reply engine). Written
// for how customers in India actually type on Instagram and WhatsApp: English, Hinglish in Latin letters
// ("kitne ka hai", "M size milega?", "cod hai kya") and a little Hindi. Free, instant and exact: the
// answer then comes from the shop's own data, never from a guess.

// Order matters: the first intent whose pattern matches wins. Hand-offs come first, so "refund for the
// dress price" is a refund, not a price question.
const INTENTS = [
  ["human", /\b(human|real person|agent|staff|call me|talk to (someone|you|a person)|baat karni|baat karo|call karo|executive|manager)\b/i],
  ["complaint", /\b(complain\w*|damaged|defect\w*|torn|faded|wrong (piece|size|item|product|colour|color)|bad quality|worst|fraud|cheat\w*|galat|kharab|phata|fata hua|not received|nahi mila|nahin mila)\b/i],
  // Asking what the policy is, not asking to return something: answered from the shop's returns note.
  ["returns_policy", /(\b(return|exchange|refund) ?polic\w*|\bcan i (return|exchange)\b|\breturnable\b|\b(return|exchange) (possible|hoga|ho jayega|hai kya)\b|\b(easy|free) (returns?|exchange)\b)/i],
  ["return", /\b(return|exchange|refund|replace\w*|wapas|badalna|badal do|vapas)\b/i],
  ["payment", /\b(payment (failed|issue|problem|pending)|money (deducted|debited)|paise kat|amount (deducted|debited)|double (charged|payment)|upi (failed|issue))\b/i],
  ["cancel", /\b(cancel\w*|change (my|the) (order|address)|address (change|badal))\b/i],
  ["bulk", /\b(wholesale|bulk|reseller|resell|dropship\w*|franchise|b2b)\b/i],
  ["order_status", /\b(where is my (order|parcel|package)|order status|track(ing)?|kab (aayega|ayega|milega|aaega)|dispatch\w*|shipped\??|delivery kab|my order|mera order|order kaha|awb)\b/i],
  ["size_chart", /\b(size ?chart|size guide|measurements?|bust|waist size|which size|kaun ?sa size|konsa size|size kya lu|fit kaisa|fitting kaisi|length kitni|kitni length)\b/i],
  ["delivery", /\b(deliver\w*|shipping|ship to|cod|cash on delivery|courier|pincode|pin code|kitne din|how many days|kab tak|charges?)\b/i],
  ["store", /\b(store|shop (address|location|kaha|kahan)|address|location|where are you|kaha (hai|ho)|kahan (hai|ho)|visit|timing|timings|open (today|now|on)|band|hours|offline)\b/i],
  ["price", /(\b(price|prize|pp|rate|cost|mrp|kitne ka|kitne ki|kitna|kitne|daam|dam|kimat|keemat|how much|hw much|charges for|details?|dm price|price\?)\b|₹|\brs\.?\b)/i],
  ["photo", /\b(photo|pic|pics|picture|image|video|real (pic|photo|look)|more (pics|photos)|back side|back view|close ?up|dikhao|dikha do|bhejo)\b/i],
  ["fabric", /\b(fabric|material|kapda|kapde|cloth|stretch\w*|lining|transparent|see.?through|wash\w*|care|kaisa kapda)\b/i],
  ["colours",/\b(colou?rs?|shades?|rang|other (color|colour)|kaunse rang|available in (red|black|white|blue|green|pink|yellow|beige|brown|grey|gray))\b/i],
  ["availability", /\b(available|availability|in stock|stock|milega|milegi|mil jayega|hai kya|have (this|it)|do you have|size ?(xs|s|m|l|xl|xxl|free)\b|sold out)\b/i],
  // Includes the usual buying comments on a post: "link", "link plz", "website?", "shop now", "dm me",
  // "interested", and a lone "shop" / "dm" / "order" / "buy" / "want".
  ["how_to_buy", /(\b(how (to|do i|can i) (order|buy|purchase)|order (kaise|karna)|kaise (order|le|khareed)|want to (order|buy)|i want (this|it)|book (this|it)|chahiye|lena hai|buy (this|now)|links?|website|interested|intrested|shop now|dm me|dm (pl[sz]|please|pls))\b|^\s*(shop|dm|order|buy|want)\s*[!.?]*\s*$)/i],
  ["new_arrivals", /\b(new arrivals?|latest|new collection|new stock|collection|catalog\w*|show me|kya kya hai|aur dikhao|more (designs|options|styles))\b/i],
  ["thanks", /\b(thanks|thank you|thanku|thnx|thx|ty|shukriya|dhanyavad)\b/i],
  ["greeting", /^\s*(hi+|hello+|hey+|hii+|helo|namaste|namaskar|good (morning|afternoon|evening)|hlo|hola)\b[\s!.]*$/i],
];

// A message that only acknowledges ("ok", "👍") needs no answer.
const ACK = /^\s*(ok+|okay|okk+|k|kk|hmm+|fine|done|sure|alright|cool|great|nice|wow|👍|🙏|❤️|😍|🥰|♥️)[\s!.👍🙏❤️😍🥰♥️]*$/iu;

// A style code as printed on our tags and posts: DRS-015, TOP-001, drs015.
const STYLE_CODE = /\b([A-Z]{2,5})-?(\d{2,4})\b/gi;
const ORDER_NUMBER = /\b([A-Z]{2,5})[-\s]?(\d{3,7})\b/i;

/** Sizes asked for, as written on our tags ("size m", "M size", "in M?", "xl"); waist sizes for jeans ("32"). */
export function findSize(text) {
  const source = String(text || "");
  const tiny = source.trim().split(/\s+/).length <= 2;
  for (const match of source.matchAll(/(^|[^\p{L}\p{N}])(xxxl|3xl|xxl|2xl|xl|xs|s|m|l|free\s*size)(?=$|[^\p{L}\p{N}])/giu)) {
    const raw = match[2];
    const value = raw.toUpperCase().replace(/^FREE\s*SIZE$/, "FREE").replace(/^3XL$/, "XXXL").replace(/^2XL$/, "XXL");
    if (value.length > 1) return value;
    // A lone S, M or L is a size only where it reads as one: "size m", "M size", "in M", "M?", a capital,
    // or a message of a word or two ("m pls").
    const before = source.slice(0, match.index + match[1].length).toLowerCase();
    const after = source.slice(match.index + match[0].length).toLowerCase();
    if (tiny || raw === raw.toUpperCase() || /\b(size|in|me|mein|mai|of)\s*$/.test(before) || /^\s*(size\b|\?|me\b|mein\b)/.test(after)) return value;
  }
  const waist = source.match(/\b(?:waist|size)\s*(2[4-9]|3[0-9]|4[0-4])\b/i);
  return waist ? waist[1] : "";
}

/** Style codes written in the message, normalised to our form (DRS-015). */
export function findStyleCodes(text) {
  const codes = [];
  for (const match of String(text || "").matchAll(STYLE_CODE)) codes.push(`${match[1].toUpperCase()}-${match[2]}`);
  return [...new Set(codes)];
}

/** A style code from one of our product links (thehanger.in/p/drs-015?size=M). */
export function findLinkedCodes(text, storeUrl = "") {
  const host = storeUrl ? new URL(storeUrl).host.replace(/^www\./, "") : "";
  const codes = [];
  for (const match of String(text || "").matchAll(/https?:\/\/(?:www\.)?([^/\s]+)\/p\/([a-z0-9-]{3,24})/gi)) {
    if (!host || match[1].toLowerCase() === host.toLowerCase()) codes.push(match[2].toUpperCase());
  }
  return [...new Set(codes)];
}

/** An order number as we print it ("TH-1042", "#1042" with the prefix). */
export function findOrderNumber(text, prefix = "") {
  const source = String(text || "");
  const match = source.match(ORDER_NUMBER);
  if (match && (!prefix || match[1].toUpperCase() === prefix.toUpperCase())) return Number(match[2]);
  const bare = source.match(/#\s?(\d{3,7})\b/) || (/\border\b/i.test(source) && source.match(/\b(\d{3,7})\b/));
  return bare ? Number(bare[1]) : 0;
}

/** A ten-digit Indian mobile in the message, as digits. */
export function findPhone(text) {
  const match = String(text || "").replace(/[\s-]/g, "").match(/(?:\+?91)?([6-9]\d{9})(?!\d)/);
  return match ? match[1] : "";
}

/**
 * What the message asks. Returns { intent, size, codes, pincode, orderNumber, phone }.
 * intent is "" when nothing matched (the AI layer or staff take it), "ack" for "ok" / "👍".
 */
export function detectIntent(text, { orderPrefix = "", storeUrl = "" } = {}) {
  const source = String(text || "").normalize("NFKC").trim();
  const found = {
    size: findSize(source),
    codes: [...new Set([...findLinkedCodes(source, storeUrl), ...findStyleCodes(source)])],
    pincode: findPincode(source) || "",
    orderNumber: findOrderNumber(source, orderPrefix),
    phone: findPhone(source),
  };
  if (!source) return { intent: "", ...found };
  if (ACK.test(source)) return { intent: "ack", ...found };
  for (const [intent, pattern] of INTENTS) {
    if (pattern.test(source)) {
      // "Is this available in M?" names a size: an availability question even with "price" nearby.
      if (intent === "price" && found.size && /\b(available|milega|milegi|stock|have)\b/i.test(source)) return { intent: "availability", ...found };
      return { intent, ...found };
    }
  }
  // Only a size ("M?", "XL size") or only a code: she wants to know about that piece in that size.
  if (found.size && source.length <= 20) return { intent: "availability", ...found };
  if (found.codes.length) return { intent: "price", ...found };
  if (found.pincode) return { intent: "delivery", ...found };
  return { intent: "", ...found };
}

/** Intents that always go to a person. */
export const HANDOFF_INTENTS = new Set(["human", "complaint", "return", "payment", "cancel", "bulk"]);
