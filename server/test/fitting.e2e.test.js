import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createServices } from "../src/services.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { styledLooks, tidyLook } from "../src/commerce/fitting.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { Contact, Location, SavedLook, Settings, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, startFakeMeta, testConfig } from "./helpers.js";

// The website's fitting room: the rail by part of the look, the looks the staff styled from their
// pairings, graded picks for what is on the form, and the looks she saves (on her account, moved
// there from the phone when she signs in), which staff see on her customer record.

let meta;
let config;
let server;
let baseUrl;
const PHONE = "9800000077";

async function seed() {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", legalName: "The Hanger Western Hub", gstin: "23ABCDE1234F1Z5", stateCode: "23", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online stock room", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const made = await createStyle({ tenantId, data: { images: [`/media/${data.code}.jpg`], ...data }, sizes, session });
      made.style.status = "live";
      made.style.liveAt = new Date();
      await made.style.save({ session });
      return made;
    };
    const made = [
      await make({ code: "DRS-001", name: "Linen midi dress", category: "dresses", pricePaise: 199900, attributes: { colour: "sage", occasion: ["brunch"] }, pairsWith: ["JKT-001"] }, ["S", "M", "L"]),
      await make({ code: "TOP-014", name: "Satin wrap top", category: "tops", pricePaise: 149900, attributes: { colour: "champagne", occasion: ["date", "party"] }, pairsWith: ["JNS-030"] }, ["S", "M", "L"]),
      await make({ code: "JNS-030", name: "Wide-leg jeans", category: "jeans", pricePaise: 219900, attributes: { colour: "mid blue", occasion: ["date"] } }, ["28", "30", "32"]),
      await make({ code: "SKT-008", name: "Pleated midi skirt", category: "skirts", pricePaise: 179900, attributes: { colour: "black", occasion: ["work"] } }, ["S", "M"]),
      await make({ code: "JKT-001", name: "Cropped denim jacket", category: "jackets", pricePaise: 249900, attributes: { colour: "light wash", occasion: ["brunch"] } }, ["S", "M"]),
    ];
    await make({ code: "TOP-099", name: "Sold-out cami", category: "tops", pricePaise: 89900, attributes: { colour: "black" }, pairsWith: ["SKT-008"] }, ["M"]);
    const items = made.flatMap((row) => row.skus.map((sku) => ({ sku, qty: 2 })));
    await receiveStock({ tenantId, locationId: online._id, items, by: "test", session });
  });
}

async function signIn(api) {
  const asked = await api("/api/shop/login/code", { method: "POST", body: { phone: PHONE } });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  const verified = await api("/api/shop/login/verify", { method: "POST", body: { phone: PHONE, code: asked.data.devCode } });
  assert.equal(verified.status, 200, JSON.stringify(verified.data));
}

test.before(async () => {
  await connectTestDb();
  meta = await startFakeMeta();
  config = testConfig({ META_GRAPH_BASE: meta.baseUrl, SHOP_CODE_STAND_IN: true });
  server = http.createServer(createApp({ config, services: createServices(config), logger: { error() {}, warn() {}, info() {} } }));
  baseUrl = await listen(server);
});
test.beforeEach(async () => {
  await clearCollections();
});
test.after(async () => {
  server.close();
  await meta.close();
  await mongoose.disconnect();
});

test("one piece per part: a dress takes the place of a top and a bottom; styled looks come from the pairings", () => {
  const look = tidyLook([{ code: "TOP-1", part: "top" }, { code: "JNS-1", part: "bottom" }, { code: "JKT-1", part: "layer" }, { code: "DRS-1", part: "dress" }]);
  assert.deepEqual(look.map((piece) => piece.code), ["DRS-1", "JKT-1"]);
  assert.deepEqual(tidyLook([{ code: "DRS-1", part: "dress" }, { code: "TOP-1", part: "top" }, { code: "X-1", part: "other" }]).map((piece) => piece.code), ["TOP-1"]);

  const style = (code, part, pairsWith = [], occasion = [], inStock = true) => ({ code, part, pairsWith, occasion, inStock });
  const looks = styledLooks([
    style("TOP-1", "top", ["JNS-1"], ["date"]),
    style("JNS-1", "bottom", [], ["date", "work"]),
    style("JKT-1", "layer", ["TOP-1"], ["date"]),
    style("DRS-1", "dress", ["JKT-1"], ["brunch"]),
    style("TOP-2", "top", ["SKT-1"], ["work"]),
    style("SKT-1", "bottom", [], ["work"], false),
  ]);
  assert.deepEqual(looks, [
    { occasion: "date", pieces: ["TOP-1", "JNS-1", "JKT-1"] },
    { occasion: "brunch", pieces: ["DRS-1", "JKT-1"] },
  ], "a sold-out partner is left out; the shared occasion names the look");
});

test("the fitting room rail has every live piece with its part, and the styled looks", async () => {
  await seed();
  const api = apiClient(baseUrl);
  const room = await api("/api/shop/fitting");
  assert.equal(room.status, 200);
  const parts = Object.fromEntries(room.data.pieces.map((style) => [style.code, style.part]));
  assert.equal(parts["DRS-001"], "dress");
  assert.equal(parts["JNS-030"], "bottom");
  assert.equal(parts["JKT-001"], "layer");
  assert.equal(room.data.pieces.find((style) => style.code === "TOP-099").inStock, false, "sold out is sent so the page can leave it off");
  assert.deepEqual(room.data.styled.map((look) => look.pieces), [["TOP-014", "JNS-030"], ["DRS-001", "JKT-001"]]);
});

test("picks for the form: the missing part first with the staff's pairing on top; a dress gets a layer, never a top", async () => {
  await seed();
  const api = apiClient(baseUrl);
  const forTop = await api("/api/shop/fitting/picks", { method: "POST", body: { pieces: ["TOP-014"], size: "M", waist: "30" } });
  assert.equal(forTop.status, 200, JSON.stringify(forTop.data));
  const first = forTop.data.complete[0];
  assert.equal(first.styleCode, "JNS-030", "the jeans the staff pair it with come first");
  assert.equal(first.size, "30", "her waist for jeans");
  assert.ok(first.reasons.some((line) => /styled with the satin wrap top/i.test(line)), first.reasons.join(" | "));
  assert.ok(forTop.data.complete.every((row) => row.part !== "dress"), "no dress while a top is on");
  assert.ok(![...forTop.data.complete, ...forTop.data.swap].some((row) => row.styleCode === "TOP-099"), "sold out is never offered");
  for (const row of [...forTop.data.complete, ...forTop.data.swap]) assert.ok(row.reasons.every((line) => !/returned|shop wants|rail/i.test(line)), `customer words only: ${row.reasons}`);

  const forDress = await api("/api/shop/fitting/picks", { method: "POST", body: { pieces: ["DRS-001"], size: "S" } });
  assert.equal(forDress.status, 200);
  assert.deepEqual(forDress.data.complete.map((row) => row.styleCode), ["JKT-001"]);
  assert.ok(forDress.data.swap.every((row) => row.part === "dress"), "swaps for a dress are other dresses");

  const bad = await api("/api/shop/fitting/picks", { method: "POST", body: { pieces: [] } });
  assert.equal(bad.status, 400);
});

test("saved looks: kept on her account, tidied to one piece per part, renamed when saved again, moved from the phone, seen by staff", async () => {
  await seed();
  const api = apiClient(baseUrl);
  const signedOut = await api("/api/shop/looks", { method: "POST", body: { pieces: [{ styleCode: "DRS-001", size: "M" }] } });
  assert.equal(signedOut.status, 401, "saving on the account needs her signed in");
  await signIn(api);

  const saved = await api("/api/shop/looks", { method: "POST", body: { name: "Brunch", pieces: [{ styleCode: "top-014", size: "m" }, { styleCode: "DRS-001", size: "M" }, { styleCode: "JKT-001", size: "S" }] } });
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  assert.deepEqual(saved.data.look.pieces, [{ styleCode: "DRS-001", size: "M" }, { styleCode: "JKT-001", size: "S" }], "the dress replaced the top");
  const again = await api("/api/shop/looks", { method: "POST", body: { name: "Sunday brunch", pieces: [{ styleCode: "JKT-001", size: "M" }, { styleCode: "DRS-001", size: "M" }] } });
  assert.equal(again.status, 200);
  assert.equal(again.data.already, true);
  assert.equal(again.data.look.name, "Sunday brunch");
  assert.equal(again.data.look.pieces.find((piece) => piece.styleCode === "JKT-001").size, "M", "sizes updated");

  const unknown = await api("/api/shop/looks", { method: "POST", body: { pieces: [{ styleCode: "NOPE-1" }] } });
  assert.equal(unknown.status, 404);
  const tooMany = await api("/api/shop/looks", { method: "POST", body: { pieces: ["DRS-001", "TOP-014", "JNS-030", "SKT-008", "JKT-001"].map((styleCode) => ({ styleCode })) } });
  assert.equal(tooMany.status, 400);

  const moved = await api("/api/shop/looks/import", { method: "POST", body: { looks: [{ name: "Look 1", pieces: [{ styleCode: "TOP-014", size: "M" }, { styleCode: "JNS-030", size: "30" }] }, { name: "Gone", pieces: [{ styleCode: "OLD-001" }] }] } });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.moved, 1, "a look with a piece no longer sold is skipped");
  assert.deepEqual(moved.data.looks.map((look) => look.name), ["Look 1", "Sunday brunch"]);

  const contact = await Contact.findOne({ tenantId: config.TENANT_ID, waId: `91${PHONE}` });
  const owner = await User.create({ tenantId: config.TENANT_ID, name: "Owner", email: "owner@hanger.test", role: "owner", status: "active", passwordHash: await hashPassword("Owner-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  const staff = apiClient(baseUrl);
  staff.setCookie(`hh_session=${await createSession({ user: owner, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  const record = await staff(`/api/customers/${contact._id}`);
  assert.equal(record.status, 200, JSON.stringify(record.data));
  assert.equal(record.data.looks.length, 2);
  const brunch = record.data.looks.find((look) => look.name === "Sunday brunch");
  assert.deepEqual(brunch.pieces.map((piece) => [piece.name, piece.size, piece.live]), [["Linen midi dress", "M", true], ["Cropped denim jacket", "M", true]]);

  const removed = await api(`/api/shop/looks/${brunch._id}`, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(await SavedLook.countDocuments({ contactId: contact._id }), 1);
  const notHers = await api("/api/shop/looks/000000000000000000000000", { method: "DELETE" });
  assert.equal(notHers.status, 404);
});
