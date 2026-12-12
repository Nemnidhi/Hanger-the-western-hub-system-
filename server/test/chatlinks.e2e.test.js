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
import { turnsOf, median } from "../src/chat/report.js";
import { ChatLink, Conversation, Location, Message, Order, Settings, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, inboundTextPayload, listen, sign, startFakeMeta, testConfig } from "./helpers.js";

// Chats into orders, tracked: WhatsApp staff send pieces (a photo card with Buy now) and order links;
// every link we send (staff or the assistant, WhatsApp or Instagram) is in the link log, opened when the
// website loads with it, and credited with the order placed from it. Reports > Chats counts it all, with
// the chats waiting for a reply; saved replies are the shop's own one-tap answers.

let meta;
let config;
let server;
let baseUrl;
let handlers;
let staff;
const now = () => new Date();

async function seed({ replies = false } = {}) {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", legalName: "The Hanger Western Hub", gstin: "23ABCDE1234F1Z5", stateCode: "23", orderPrefix: "TH", onlineLocationCode: "ONL", replies: { whatsapp: replies, instagram: false } });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`https://img.test/${data.code}-1.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const dress = await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900 }, ["S", "M", "L"]);
    const top = await make({ code: "TOP-005", name: "Satin wrap top", category: "tops", pricePaise: 129900 }, ["S", "M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: dress.skus[0], qty: 3 }, { sku: dress.skus[1], qty: 2 }, { sku: top.skus[1], qty: 2 }], by: "test", session });
  });
}

async function whatsappIn(options) {
  const raw = Buffer.from(JSON.stringify(inboundTextPayload(options)));
  const response = await fetch(`${baseUrl}/webhooks/whatsapp`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, config.WHATSAPP_APP_SECRET) }, body: raw });
  assert.equal(response.status, 200);
  await drain(handlers, { now });
}

const sentLinks = () => meta.requests.filter((request) => request.body?.interactive?.type === "cta_url").map((request) => request.body.interactive);

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({ META_GRAPH_BASE: meta.baseUrl, SHOP_CODE_STAND_IN: true });
  const services = createServices(config);
  handlers = createHandlers({ config, now, services });
  server = http.createServer(createApp({ config, services, logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
});
test.beforeEach(async () => {
  await clearCollections();
  meta.requests.length = 0;
  const owner = await User.create({ tenantId: config.TENANT_ID, name: "Neha", email: "owner@hanger.test", role: "owner", status: "active", passwordHash: await hashPassword("Owner-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  staff = apiClient(baseUrl);
  staff.setCookie(`hh_session=${await createSession({ user: owner, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
});
test.after(async () => {
  server.close();
  await meta.close();
  await mongoose.disconnect();
});

test("turns: her messages until we answer, answered by the assistant or staff, and how fast", () => {
  const at = (minutes) => new Date(Date.UTC(2026, 11, 1, 10, minutes));
  const turns = turnsOf([
    { chat: "a", direction: "in", at: at(0) },
    { chat: "a", direction: "in", at: at(2) },
    { chat: "a", direction: "out", at: at(3), reply: true, auto: true },
    { chat: "a", direction: "out", at: at(4), reply: true, auto: false },
    { chat: "a", direction: "in", at: at(10) },
    { chat: "a", direction: "out", at: at(12), reply: false },
    { chat: "a", direction: "out", at: at(40), reply: true, auto: false },
    { chat: "b", direction: "in", at: at(5) },
  ]);
  assert.deepEqual(
    turns.map((turn) => [turn.chat, turn.by, turn.minutes]),
    [["a", "assistant", 3], ["a", "staff", 30], ["b", "", null]],
    "an order update (not a reply) does not answer her; a second answer starts nothing",
  );
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
});

test("WhatsApp: staff send pieces and an order link; she opens it and orders; the chat, the link and Reports > Chats show it", async () => {
  await seed();
  await whatsappIn({ from: "919800000011", id: "wamid.in.a1", text: "Is the linen dress available?", name: "Riya Sharma" });
  const chat = await Conversation.findOne({});
  assert.ok(chat, "her chat");

  // A photo card for each piece, Buy now with her size and the chat's marks.
  const sent = await staff(`/api/conversations/${chat._id}/pieces`, { method: "POST", body: { codes: ["DRS-001", "TOP-005"], size: "M", text: "Here you go!" } });
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  assert.equal(sent.data.ids.length, 2);
  await drain(handlers, { now });
  const cards = sentLinks();
  assert.equal(cards.length, 2);
  assert.equal(cards[0].header.image.link, "https://img.test/DRS-001-1.jpg");
  assert.match(cards[0].body.text, /^Here you go!\n\*Linen midi dress\*\n₹1,999 · Sizes/);
  assert.equal(cards[0].action.parameters.display_text, "Buy now");
  const buy = new URL(cards[0].action.parameters.url);
  assert.equal(buy.pathname, "/p/drs-001");
  assert.equal(buy.searchParams.get("size"), "M");
  assert.equal(buy.searchParams.get("utm_source"), "whatsapp");
  assert.equal(buy.searchParams.get("utm_medium"), "chat");
  assert.equal(buy.searchParams.get("ig"), null);
  assert.match(buy.searchParams.get("cl"), /^[\w-]{16}$/);
  const pieceLinks = await ChatLink.find({ kind: "pieces" }).sort({ codes: 1 });
  assert.deepEqual(pieceLinks.map((link) => [link.channel, link.codes.join(), link.sentBy]), [["whatsapp", "DRS-001", "Neha"], ["whatsapp", "TOP-005", "Neha"]]);
  const messages = await Message.find({ direction: "out" }).sort({ createdAt: 1 });
  assert.deepEqual(messages.map((message) => [message.type, message.status, message.sentBy]), [["link", "sent", "Neha"], ["link", "sent", "Neha"]]);
  assert.equal(String(pieceLinks.find((link) => link.codes[0] === "DRS-001").messageId), String(messages[0]._id));
  assert.deepEqual((await Conversation.findById(chat._id)).contextCodes, ["DRS-001", "TOP-005"], "the picker starts with them next time");

  // An order link: checked against stock, one Check out button to her bag.
  const tooBig = await staff(`/api/conversations/${chat._id}/order-link`, { method: "POST", body: { items: [{ code: "DRS-001", size: "L" }] } });
  assert.equal(tooBig.status, 409);
  assert.match(tooBig.data.message, /not in stock online \(in stock: S, M\)/);
  const made = await staff(`/api/conversations/${chat._id}/order-link`, { method: "POST", body: { items: [{ code: "DRS-001", size: "M" }, { code: "TOP-005", size: "M" }] } });
  assert.equal(made.status, 202, JSON.stringify(made.data));
  await drain(handlers, { now });
  const checkout = sentLinks().at(-1);
  assert.match(checkout.body.text, /Your bag is ready: Linen midi dress \(M\), Satin wrap top \(M\)/);
  assert.equal(checkout.action.parameters.display_text, "Check out");
  const url = new URL(checkout.action.parameters.url);
  const token = url.pathname.slice(3);
  assert.equal(url.searchParams.get("cl"), token, "the order link's token is its own tracking mark");

  // She opens it: her bag; the page reports the open (a link preview fetching the page does not).
  const shop = apiClient(baseUrl);
  const bag = await shop(`/api/shop/cart-links/${token}`);
  assert.equal(bag.status, 200, JSON.stringify(bag.data));
  assert.deepEqual(bag.data.pieces.map((piece) => [piece.code, piece.size]), [["DRS-001", "M"], ["TOP-005", "M"]]);
  assert.equal((await ChatLink.findOne({ token })).opens, 0, "loading the bag alone counts nothing");
  assert.equal((await shop(`/api/shop/links/${token}/open`, { method: "POST", body: {} })).status, 204);
  assert.equal((await shop(`/api/shop/links/${token}/open`, { method: "POST", body: {} })).status, 204);
  assert.equal((await shop("/api/shop/links/not-a-link/open", { method: "POST", body: {} })).status, 204, "a wrong token is quietly ignored");
  const opened = await ChatLink.findOne({ token });
  assert.equal(opened.opens, 2);
  assert.ok(opened.openedAt);

  // She orders: the order names the link and the chat; the link shows the order.
  const asked = await shop("/api/shop/login/code", { method: "POST", body: { phone: "9800000011" } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  // Her chat is open, so the code goes to her there.
  const code = asked.data.devCode || /\b(\d{6})\b/.exec((await Message.findOne({ purpose: "login" }).sort({ createdAt: -1 })).text)[1];
  const verified = await shop("/api/shop/login/verify", { method: "POST", body: { phone: "9800000011", code } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
  const attribution = { source: "whatsapp", medium: "chat", campaign: "chat", content: "", fbclid: "", cl: token };
  const placed = await shop("/api/shop/orders", { method: "POST", body: { items: [{ skuCode: "DRS-001-M", qty: 1 }, { skuCode: "TOP-005-M", qty: 1 }], address: { name: "Riya", address: "Flat 4, Palasia Square, Indore", pincode: "452001" }, method: "cod", attribution } });
  assert.equal(placed.status, 201, JSON.stringify(placed.data));
  const order = await Order.findOne({});
  assert.equal(order.attribution.source, "whatsapp");
  assert.equal(String(order.attribution.chatLinkId), String(opened._id));
  assert.equal(String(order.attribution.waConversationId), String(chat._id));
  const credited = await ChatLink.findOne({ token });
  assert.equal(String(credited.orderId), String(order._id));
  assert.equal(credited.orderTotalPaise, order.totals.totalPaise);

  const view = await staff(`/api/conversations/${chat._id}/links`);
  assert.equal(view.status, 200);
  const orderLink = view.data.links.find((link) => link.kind === "order");
  assert.deepEqual([orderLink.opens, orderLink.order.number, orderLink.messageId.length], [2, order.number, 24]);
  const page = await staff(`/api/conversations/${chat._id}/messages`);
  assert.deepEqual(page.data.data.filter((message) => message.type === "link").at(-1).link, { url: checkout.action.parameters.url, title: "Check out", image: "https://img.test/DRS-001-1.jpg" });

  // Reports > Chats: staff answered her; 3 links, 1 opened, 1 ordered; the sale once it goes ahead.
  await Order.updateOne({ _id: order._id }, { $set: { status: "confirmed" } });
  const report = await staff("/api/reports/chats");
  assert.equal(report.status, 200, JSON.stringify(report.data));
  const whatsapp = report.data.channels.find((channel) => channel.key === "whatsapp");
  assert.deepEqual([whatsapp.chatsIn, whatsapp.messagesIn, whatsapp.staff, whatsapp.assistant, whatsapp.notAnswered], [1, 1, 1, 0, 0]);
  assert.deepEqual(whatsapp.links, { sent: 3, byAssistant: 0, opened: 1, ordered: 1 });
  assert.deepEqual([whatsapp.orders, whatsapp.salesPaise], [1, order.totals.totalPaise]);
  assert.equal(report.data.waiting.length, 0, "answered: nobody waiting");

  // She writes again: waiting, with the reply window.
  // (Meta sends whole seconds: a second later than our last message.)
  await whatsappIn({ from: "919800000011", id: "wamid.in.a2", text: "When will it arrive?", name: "Riya Sharma", timestamp: Math.floor(Date.now() / 1000) + 2 });
  const later = await staff("/api/reports/chats");
  assert.deepEqual(later.data.waiting.map((row) => [row.channel, row.who, row.text]), [["whatsapp", "Riya Sharma", "When will it arrive?"]]);

  // After 24 hours, nothing free-form can go: pieces and links are refused at once.
  await Conversation.updateOne({ _id: chat._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 60 * 60 * 1000) } });
  assert.equal((await staff(`/api/conversations/${chat._id}/pieces`, { method: "POST", body: { codes: ["DRS-001"] } })).status, 409);
});

test("WhatsApp: the assistant's links are tracked too", async () => {
  await seed({ replies: true });
  await whatsappIn({ from: "919800000012", id: "wamid.in.b1", text: "price of DRS-001?", name: "Asha" });
  const answer = await Message.findOne({ direction: "out", purpose: "assistant" });
  assert.ok(answer, "the assistant answered");
  const link = await ChatLink.findOne({});
  assert.ok(link, "its link is in the log");
  assert.deepEqual([link.channel, link.sentBy, link.codes.includes("DRS-001"), String(link.messageId)], ["whatsapp", "assistant", true, String(answer._id)]);
  assert.match(answer.text, new RegExp(`utm_source=whatsapp.*cl=${link.token}`));
  const report = await staff("/api/reports/chats");
  const whatsapp = report.data.channels.find((channel) => channel.key === "whatsapp");
  assert.deepEqual([whatsapp.assistant, whatsapp.links.byAssistant, whatsapp.automatic], [1, 1, true]);
});

test("saved replies: the shop's own, with the website link filled in; changed in Settings", async () => {
  await seed();
  const first = await staff("/api/saved-replies");
  assert.equal(first.status, 200);
  assert.ok(first.data.replies.length >= 3, "a few to start with");
  assert.match(first.data.replies.find((reply) => reply.title === "How to order").text, /https:\/\/store\.hanger\.test\/shop/);
  const bad = await staff("/api/settings", { method: "PATCH", body: { savedReplies: [{ title: "", text: "x" }] } });
  assert.equal(bad.status, 400);
  const saved = await staff("/api/settings", { method: "PATCH", body: { savedReplies: [{ title: "Delivery", text: "Hi {name}, it reaches you in 3 to 5 days: {link}" }] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual((await staff("/api/saved-replies")).data.replies, [{ title: "Delivery", text: "Hi {name}, it reaches you in 3 to 5 days: https://store.hanger.test/shop" }]);
});
