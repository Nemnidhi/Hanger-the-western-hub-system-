import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { Location, PurchaseBill, Settings, StockLevel, Supplier, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// Purchase bills: receiving stock with its pakka (GST) or kaccha bill, the month's list and totals,
// the accountant's CSV, and marking a bill paid.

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

test("receiving stock with a pakka and a kaccha bill; the month's purchases, the CSV and paying a bill", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger" });
  await Location.create({ tenantId, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  const supplier = await Supplier.create({ tenantId, name: "Su Mei Knits", city: "Delhi" });
  await withTransaction((session) => createStyle({ tenantId, data: { code: "CRD-001", name: "Braided knit co-ord", category: "co-ords", pricePaise: 249900 }, sizes: ["S", "M"], session }));
  const owner = await login("owner");

  // A pakka bill from a listed supplier, paid by UPI.
  const pakka = await owner("/api/stock/receive", {
    method: "POST",
    body: { location: "HST1", supplierId: String(supplier._id), items: [{ skuCode: "CRD-001-S", qty: 2 }, { skuCode: "CRD-001-M", qty: 3 }], bill: { kind: "pakka", supplierGstin: "07abcde1234f1z5", billNo: "SM/112", billDate: "2026-12-05", amountPaise: 525000, taxPaise: 25000, photoUrl: "/media/abc123.jpg", paid: true, paidVia: "upi" } },
  });
  assert.equal(pakka.status, 200, JSON.stringify(pakka.data));
  assert.equal(pakka.data.bill.number, 1);
  assert.equal(pakka.data.bill.supplierName, "Su Mei Knits");
  assert.equal(pakka.data.bill.supplierGstin, "07ABCDE1234F1Z5");
  assert.equal(pakka.data.bill.pieces, 5);
  assert.equal((await StockLevel.find({ tenantId })).reduce((sum, row) => sum + row.onHand, 0), 5, "the stock still comes in");

  // A kaccha bill from someone not in the list: the name is typed; no GST; not paid yet.
  const kaccha = await owner("/api/stock/receive", { method: "POST", body: { location: "HST1", items: [{ skuCode: "CRD-001-M", qty: 1 }], bill: { kind: "kaccha", supplierName: "Gandhi Nagar market", billDate: "2026-12-06", amountPaise: 90000 } } });
  assert.equal(kaccha.status, 200, JSON.stringify(kaccha.data));
  assert.equal(kaccha.data.bill.kind, "kaccha");
  assert.equal(kaccha.data.bill.paid, false);

  // Refused: GST on a kaccha bill, no supplier at all, a photo from elsewhere.
  for (const bill of [
    { kind: "kaccha", supplierName: "X", amountPaise: 1000, taxPaise: 50 },
    { kind: "kaccha", amountPaise: 1000 },
    { kind: "pakka", supplierName: "X", amountPaise: 1000, photoUrl: "https://elsewhere.test/bill.jpg" },
  ]) {
    const refused = await owner("/api/stock/receive", { method: "POST", body: { location: "HST1", items: [{ skuCode: "CRD-001-S", qty: 1 }], bill } });
    assert.equal(refused.status, 400, JSON.stringify(bill));
  }
  assert.equal(await PurchaseBill.countDocuments(), 2, "a refused bill leaves no stock and no bill behind");
  assert.equal((await StockLevel.find({ tenantId })).reduce((sum, row) => sum + row.onHand, 0), 6);

  // Receiving without a bill still works as before.
  assert.equal((await owner("/api/stock/receive", { method: "POST", body: { location: "HST1", items: [{ skuCode: "CRD-001-S", qty: 1 }] } })).status, 200);
  assert.equal(await PurchaseBill.countDocuments(), 2);

  const month = await owner("/api/purchases?month=2026-12");
  assert.equal(month.status, 200);
  assert.deepEqual(month.data.bills.map((bill) => bill.kind), ["kaccha", "pakka"], "newest bill first");
  assert.deepEqual(month.data.totals, { pakkaPaise: 525000, pakkaTaxPaise: 25000, kacchaPaise: 90000, unpaidPaise: 90000, bills: 2, pieces: 6 });
  assert.equal((await owner("/api/purchases?month=2026-12&kind=pakka")).data.bills.length, 1);
  assert.equal((await owner("/api/purchases?month=2026-11")).data.bills.length, 0);

  const csv = await owner("/api/purchases.csv?month=2026-12");
  assert.equal(csv.status, 200, JSON.stringify(csv.data));
  const lines = csv.data.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^No,Bill date,Type,Supplier,Supplier GSTIN,Bill no,Amount \(Rs\),GST \(Rs\),Taxable \(Rs\)/);
  assert.match(lines[2], /^1,2026-12-05,Pakka \(GST\),Su Mei Knits,07ABCDE1234F1Z5,SM\/112,5250\.00,250\.00,5000\.00,5,Yes,upi,/);

  // Paying the kaccha bill later.
  const paid = await owner(`/api/purchases/${kaccha.data.bill._id}`, { method: "PATCH", body: { paid: true, paidVia: "cash" } });
  assert.equal(paid.status, 200);
  assert.ok(paid.data.bill.paidAt);
  assert.equal((await owner("/api/purchases?month=2026-12")).data.totals.unpaidPaise, 0);
  assert.equal((await owner("/api/purchases/nope", { method: "PATCH", body: { paid: true } })).status, 404);

  // Store staff cannot see what the shop pays its suppliers.
  const staff = await login("staff");
  assert.equal((await staff("/api/purchases?month=2026-12")).status, 403);
});
