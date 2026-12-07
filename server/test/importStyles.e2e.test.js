import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { Location, Settings, Sku, StockLevel, Style, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// Bulk upload: a spreadsheet's rows checked first (nothing saved), then made as drafts with their
// sizes and stock; blank codes numbered by category after the ones in use; bad rows reported, not
// made, and they do not stop the rest.

let config;
let baseUrl;
let server;

test.before(async () => {
  await connectTestDb();
  config = testConfig();
  server = http.createServer(createApp({ config }));
  baseUrl = await listen(server);
});
test.beforeEach(clearCollections);
test.after(async () => {
  server?.close();
  await mongoose.disconnect();
});

async function login(role) {
  const user = await User.create({ tenantId: config.TENANT_ID, name: role, email: `${role}@hanger.test`, role, status: "active", passwordHash: await hashPassword("Password-123-x"), mustChangePassword: false, twoFactor: { enabled: true } });
  const api = apiClient(baseUrl);
  api.setCookie(`hh_session=${await createSession({ user, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  return api;
}

const rows = [
  { row: 2, code: "", name: "Linen midi dress", category: "Dresses", price: 1999, sizes: ["S", "M", "L"], stock: { s: 2, M: 3 }, colour: "Sage", design: "drs-9", occasion: ["brunch"], images: ["https://staff.hanger.test/media/a.jpg"] },
  { row: 3, code: "", name: "Linen midi dress", category: "dresses", price: 1999, sizes: ["S", "M"], colour: "wine", design: "DRS-9" },
  { row: 4, code: "TOP-200", name: "Satin wrap top", category: "tops", price: 1499, sizes: ["FREE"], part: "top" },
  { row: 5, code: "DRS-001", name: "Already here", category: "dresses", price: 999, sizes: ["M"] },
  { row: 6, code: "", name: "No sizes", category: "tops", price: 999, sizes: [] },
  { row: 7, code: "", name: "Stock in a size it has not", category: "tops", price: 999, sizes: ["M"], stock: { XL: 1 } },
];

test("check first, then make the drafts with their sizes and stock; bad rows are reported and skipped", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger" });
  await Location.create({ tenantId, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  await withTransaction((session) => createStyle({ tenantId, data: { code: "DRS-001", name: "Old dress", category: "dresses", pricePaise: 99900 }, sizes: ["M"], session }));
  const owner = await login("owner");

  // Stock without a location: that row cannot go in yet.
  const noPlace = await owner("/api/styles/import", { method: "POST", body: { rows, dryRun: true } });
  assert.equal(noPlace.status, 200, JSON.stringify(noPlace.data));
  assert.match(noPlace.data.rows[0].problems.join(" "), /location/);

  const check = await owner("/api/styles/import", { method: "POST", body: { rows, location: "HST1", dryRun: true } });
  assert.equal(check.status, 200, JSON.stringify(check.data));
  assert.deepEqual(check.data.rows.map((row) => [row.row, row.code, row.ok]), [
    [2, "DRS-002", true],
    [3, "DRS-003", true],
    [4, "TOP-200", true],
    [5, "DRS-001", false],
    [6, "", false],
    [7, "TOP-201", false],
  ]);
  assert.equal(check.data.ready, 3);
  assert.equal(check.data.pieces, 5);
  assert.match(check.data.rows[3].problems[0], /already in the catalogue/);
  assert.match(check.data.rows[5].problems[0], /XL/);
  assert.equal(await Style.countDocuments({ tenantId }), 1, "a check saves nothing");

  const made = await owner("/api/styles/import", { method: "POST", body: { rows, location: "HST1", dryRun: false } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.deepEqual(made.data.made.map((row) => row.code), ["DRS-002", "DRS-003", "TOP-200"]);
  assert.equal(made.data.failed.length, 0);
  const dress = await Style.findOne({ tenantId, code: "DRS-002" }).lean();
  assert.equal(dress.status, "draft");
  assert.equal(dress.pricePaise, 199900);
  assert.equal(dress.attributes.colour, "sage");
  assert.equal(dress.design, "DRS-9");
  assert.deepEqual(dress.images, ["https://staff.hanger.test/media/a.jpg"]);
  assert.deepEqual((await Sku.find({ styleId: dress._id }).lean()).map((sku) => sku.code).sort(), ["DRS-002-L", "DRS-002-M", "DRS-002-S"]);
  const levels = await StockLevel.find({ tenantId }).lean();
  assert.equal(levels.reduce((sum, row) => sum + row.onHand, 0), 5);
  assert.equal((await Style.findOne({ tenantId, code: "DRS-003" }).lean()).images.length, 0, "a piece without photos goes in too");

  // The same sheet again: every code is now taken or numbered after them.
  const again = await owner("/api/styles/import", { method: "POST", body: { rows: rows.slice(0, 1), location: "HST1", dryRun: true } });
  assert.equal(again.data.rows[0].code, "DRS-004");
});

test("only roles that change the catalogue can upload, and at most 500 rows at a time", async () => {
  await Settings.create({ tenantId: config.TENANT_ID, brandName: "The Hanger" });
  const staff = await login("staff");
  assert.equal((await staff("/api/styles/import", { method: "POST", body: { rows: rows.slice(2, 3), dryRun: true } })).status, 403);
  const owner = await login("owner");
  const many = Array.from({ length: 501 }, (_, index) => ({ ...rows[2], row: index + 2, code: "" }));
  assert.equal((await owner("/api/styles/import", { method: "POST", body: { rows: many, dryRun: true } })).status, 400);
});
