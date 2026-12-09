import { createHmac, timingSafeEqual } from "node:crypto";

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

/**
 * A website link with Instagram's marks: utm_source=instagram, utm_medium=dm, the campaign ("reel" when
 * she came from a reel or post, else "chat"), the reel's id as utm_content, and `ig` the signed thread.
 */
export function trackLink(url, { ref = "", mediaId = "" } = {}) {
  if (!url) return "";
  const link = new URL(url);
  link.searchParams.set("utm_source", "instagram");
  link.searchParams.set("utm_medium", "dm");
  link.searchParams.set("utm_campaign", mediaId ? "reel" : "chat");
  if (mediaId) link.searchParams.set("utm_content", String(mediaId).slice(0, 60));
  if (ref) link.searchParams.set("ig", ref);
  return link.toString();
}

/** "Buy the whole look": every piece of the reel in her bag at once, her size picked where she said it. */
export function lookUrl(storeUrl, codes, { size = "", ref = "", mediaId = "" } = {}) {
  const store = String(storeUrl || "").replace(/\/$/, "");
  if (!store || codes.length < 2) return "";
  const link = new URL(`${store}/look`);
  link.searchParams.set("codes", codes.slice(0, 5).join(","));
  if (size) link.searchParams.set("size", size);
  return trackLink(link.toString(), { ref, mediaId });
}
