import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { getSettings, Settings } from "../src/models/Settings.js";
import { connectTestDb, listen, testConfig } from "./helpers.js";

// A sales demo on a public server, and the brand settings every business fills in for itself.

const KEY = "0".repeat(64);
const production = (extra) => testConfig({ NODE_ENV: "production", DATA_ENCRYPTION_KEY: KEY, ...extra });
const standIns = { SHOP_CODE_STAND_IN: "true", STUDIO_STAND_IN: "true", STYLIST_STAND_IN: "true" };

test("stand-ins stay refused in production; demo mode allows them only on a demo database", () => {
  const live = "mongodb://127.0.0.1:27027/shop_live?replicaSet=rs0";
  const demo = "mongodb://user:pass@127.0.0.1:27017/aara_demo?authSource=admin&replicaSet=rs0";
  assert.throws(() => production({ MONGODB_URI: live, ...standIns }), /development only/);
  assert.throws(() => production({ MONGODB_URI: demo, ...standIns }), /development only/);
  assert.throws(() => production({ MONGODB_URI: live, DEMO_MODE: "true", ...standIns }), /database with demo in its name/);
  // "demo" elsewhere in the address (a password, a host) does not count: it must be the database.
  assert.throws(() => production({ MONGODB_URI: "mongodb://demo:demo@demo-host:27017/shop_live", DEMO_MODE: "true" }), /database with demo in its name/);
  assert.equal(production({ MONGODB_URI: demo, DEMO_MODE: "true", ...standIns }).SHOP_CODE_STAND_IN, true);
});

test("the website gets the shop's own name, city, line and colour; a new shop starts unbranded", async () => {
  await connectTestDb();
  const config = testConfig();
  const server = http.createServer(createApp({ config }));
  const base = await listen(server);
  try {
    const fresh = await getSettings(config.TENANT_ID);
    assert.equal(fresh.brandName, "Your Shop");
    assert.equal(fresh.orderPrefix, "ORD");
    assert.deepEqual([...fresh.studio.hashtags], []);

    await Settings.updateOne({ tenantId: config.TENANT_ID }, { $set: { brandName: "Aara Studio", brand: { city: "Pune", line: "Ethnic wear", colour: "0F6B5C" } } });
    const info = await (await fetch(`${base}/api/shop/info`)).json();
    assert.equal(info.brandName, "Aara Studio");
    assert.deepEqual(info.brand, { city: "Pune", line: "Ethnic wear", about: "", colour: "0F6B5C" });
    assert.equal(info.demo, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }
});
