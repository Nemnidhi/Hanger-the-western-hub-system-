import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { Style, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// Grouping the colours of one design by ticking the styles in the catalogue: no code to type.

let config;
let server;
let baseUrl;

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

async function signedIn(role = "owner") {
  const user = await User.create({ tenantId: config.TENANT_ID, name: "Staff", email: `${role}@hanger.test`, role, status: "active", passwordHash: await hashPassword("Staff-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  const api = apiClient(baseUrl);
  api.setCookie(`hh_session=${await createSession({ user, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  return api;
}

async function make(code, design = "") {
  const { style } = await withTransaction((session) => createStyle({ tenantId: config.TENANT_ID, data: { code, name: `Polo ${code}`, category: "co-ords", pricePaise: 249900, design }, sizes: ["FREE"], session }));
  return String(style._id);
}
const designOf = async (id) => (await Style.findById(id)).design;

test("tick styles and group them: the first one's code becomes the design; a colour added later joins the same group", async () => {
  const api = await signedIn();
  const [ivory, pink, black] = [await make("COR-010"), await make("COR-011"), await make("COR-012")];

  const grouped = await api("/api/styles/group", { method: "POST", body: { ids: [ivory, pink] } });
  assert.equal(grouped.status, 200, JSON.stringify(grouped.data));
  assert.deepEqual(grouped.data, { design: "COR-010", count: 2 });
  assert.equal(await designOf(pink), "COR-010");

  // The new colour ticked first, with one of the group: it joins the group's code.
  const joined = await api("/api/styles/group", { method: "POST", body: { ids: [black, pink] } });
  assert.deepEqual(joined.data, { design: "COR-010", count: 3 });
  assert.equal(await designOf(black), "COR-010");

  const out = await api("/api/styles/ungroup", { method: "POST", body: { ids: [pink] } });
  assert.deepEqual(out.data, { removed: 1 });
  assert.equal(await designOf(pink), "");
  assert.equal(await designOf(ivory), "COR-010", "the rest stay grouped");
});

test("a new group never takes a code another design already uses; one style alone is refused; reading staff cannot group", async () => {
  const other = await make("COR-020", "COR-030");
  const api = await signedIn();
  const [a, b] = [await make("COR-030"), await make("COR-031")];
  const grouped = await api("/api/styles/group", { method: "POST", body: { ids: [a, b] } });
  assert.equal(grouped.data.design, "COR-030-2");
  assert.equal(await designOf(other), "COR-030", "the other design is untouched");

  const alone = await api("/api/styles/group", { method: "POST", body: { ids: [a] } });
  assert.equal(alone.status, 400);
  const missing = await api("/api/styles/group", { method: "POST", body: { ids: [a, "0123456789abcdef01234567"] } });
  assert.equal(missing.status, 404);

  const store = await signedIn("staff");
  assert.equal((await store("/api/styles/group", { method: "POST", body: { ids: [a, b] } })).status, 403, "store staff can see the catalogue, not change it");
});
