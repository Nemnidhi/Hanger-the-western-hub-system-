import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { createHandlers } from "../src/handlers.js";
import { createServices } from "../src/services.js";
import { drain } from "../src/jobs/runner.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { createSession } from "../src/auth/sessions.js";
import { hashPassword } from "../src/security/password.js";
import { RetryableError } from "../src/jobs/queue.js";
import { modelPrompt } from "../src/studio/gemini.js";
import sharp from "sharp";
import { Location, Settings, Sku, Style, StudioJob, User } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";

// The photo studio through the API and the job queue, with stand-ins for Photoroom and Claude.

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("plain photo of a dress")]);
let config;
let offsetMs = 0;
const now = () => new Date(Date.now() + offsetMs);
const behaviour = { imageFailures: {}, copyFailure: null, calls: [] };

const fakeImages = {
  name: "fake-photoroom",
  async render({ image, kind, backdrop }) {
    behaviour.calls.push({ kind, backdrop, bytes: image.buffer.length });
    const failure = behaviour.imageFailures[kind];
    if (failure?.times > 0) {
      failure.times -= 1;
      throw failure.error;
    }
    return { buffer: Buffer.from(`${kind}:${image.buffer.toString("latin1")}`, "latin1"), mediaType: "image/png" };
  },
};
const fakeCopywriter = {
  name: "fake-claude",
  async write({ images, context }) {
    behaviour.calls.push({ copy: images.length, context });
    if (behaviour.copyFailure) {
      const error = behaviour.copyFailure;
      behaviour.copyFailure = null;
      throw error;
    }
    return {
      name: "Satin slip dress", category: "dresses", outfitPart: "dress", colour: "wine", pattern: "solid", fabricLooksLike: "satin-finish", neckline: "cowl", sleeve: "strappy", fit: "bias cut",
      occasion: ["date", "party"], websiteDescription: "A wine slip dress cut on the bias.", highlights: ["Bias cut", "Cowl neck"], instagramCaption: "Date night, sorted.\nDM us to order.",
      hashtags: [...context.hashtags, "SlipDress"], altText: "A wine satin slip dress", toCheck: ["Fabric: looks like satin, please confirm"], writtenBy: "fake-claude",
    };
  },
};

function start(services) {
  const handlers = createHandlers({ config, now, services });
  const server = http.createServer(createApp({ config, services, logger: { error: (info, message) => console.error(message, info?.err?.stack || info?.err?.message), warn() {}, info() {} } }));
  return { handlers, server };
}

async function signedIn(baseUrl) {
  const owner = await User.create({ tenantId: config.TENANT_ID, name: "Owner", email: "owner@hanger.test", role: "owner", status: "active", passwordHash: await hashPassword("Owner-password-1"), mustChangePassword: false, twoFactor: { enabled: true } });
  const api = apiClient(baseUrl);
  api.setCookie(`hh_session=${await createSession({ user: owner, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  return api;
}

async function upload(baseUrl, api) {
  const response = await fetch(`${baseUrl}/api/uploads`, { method: "POST", headers: { "x-hanger-app": "1", "content-type": "image/png", cookie: api.cookie() }, body: PNG });
  assert.equal(response.status, 201);
  return (await response.json()).url;
}

let app;
let baseUrl;
let api;

test.before(async () => {
  await connectTestDb();
  config = testConfig();
});

test.beforeEach(async () => {
  await clearCollections();
  offsetMs = 0;
  behaviour.imageFailures = {};
  behaviour.copyFailure = null;
  behaviour.calls.length = 0;
  app = start({ ...createServices(config), studioImages: fakeImages, copywriter: fakeCopywriter });
  baseUrl = await listen(app.server);
  api = await signedIn(baseUrl);
  await Settings.create({ tenantId: config.TENANT_ID, brandName: "The Hanger" });
});

test.afterEach(() => app.server.close());
test.after(() => mongoose.disconnect());

test("a plain photo becomes shop photos and a write-up, then goes on a new draft style", async () => {
  await api("/api/settings", { method: "PATCH", body: { studio: { backdrop: "#e8d9f0", hashtags: ["TheHangerIndore", "#IndoreStyle"], voice: "Warm, simple" } } });
  const photo = await upload(baseUrl, api);
  const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], notes: "rayon, Rs 2,499", extras: { model: true } } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.job.status, "working");
  assert.deepEqual(started.data.job.outputs.map((output) => output.kind), ["white", "studio", "model"]);

  await drain(app.handlers, { now });
  const { job } = (await api(`/api/studio/jobs/${started.data.job._id}`)).data;
  assert.equal(job.status, "ready");
  assert.ok(job.outputs.every((output) => output.status === "done"));
  assert.equal(job.outputs.find((output) => output.kind === "model").generated, true);
  assert.equal(behaviour.calls.find((call) => call.kind === "studio").backdrop, "E8D9F0");
  // The made photo is saved and served like any upload.
  const white = job.outputs.find((output) => output.kind === "white");
  const served = await fetch(`${baseUrl}${new URL(white.url).pathname}`);
  assert.equal(served.status, 200);
  assert.match(await served.text(), /^white:/);
  // The write-up had the brand's hashtags and the staff notes.
  assert.equal(job.copy.name, "Satin slip dress");
  const copyCall = behaviour.calls.find((call) => call.copy);
  assert.deepEqual(copyCall.context.hashtags, ["TheHangerIndore", "IndoreStyle"]);
  assert.equal(copyCall.context.notes, "rayon, Rs 2,499");
  assert.equal(copyCall.context.voice, "Warm, simple");

  const applied = await api(`/api/studio/jobs/${job._id}/apply`, {
    method: "POST",
    body: {
      newStyle: { code: "drs-014", sizes: ["S", "M", "L"], price: 2499 },
      images: [white.url, job.outputs.find((output) => output.kind === "studio").url],
      name: "Satin slip dress", category: "dresses", description: job.copy.websiteDescription, outfitPart: "dress", highlights: job.copy.highlights,
      instagramCaption: job.copy.instagramCaption, hashtags: ["#TheHangerIndore", "SlipDress"], altText: job.copy.altText, attributes: { colour: "wine", fabric: "rayon", occasion: ["date"] },
    },
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  const style = await Style.findOne({ code: "DRS-014" });
  assert.equal(style.status, "draft");
  assert.equal(style.pricePaise, 249900);
  assert.deepEqual(style.images, [white.url, job.outputs.find((output) => output.kind === "studio").url]);
  assert.equal(style.attributes.fabric, "rayon");
  assert.deepEqual(style.social.hashtags, ["TheHangerIndore", "SlipDress"]);
  assert.equal(await Sku.countDocuments({ styleId: style._id }), 3);
  assert.equal(String((await StudioJob.findById(job._id)).appliedTo), String(style._id));
});

test("apply to an existing style puts the chosen photos first and refuses photos from elsewhere", async () => {
  const { style } = await withTransaction((session) => createStyle({ tenantId: config.TENANT_ID, data: { code: "TOP-040", name: "Poplin shirt", category: "tops", pricePaise: 139900, images: ["http://localhost:4200/media/old.jpg"] }, sizes: ["S", "M"], session }));
  const photo = await upload(baseUrl, api);
  const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], styleId: String(style._id) } });
  await drain(app.handlers, { now });
  // The style's price and sizes went to the copywriter.
  const copyCall = behaviour.calls.find((call) => call.copy);
  assert.equal(copyCall.context.price, "Rs 1,399");
  assert.deepEqual(copyCall.context.sizes.sort(), ["M", "S"]);
  const job = (await api(`/api/studio/jobs/${started.data.job._id}`)).data.job;
  const studio = job.outputs.find((output) => output.kind === "studio").url;

  const foreign = await api(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { styleId: String(style._id), images: ["https://elsewhere.test/a.jpg"] } });
  assert.equal(foreign.status, 400);
  const both = await api(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { images: [studio] } });
  assert.equal(both.status, 400);

  const applied = await api(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { styleId: String(style._id), images: [studio], description: "New words", instagramCaption: "Hello" } });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  const fresh = await Style.findById(style._id);
  assert.deepEqual(fresh.images, [studio, "http://localhost:4200/media/old.jpg"]);
  assert.equal(fresh.description, "New words");
  assert.equal(fresh.social.instagramCaption, "Hello");
  assert.equal(fresh.name, "Poplin shirt");
});

test("a busy service is retried, a refusal is shown with its reason, and failed parts can be run again", async () => {
  behaviour.imageFailures.studio = { times: 2, error: new RetryableError("Photoroom is busy") };
  behaviour.copyFailure = Object.assign(new Error("Claude declined to describe this photo"), { permanent: true });
  const photo = await upload(baseUrl, api);
  const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo] } });
  const id = started.data.job._id;
  for (let step = 0; step < 4; step += 1) {
    await drain(app.handlers, { now });
    offsetMs += 10 * 60_000;
  }
  let job = (await api(`/api/studio/jobs/${id}`)).data.job;
  assert.equal(job.outputs.find((output) => output.kind === "studio").status, "done");
  assert.equal(job.copyStatus, "failed");
  assert.match(job.copyError, /declined/);
  assert.equal(job.status, "ready");

  const retried = await api(`/api/studio/jobs/${id}/retry`, { method: "POST", body: {} });
  assert.equal(retried.status, 200);
  await drain(app.handlers, { now });
  job = (await api(`/api/studio/jobs/${id}`)).data.job;
  assert.equal(job.copyStatus, "done");
  assert.equal((await api(`/api/studio/jobs/${id}/retry`, { method: "POST", body: {} })).status, 409);
});

test("store staff can use the studio and make a draft style, but not change an existing style", async () => {
  const { style } = await withTransaction((session) => createStyle({ tenantId: config.TENANT_ID, data: { code: "TOP-041", name: "Linen shirt", category: "tops", pricePaise: 149900 }, sizes: ["M"], session }));
  const staff = await User.create({ tenantId: config.TENANT_ID, name: "Riya", email: "riya@hanger.test", role: "staff", status: "active", passwordHash: await hashPassword("Staff-password-1"), mustChangePassword: false });
  const client = apiClient(baseUrl);
  client.setCookie(`hh_session=${await createSession({ user: staff, req: { ip: "", get: () => "" }, twoFactorPending: false })}`);
  const photo = await upload(baseUrl, client);
  const started = await client("/api/studio/jobs", { method: "POST", body: { images: [photo] } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  await drain(app.handlers, { now });
  const job = (await client(`/api/studio/jobs/${started.data.job._id}`)).data.job;
  const white = job.outputs.find((output) => output.kind === "white").url;
  const existing = await client(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { styleId: String(style._id), images: [white] } });
  assert.equal(existing.status, 403);
  const draft = await client(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { newStyle: { code: "TOP-042", sizes: ["S", "M"], price: 1299 }, images: [white], name: "Linen shirt, sky" } });
  assert.equal(draft.status, 200, JSON.stringify(draft.data));
  assert.equal(draft.data.style.status, "draft");
  // Store staff still cannot edit the catalogue directly.
  assert.equal((await client(`/api/styles/${style._id}`, { method: "PATCH", body: { name: "Changed" } })).status, 403);
});

test("without the photo and write-up services the studio says so; only the shop's uploads are accepted", async () => {
  app.server.close();
  app = start({ ...createServices(config), studioImages: null, copywriter: null });
  baseUrl = await listen(app.server);
  api.setCookie(api.cookie());
  const client = apiClient(baseUrl);
  client.setCookie(api.cookie());
  const status = await client("/api/studio/status");
  assert.deepEqual([status.data.images, status.data.cutout, status.data.gemini, status.data.copy], [null, null, null, null]);
  const photo = await upload(baseUrl, client);
  const started = await client("/api/studio/jobs", { method: "POST", body: { images: [photo] } });
  assert.equal(started.data.job.copyStatus, "skipped");
  assert.ok(started.data.job.outputs.every((output) => output.status === "skipped"));
  assert.equal(started.data.job.status, "ready");

  const outside = await client("/api/studio/jobs", { method: "POST", body: { images: ["https://elsewhere.test/media/abc.jpg"] } });
  assert.equal(outside.status, 400);
  const missing = await client("/api/studio/jobs", { method: "POST", body: { images: [`${baseUrl}/media/0000000000.png`] } });
  assert.equal(missing.status, 400);
  // The upload itself is still the original photo.
  const media = new URL(photo).pathname.replace("/media/", "");
  assert.deepEqual(await readFile(path.join(path.resolve(config.UPLOAD_DIR), media)), PNG);
});

test("the cheaper route: one paid cut-out per photo gives the white and backdrop photos, Gemini makes the model shots, costs add up, the monthly limit holds", async () => {
  const calls = { cut: 0, gemini: [], edit: [] };
  const cutoutPng = await sharp({ create: { width: 300, height: 450, channels: 4, background: { r: 120, g: 20, b: 40, alpha: 1 } } }).png().toBuffer();
  const jpeg = await sharp({ create: { width: 400, height: 500, channels: 3, background: "#777777" } }).jpeg().toBuffer();
  const services = {
    ...createServices(config),
    studioImages: { name: "photoroom", async render({ kind }) { calls.edit.push(kind); return { buffer: jpeg, mediaType: "image/jpeg" }; } },
    studioCutout: { name: "photoroom-cutout", async cutout() { calls.cut += 1; return { buffer: cutoutPng, mediaType: "image/png" }; } },
    studioGemini: { name: "gemini", async model({ images, pose }) { calls.gemini.push({ pose, photos: images.length }); return { buffer: jpeg, mediaType: "image/jpeg" }; } },
    copywriter: { name: "fake-claude", async write(input) { return { ...(await fakeCopywriter.write(input)), usage: { input: 5000, output: 1000 } }; } },
  };
  app.server.close();
  app = start(services);
  baseUrl = await listen(app.server);
  const client = apiClient(baseUrl);
  client.setCookie(api.cookie());

  const front = await upload(baseUrl, client);
  const back = await upload(baseUrl, client);
  const status = (await client("/api/studio/status")).data;
  assert.deepEqual([status.cutout, status.gemini, status.prices.gemini], ["photoroom-cutout", "gemini", 4.44]);
  const started = await client("/api/studio/jobs", { method: "POST", body: { images: [front, back], extras: { model: true, modelCount: 3 } } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  await drain(app.handlers, { now });
  const { job } = (await client(`/api/studio/jobs/${started.data.job._id}`)).data;
  assert.ok(job.outputs.every((output) => output.status === "done"), JSON.stringify(job.outputs));
  assert.equal(calls.cut, 2, "one cut-out for the front (white + backdrop share it), one for the back");
  assert.deepEqual(calls.gemini.map((call) => call.pose), ["standing", "34turn", "back"]);
  assert.ok(calls.gemini.every((call) => call.photos === 2), "Gemini sees the front and the back");
  assert.deepEqual(calls.edit, [], "no Photoroom edits on this route");
  const white = job.outputs.find((output) => output.key === "white");
  const made = await sharp(await readFile(path.join(path.resolve(config.UPLOAD_DIR), new URL(white.url).pathname.replace("/media/", "")))).metadata();
  assert.deepEqual([made.format, made.width, made.height], ["jpeg", 1200, 1500]);
  // Cost: 2 cut-outs at $0.02, 3 Gemini photos at $0.0504, the write-up 5,000 + 1,000 Sonnet tokens.
  const cost = job.outputs.reduce((sum, output) => sum + output.costUsd, 0) + job.copyCostUsd;
  assert.ok(Math.abs(cost - (0.04 + 3 * 0.0504 + 0.02)) < 1e-9, String(cost));
  const spent = (await client("/api/studio/status")).data.spentThisMonth;
  assert.equal(spent, Math.round((0.04 + 3 * 0.0504 + 0.02) * 88 * 100) / 100);

  // Compare: one Gemini and one Photoroom shot of the same pose.
  const compared = await client("/api/studio/jobs", { method: "POST", body: { images: [front], extras: { model: true, modelEngine: "compare" } } });
  assert.deepEqual(compared.data.job.outputs.filter((output) => output.kind === "model").map((output) => output.engine), ["gemini", "photoroom"]);
  await drain(app.handlers, { now });
  assert.deepEqual(calls.edit, ["model"]);

  // The monthly limit: a piece that would pass it is refused before anything is paid for.
  await client("/api/settings", { method: "PATCH", body: { studio: { monthlyLimit: 45 } } });
  const refused = await client("/api/studio/jobs", { method: "POST", body: { images: [front, back], extras: { model: true, modelCount: 4 } } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error.message || refused.data.message || JSON.stringify(refused.data), /limit/);
  // Fewer model photos fit.
  const fits = await client("/api/studio/jobs", { method: "POST", body: { images: [front], extras: { model: true, modelCount: 0 } } });
  assert.equal(fits.status, 201, JSON.stringify(fits.data));
});

test("a pre-order from a supplier's photo: a draft marked pre-order, 'Coming soon' on the website, on sale once its stock is received", async () => {
  const photo = await upload(baseUrl, api);
  const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], notes: "knit co-ord", preorder: true, extras: { model: false } } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.job.preorder, true);
  await drain(app.handlers, { now });
  const { job } = (await api(`/api/studio/jobs/${started.data.job._id}`)).data;
  // The writer is told the piece is not in the shop yet.
  const copyCall = behaviour.calls.find((call) => call.copy);
  assert.match(copyCall.context.notes, /^knit co-ord\n.*Pre-order: the piece is not in the shop yet/);

  const white = job.outputs.find((output) => output.kind === "white");
  const applied = await api(`/api/studio/jobs/${job._id}/apply`, {
    method: "POST",
    body: { newStyle: { code: "CRD-007", sizes: ["S", "M"], price: 2499 }, images: [white.url], name: "Braided knit co-ord", category: "co-ords", instagramCaption: "Burgundy knit co-ord.", hashtags: ["TheHanger"] },
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  let style = await Style.findOne({ code: "CRD-007" });
  assert.equal(style.preorder, true);
  assert.equal(style.status, "draft");
  assert.equal(style.social.instagramCaption, "Burgundy knit co-ord.\n\nComing soon - DM to reserve yours.");

  // Live on the website with no stock: "coming soon", nothing to buy.
  await Location.create({ tenantId: config.TENANT_ID, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  await Settings.updateOne({ tenantId: config.TENANT_ID }, { $set: { onlineLocationCode: "HST1" } });
  assert.equal((await api(`/api/styles/${style._id}`, { method: "PATCH", body: { status: "live" } })).status, 200);
  let shown = (await api("/api/shop/styles/crd-007")).data.style;
  assert.equal(shown.preorder, true);
  assert.equal(shown.inStock, false);

  // The pieces arrive: the pre-order ends and the style is on sale.
  assert.equal((await api("/api/stock/receive", { method: "POST", body: { location: "HST1", items: [{ skuCode: "CRD-007-M", qty: 2 }] } })).status, 200);
  style = await Style.findOne({ code: "CRD-007" });
  assert.equal(style.preorder, false);
  shown = (await api("/api/shop/styles/crd-007")).data.style;
  assert.equal(shown.preorder, false);
  assert.equal(shown.inStock, true);
});

test("bulk import from a supplier's pictures: each picture becomes a draft piece by itself, which cannot go live at the placeholder price", async () => {
  await api("/api/settings", { method: "PATCH", body: { studio: { hashtags: ["TheHangerIndore"] } } });
  const photos = [await upload(baseUrl, api), await upload(baseUrl, api)];
  // Without an AI photo there is nothing to use: the supplier's own picture is never put on the piece.
  const none = await api("/api/studio/jobs", { method: "POST", body: { images: [photos[0]], plain: false, draft: { sizes: ["FREE"] } } });
  assert.equal(none.status, 409, JSON.stringify(none.data));

  const ids = [];
  for (const photo of photos) {
    const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], plain: false, extras: { model: true, modelCount: 2 }, draft: { sizes: ["s", "M", "L"] } } });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    assert.deepEqual(started.data.job.outputs.map((output) => output.kind), ["model", "model"], "no cut-out photos of a collage");
    ids.push(started.data.job._id);
  }
  // One model photo fails for good: the piece is still made from what was made.
  behaviour.imageFailures.model = { times: 1, error: Object.assign(new Error("declined"), { permanent: true }) };
  await drain(app.handlers, { now });

  const styles = await Style.find({ tenantId: config.TENANT_ID }).sort({ code: 1 }).lean();
  assert.deepEqual(styles.map((style) => style.code), ["DRS-001", "DRS-002"], "the next free code in the copy's category, one each");
  for (const style of styles) {
    assert.equal(style.status, "draft");
    assert.equal(style.pricePaise, 100);
    assert.equal(style.name, "Satin slip dress");
    assert.equal(style.description, "A wine slip dress cut on the bias.");
    assert.equal(style.attributes.colour, "wine");
    assert.match(style.social.instagramCaption, /Date night/);
    assert.ok(style.images.length >= 1 && style.images.every((url) => url.includes("/media/studio-")), "only the AI photos");
    assert.ok(!style.images.some((url) => photos.includes(url)));
    assert.deepEqual((await Sku.find({ styleId: style._id }).lean()).map((sku) => sku.size).sort(), ["L", "M", "S"]);
  }
  for (const id of ids) {
    const { job } = (await api(`/api/studio/jobs/${id}`)).data;
    assert.equal(job.status, "ready");
    assert.equal(job.draft.state, "made");
    assert.ok(job.appliedTo);
  }
  // A second pass (a part finishing late) does not make another style.
  const { makeDraftStyle } = await import("../src/studio/studio.js");
  assert.equal(await makeDraftStyle({ tenantId: config.TENANT_ID, jobId: ids[0] }), null);
  assert.equal(await Style.countDocuments({ tenantId: config.TENANT_ID }), 2);

  const style = styles[0];
  const early = await api(`/api/styles/${style._id}`, { method: "PATCH", body: { status: "live" } });
  assert.equal(early.status, 409);
  assert.match(early.data.error?.message || JSON.stringify(early.data), /selling price/);
  const priced = await api(`/api/styles/${style._id}`, { method: "PATCH", body: { price: 1899, status: "live" } });
  assert.equal(priced.status, 200, JSON.stringify(priced.data));
});

test("bulk import: one picture showing a design in three colours makes three pieces, one per colour, grouped as one design", async () => {
  const photo = await upload(baseUrl, api);
  for (const colour of ["white", "grey", "black"]) {
    const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], plain: false, extras: { model: true, modelCount: 1 }, draft: { sizes: ["FREE"], colour, design: "sup-abc1" } } });
    assert.equal(started.status, 201, JSON.stringify(started.data));
  }
  await drain(app.handlers, { now });
  const styles = await Style.find({ tenantId: config.TENANT_ID }).sort({ code: 1 }).lean();
  assert.equal(styles.length, 3);
  assert.deepEqual(styles.map((style) => style.attributes.colour).sort(), ["black", "grey", "white"], "the colour asked for, not the write-up's guess");
  assert.ok(styles.every((style) => style.design === "SUP-ABC1"));
  // The write-up was told which colour to write about.
  const notes = behaviour.calls.filter((call) => call.context).map((call) => call.context.notes);
  assert.ok(["white", "grey", "black"].every((colour) => notes.some((line) => line.includes(`the ${colour} one only`))), JSON.stringify(notes));
  const { modelPrompt } = await import("../src/studio/gemini.js");
  assert.match(modelPrompt({ colour: "grey" }), /show only the grey version/);
  assert.doesNotMatch(modelPrompt({}), /several colours/);
});

test("the rail never hangs a model photo: a piece with only model photos stays off until its piece-alone photo is made, then hangs that", async () => {
  const jpeg = await sharp({ create: { width: 400, height: 500, channels: 3, background: "#777777" } }).jpeg().toBuffer();
  const parts = [];
  const pieces = [];
  const services = {
    ...createServices(config),
    studioImages: fakeImages,
    studioGemini: {
      name: "gemini",
      async model() { return { buffer: jpeg, mediaType: "image/jpeg" }; },
      async product({ part, piece }) { parts.push(part); pieces.push(piece); return { buffer: jpeg, mediaType: "image/jpeg" }; },
    },
    copywriter: fakeCopywriter,
  };
  app.server.close();
  app = start(services);
  baseUrl = await listen(app.server);
  const client = apiClient(baseUrl);
  client.setCookie(api.cookie());
  const { showcase, whenCopiesMade } = await import("../src/commerce/showcase.js");
  const { receiveStock } = await import("../src/commerce/stock.js");

  // A bulk-import piece with only model photos, put live with stock.
  const photo = await upload(baseUrl, client);
  const started = await client("/api/studio/jobs", { method: "POST", body: { images: [photo], plain: false, pieceType: "layer", extras: { model: true, modelCount: 1, modelEngine: "gemini" }, draft: { sizes: ["FREE"] } } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  await drain(app.handlers, { now });
  const style = await Style.findOne({ tenantId: config.TENANT_ID });
  const store = await Location.create({ tenantId: config.TENANT_ID, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  const [sku] = await Sku.find({ styleId: style._id });
  await withTransaction((session) => receiveStock({ tenantId: config.TENANT_ID, locationId: store._id, items: [{ sku, qty: 2 }], by: "test", session }));
  assert.equal((await client(`/api/styles/${style._id}`, { method: "PATCH", body: { price: 1999, status: "live" } })).status, 200);
  let out = await showcase({ tenantId: config.TENANT_ID, config });
  assert.ok(!out.rail.some((row) => row.code === style.code), "no model photo on the rail");
  assert.ok(out.looks.some((look) => look.key === style.code), "the model still stands in the looks");

  // Staff ask for the piece alone: one Gemini product shot of the whole piece, added to the piece's photos.
  const asked = await client(`/api/studio/jobs/${started.data.job._id}/piece`, { method: "POST", body: {} });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  assert.equal((await client(`/api/studio/jobs/${started.data.job._id}/piece`, { method: "POST", body: {} })).status, 409, "not twice");
  await drain(app.handlers, { now });
  assert.deepEqual(parts, ["piece"]);
  assert.deepEqual(pieces, ["layer"], "Gemini is told what the piece is (a cardigan comes without the wearer's trousers)");
  const after = await Style.findById(style._id).lean();
  const pieceUrl = after.images.at(-1);
  assert.match(pieceUrl, /product-piece/);
  await showcase({ tenantId: config.TENANT_ID, config });
  await whenCopiesMade(); // (a piece just put live hangs once its see-through copy is made)
  out = await showcase({ tenantId: config.TENANT_ID, config });
  const railed = out.rail.find((row) => row.code === style.code);
  assert.ok(railed, "on the rail now");
  assert.equal(railed.flat, pieceUrl);

  // The bulk import can ask for it from the start.
  const second = await client("/api/studio/jobs", { method: "POST", body: { images: [photo], plain: false, extras: { model: true, modelCount: 1, modelEngine: "gemini", piece: true }, draft: { sizes: ["FREE"] } } });
  assert.deepEqual(second.data.job.outputs.map((output) => output.key), ["model", "product-piece"]);
});

test("a write-up only, from photos added to a style outside the studio: no photos made, the words applied, the photos left as they are", async () => {
  const photo = await upload(baseUrl, api);
  const { style } = await withTransaction((session) => createStyle({ tenantId: config.TENANT_ID, data: { code: "DRS-070", name: "DRS-070", category: "dresses", pricePaise: 249900, images: [photo, "http://localhost:4200/media/side.jpg"] }, sizes: ["FREE"], session }));
  const started = await api("/api/studio/jobs", { method: "POST", body: { images: [photo], notes: "Pure cotton", styleId: String(style._id), plain: false, extras: { model: false, modelCount: 0, ghost: false, separates: false, detail: false, piece: false } } });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.deepEqual(started.data.job.outputs, [], "no photos planned");
  await drain(app.handlers, { now });
  assert.ok(!behaviour.calls.some((call) => call.kind), "no photo service called");
  const copyCall = behaviour.calls.find((call) => call.copy);
  assert.equal(copyCall.copy, 1, "the style's own photo is read");
  assert.match(copyCall.context.notes, /Pure cotton/);
  assert.equal(copyCall.context.price, "Rs 2,499");

  const job = (await api(`/api/studio/jobs/${started.data.job._id}`)).data.job;
  assert.equal(job.status, "ready");
  assert.equal(job.copy.name, "Satin slip dress");
  const applied = await api(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { styleId: String(style._id), images: [], name: job.copy.name, description: job.copy.websiteDescription, highlights: job.copy.highlights, attributes: { colour: "wine", occasion: ["date"] } } });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  const fresh = await Style.findById(style._id);
  assert.deepEqual(fresh.images, [photo, "http://localhost:4200/media/side.jpg"], "photos unchanged");
  assert.equal(fresh.name, "Satin slip dress");
  assert.equal(fresh.description, "A wine slip dress cut on the bias.");
  assert.deepEqual([...fresh.highlights], ["Bias cut", "Cowl neck"]);
  assert.equal(fresh.attributes.colour, "wine");

  // On the website it still hangs on the rail like any piece with its own photos (not dropped for want of a studio photo).
  const { showcase, whenCopiesMade } = await import("../src/commerce/showcase.js");
  const { receiveStock } = await import("../src/commerce/stock.js");
  const store = await Location.create({ tenantId: config.TENANT_ID, code: "HST1", name: "MG Road Store", kind: "store", address: "Indore", pincode: "452001", invoicePrefix: "HST1" });
  const [sku] = await Sku.find({ styleId: style._id });
  await withTransaction((session) => receiveStock({ tenantId: config.TENANT_ID, locationId: store._id, items: [{ sku, qty: 1 }], by: "test", session }));
  assert.equal((await api(`/api/styles/${style._id}`, { method: "PATCH", body: { status: "live" } })).status, 200);
  await showcase({ tenantId: config.TENANT_ID, config });
  await whenCopiesMade(); // (a piece just put live hangs once its see-through copy is made)
  const shown = await showcase({ tenantId: config.TENANT_ID, config });
  assert.deepEqual(shown.rail.map((piece) => piece.code), ["DRS-070"]);
});

test("add colours to a live piece: each boxed colour recolours the piece's own photos, the colour check flags a wrong colour, a photo made again replaces it, and each colour is a draft in the same design group", async () => {
  // Pictures with real colours: a striped knit set (main colour with stripes) on a wall or on white.
  const knit = (main, stripe, wall) =>
    sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="100%" height="100%" fill="${wall}"/><rect x="80" y="60" width="140" height="280" fill="${main}"/>${[0, 1, 2, 3, 4, 5].map((at) => `<rect x="80" y="${80 + at * 45}" width="140" height="12" fill="${stripe}"/>`).join("")}</svg>`)).jpeg().toBuffer();
  const shade = { wine: "#7a1f2b", black: "#1b1b1d", camel: "#a57c55", cream: "#efe6d6" };
  async function send(buffer) {
    const response = await fetch(`${baseUrl}/api/uploads`, { method: "POST", headers: { "x-hanger-app": "1", "content-type": "image/jpeg", cookie: api.cookie() }, body: buffer });
    assert.equal(response.status, 201);
    return (await response.json()).url;
  }
  const recolours = [];
  let camelGoesWrong = true;
  const services = {
    ...createServices(config),
    studioImages: fakeImages,
    copywriter: fakeCopywriter,
    studioGemini: {
      name: "gemini",
      async model() { throw new Error("not used"); },
      async product() { throw new Error("not used"); },
      async recolour({ base, swatch, colour, accent, alone }) {
        recolours.push({ colour, accent, alone, base: base.buffer.length, swatch: swatch.buffer.length });
        const made = colour === "camel" && camelGoesWrong ? "wine" : colour;
        return { buffer: await knit(shade[made], shade.cream, "#ffffff"), mediaType: "image/jpeg" };
      },
    },
  };
  app.server.close();
  app = start(services);
  baseUrl = await listen(app.server);
  api.setCookie(api.cookie());
  const client = apiClient(baseUrl);
  client.setCookie(api.cookie());

  // The live wine piece, its model photo and piece-alone photo made in the studio.
  const modelUrl = await send(await knit(shade.wine, shade.cream, "#ffffff"));
  const aloneUrl = await send(await knit(shade.wine, shade.cream, "#fafafa"));
  const { style } = await withTransaction((session) => createStyle({ tenantId: config.TENANT_ID, data: { code: "CRD-010", name: "Wine Striped Knit Co-ord Set", category: "co-ords", pricePaise: 349900, attributes: { colour: "wine" }, images: [modelUrl, aloneUrl] }, sizes: ["S", "M", "L"], session }));
  await StudioJob.create({ tenantId: config.TENANT_ID, sources: [modelUrl], outputs: [{ kind: "model", key: "model", url: modelUrl, status: "done", generated: true }, { kind: "product", key: "product-piece", part: "piece", url: aloneUrl, status: "done", generated: true }], copyStatus: "done", appliedTo: style._id });

  // Not live yet: a new design gets its colours while still a draft (the first colour made or uploaded).
  assert.equal((await Style.findById(style._id).lean()).status, "draft");
  const options = await client(`/api/studio/colours/${style._id}`);
  assert.equal(options.status, 200, JSON.stringify(options.data));
  assert.deepEqual(options.data.photos.map((photo) => [photo.kind, photo.suggested]), [["model", true], ["product", true]]);
  assert.deepEqual(options.data.style.sizes.sort(), ["L", "M", "S"]);

  // The supplier's boxes: black and camel, cream stripes, on a grey wall.
  const blackBox = await send(await knit(shade.black, shade.cream, "#d8d4ce"));
  const camelBox = await send(await knit(shade.camel, shade.cream, "#d8d4ce"));
  const ask = (body) => client("/api/studio/colours", { method: "POST", body: { styleId: String(style._id), photos: [modelUrl, aloneUrl], ...body } });
  assert.equal((await ask({ colours: [{ colour: "Wine", image: blackBox }] })).status, 400, "the live piece's own colour is refused");
  assert.equal((await ask({ colours: [{ colour: "black", image: blackBox }, { colour: "Black", image: camelBox }] })).status, 400, "a colour twice is refused");
  assert.equal((await client("/api/studio/colours", { method: "POST", body: { styleId: String(style._id), photos: ["http://elsewhere.test/media/x.jpg"], colours: [{ colour: "black", image: blackBox }] } })).status, 400, "only the piece's own photos");
  const started = await ask({ colours: [{ colour: "Black", image: blackBox }, { colour: "camel", image: camelBox }] });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.jobs.length, 2);
  assert.deepEqual(started.data.jobs[0].outputs.map((output) => [output.kind, output.part, output.ref]), [["model", "", modelUrl], ["product", "piece", aloneUrl]]);
  assert.equal(started.data.jobs[0].recolour.swatch.length, 7);
  await drain(app.handlers, { now });

  assert.equal(recolours.length, 4);
  assert.deepEqual(recolours.map((call) => [call.colour, call.alone]), [["black", false], ["black", true], ["camel", false], ["camel", true]]);
  assert.ok(recolours.every((call) => call.accent), "the stripes' colour goes to Gemini too");
  const jobs = await StudioJob.find({ tenantId: config.TENANT_ID, recolour: mongoose.trusted({ $ne: null }) }).sort({ createdAt: 1 }).lean();
  const black = jobs.find((job) => job.draft.colour === "black");
  const camel = jobs.find((job) => job.draft.colour === "camel");
  assert.deepEqual(black.outputs.map((output) => output.colourCheck.verdict), ["close", "close"]);
  assert.deepEqual(camel.outputs.map((output) => output.colourCheck.verdict), ["off", "off"], JSON.stringify(camel.outputs.map((output) => output.colourCheck)));
  // The live piece and its new colours share one design group; each colour a draft copied from it.
  assert.equal((await Style.findById(style._id).lean()).design, "CRD-010");
  const drafts = await Style.find({ tenantId: config.TENANT_ID, _id: mongoose.trusted({ $ne: style._id }) }).lean();
  assert.deepEqual(drafts.map((draft) => draft.name).sort(), ["Black Striped Knit Co-ord Set", "Camel Striped Knit Co-ord Set"]);
  for (const draft of drafts) {
    assert.equal(draft.status, "draft");
    assert.equal(draft.design, "CRD-010");
    assert.equal(draft.pricePaise, 349900);
    assert.equal(draft.category, "co-ords");
    assert.deepEqual((await Sku.find({ styleId: draft._id }).lean()).map((sku) => sku.size).sort(), ["L", "M", "S"]);
  }
  const camelDraft = drafts.find((draft) => draft.attributes.colour === "camel");
  assert.deepEqual(camelDraft.images, camel.outputs.map((output) => output.url), "the live piece's photo order");

  // The camel model photo made again, right this time: it replaces the old one on the draft too.
  camelGoesWrong = false;
  const remade = await client(`/api/studio/jobs/${camel._id}/remake`, { method: "POST", body: { key: "colour-1" } });
  assert.equal(remade.status, 200, JSON.stringify(remade.data));
  await drain(app.handlers, { now });
  const after = await StudioJob.findById(camel._id).lean();
  assert.equal(after.outputs[0].colourCheck.verdict, "close");
  assert.notEqual(after.outputs[0].url, camel.outputs[0].url, "a new file, so no cache shows the old photo");
  assert.ok(after.outputs[0].costUsd > camel.outputs[0].costUsd, "both makes are counted");
  const draftAfter = await Style.findById(camelDraft._id).lean();
  assert.deepEqual(draftAfter.images, [after.outputs[0].url, camel.outputs[1].url]);
  assert.equal((await client(`/api/studio/jobs/${black._id}/remake`, { method: "POST", body: { key: "nope" } })).status, 404);
});

test("New piece: staff say what the piece is (the model photos and write-up follow it) and give its other colours, made once it is applied", async () => {
  const knit = (main) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="100%" height="100%" fill="#ffffff"/><rect x="80" y="60" width="140" height="280" fill="${main}"/></svg>`)).jpeg().toBuffer();
  async function send(buffer) {
    const response = await fetch(`${baseUrl}/api/uploads`, { method: "POST", headers: { "x-hanger-app": "1", "content-type": "image/jpeg", cookie: api.cookie() }, body: buffer });
    assert.equal(response.status, 201);
    return (await response.json()).url;
  }
  const calls = { model: [], recolour: [] };
  app.server.close();
  app = start({
    ...createServices(config),
    studioImages: fakeImages,
    copywriter: fakeCopywriter,
    studioGemini: {
      name: "gemini",
      async model({ pose, piece, styling, guide }) { calls.model.push({ pose, piece, styling, guide }); return { buffer: await knit("#7a1f2b"), mediaType: "image/jpeg" }; },
      async product() { return { buffer: await knit("#7a1f2b"), mediaType: "image/jpeg" }; },
      async recolour({ colour, alone }) { calls.recolour.push({ colour, alone }); return { buffer: await knit("#1b1b1d"), mediaType: "image/jpeg" }; },
    },
  });
  baseUrl = await listen(app.server);
  const client = apiClient(baseUrl);
  client.setCookie(api.cookie());

  // The prompt: a top sold alone is worn over plain bottoms; a set is worn whole.
  assert.match(modelPrompt({ piece: "top" }), /TOP only.*plain, simple bottoms/s);
  assert.match(modelPrompt({ piece: "set" }), /CO-ORD SET: every garment/);
  assert.doesNotMatch(modelPrompt({}), /TOP only|CO-ORD SET/);
  // Styling: the house guide when the shop has none (never "stylish footwear" left to Gemini's taste:
  // that gave loafers with a skirt), the shop's own guide in its place, and a piece's own note first.
  assert.match(modelPrompt({}), /styling guide.*white sneakers with casual pieces.*never loafers/s);
  assert.doesNotMatch(modelPrompt({}), /Styling for this photo/);
  const styled = modelPrompt({ piece: "top", guide: "Kolhapuris with everything.", styling: "blue jeans and white sneakers" });
  assert.match(styled, /styling guide.*Kolhapuris with everything\./s);
  assert.doesNotMatch(styled, /never loafers/);
  assert.match(styled, /Styling for this photo, from the shop .*: blue jeans and white sneakers/);
  assert.match(styled, /unless the shop's styling below names them/);
  // The owner writes the guide in Settings > Photo studio.
  assert.equal((await client("/api/settings", { method: "PATCH", body: { studio: { styleGuide: "  Kolhapuris with everything.  " } } })).status, 200);

  const front = await send(await knit("#7a1f2b"));
  const blackBox = await send(await knit("#1b1b1d"));
  const body = { images: [front], pieceType: "top", styling: "blue jeans and white sneakers", extras: { model: true, modelCount: 1, piece: true }, colours: [{ colour: "Black", image: blackBox }] };
  assert.equal((await client("/api/studio/jobs", { method: "POST", body: { ...body, colours: [{ colour: "black", image: blackBox }, { colour: "Black", image: blackBox }] } })).status, 400, "a colour twice is refused");
  assert.equal((await client("/api/studio/jobs", { method: "POST", body: { ...body, colours: [{ colour: "black", image: "https://elsewhere.test/x.jpg" }] } })).status, 400, "only the shop's own uploads");
  const started = await client("/api/studio/jobs", { method: "POST", body });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(started.data.job.pieceType, "top");
  assert.equal(started.data.job.styling, "blue jeans and white sneakers");
  assert.deepEqual(started.data.job.colours, [{ colour: "black", image: blackBox }]);
  await drain(app.handlers, { now });

  assert.deepEqual(calls.model.map((call) => call.piece), ["top"], "Gemini is told it is a top");
  assert.deepEqual(calls.model.map((call) => [call.styling, call.guide]), [["blue jeans and white sneakers", "Kolhapuris with everything."]], "and how to style it");
  const job = await StudioJob.findById(started.data.job._id).lean();
  // The writer is told, and its category follows: the stand-in writer said "dresses", a top is filed under tops.
  assert.ok(behaviour.calls.some((call) => /this is a top, sold on its own/.test(call.context?.notes || "")));
  assert.equal(job.copy.category, "tops");
  assert.equal(job.copy.outfitPart, "top");
  assert.equal(calls.recolour.length, 0, "no colour made before the piece is applied");

  const made = job.outputs.filter((output) => output.status === "done" && ["model", "product"].includes(output.kind)).map((output) => output.url);
  assert.equal(made.length, 2);
  const applied = await client(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { newStyle: { code: "TOP-050", sizes: ["S", "M"], price: 1499 }, images: made, category: "tops", attributes: { colour: "wine" } } });
  assert.equal(applied.status, 200, JSON.stringify(applied.data));
  assert.deepEqual(applied.data.colours, { started: 1, error: "" });
  await drain(app.handlers, { now });
  assert.deepEqual(calls.recolour.map((call) => [call.colour, call.alone]), [["black", false], ["black", true]], "the model photo and the piece alone, in black");
  const top = await Style.findOne({ code: "TOP-050" }).lean();
  assert.ok(top.design, "the piece starts a design group");
  const black = await Style.findOne({ design: top.design, _id: mongoose.trusted({ $ne: top._id }) }).lean();
  assert.ok(black, "the black one is a draft in the same design group");
  assert.equal(black.pricePaise, 149900);
  assert.equal(black.attributes.colour, "black");
  // Applied again: the colours are not started twice.
  const again = await client(`/api/studio/jobs/${job._id}/apply`, { method: "POST", body: { styleId: String(top._id), images: made } });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.colours.started, 0);
  assert.equal(await StudioJob.countDocuments({ "recolour.fromStyleId": top._id }), 1);
});
