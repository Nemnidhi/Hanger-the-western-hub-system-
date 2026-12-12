import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import sharp from "sharp";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { createHandlers } from "../src/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { withTransaction } from "../src/db.js";
import { hashPassword } from "../src/security/password.js";
import { createSession } from "../src/auth/sessions.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { igRef, lookUrl, readIgRef, trackLink } from "../src/instagram/links.js";
import { buildSheet, codesFromTiles } from "../src/instagram/matcher.js";
import { ChatLink, InstagramCartLink, InstagramMessage, InstagramThread, Job, Location, MediaTag, Order, Settings, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, sign, startFakeMeta, testConfig } from "./helpers.js";

// Instagram chats into orders: reels tagged with their pieces (suggested by the AI or the caption), a
// screenshot she sends matched to a piece, staff sending pieces and an order link that opens her bag at
// checkout, orders marked with the chat and the reel, and the nudge before the reply window closes.

const IG = "17841400000000009";
const REEL = "17900000000000077";
let meta;
let config;
let server;
let baseUrl;
let handlers;
let staff;
let clock = Date.now() + 5 * 60_000;
const now = () => new Date(clock);

// The AI stand-in: answers with the tiles that show the codes it is told to "see", at the confidence given.
const matcher = {
  name: "test",
  sees: [],
  calls: [],
  async match({ photo, tiles, note }) {
    this.calls.push({ photo, tiles: tiles.length, note });
    const found = this.sees.map(({ code, confidence }) => ({ number: tiles.findIndex((tile) => tile.codes.includes(code)) + 1, confidence })).filter((entry) => entry.number > 0);
    return { matches: codesFromTiles(found, tiles), usage: { input: 2100, output: 40 } };
  },
};

async function seed() {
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
    replies: { whatsapp: false, instagram: true },
    instagram: { matchScreenshots: true },
  });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`https://img.test/${data.code}-1.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const dress = await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900, attributes: { colour: "sage green" } }, ["S", "M", "L"]);
    const top = await make({ code: "TOP-005", name: "Satin wrap top", category: "tops", pricePaise: 129900, attributes: { colour: "ivory" } }, ["S", "M"]);
    const skirt = await make({ code: "SKT-002", name: "Pleated midi skirt", category: "skirts", pricePaise: 149900 }, ["M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: dress.skus[0], qty: 3 }, { sku: dress.skus[1], qty: 2 }, { sku: top.skus[1], qty: 2 }, { sku: skirt.skus[0], qty: 1 }], by: "test", session });
  });
}

async function instagramIn(body) {
  const raw = JSON.stringify(body);
  const response = await fetch(`${baseUrl}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers, { now });
}

const item = (igsid, mid, message) => ({ sender: { id: igsid }, recipient: { id: IG }, timestamp: clock, message: { mid, ...message } });
const dm = (...items) => ({ object: "instagram", entry: [{ id: IG, time: clock, messaging: items }] });
const sentTo = (igsid) => meta.requests.filter((request) => request.url === `/v24.0/${IG}/messages` && request.body?.recipient?.id === igsid);
const generic = (request) => request.body.message.attachment?.payload?.template_type === "generic";
const pushes = async (kind) => (await Job.find({ name: "push.send" }).lean()).filter((job) => job.payload.kind === kind);

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({ META_GRAPH_BASE: meta.baseUrl, INSTAGRAM_ACCOUNT_ID: IG, INSTAGRAM_ACCESS_TOKEN: "test-instagram-token-0123456789", INSTAGRAM_GRAPH_BASE: meta.baseUrl, SHOP_CODE_STAND_IN: true });
  const services = { ...createServices(config), photoMatcher: matcher };
  handlers = createHandlers({ config, now, services });
  server = http.createServer(createApp({ config, services, logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
  meta.onGet("/v24.0/igsid-", (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ username: "someone", name: "Someone" }));
  });
  meta.onGet(`/v24.0/${IG}/media`, (req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        data: [
          { id: REEL, media_type: "VIDEO", permalink: "https://instagram.test/reel/77", caption: "Brunch edit", thumbnail_url: "https://img.test/reel-77.jpg", timestamp: "2026-12-01T10:00:00+0000" },
          { id: "17900000000000078", media_type: "VIDEO", permalink: "https://instagram.test/reel/78", caption: "New in: the Linen midi dress, in three sizes", thumbnail_url: "https://img.test/reel-78.jpg", timestamp: "2026-12-02T10:00:00+0000" },
        ],
      }),
    );
  });
});
test.beforeEach(async () => {
  await clearCollections();
  meta.requests.length = 0;
  matcher.sees = [];
  matcher.calls = [];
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

test("links: the chat reference is signed, tracked links carry the reel, the sheet is numbered", async () => {
  const id = "65a1b2c3d4e5f60718293a4b";
  const ref = igRef(config, id);
  assert.match(ref, /^65a1b2c3d4e5f60718293a4b\.[\w-]{12}$/);
  assert.equal(readIgRef(config, ref), id);
  assert.equal(readIgRef(config, `65a1b2c3d4e5f60718293a4c.${ref.split(".")[1]}`), "", "another chat's id with this signature is refused");
  assert.equal(readIgRef({ ...config, DATA_ENCRYPTION_KEY: "1".repeat(64) }, ref), "", "signed with another key");
  assert.equal(readIgRef(config, "junk"), "");
  const url = new URL(trackLink("https://store.test/p/drs-001?size=M", { ref, mediaId: REEL }));
  assert.equal(url.searchParams.get("size"), "M");
  assert.equal(url.searchParams.get("utm_source"), "instagram");
  assert.equal(url.searchParams.get("utm_campaign"), "reel");
  assert.equal(url.searchParams.get("utm_content"), REEL);
  assert.equal(url.searchParams.get("ig"), ref);
  assert.equal(new URL(trackLink("https://store.test/p/x", { ref })).searchParams.get("utm_campaign"), "chat");
  assert.equal(lookUrl("https://store.test", ["DRS-001"]), "", "a look needs two pieces or more");
  assert.equal(new URL(lookUrl("https://store.test/", ["DRS-001", "TOP-005"], { size: "M" })).searchParams.get("codes"), "DRS-001,TOP-005");

  const tiles = [{ codes: ["A"] }, { codes: ["B"] }, { codes: ["A", "C"] }];
  assert.deepEqual(codesFromTiles([{ number: 1, confidence: 0.6 }, { number: 3, confidence: 0.92 }, { number: 9, confidence: 1 }], tiles), [
    { code: "A", confidence: 0.92 },
    { code: "C", confidence: 0.92 },
  ]);
  const red = await sharp({ create: { width: 40, height: 50, channels: 3, background: "#c00" } }).png().toBuffer();
  const sheet = await sharp(await buildSheet([red, null, red, red, red, red, red])).metadata();
  assert.equal(sheet.format, "jpeg");
  assert.equal(sheet.width, 6 * 220);
  assert.equal(sheet.height, 2 * 275, "seven tiles: two rows of six");
});

test("a shared reel with two pieces: a card each, Buy the whole look, and the nudge before the window closes", async () => {
  await seed();
  await MediaTag.create({ tenantId: config.TENANT_ID, mediaId: REEL, codes: ["DRS-001", "TOP-005"], thumbnail: "https://img.test/reel-77.jpg" });
  await instagramIn(dm(item("igsid-1", "ig.1", { attachments: [{ type: "ig_reel", payload: { reel_video_id: REEL, title: "Brunch edit" } }] })));
  await instagramIn(dm(item("igsid-1", "ig.2", { text: "price? M" })));
  // The reel alone already got its cards; "price? M" gets them again with her size.
  assert.equal(sentTo("igsid-1").filter(generic).length, 2);
  const cards = sentTo("igsid-1").filter(generic).at(-1);
  const elements = cards.body.message.attachment.payload.elements;
  assert.deepEqual(elements.map((element) => element.title), ["Linen midi dress", "Satin wrap top"]);
  assert.deepEqual(elements[0].buttons.map((button) => button.title), ["Buy now", "Order on WhatsApp", "Buy the whole look"]);
  const buy = new URL(elements[0].buttons[0].url);
  assert.equal(buy.pathname, "/p/drs-001");
  assert.equal(buy.searchParams.get("size"), "M");
  assert.equal(buy.searchParams.get("utm_content"), REEL, "the reel rides along");
  const thread = await InstagramThread.findOne({ igsid: "igsid-1" });
  assert.equal(readIgRef(config, buy.searchParams.get("ig")), String(thread._id), "and the chat, signed");
  const look = new URL(elements[0].buttons[2].url);
  assert.equal(look.pathname, "/look");
  assert.equal(look.searchParams.get("codes"), "DRS-001,TOP-005");
  assert.equal(look.searchParams.get("size"), "M");

  // The look on the website: both pieces, her size picked where it is in stock.
  const shop = apiClient(baseUrl);
  const opened = await shop(`/api/shop/look?codes=DRS-001,TOP-005&size=M`);
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.deepEqual(opened.data.pieces.map((piece) => [piece.code, piece.size]), [["DRS-001", "M"], ["TOP-005", "M"]]);
  assert.equal(opened.data.pieces[0].sizes.find((size) => size.size === "L").inStock, false);

  // No order: 4 hours before the reply window closes, staff get a nudge (once).
  assert.ok(thread.cardsSentAt, "pieces sent is remembered");
  const job = await Job.findOne({ name: "instagram.nudge" });
  assert.equal(job.runAt.getTime(), new Date(thread.lastInboundAt).getTime() + 20 * 60 * 60 * 1000);
  clock = job.runAt.getTime() + 60_000;
  await drain(handlers, { now });
  assert.equal((await pushes("ignudge")).length, 1);
  await drain(handlers, { now });
  assert.equal((await pushes("ignudge")).length, 1, "once");
});

test("a screenshot: sure, she gets the card; unsure, the guesses wait for staff and a person takes the chat", async () => {
  await seed();
  matcher.sees = [{ code: "SKT-002", confidence: 0.93 }];
  await instagramIn(dm(item("igsid-2", "ig.10", { attachments: [{ type: "image", payload: { url: "https://cdn.test/shot-1.jpg" } }] })));
  const photo = await InstagramMessage.findOne({ mid: "ig.10" });
  assert.equal(photo.matchStatus, "sure");
  assert.deepEqual(photo.matches.map((match) => match.code), ["SKT-002"]);
  assert.equal(photo.matchUsage.input, 2100, "the AI's tokens are kept, to see what a photo costs");
  assert.equal(matcher.calls[0].photo, "https://cdn.test/shot-1.jpg");
  const card = sentTo("igsid-2").find(generic);
  assert.equal(card.body.message.attachment.payload.elements[0].title, "Pleated midi skirt");
  assert.match(sentTo("igsid-2").find((request) => request.body.message.text).body.message.text, /Pleated midi skirt: ₹1,499/);

  // A screenshot and "price?" together, and the AI is not sure: no "send me the reel", a person takes it.
  matcher.sees = [{ code: "DRS-001", confidence: 0.55 }, { code: "TOP-005", confidence: 0.3 }];
  clock += 60_000;
  await instagramIn(dm(item("igsid-3", "ig.20", { attachments: [{ type: "image", payload: { url: "https://cdn.test/shot-2.jpg" } }] }), item("igsid-3", "ig.21", { text: "price?" })));
  const unsure = await InstagramMessage.findOne({ mid: "ig.20" });
  assert.equal(unsure.matchStatus, "unsure");
  assert.deepEqual(unsure.matches.map((match) => [match.code, match.confidence]), [["DRS-001", 0.55], ["TOP-005", 0.3]]);
  const said = sentTo("igsid-3").map((request) => request.body.message.text).filter(Boolean);
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.match(said[0], /Let me check this piece for you/);
  assert.ok(!sentTo("igsid-3").some(generic), "no guessing at her");
  const thread = await InstagramThread.findOne({ igsid: "igsid-3" });
  assert.ok(thread.assistantOffUntil > now(), "handed to a person");
  assert.equal((await pushes("ighandover")).length, 1);

  // Staff see the guesses and send the right one with one tap.
  const view = await staff(`/api/instagram/threads/${thread._id}`);
  assert.deepEqual(view.data.messages.find((message) => message.id === String(unsure._id)).matches.map((match) => match.code), ["DRS-001", "TOP-005"]);
  const sent = await staff(`/api/instagram/threads/${thread._id}/pieces`, { method: "POST", body: { codes: ["DRS-001"] } });
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  await drain(handlers, { now });
  assert.equal(sentTo("igsid-3").filter(generic).length, 1);

  // Switched off in Settings: photos are not looked at.
  await Settings.updateOne({ tenantId: config.TENANT_ID }, { $set: { "instagram.matchScreenshots": false } });
  matcher.calls.length = 0;
  clock += 60_000;
  await instagramIn(dm(item("igsid-4", "ig.30", { attachments: [{ type: "image", payload: { url: "https://cdn.test/shot-3.jpg" } }] })));
  assert.equal(matcher.calls.length, 0);
  assert.equal((await InstagramMessage.findOne({ mid: "ig.30" })).matchStatus, "");
});

test("staff send pieces and an order link; her order is marked with the chat and the reel, and the nudge stops", async () => {
  await seed();
  await instagramIn(dm(item("igsid-5", "ig.40", { attachments: [{ type: "ig_reel", payload: { reel_video_id: REEL, title: "Brunch edit" } }] })));
  const thread = await InstagramThread.findOne({ igsid: "igsid-5" });

  const pieces = await staff("/api/instagram/pieces");
  assert.equal(pieces.status, 200);
  assert.deepEqual(pieces.data.pieces.find((piece) => piece.code === "DRS-001").inStock, ["S", "M"]);

  assert.equal((await staff(`/api/instagram/threads/${thread._id}/pieces`, { method: "POST", body: { codes: ["NOPE-1"] } })).status, 400);
  const out = await staff(`/api/instagram/threads/${thread._id}/order-link`, { method: "POST", body: { items: [{ code: "DRS-001", size: "L" }], mediaId: REEL } });
  assert.equal(out.status, 409, "L is not in stock");
  assert.match(out.data.message, /not in stock online \(in stock: S, M\)/);

  const made = await staff(`/api/instagram/threads/${thread._id}/order-link`, { method: "POST", body: { items: [{ code: "DRS-001", size: "M" }, { code: "TOP-005", size: "M" }], mediaId: REEL } });
  assert.equal(made.status, 202, JSON.stringify(made.data));
  await drain(handlers, { now });
  const sent = sentTo("igsid-5").at(-1).body.message.attachment.payload;
  assert.equal(sent.template_type, "button");
  assert.match(sent.text, /Your bag is ready: Linen midi dress \(M\), Satin wrap top \(M\)/);
  assert.equal(sent.buttons[0].title, "Check out");
  const link = new URL(sent.buttons[0].url);
  assert.match(link.pathname, /^\/c\/[\w-]{16}$/);
  assert.equal(link.searchParams.get("utm_content"), REEL);
  const token = link.pathname.slice(3);
  const logged = await ChatLink.findOne({ token });
  assert.deepEqual([logged.channel, logged.kind, logged.items.length, String(logged.threadId), logged.mediaId], ["instagram", "order", 2, String(thread._id), REEL]);
  assert.equal(link.searchParams.get("cl"), token);

  // She opens it: her bag, sizes picked.
  const shop = apiClient(baseUrl);
  const bag = await shop(`/api/shop/cart-links/${token}`);
  assert.equal(bag.status, 200, JSON.stringify(bag.data));
  assert.deepEqual(bag.data.pieces.map((piece) => [piece.code, piece.size, piece.sizes.find((size) => size.size === piece.size).skuCode]), [["DRS-001", "M", "DRS-001-M"], ["TOP-005", "M", "TOP-005-M"]]);
  assert.equal((await shop("/api/shop/cart-links/not-a-real-token-123")).status, 404);
  await InstagramCartLink.create({ tenantId: config.TENANT_ID, token: "old-link-token-0001", items: [{ code: "DRS-001", size: "M", qty: 1 }], expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await shop("/api/shop/cart-links/old-link-token-0001")).status, 410);

  // She signs in and orders: the order is "Instagram", about the reel, from this chat.
  const asked = await shop("/api/shop/login/code", { method: "POST", body: { phone: "9800000077" } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  const verified = await shop("/api/shop/login/verify", { method: "POST", body: { phone: "9800000077", code: asked.data.devCode } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  const attribution = { source: "instagram", medium: "dm", campaign: "reel", content: REEL, fbclid: "", ig: link.searchParams.get("ig") };
  const placed = await shop("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-M", qty: 1 }, { skuCode: "TOP-005-M", qty: 1 }], address: { name: "Riya", address: "Flat 4, Palasia Square, Indore", pincode: "452001" }, method: "cod", attribution } });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  const order = await Order.findOne({});
  assert.equal(order.attribution.source, "instagram");
  assert.equal(order.attribution.mediaId, REEL);
  assert.equal(String(order.attribution.igThreadId), String(thread._id));
  const linked = await InstagramThread.findById(thread._id);
  assert.ok(linked.orderedAt, "the chat knows she ordered");
  assert.equal(linked.phone, "919800000077", "and who she is");
  const view = await staff(`/api/instagram/threads/${thread._id}`);
  assert.equal(view.data.orders.length, 1, "her order shows in the chat");
  // Sent with the chat's reference but not the link's own mark (an older link): the chat still counts.
  assert.equal(order.attribution.chatLinkId, null);

  // A changed reference names no chat: the order is still Instagram's, not linked to anyone's chat.
  const forged = { ...attribution, ig: `${String(thread._id).slice(0, 23)}0.${"x".repeat(12)}` };
  const again = await shop("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-S", qty: 1 }], address: { name: "Riya", address: "Flat 4, Palasia Square, Indore", pincode: "452001" }, method: "cod", attribution: forged } });
  assert.equal(again.status, 201, JSON.stringify(again.data));
  const second = await Order.findOne({ _id: again.data.order._id });
  assert.equal(second.attribution.igThreadId, null);

  // Ordered: no nudge.
  const job = await Job.findOne({ name: "instagram.nudge" });
  clock = job.runAt.getTime() + 60_000;
  await drain(handlers, { now });
  assert.equal((await pushes("ignudge")).length, 0);

  // Outside the reply window, nothing can be sent.
  await InstagramThread.updateOne({ _id: thread._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
  assert.equal((await staff(`/api/instagram/threads/${thread._id}/pieces`, { method: "POST", body: { codes: ["DRS-001"] } })).status, 409);
});

test("reels: suggestions from the caption and the AI, saved only when staff tap Use; not understood buzzes staff", async () => {
  await seed();
  const listed = await staff("/api/instagram/posts");
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  assert.equal(listed.data.canSuggest, true);
  const captioned = listed.data.posts.find((post) => post.mediaId === "17900000000000078");
  assert.deepEqual(captioned.suggested, ["DRS-001"]);
  assert.equal(captioned.suggestedBy, "caption");

  matcher.sees = [{ code: "TOP-005", confidence: 0.82 }, { code: "SKT-002", confidence: 0.7 }, { code: "DRS-001", confidence: 0.2 }];
  const asked = await staff("/api/instagram/posts/suggest", { method: "POST", body: { posts: [{ mediaId: REEL, mediaType: "VIDEO", caption: "Brunch edit", thumbnail: "https://img.test/reel-77.jpg" }] } });
  assert.equal(asked.status, 202, JSON.stringify(asked.data));
  await drain(handlers, { now });
  const tag = await MediaTag.findOne({ mediaId: REEL });
  assert.deepEqual(tag.suggested, ["TOP-005", "SKT-002"], "only the likely ones");
  assert.deepEqual(tag.codes, [], "not used until staff confirm");
  const again = await staff("/api/instagram/posts");
  const reel = again.data.posts.find((post) => post.mediaId === REEL);
  assert.deepEqual([reel.suggested, reel.suggestedBy], [["TOP-005", "SKT-002"], "ai"]);
  // A message about the reel is not answered from a suggestion: a person checks the reel.
  await instagramIn(dm(item("igsid-6", "ig.50", { text: "price?", attachments: [{ type: "ig_reel", payload: { reel_video_id: REEL } }] })));
  assert.ok(!sentTo("igsid-6").some(generic));
  assert.match(sentTo("igsid-6")[0].body.message.text, /Let me check this piece for you/);

  // Something the assistant does not understand, with it on: staff are told.
  clock += 60_000;
  await instagramIn(dm(item("igsid-7", "ig.60", { text: "asdf qwerty" })));
  assert.equal((await pushes("igstaff")).length, 1);
});
