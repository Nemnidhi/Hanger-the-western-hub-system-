import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// The links we send in an Instagram chat (Buy now, Buy the whole look, an order link) carry where she
// came from, so the order she places on the website is marked "Instagram" with the reel it was about,
// and the chat it came from. The chat is named by a signed reference (the thread id and a short
// signature made with the server's own key), so a link cannot be edited to point at someone else's chat.

const sign = (config, threadId) => createHmac("sha256", config.DATA_ENCRYPTION_KEY).update(`igref:${threadId}`).digest("base64url").slice(0, 12);

/** The signed reference for one Instagram thread: "<thread id>.<signature>". */
export function igRef(config, threadId) {
  const id = String(threadId || "");
  return /^[a-f0-9]{24}$/.test(id) ? `${id}.${sign(config, id)}` : "";
}

/** The thread id in a signed reference, or "" when it is missing or was changed. */
export function readIgRef(config, ref) {
  const match = /^([a-f0-9]{24})\.([\w-]{12})$/.exec(String(ref || ""));
  if (!match) return "";
  const expected = Buffer.from(sign(config, match[1]));
  const given = Buffer.from(match[2]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? match[1] : "";
}

/** A fresh token for one link we send (ChatLink): 16 letters, in the link as "cl" (and /c/<token>). */
export const newLinkToken = () => randomBytes(12).toString("base64url");

/**
 * A website link with the chat's marks. Instagram: utm_source=instagram, utm_medium=dm, the campaign
 * ("reel" when she came from a reel or post, else "chat"), the reel's id as utm_content, and `ig` the
 * signed thread. WhatsApp: utm_source=whatsapp, utm_medium=chat. `link`: the ChatLink token ("cl"), so
 * the website can say the link was opened and the order names the very link it came from.
 */
export function trackLink(url, { ref = "", mediaId = "", channel = "instagram", link: token = "" } = {}) {
  if (!url) return "";
  const link = new URL(url);
  const whatsapp = channel === "whatsapp";
  link.searchParams.set("utm_source", whatsapp ? "whatsapp" : "instagram");
  link.searchParams.set("utm_medium", whatsapp ? "chat" : "dm");
  link.searchParams.set("utm_campaign", mediaId ? "reel" : "chat");
  if (mediaId) link.searchParams.set("utm_content", String(mediaId).slice(0, 60));
  if (ref && !whatsapp) link.searchParams.set("ig", ref);
  if (token) link.searchParams.set("cl", token);
  return link.toString();
}

/** "Buy the whole look": every piece of the reel in her bag at once, her size picked where she said it. */
export function lookUrl(storeUrl, codes, { size = "", ...track } = {}) {
  const store = String(storeUrl || "").replace(/\/$/, "");
  if (!store || codes.length < 2) return "";
  const link = new URL(`${store}/look`);
  link.searchParams.set("codes", codes.slice(0, 5).join(","));
  if (size) link.searchParams.set("size", size);
  return trackLink(link.toString(), track);
}
