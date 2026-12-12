import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { createHandlers } from "../src/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { withTransaction } from "../src/db.js";
import { hashPassword } from "../src/security/password.js";
import { createSession } from "../src/auth/sessions.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { detectIntent } from "../src/replies/intents.js";
import { quietBecause } from "../src/replies/handlers.js";
import { createInstagramClient } from "../src/instagram/instagram.js";
import { Conversation, InstagramComment, InstagramMessage, InstagramPost, InstagramThread, Location, MediaTag, Message, ReplyLog, Settings, Style, User } from "../src/models/index.js";
import { mkdir, writeFile } from "node:fs/promises";
import pathModule from "node:path";
import sharp from "sharp";
import { apiClient, clearCollections, connectTestDb, inboundTextPayload, listen, sign, startFakeMeta, testConfig } from "./helpers.js";

// The automatic replies (docs/MESSAGING_AUTOMATION.md, phase 1): the intent router, the engine's
// layers on WhatsApp and Instagram, comment guard rails, hand-over to staff and the quiet rules.

const IG = "17841400000000009";
const POST = "17900000000000001";
let meta;
let config;
let server;
let baseUrl;
let handlers;
let staff;
// Ahead of the real clock: jobs queued now are due by then.
let clock = Date.now() + 5 * 60_000;
const now = () => new Date(clock);

test("the intent router reads English and Hinglish", () => {
  const cases = [
    ["Price?", "price"],
    ["pp", "price"],
    ["kitne ka hai ye", "price"],
    ["DRS-015", "price"],
    ["is this available in M?", "availability"],
    ["M size milega?", "availability"],
    ["XL?", "availability"],
    ["cod hai kya", "delivery"],
    ["delivery to 452001?", "delivery"],
    ["where is my order", "order_status"],
    ["mera order kab aayega", "order_status"],
    ["size chart please", "size_chart"],
    ["what is your return policy", "returns_policy"],
    ["I want to return this, it is torn", "complaint"],
    ["refund chahiye", "return"],
    ["talk to a real person", "human"],
    ["store address?", "store"],
    ["more pics please", "photo"],
    ["fabric kaisa hai", "fabric"],
    ["other colours?", "colours"],
    ["hi", "greeting"],
    ["Hello!!", "greeting"],
    ["thank you", "thanks"],
    ["ok", "ack"],
    ["👍", "ack"],
    ["new arrivals", "new_arrivals"],
    ["how to order", "how_to_buy"],
    ["wholesale rates?", "bulk"],
    ["asdf qwerty", ""],
  ];
  for (const [text, intent] of cases) assert.equal(detectIntent(text).intent, intent, text);
  assert.equal(detectIntent("is this available in M?").size, "M");
  assert.equal(detectIntent("need waist 32").size, "32");
  assert.deepEqual(detectIntent("price of drs-015 and TOP001").codes, ["DRS-015", "TOP-001"]);
  assert.deepEqual(detectIntent("https://thehanger.in/p/drs-015?size=M", { storeUrl: "https://thehanger.in" }).codes, ["DRS-015"]);
  assert.equal(detectIntent("status of TH-1042", { orderPrefix: "TH" }).orderNumber, 1042);
  assert.equal(detectIntent("TH-1042 98260 12345", { orderPrefix: "TH" }).phone, "9826012345");
  assert.equal(detectIntent("delivery to 452001?").pincode, "452001");
});

test("Instagram client: messages go out from the account; names are looked up with the linked Page's key", async () => {
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url).replace("https://graph.test/v24.0/", ""), auth: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null });
    if (String(url).includes("me/accounts")) return reply(200, { data: [{ id: "page-other", access_token: "other-key", instagram_business_account: { id: "999" } }, { id: "page-1", access_token: "page-key", instagram_business_account: { id: "1784" } }] });
    return reply(200, { message_id: "m1", username: "asha" });
  };
  const client = createInstagramClient({ config: { INSTAGRAM_ACCOUNT_ID: "1784", INSTAGRAM_ACCESS_TOKEN: "system-key", INSTAGRAM_GRAPH_BASE: "https://graph.test", META_GRAPH_VERSION: "v24.0" }, fetchImpl });
  await client.sendText("igsid-1", "Hi");
  await client.profile("igsid-1");
  await client.profile("igsid-2");
  assert.equal(calls[0].url, "1784/messages", "sent from the Instagram account");
  assert.equal(calls[0].auth, "Bearer system-key");
  assert.equal(calls[1].auth, "Bearer system-key", "the Page is looked up with the system user's key");
  assert.equal(calls[2].auth, "Bearer page-key", "profile lookups use our Page's key, not the other Page's");
  assert.equal(calls.filter((call) => call.url.includes("me/accounts")).length, 1, "looked up once, then remembered");

  // No Page (an Instagram-login key): the account itself, with its own key.
  const plain = [];
  const noPage = createInstagramClient({ config: { INSTAGRAM_ACCOUNT_ID: "1784", INSTAGRAM_ACCESS_TOKEN: "ig-key", INSTAGRAM_GRAPH_BASE: "https://graph.test", META_GRAPH_VERSION: "v24.0" }, fetchImpl: async (url, options) => {
    plain.push({ url: String(url).replace("https://graph.test/v24.0/", ""), auth: options.headers.Authorization });
    return String(url).includes("me/accounts") ? reply(400, { error: { code: 100, message: "no accounts" } }) : reply(200, { message_id: "m2" });
  } });
  await noPage.profile("igsid-1");
  assert.equal(plain[1].url, "igsid-1?fields=name,username");
  assert.equal(plain[1].auth, "Bearer ig-key", "no Page: our own key");
});

test("the quiet rules: handed over, late, newer, answered, staff, daily limit", () => {
  const at = new Date();
  const base = { offUntil: null, messageAt: at, newer: false, answered: false, staffRecent: false, todayCount: 0, setup: { dailyLimit: 20 }, at };
  assert.equal(quietBecause(base), "");
  assert.match(quietBecause({ ...base, offUntil: new Date(at.getTime() + 1000) }), /handed over/);
  assert.match(quietBecause({ ...base, messageAt: new Date(at.getTime() - 31 * 60_000) }), /30 minutes/);
  assert.match(quietBecause({ ...base, newer: true }), /again/);
  assert.match(quietBecause({ ...base, answered: true }), /already/);
  assert.match(quietBecause({ ...base, staffRecent: true }), /staff/);
  assert.match(quietBecause({ ...base, todayCount: 20 }), /daily limit/);
});

async function seed(extra = {}) {
  const tenantId = config.TENANT_ID;
  await Settings.create({
    tenantId,
    brandName: "The Hanger",
    legalName: "The Hanger Western Hub",
    gstin: "23ABCDE1234F1Z5",
    stateCode: "23",
    orderPrefix: "TH",
    onlineLocationCode: "ONL",
    shop: { whatsappNumber: "+91 82692 32312" },
    replies: { whatsapp: true, instagram: true, storeHours: "11 am to 9 pm, every day" },
    instagram: { commentReplies: true, rules: [{ keyword: "link", reply: "Here you go {name}: {link}", publicReply: "Check your DMs!" }] },
    ...extra,
  });
  const [online] = await Location.create([
    { tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" },
    { tenantId, code: "MGR", name: "M.G. Road store", kind: "store", address: "582, M.G. Road", city: "Indore", pincode: "452001", invoicePrefix: "HWH" },
  ]);
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`https://img.test/${data.code}-1.jpg`, `https://img.test/${data.code}-2.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const dress = await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900, attributes: { colour: "sage green", fabric: "linen" } }, ["S", "M", "L"]);
    const other = await make({ code: "DRS-002", name: "Floral wrap dress", category: "dresses", pricePaise: 179900, attributes: { colour: "pink" } }, ["S", "M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: dress.skus[0], qty: 3 }, { sku: dress.skus[1], qty: 1 }, { sku: other.skus[0], qty: 2 }, { sku: other.skus[1], qty: 2 }], by: "test", session });
  });
}

async function whatsappIn(from, id, text) {
  const raw = JSON.stringify(inboundTextPayload({ from, id, text, timestamp: Math.floor(clock / 1000) }));
  const response = await fetch(`${baseUrl}/webhooks/whatsapp`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers, { now });
}

async function instagramIn(body) {
  const raw = JSON.stringify(body);
  const response = await fetch(`${baseUrl}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers, { now });
}

const dm = (igsid, mid, text, extra = {}) => ({ object: "instagram", entry: [{ id: IG, time: clock, messaging: [{ sender: { id: igsid }, recipient: { id: IG }, timestamp: clock, message: { mid, text, ...extra } }] }] });
const comment = (id, text, from, extra = {}) => ({ object: "instagram", entry: [{ id: IG, time: clock, changes: [{ field: "comments", value: { id, text, from, media: { id: POST }, ...extra } }] }] });
const sentTo = (igsid) => meta.requests.filter((request) => request.url === `/v24.0/${IG}/messages` && request.body?.recipient?.id === igsid);

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({
    META_GRAPH_BASE: meta.baseUrl,
    META_CATALOG_ID: "555000111",
    INSTAGRAM_ACCOUNT_ID: IG,
    INSTAGRAM_ACCESS_TOKEN: "test-instagram-token-0123456789",
    INSTAGRAM_GRAPH_BASE: meta.baseUrl,
  });
  handlers = createHandlers({ config, now });
  server = http.createServer(createApp({ config, services: createServices(config), logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
  meta.onGet(`/v24.0/${IG}/media`, (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: POST, media_type: "VIDEO", permalink: "https://instagram.test/reel/1", caption: "Linen season", thumbnail_url: "https://img.test/reel.jpg", timestamp: "2026-12-01T10:00:00+0000" }] }));
  });
  meta.onGet("/v24.0/igsid-", (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ username: "someone", name: "Someone" }));
  });
});
test.beforeEach(async () => {
  await clearCollections();
  meta.requests.length = 0;
  clock = Date.now() + 5 * 60_000;
  const owner = await User.create({ tenantId: config.TENANT_ID, name: "Owner", email: "owner@hanger.test", role: "owner", status: "active", passwordHash: await hashPassword("Owner-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  staff = apiClient(baseUrl);
  staff.setCookie(`hh_session=${await createSession({ user: owner, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
});
test.after(async () => {
  server.close();
  await meta.close();
  await mongoose.disconnect();
});

test("WhatsApp: a menu for hi, price and sizes from stock, the piece remembered, a return handed to staff, then quiet", async () => {
  await seed();
  const from = "919800000061";
  await whatsappIn(from, "wamid.r.1", "Hi");
  let answer = await Message.findOne({ purpose: "assistant" }).sort({ createdAt: -1 });
  assert.equal(answer.type, "interactive", "the welcome menu has buttons");
  assert.deepEqual(answer.data.buttons.map((button) => button.id), ["ar:new", "ar:track", "ar:human"]);
  assert.match(answer.text, /Welcome to The Hanger/);
  assert.match(answer.text, /assistant here\. Type "human"/, "the first automated reply says who is answering");

  clock += 60_000;
  await whatsappIn(from, "wamid.r.2", "price of DRS-001?");
  answer = await Message.findOne({ purpose: "assistant" }).sort({ createdAt: -1 });
  assert.equal(answer.type, "products", "pieces as a product list from the catalogue");
  assert.match(answer.text, /Linen midi dress: ₹1,999, sizes in stock S, M/);
  assert.doesNotMatch(answer.text, /assistant here/, "introduced once only");
  assert.deepEqual(answer.data.products.sections[0].productRetailerIds, ["DRS-001-S"]);

  // The piece is remembered: "M?" is about the same dress.
  clock += 60_000;
  await whatsappIn(from, "wamid.r.3", "is it available in M?");
  answer = await Message.findOne({ purpose: "assistant" }).sort({ createdAt: -1 });
  assert.match(answer.text, /Yes! The Linen midi dress is in stock in M: ₹1,999\. Only a few left\./);

  clock += 60_000;
  await whatsappIn(from, "wamid.r.4", "store timings?");
  answer = await Message.findOne({ purpose: "assistant" }).sort({ createdAt: -1 });
  assert.match(answer.text, /M\.G\. Road store: 582, M\.G\. Road, Indore, 452001/);
  assert.match(answer.text, /Open: 11 am to 9 pm/);

  clock += 60_000;
  await whatsappIn(from, "wamid.r.5", "I want to return the dress, wrong size");
  answer = await Message.findOne({ purpose: "assistant" }).sort({ createdAt: -1 });
  assert.match(answer.text, /person from our team/);
  const conversation = await Conversation.findOne({});
  assert.ok(conversation.stylistOffUntil > now(), "handed over: quiet in this chat");
  assert.match(conversation.stylistNote, /complaint|return/);

  clock += 60_000;
  const before = await Message.countDocuments({ purpose: "assistant" });
  await whatsappIn(from, "wamid.r.6", "price?");
  assert.equal(await Message.countDocuments({ purpose: "assistant" }), before, "quiet after handing over");

  const logs = await ReplyLog.find({ channel: "whatsapp" }).lean();
  assert.equal(logs.filter((log) => log.handoff).length, 1);
  const stats = await staff("/api/replies/stats?days=7");
  assert.equal(stats.status, 200);
  assert.equal(stats.data.handedOver, 1);
  assert.equal(stats.data.automatic, 4);
});

test("WhatsApp: staff replying pauses the assistant; turned off, the stylist path stays as before", async () => {
  await seed();
  const from = "919800000062";
  await whatsappIn(from, "wamid.s.1", "hello");
  const conversation = await Conversation.findOne({});
  const reply = await staff(`/api/conversations/${conversation._id}/messages`, { method: "POST", body: { text: "Hi, Riya here from the store" } });
  assert.ok([200, 201, 202].includes(reply.status), JSON.stringify(reply.data));
  await drain(handlers, { now });
  clock += 60_000;
  const before = await Message.countDocuments({ purpose: "assistant" });
  await whatsappIn(from, "wamid.s.2", "price of DRS-002");
  assert.equal(await Message.countDocuments({ purpose: "assistant" }), before, "staff are talking: the assistant waits");

  await Settings.updateOne({}, { $set: { "replies.whatsapp": false } });
  clock += 3 * 60 * 60_000;
  await whatsappIn(from, "wamid.s.3", "hi again");
  assert.equal(await Message.countDocuments({ purpose: "assistant" }), before, "off: no automatic replies");
});

test("Instagram: tagged reel, comment guard rails, cards with Buy now and Order on WhatsApp, menu, human hand-over", async () => {
  await seed();
  // Staff tag the reel with the dress.
  const posts = await staff("/api/instagram/posts");
  assert.equal(posts.data.posts[0].mediaId, POST);
  assert.equal((await staff(`/api/instagram/posts/${POST}`, { method: "PUT", body: { codes: ["NOPE-1"] } })).status, 400, "only styles in the catalogue");
  const tagged = await staff(`/api/instagram/posts/${POST}`, { method: "PUT", body: { codes: ["drs-001"], permalink: "https://instagram.test/reel/1", caption: "Linen season" } });
  assert.equal(tagged.status, 200, JSON.stringify(tagged.data));
  assert.deepEqual(tagged.data.post.codes, ["DRS-001"]);

  // A "pp" comment on the tagged reel: a private reply with the piece, and a short public one.
  await instagramIn(comment("c-10", "pp", { id: "igsid-901", username: "riya.k" }));
  // The private reply is the piece as a card with tappable Buy now / Order on WhatsApp buttons.
  const privateReply = meta.requests.find((request) => request.body?.recipient?.comment_id === "c-10");
  const replyCard = privateReply.body.message.attachment?.payload;
  assert.equal(replyCard?.template_type, "generic", JSON.stringify(privateReply.body));
  assert.equal(replyCard.elements[0].title, "Linen midi dress");
  assert.equal(replyCard.elements[0].subtitle, "₹1,999 · Sizes S M");
  assert.deepEqual(replyCard.elements[0].buttons.map((button) => button.title), ["Buy now", "Order on WhatsApp"]);
  // Buy now carries Instagram's marks (the post, and the signed chat), so her order counts for them.
  assert.match(replyCard.elements[0].buttons[0].url, new RegExp(String.raw`^https://store\.hanger\.test/p/drs-001\?utm_source=instagram&utm_medium=dm&utm_campaign=reel&utm_content=${POST}&ig=[a-f0-9]{24}\.[\w-]{12}&cl=[\w-]{16}$`));
  assert.ok(meta.requests.find((request) => request.url === "/v24.0/c-10/replies" && request.body.message === "Sent you the details in DM!"));
  // Guard rails: the same person again on the same post within 24 hours, a reply inside a thread, a comment that asks nothing.
  await instagramIn(comment("c-11", "price?", { id: "igsid-901", username: "riya.k" }));
  await instagramIn(comment("c-12", "price pls", { id: "igsid-902", username: "neha" }, { parent_id: "c-10" }));
  await instagramIn(comment("c-13", "so pretty", { id: "igsid-903", username: "anu" }));
  assert.equal(meta.requests.filter((request) => request.body?.recipient?.comment_id).length, 1, "only the first comment got a private reply");
  assert.equal((await InstagramComment.findOne({ commentId: "c-12" })).parentId, "c-10");

  // "link plz" is a buying comment too. If Instagram refuses the card in a private reply, the same
  // answer goes as text with the link, and the comment says why.
  meta.respondNext(200, { id: "public-reply-14" }); // the short public reply goes first
  meta.respondNext(400, { error: { code: 100, message: "Invalid parameter" } });
  await instagramIn(comment("c-14", "link plz", { id: "igsid-904", username: "pooja" }));
  const tries = meta.requests.filter((request) => request.body?.recipient?.comment_id === "c-14");
  assert.equal(tries.length, 2, "the card, then the text");
  assert.equal(tries[0].body.message.attachment.payload.template_type, "generic");
  assert.match(tries[1].body.message.text, /https:\/\/store\.hanger\.test\/p\/drs-001/);
  const fellBack = await InstagramComment.findOne({ commentId: "c-14" });
  assert.equal(fellBack.privateReply.status, "sent");
  assert.match(fellBack.privateReply.error, /^Sent as text with links: .*Invalid parameter/);

  // She writes in DMs: the thread knows the reel, so "M?" is about the dress, as cards.
  clock += 60_000;
  await instagramIn(dm("igsid-901", "ig.r.1", "M available?"));
  let sent = sentTo("igsid-901");
  const text = sent.find((request) => request.body.message.text);
  assert.match(text.body.message.text, /Yes! The Linen midi dress is in stock in M/);
  const cards = sent.find((request) => request.body.message.attachment?.payload?.template_type === "generic");
  assert.ok(cards, "product cards sent");
  const element = cards.body.message.attachment.payload.elements[0];
  assert.equal(element.title, "Linen midi dress");
  assert.equal(element.image_url, "https://img.test/DRS-001-1.jpg");
  assert.deepEqual(element.buttons.map((button) => button.title), ["Buy now", "Order on WhatsApp"]);
  assert.match(element.buttons[0].url, /^https:\/\/store\.hanger\.test\/p\/drs-001\?size=M&utm_source=instagram&utm_medium=dm&utm_campaign=reel&utm_content=17900000000000001&ig=[a-f0-9]{24}\.[\w-]{12}&cl=[\w-]{16}$/);
  assert.match(element.buttons[1].url, /^https:\/\/wa\.me\/918269232312\?text=Hi%2C%20I%20want%20DRS-001%20in%20M/);
  const ours = await InstagramMessage.findOne({ sentBy: "assistant" });
  assert.equal(ours.status, "sent");
  assert.equal(ours.sentParts, 2, "text and cards");

  // "More pics": the photos after the card.
  clock += 60_000;
  await instagramIn(dm("igsid-901", "ig.r.2", "more pics please"));
  sent = sentTo("igsid-901");
  assert.ok(sent.find((request) => request.body.message.attachment?.type === "image" && request.body.message.attachment.payload.url === "https://img.test/DRS-001-2.jpg"));

  // A new person says hi: the welcome with quick-reply buttons; a tap on "Track my order" asks for the order number.
  clock += 60_000;
  await instagramIn(dm("igsid-950", "ig.r.3", "hii"));
  const welcome = sentTo("igsid-950")[0];
  assert.deepEqual(welcome.body.message.quick_replies.map((reply) => reply.payload), ["ar:new", "ar:track", "ar:human"]);
  clock += 60_000;
  await instagramIn(dm("igsid-950", "ig.r.4", "Track my order", { quick_reply: { payload: "ar:track" } }));
  assert.match(sentTo("igsid-950").at(-1).body.message.text, /order number and the phone number you ordered with/);

  // "Human": handed over, and quiet after.
  clock += 60_000;
  await instagramIn(dm("igsid-950", "ig.r.5", "can I talk to a real person"));
  const thread = await InstagramThread.findOne({ igsid: "igsid-950" });
  assert.ok(thread.assistantOffUntil > now());
  assert.match(thread.assistantNote, /human/);
  const count = sentTo("igsid-950").length;
  clock += 60_000;
  await instagramIn(dm("igsid-950", "ig.r.6", "price?"));
  assert.equal(sentTo("igsid-950").length, count, "quiet after handing over");
  const view = await staff(`/api/instagram/threads/${thread._id}`);
  assert.match(view.data.thread.assistantNote, /human/);
  // Staff turn it back on.
  const resumed = await staff(`/api/instagram/threads/${thread._id}`, { method: "PATCH", body: { assistant: "on" } });
  assert.equal(resumed.data.thread.assistantOffUntil, null);

  // The echo of a card we sent is ours, not a staff reply that would pause the assistant.
  await InstagramMessage.updateOne({ _id: ours._id }, { $push: { partMids: "ig.echo.card" } });
  await instagramIn({ object: "instagram", entry: [{ id: IG, time: clock, messaging: [{ sender: { id: IG }, recipient: { id: "igsid-901" }, timestamp: clock, message: { mid: "ig.echo.card", is_echo: true, attachments: [{ type: "template" }] } }] }] });
  assert.equal(await InstagramMessage.countDocuments({ sentBy: "Instagram app" }), 0);
});

test("Instagram: Human Agent lets staff reply up to 7 days, only when switched on", async () => {
  await seed();
  await instagramIn(dm("igsid-960", "ig.h.1", "asdf qwerty"));
  const thread = await InstagramThread.findOne({ igsid: "igsid-960" });
  assert.equal(sentTo("igsid-960").length, 0, "not understood: left for staff, no reply");
  assert.equal((await ReplyLog.findOne({ channel: "instagram" })).layer, "none");
  await InstagramThread.updateOne({ _id: thread._id }, { $set: { lastInboundAt: new Date(Date.now() - 3 * 24 * 3600_000) } });
  assert.equal((await staff(`/api/instagram/threads/${thread._id}/messages`, { method: "POST", body: { text: "Sorry for the late reply!" } })).status, 409);
  await Settings.updateOne({}, { $set: { "instagram.humanAgent": true } });
  const reply = await staff(`/api/instagram/threads/${thread._id}/messages`, { method: "POST", body: { text: "Sorry for the late reply!" } });
  assert.equal(reply.status, 202, JSON.stringify(reply.data));
  await drain(handlers, { now });
  const sent = sentTo("igsid-960").at(-1);
  assert.equal(sent.body.tag, "HUMAN_AGENT");
  assert.equal(sent.body.messaging_type, "MESSAGE_TAG");
  await InstagramThread.updateOne({ _id: thread._id }, { $set: { lastInboundAt: new Date(Date.now() - 8 * 24 * 3600_000) } });
  assert.equal((await staff(`/api/instagram/threads/${thread._id}/messages`, { method: "POST", body: { text: "Hello?" } })).status, 409, "never after 7 days");
});

test("Settings: the reply rules are checked, and an owner rule answers first", async () => {
  await seed();
  assert.equal((await staff("/api/settings", { method: "PATCH", body: { replies: { rules: [{ keywords: ["sale"] }] } } })).status, 400, "a rule needs a reply, pieces or a hand-over");
  assert.equal((await staff("/api/settings", { method: "PATCH", body: { replies: { rules: [{ keywords: ["sale"], reply: "x", codes: ["bad code"] }] } } })).status, 400);
  assert.equal((await staff("/api/settings", { method: "PATCH", body: { instagram: { rules: [{ keyword: "*", reply: "Thanks for the love! Check your DMs." }] } } })).status, 200, "* is allowed for comments");
  const saved = await staff("/api/settings", { method: "PATCH", body: { replies: { rules: [{ keywords: ["diwali sale", "offer"], reply: "Our Diwali sale: 20% off on dresses till Sunday!", codes: ["drs-002"] }] } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  await whatsappIn("919800000063", "wamid.o.1", "is there any offer on dresses?");
  const answer = await Message.findOne({ purpose: "assistant" });
  assert.match(answer.text, /Diwali sale/);
  assert.deepEqual(answer.data.products.sections[0].productRetailerIds, ["DRS-002-S"]);
  assert.equal((await ReplyLog.findOne({})).layer, "flow");
});

test("Instagram post: a live style's photos are posted, the post is tagged with the piece, a comment on it is answered", async () => {
  await seed();
  const style = await Style.findOne({ code: "DRS-001" });
  // One of the shop's own uploads (a tall PNG, as the AI model shots are).
  await mkdir(config.UPLOAD_DIR, { recursive: true });
  await writeFile(pathModule.join(config.UPLOAD_DIR, "drs-001-model.png"), await sharp({ create: { width: 200, height: 300, channels: 3, background: "#c84a5a" } }).png().toBuffer());
  const photo = "http://localhost/media/drs-001-model.png";
  await Style.updateOne({ _id: style._id }, { $set: { images: [photo, ...style.images] } });

  const info = await staff(`/api/styles/${style._id}/instagram-posts`);
  assert.equal(info.status, 200);
  assert.ok(info.data.connected);
  assert.match(info.data.caption, /DRS-001/);
  assert.match(info.data.caption, /Sizes S, M, L/);

  assert.equal((await staff(`/api/styles/${style._id}/instagram-posts`, { method: "POST", body: { images: ["https://img.test/elsewhere.jpg"], caption: "x" } })).status, 400, "only this style's photos");
  meta.respondNext(200, { id: "container-1" });
  meta.respondNext(200, { id: "17900000000555" });
  meta.onGet("/v24.0/container-1", (req, res) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify({ status_code: "FINISHED" }))));
  meta.onGet("/v24.0/17900000000555", (req, res) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify({ permalink: "https://instagram.test/p/new" }))));
  const posted = await staff(`/api/styles/${style._id}/instagram-posts`, { method: "POST", body: { images: [photo], caption: "New in: linen midi" } });
  assert.equal(posted.status, 201);
  await drain(handlers, { now });

  const create = meta.requests.find((request) => request.url === `/v24.0/${IG}/media`);
  assert.match(create.body.image_url, /\/media\/ig-[0-9a-f]{20}\.jpg$/, "a 4:5 JPEG copy, not the PNG");
  assert.equal(create.body.caption, "New in: linen midi");
  assert.equal(meta.requests.find((request) => request.url === `/v24.0/${IG}/media_publish`).body.creation_id, "container-1");
  const post = await InstagramPost.findById(posted.data.post.id).lean();
  assert.equal(post.status, "posted");
  assert.equal(post.permalink, "https://instagram.test/p/new");
  const tag = await MediaTag.findOne({ mediaId: "17900000000555" }).lean();
  assert.deepEqual(tag.codes, ["DRS-001"]);

  // A buying comment on the new post: a private reply about that piece.
  await instagramIn({ object: "instagram", entry: [{ id: IG, time: clock, changes: [{ field: "comments", value: { id: "c-new-1", text: "price?", from: { id: "igsid-900", username: "riya" }, media: { id: "17900000000555" } } }] }] });
  const privateReply = meta.requests.find((request) => request.body?.recipient?.comment_id === "c-new-1");
  assert.ok(privateReply, "answered in DM");
  assert.match(JSON.stringify(privateReply.body), /Linen midi dress|DRS-001/);
});
