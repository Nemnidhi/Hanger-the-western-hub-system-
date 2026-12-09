import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import webpush from "web-push";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { createHandlers } from "../src/handlers.js";
import { drain } from "../src/jobs/runner.js";
import { enqueue } from "../src/jobs/queue.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { isQuiet, pushEndpointAllowed, queuePush } from "../src/push/push.js";
import { Contact, Conversation, InstagramComment, Job, Message, Order, PushDevice, Settings, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// Notifications on staff phones and computers: who gets which, when they stay quiet, and the
// devices each person turns on. The push services are stood in for by `sent`.

const keys = webpush.generateVAPIDKeys();
const FCM = "https://fcm.googleapis.com/fcm/send/abc123";
let config;
let server;
let api;
let handlers;
let sent;
let gone;
let users;

const deviceKeys = { p256dh: "B".repeat(87), auth: "A".repeat(22) };
function fakeSend(subscription, payload) {
  if (gone.has(subscription.endpoint)) return Promise.reject(Object.assign(new Error("Gone"), { statusCode: 410 }));
  sent.push({ endpoint: subscription.endpoint, ...JSON.parse(payload) });
  return Promise.resolve({ statusCode: 201 });
}
const to = (name) => sent.filter((row) => row.endpoint === `${FCM}-${name}`);

test.before(async () => {
  await connectTestDb();
  config = testConfig({ WEB_PUSH_PUBLIC_KEY: keys.publicKey, WEB_PUSH_PRIVATE_KEY: keys.privateKey });
  const services = { ...createServices(config), pushSend: fakeSend };
  handlers = createHandlers({ config, services });
  server = http.createServer(createApp({ config, services, logger: { error() {}, warn() {}, info() {} } }));
  api = apiClient(await listen(server));
});
test.beforeEach(async () => {
  await clearCollections();
  sent = [];
  gone = new Set();
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", orderPrefix: "HWH" });
  const passwordHash = await hashPassword("Staff-password-1");
  users = {};
  for (const [name, role] of [["owner", "owner"], ["staff", "staff"], ["packer", "packer"]]) {
    users[name] = await User.create({ tenantId, name, email: `${name}@hanger.test`, role, status: "active", passwordHash, mustChangePassword: false, twoFactor: { enabled: true } });
    await PushDevice.create({ tenantId, userId: users[name]._id, endpoint: `${FCM}-${name}`, keys: deviceKeys });
  }
  api.setCookie(`hh_session=${await createSession({ user: users.staff, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
});
test.after(async () => {
  server.close();
  await mongoose.disconnect();
});

let waCounter = 0;
async function chatWith(text, conversationFields = {}) {
  const tenantId = config.TENANT_ID;
  waCounter += 1;
  const contact = await Contact.create({ tenantId, waId: `9198000${String(waCounter).padStart(5, "0")}`, name: "Asha" });
  const conversation = await Conversation.create({ tenantId, contactId: contact._id, ...conversationFields });
  const message = await Message.create({ tenantId, conversationId: conversation._id, contactId: contact._id, direction: "in", type: "text", text, status: "received" });
  await enqueue("push.chat", { messageId: String(message._id) }, { dedupeKey: `push.chat:${message._id}` });
  await drain(handlers);
  return conversation;
}

test("only the push services browsers use are accepted as an address", () => {
  assert.ok(pushEndpointAllowed("https://fcm.googleapis.com/fcm/send/x"));
  assert.ok(pushEndpointAllowed("https://web.push.apple.com/QGx"));
  assert.ok(pushEndpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x"));
  assert.ok(pushEndpointAllowed("https://wns2-par02p.notify.windows.com/w/?token=x"));
  for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://fcm.googleapis.com:8443/x", "https://127.0.0.1/x", "https://user:pw@fcm.googleapis.com/x", "not a url"]) assert.equal(pushEndpointAllowed(bad), false, bad);
});

test("quiet hours are India time and may run over midnight", () => {
  const ist = (hh, mm = 0) => new Date(Date.UTC(2026, 11, 9, hh, mm) - 330 * 60_000);
  const night = { quietFrom: "22:00", quietTo: "09:00" };
  assert.equal(isQuiet(night, ist(23)), true);
  assert.equal(isQuiet(night, ist(8, 59)), true);
  assert.equal(isQuiet(night, ist(9)), false);
  assert.equal(isQuiet(night, ist(14)), false);
  assert.equal(isQuiet({ quietFrom: "13:00", quietTo: "14:00" }, ist(13, 30)), true);
  assert.equal(isQuiet({ quietFrom: "", quietTo: "" }, ist(3)), false);
});

test("a customer's WhatsApp message reaches the staff who handle chats, never the packer", async () => {
  const conversation = await chatWith("Is the pink co-ord there in M?");
  assert.equal(to("owner").length, 1);
  assert.equal(to("staff").length, 1);
  assert.equal(to("packer").length, 0);
  assert.equal(to("staff")[0].title, "Asha");
  assert.equal(to("staff")[0].body, "Is the pink co-ord there in M?");
  assert.equal(to("staff")[0].url, `/#inbox/${conversation._id}`);
});

test("an assigned chat goes to that person only; someone switched off or in quiet hours gets nothing", async () => {
  await chatWith("Hello?", { assignedTo: String(users.staff._id) });
  assert.deepEqual(sent.map((row) => row.endpoint), [`${FCM}-staff`]);

  sent = [];
  await User.updateOne({ _id: users.owner._id }, { $set: { "notify.chats": false } });
  await User.updateOne({ _id: users.staff._id }, { $set: { "notify.quietFrom": "00:00", "notify.quietTo": "23:59" } });
  await chatWith("Anyone there?");
  assert.equal(sent.length, 0);
});

test("while an assistant answers a chat nobody is buzzed; its handover is", async () => {
  await Settings.updateOne({ tenantId: config.TENANT_ID }, { $set: { "replies.whatsapp": true } });
  const conversation = await chatWith("Price of TOP-014?");
  assert.equal(sent.length, 0);

  await Conversation.updateOne({ _id: conversation._id }, { $set: { stylistOffUntil: new Date(Date.now() + 3_600_000), stylistNote: "wants to exchange the dress for an M" } });
  await queuePush("handover", conversation._id, { key: `${conversation._id}:1` });
  await queuePush("handover", conversation._id, { key: `${conversation._id}:1` });
  await drain(handlers);
  assert.equal(to("staff").length, 1, "queued twice with one key: sent once");
  assert.equal(to("staff")[0].title, "Asha needs a person");
  assert.equal(to("staff")[0].body, "Wants to exchange the dress for an M");
});

test("orders: a new one to pack reaches the packer too; COD to confirm only those who can confirm it", async () => {
  const tenantId = config.TENANT_ID;
  const base = { tenantId, channel: "website", locationId: new mongoose.Types.ObjectId(), customer: { name: "Priya", phone: "9800000002" }, totals: { itemsPaise: 249900, totalPaise: 249900 }, lines: [{ skuId: new mongoose.Types.ObjectId(), skuCode: "TOP-014-M", styleCode: "TOP-014", name: "Satin wrap top", size: "M", qty: 2, unitPaise: 124950, gstRate: 5, hsn: "6206" }] };
  const paid = await Order.create({ ...base, number: 21, status: "confirmed", payment: { method: "prepaid", status: "paid" } });
  const cod = await Order.create({ ...base, number: 22, status: "awaiting_confirmation", payment: { method: "cod", status: "pending" } });
  const counter = await Order.create({ ...base, number: 23, channel: "store", status: "confirmed", payment: { method: "store_cash", status: "paid" } });
  await queuePush("order", paid._id);
  await queuePush("cod", cod._id);
  await queuePush("order", counter._id);
  await drain(handlers);
  assert.deepEqual(to("packer").map((row) => row.title), ["New order HWH-21 · Rs 2,499"]);
  assert.match(to("packer")[0].body, /^Website · paid online · 2 pieces · Priya\. Ready to pack\.$/);
  assert.deepEqual(to("staff").map((row) => row.title).sort(), ["COD to confirm: HWH-22 · Rs 2,499", "New order HWH-21 · Rs 2,499"]);
  assert.equal(sent.filter((row) => row.title.includes("HWH-23")).length, 0, "counter sales never buzz anyone");
});

test("an Instagram comment answered automatically is not sent; others are", async () => {
  const tenantId = config.TENANT_ID;
  const [auto, plain] = await InstagramComment.create([{ tenantId, commentId: "c1", text: "price", username: "asha", keyword: "auto:price" }, { tenantId, commentId: "c2", text: "So pretty!", username: "neha" }]);
  await queuePush("comment", auto._id);
  await queuePush("comment", plain._id);
  await drain(handlers);
  assert.deepEqual(to("staff").map((row) => [row.title, row.body]), [["@neha commented", "So pretty!"]]);
});

test("a device the push service no longer knows is removed", async () => {
  gone.add(`${FCM}-owner`);
  await chatWith("Hi");
  assert.equal(await PushDevice.countDocuments({ userId: users.owner._id }), 0);
  assert.equal(await PushDevice.countDocuments({ userId: users.staff._id }), 1);
});

test("the staff app: turn a device on and off, choose kinds and quiet hours, send a test", async () => {
  const first = await api("/api/push");
  assert.equal(first.status, 200);
  assert.equal(first.data.enabled, true);
  assert.equal(first.data.publicKey, keys.publicKey);
  assert.deepEqual(first.data.kinds, ["chats", "handover", "instagram", "orders", "cod"]);

  const bad = await api("/api/push/devices", { method: "POST", body: { endpoint: "https://evil.test/push", keys: deviceKeys } });
  assert.equal(bad.status, 400);

  const added = await api("/api/push/devices", { method: "POST", body: { endpoint: "https://web.push.apple.com/new-phone", keys: deviceKeys, label: "Safari on iPhone" } });
  assert.equal(added.status, 200);
  assert.deepEqual(added.data.devices.map((device) => device.label).sort(), ["", "Safari on iPhone"]);

  const prefs = await api("/api/push/prefs", { method: "PUT", body: { instagram: false, quietFrom: "22:00", quietTo: "09:00" } });
  assert.equal(prefs.status, 200);
  assert.equal(prefs.data.notify.instagram, false);
  assert.equal(prefs.data.notify.chats, true);
  assert.equal(prefs.data.notify.quietTo, "09:00");
  assert.equal((await api("/api/push/prefs", { method: "PUT", body: { quietFrom: "25:00" } })).status, 400);

  const tried = await api("/api/push/test", { method: "POST", body: {} });
  assert.equal(tried.data.sent, 2);
  assert.deepEqual(sent.map((row) => row.title), ["Notifications are on", "Notifications are on"]);

  const removed = await api("/api/push/devices/remove", { method: "POST", body: { endpoint: "https://web.push.apple.com/new-phone" } });
  assert.equal(removed.data.devices.length, 1);
  assert.equal(await Job.countDocuments({ name: "push.send" }), 0);
});
