import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { access, mkdir, rm, utimes } from "node:fs/promises";
import sharp from "sharp";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { withTransaction } from "../src/db.js";
import { createStyle } from "../src/commerce/catalog.js";
import { receiveStock } from "../src/commerce/stock.js";
import { Alert, Location, Settings, StudioJob } from "../src/models/index.js";
import { apiClient, clearCollections, connectTestDb, listen, testConfig } from "./helpers.js";
import { mediaBase } from "../src/studio/studio.js";
import { clearImage, showcase } from "../src/commerce/showcase.js";

// The website home page's showcase: the rail of pieces (studio cut-outs with the hanger first) and
// "Try the Look" (model photos staff chose, with the piece and what it pairs with).

let config;
let server;
let baseUrl;

test.before(async () => {
  await connectTestDb();
  config = testConfig({ PHOTOROOM_API_KEY: "live-test-key-0123456789" });
  server = http.createServer(createApp({ config }));
  baseUrl = await listen(server);
});
test.beforeEach(clearCollections);
// A see-through copy's address: the file, then ?v= and when it was made.
const versionOf = (url) => new RegExp(`^${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\?v=[a-z0-9]+$`);
test.after(async () => {
  server?.close();
  await mongoose.disconnect();
});

test("the rail and the looks: cut-outs first, only model photos staff chose, pairs in stock, nothing sold out", async () => {
  const tenantId = config.TENANT_ID;
  const media = (name) => `${mediaBase(config)}/media/${name}`;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  const made = {};
  await withTransaction(async (session) => {
    const make = async (data, sizes) => {
      const result = await createStyle({ tenantId, data, sizes, session });
      result.style.status = "live";
      result.style.liveAt = new Date();
      await result.style.save({ session });
      made[data.code] = result;
      return result;
    };
    // The co-ord: the studio's white photo and one of its two model photos chosen; it pairs with the bag.
    await make({ code: "CRD-001", name: "Braided knit co-ord", category: "co-ords", pricePaise: 249900, images: [media("studio-a-white.jpg"), media("studio-a-model-1.jpg")], attributes: { occasion: ["festive"] }, pairsWith: ["BAG-001", "TOP-009"] }, ["S", "M"]);
    await make({ code: "BAG-001", name: "Gold chain bag", category: "other", pricePaise: 129900, images: ["https://img.test/bag.jpg"] }, ["FREE"]);
    await make({ code: "TOP-009", name: "Sold-out top", category: "tops", pricePaise: 99900, images: ["https://img.test/top.jpg"] }, ["M"]);
    await receiveStock({ tenantId, locationId: online._id, items: [{ sku: made["CRD-001"].skus[0], qty: 2 }, { sku: made["BAG-001"].skus[0], qty: 1 }], by: "test", session });
  });
  const job = await StudioJob.create({
    tenantId,
    sources: [media("front.jpg")],
    outputs: [
      { kind: "white", key: "white", status: "done", url: media("studio-a-white.jpg") },
      { kind: "model", key: "model-1", status: "done", url: media("studio-a-model-1.jpg"), generated: true },
      { kind: "model", key: "model-2", status: "done", url: media("studio-a-model-2.jpg"), generated: true },
    ],
    copyStatus: "done",
    appliedTo: made["CRD-001"].style._id,
    appliedAt: new Date(),
  });
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const cut = path.join(dir, `studio-${job._id}-cut-0.png`);
  const rail = path.join(dir, `studio-${job._id}-rail-0.png`);
  // A cut-out with see-through margins round the garment: the rail copy is trimmed to it.
  await sharp({ create: { width: 200, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 100, height: 200, channels: 4, background: { r: 120, g: 20, b: 40, alpha: 1 } } }, left: 50, top: 50 }])
    .png()
    .toFile(cut);
  try {
    const api = apiClient(baseUrl);
    const { status, data } = await api("/api/shop/showcase");
    assert.equal(status, 200);
    assert.deepEqual(data.rail.map((piece) => piece.code), ["CRD-001", "BAG-001"], "in stock only, the piece with a cut-out first");
    assert.equal(data.rail[0].hang, media(`studio-${job._id}-rail-0.png`));
    const trimmed = await sharp(rail).metadata();
    assert.deepEqual([trimmed.width, trimmed.height], [100, 200], "trimmed to the garment, so the hook sits on the rail");
    assert.equal(data.rail[1].hang, "", "no studio cut-out: the store shows its first photo");
    assert.ok(data.rail[1].sizes.length, "sizes, to add from the rail");
    assert.equal(data.rail[1].images[0], "https://img.test/bag.jpg");

    assert.equal(data.looks.length, 1);
    const [look] = data.looks;
    assert.deepEqual(look.photos, [media("studio-a-model-1.jpg")], "only the model photo staff chose");
    assert.equal(look.figure, media("studio-a-model-1.jpg"));
    assert.equal(look.pieces[0].hang, media(`studio-${job._id}-rail-0.png`));
    assert.deepEqual(look.pieces.map((piece) => piece.code), ["CRD-001", "BAG-001"], "the pair in stock, not the sold-out one");
    assert.ok(look.pieces[0].sizes.some((size) => size.inStock), "sizes for the bag");
    assert.equal(look.occasion, "festive");

    // Photoroom's sandbox key watermarks cut-outs: none of them on the website then.
    const sandbox = await showcase({ tenantId, config: { ...config, PHOTOROOM_API_KEY: "sandbox_test-key-0123456789" } });
    assert.ok(sandbox.rail.every((piece) => piece.hang === ""), "no watermarked cut-outs");
  } finally {
    await rm(cut, { force: true });
    await rm(rail, { force: true });
  }
});

test("a piece's own page: its ring turns through the model photos of its other colours in stock", async () => {
  const tenantId = config.TENANT_ID;
  const media = (name) => `${mediaBase(config)}/media/${name}`;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  const made = {};
  await withTransaction(async (session) => {
    for (const [code, colour, stock] of [["PLO-PNK", "pink", 1], ["PLO-CRM", "cream", 1], ["PLO-BLK", "black", 0], ["PLO-NAV", "navy", 1]]) {
      const result = await createStyle({ tenantId, data: { code, name: "Knit polo set", attributes: { colour }, category: "co-ords", pricePaise: 270000, images: [media(`${code}-model-1.jpg`), media(`${code}-model-2.jpg`)] }, sizes: ["FREE"], session });
      Object.assign(result.style, { status: "live", liveAt: new Date(), design: "PLO" });
      await result.style.save({ session });
      made[code] = result;
      if (stock) await receiveStock({ tenantId, locationId: online._id, items: [{ sku: result.skus[0], qty: stock }], by: "test", session });
    }
  });
  for (const code of Object.keys(made)) {
    // The navy one has no model photo staff chose: nothing of it to turn to.
    const models = code === "PLO-NAV" ? [] : [1, 2].map((n) => ({ kind: "model", key: `model-${n}`, status: "done", url: media(`${code}-model-${n}.jpg`), generated: true }));
    await StudioJob.create({ tenantId, sources: [media(`${code}-front.jpg`)], outputs: [{ kind: "white", key: "white", status: "done", url: media(`${code}-white.jpg`) }, ...models], copyStatus: "done", appliedTo: made[code].style._id, appliedAt: new Date() });
  }
  const { looks } = await showcase({ tenantId, config, only: "PLO-PNK" });
  assert.equal(looks.length, 1);
  assert.deepEqual(looks[0].photos, [media("PLO-PNK-model-1.jpg"), media("PLO-PNK-model-2.jpg")]);
  assert.deepEqual(
    looks[0].colours.map((row) => [row.code, row.colour, row.photos.length]),
    [["PLO-CRM", "cream", 2]],
    "the cream one, not the sold-out black nor the navy with no model photo",
  );
  assert.equal(looks[0].colours[0].slug, "plo-crm", "a tap away from its own page");
  const home = await showcase({ tenantId, config });
  assert.ok(home.looks.every((look) => !("colours" in look)), "only on the piece's own page");
});

test("see-through copies: the white backdrop and its shadow go, a cream piece stays whole, a busy photo is left as it is", async () => {
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const width = 600;
  const height = 800;
  // A cream piece (with a knit's small bumps) on studio white, with a soft grey shadow under it.
  const pixels = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (x >= 150 && x < 450 && y >= 100 && y < 650) {
        // Its sides fade softly into the white over a few pixels, as a lit edge does in a photo: small
        // steps a looser rule walked along, into the piece.
        const fade = Math.min(1, (Math.min(x - 150, 449 - x) + 1) / 6);
        const bump = ((x * 7 + y * 13) % 5) * 2 * fade;
        pixels[i] = Math.round(255 - (14 + bump) * fade);
        pixels[i + 1] = Math.round(255 - (22 + bump) * fade);
        pixels[i + 2] = Math.round(255 - (37 + bump) * fade);
      } else {
        const d = Math.hypot((x - 300) / 170, (y - 680) / 22);
        if (d < 1) pixels[i] = pixels[i + 1] = pixels[i + 2] = Math.round(205 + 50 * d * d);
      }
    }
  }
  const photo = path.join(dir, "test-cream-piece.jpg");
  const busy = path.join(dir, "test-busy-room.jpg");
  await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toFile(photo);
  const room = Buffer.alloc(width * height * 3);
  for (let i = 0; i < room.length; i++) room[i] = (i * 37) % 200;
  await sharp(room, { raw: { width, height, channels: 3 } }).jpeg().toFile(busy);
  const made = [path.join(dir, "clear-v2-test-cream-piece.png"), path.join(dir, "clear-v2-test-busy-room.png.none"), path.join(dir, "frame-v1-test-cream-piece.png"), path.join(dir, "clear-v2-test-busy-room.png")];
  try {
    const media = (name) => `${mediaBase(config)}/media/${name}`;
    assert.equal(await clearImage(config, media("test-cream-piece.jpg"), { wait: false }), "", "a request only starts the work");
    const url = await clearImage(config, media("test-cream-piece.jpg"));
    assert.match(url, versionOf(media("clear-v2-test-cream-piece.png")));
    const { data, info } = await sharp(made[0]).raw().toBuffer({ resolveWithObject: true });
    // Trimmed to what is left: the piece alone, the shadow gone.
    assert.ok(Math.abs(info.width - 300) <= 4 && Math.abs(info.height - 550) <= 4, `trimmed to the piece, got ${info.width}x${info.height}`);
    let solid = 0;
    let total = 0;
    for (let y = 4; y < info.height - 4; y++) {
      for (let x = 8; x < info.width - 8; x++) {
        total++;
        if (data[(y * info.width + x) * 4 + 3] === 255) solid++;
      }
    }
    assert.equal(solid, total, "every pixel of the cream piece kept, none cleared through it");
    const middle = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
    assert.ok(Math.abs(data[middle] - 237) <= 6 && Math.abs(data[middle + 2] - 214) <= 6, "its colour as it was");
    assert.equal(await clearImage(config, media("test-cream-piece.jpg"), { wait: false }), url, "made once, then served");

    // For the ring (a model photo): the same, but in the photo's whole frame, so it stands where the photo stood.
    assert.match(await clearImage(config, media("test-cream-piece.jpg"), { frame: true }), versionOf(media("frame-v1-test-cream-piece.png")));
    const framed = await sharp(made[2]).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([framed.info.width, framed.info.height], [600, 800], "the whole frame kept");
    assert.equal(framed.data[3], 0, "its corner (the backdrop) cleared");
    const centre = (400 * 600 + 300) * 4 + 3;
    assert.equal(framed.data[centre], 255, "the piece solid");

    assert.equal(await clearImage(config, media("test-busy-room.jpg")), "", "no plain backdrop: the website keeps the blend");
    await access(made[1]);
  } finally {
    for (const file of [photo, busy, ...made]) await rm(file, { force: true });
  }
});

test("see-through copies: a gap the piece encloses goes, but an evenly lit white panel of the piece stays", async () => {
  // COR-015: a white tracksuit with black panels came out full of holes, its smooth white fabric
  // taken for gaps. A real gap shows the backdrop, as light as it; the white fabric is darker.
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const width = 600;
  const height = 800;
  const pixels = Buffer.alloc(width * height * 3, 255);
  const fill = (x0, y0, x1, y1, v) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) pixels.fill(v, (y * width + x) * 3, (y * width + x) * 3 + 3);
  };
  fill(150, 100, 450, 650, 40); // the piece: black
  fill(200, 150, 320, 300, 236); // a white panel on it, evenly lit, no colour
  fill(350, 400, 410, 500, 255); // a gap through it to the white backdrop
  const photo = path.join(dir, "test-white-panel.jpg");
  const made = path.join(dir, "frame-v1-test-white-panel.png");
  await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toFile(photo);
  try {
    const first = await clearImage(config, `${mediaBase(config)}/media/test-white-panel.jpg`, { frame: true });
    assert.match(first, versionOf(`${mediaBase(config)}/media/frame-v1-test-white-panel.png`));
    const { data } = await sharp(made).raw().toBuffer({ resolveWithObject: true });
    const alpha = (x, y) => data[(y * width + x) * 4 + 3];
    assert.equal(alpha(260, 225), 255, "the white panel kept");
    assert.equal(alpha(380, 450), 0, "the gap cleared");
    assert.equal(alpha(20, 20), 0, "the backdrop cleared");
    // Made again (a better cut): a new address, so phones that cached the old copy fetch this one,
    // and the website's sized copy is made again from it.
    const sizedUrl = `${baseUrl}/media/w/320/frame-v1-test-white-panel.png`;
    const oldSized = Buffer.from(await (await fetch(sizedUrl)).arrayBuffer());
    await sharp({ create: { width, height, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toFile(made);
    await utimes(made, new Date(), new Date(Date.now() + 60_000));
    const again = await clearImage(config, `${mediaBase(config)}/media/test-white-panel.jpg`, { frame: true });
    assert.match(again, versionOf(`${mediaBase(config)}/media/frame-v1-test-white-panel.png`));
    assert.notEqual(again, first, "a new address");
    const newSized = await sharp(Buffer.from(await (await fetch(sizedUrl)).arrayBuffer())).raw().toBuffer();
    assert.ok(!newSized.equals(oldSized) && newSized[0] > 150 && newSized[1] < 60, "the sized copy made again from the new one");
  } finally {
    for (const file of [photo, made, path.join(dir, "sized", "320-frame-v1-test-white-panel.png.webp")]) await rm(file, { force: true });
  }
});

test("see-through copies: a patch of the backdrop where an AI recolour left a deeper tint is cleared too", async () => {
  // TOP-003: the recoloured photos' studio white was faintly violet, deeper in one corner; the clearing
  // stopped where the tint showed and left white islands beside the model.
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const width = 600;
  const height = 800;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = Math.max(0, 1 - Math.hypot(x - 110, y - 640) / 90); // the tint, deepest at its middle
      const rgb = x >= 250 && x < 450 && y >= 100 && y < 700 ? [40, 40, 40] : [253 - 3 * t, 249 - 8 * t, 253 - 3 * t].map(Math.round);
      pixels.set(rgb, (y * width + x) * 3);
    }
  }
  const photo = path.join(dir, "test-tinted.png");
  const made = path.join(dir, "frame-v1-test-tinted.png");
  await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(photo);
  try {
    await clearImage(config, `${mediaBase(config)}/media/test-tinted.png`, { frame: true });
    const { data } = await sharp(made).raw().toBuffer({ resolveWithObject: true });
    const alpha = (x, y) => data[(y * width + x) * 4 + 3];
    assert.equal(alpha(110, 640), 0, "the tinted patch cleared");
    assert.equal(alpha(20, 20), 0, "the backdrop cleared");
    assert.equal(alpha(350, 400), 255, "the piece kept");
    assert.ok(!(await Alert.exists({ key: "photo-patch:frame-v1-test-tinted.png" })), "a clean copy raises no alert");
  } finally {
    for (const file of [photo, made]) await rm(file, { force: true });
  }
});

test("see-through copies: a patch of backdrop that could not be cleared tells the owner which photo", async () => {
  // A grainy light patch of the backdrop beside the piece: too textured to clear, so it stays as a
  // white blotch on the website's wall. Every copy is checked as it is made, and the owner told.
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const width = 600;
  const height = 800;
  const pixels = Buffer.alloc(width * height * 3, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= 250 && x < 450 && y >= 100 && y < 700) pixels.fill(40, (y * width + x) * 3, (y * width + x) * 3 + 3);
      else if (x >= 60 && x < 160 && y >= 300 && y < 400) pixels.fill(228 + ((x * 7 + y * 13) % 5) * 5, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  const photo = path.join(dir, "test-patch.png");
  const made = path.join(dir, "frame-v1-test-patch.png");
  await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(photo);
  try {
    await clearImage(config, `${mediaBase(config)}/media/test-patch.png`, { frame: true });
    const alert = await Alert.findOne({ key: "photo-patch:frame-v1-test-patch.png" }).lean();
    assert.ok(alert, "the owner is told");
    assert.equal(alert.kind, "system");
    assert.match(alert.detail, /frame-v1-test-patch\.png/);
  } finally {
    for (const file of [photo, made]) await rm(file, { force: true });
  }
});

test("a piece just put live stays off the rail until its see-through copy is ready, then hangs", async () => {
  // DRS-007 hung as its plain photo for its first minute, white space and all, and looked small.
  const tenantId = config.TENANT_ID;
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const pixels = Buffer.alloc(600 * 800 * 3, 255);
  for (let y = 100; y < 700; y++) pixels.fill(60, (y * 600 + 250) * 3, (y * 600 + 350) * 3);
  const photo = path.join(dir, "test-new-piece.jpg");
  const made = path.join(dir, "clear-v2-test-new-piece.png");
  await sharp(pixels, { raw: { width: 600, height: 800, channels: 3 } }).jpeg({ quality: 95 }).toFile(photo);
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  try {
    await withTransaction(async (session) => {
      const rows = [["DRS-101", `${mediaBase(config)}/media/test-new-piece.jpg`], ["DRS-102", "https://img.test/DRS-102.jpg"]];
      for (const [code, image] of rows) {
        const result = await createStyle({ tenantId, data: { code, name: code, category: "dresses", pricePaise: 199900, images: [image] }, sizes: ["FREE"], session });
        Object.assign(result.style, { status: "live", liveAt: new Date() });
        await result.style.save({ session });
        await receiveStock({ tenantId, locationId: online._id, items: [{ sku: result.skus[0], qty: 1 }], by: "test", session });
      }
    });
    const before = await showcase({ tenantId, config });
    assert.ok(!before.rail.some((piece) => piece.code === "DRS-101"), "off the rail while its copy is made");
    assert.ok(before.rail.some((piece) => piece.code === "DRS-102"), "a photo from elsewhere (no copy to wait for) hangs");
    await clearImage(config, `${mediaBase(config)}/media/test-new-piece.jpg`);
    const after = await showcase({ tenantId, config });
    const hung = after.rail.find((piece) => piece.code === "DRS-101");
    assert.ok(hung, "on the rail once ready");
    assert.match(hung.clear, /clear-v2-test-new-piece\.png\?v=/);
  } finally {
    for (const file of [photo, made]) await rm(file, { force: true });
  }
});

test("the rail hangs up to 12 of each category, so a new batch of one kind never pushes another off", async () => {
  const tenantId = config.TENANT_ID;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  await withTransaction(async (session) => {
    // The dress is the oldest: newest first, a single rail of 18 would have left it off.
    const rows = [["DRS-001", "dresses"], ...Array.from({ length: 20 }, (_, n) => [`CRD-${String(n + 1).padStart(3, "0")}`, "co-ords"])];
    for (const [code, category] of rows) {
      const result = await createStyle({ tenantId, data: { code, name: code, category, pricePaise: 199900, images: [`https://img.test/${code}.jpg`] }, sizes: ["FREE"], session });
      Object.assign(result.style, { status: "live", liveAt: new Date() });
      await result.style.save({ session });
      await receiveStock({ tenantId, locationId: online._id, items: [{ sku: result.skus[0], qty: 1 }], by: "test", session });
    }
  });
  const { rail } = await showcase({ tenantId, config });
  assert.equal(rail.filter((piece) => piece.category === "co-ords").length, 12);
  assert.ok(rail.some((piece) => piece.code === "DRS-001"), "the dress keeps its place");
});

test("a model photo on a warm grey backdrop with a textured floor of its own is cut too, the model kept whole", async () => {
  const dir = path.resolve(config.UPLOAD_DIR);
  await mkdir(dir, { recursive: true });
  const width = 600;
  const height = 800;
  // A warm grey wall (darker than studio white, with a tint), a warmer concrete floor from 75% down
  // with a grain to it, and a burgundy figure with tan shoes standing on the floor.
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      let rgb;
      if (x >= 240 && x < 360 && y >= 120 && y < 700) rgb = [128, 22, 38];
      else if (x >= 240 && x < 360 && y >= 700 && y < 730) rgb = [196, 150, 112];
      else if (y >= 600) {
        const grain = ((x * 31 + y * 17) % 9) - 4;
        rgb = [180 + grain, 172 + grain, 164 + grain];
      } else rgb = [204 - (y >> 6), 200 - (y >> 6), 194 - (y >> 6)];
      pixels.set(rgb, i);
    }
  }
  const photo = path.join(dir, "test-warm-model.jpg");
  const made = path.join(dir, "frame-v1-test-warm-model.png");
  await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 92 }).toFile(photo);
  try {
    assert.match(await clearImage(config, `${mediaBase(config)}/media/test-warm-model.jpg`, { frame: true }), versionOf(`${mediaBase(config)}/media/frame-v1-test-warm-model.png`));
    const { data, info } = await sharp(made).raw().toBuffer({ resolveWithObject: true });
    const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
    assert.equal(alpha(30, 30), 0, "the wall cleared");
    assert.equal(alpha(60, 760), 0, "the floor cleared, grain and all");
    assert.equal(alpha(300, 400), 255, "the piece solid");
    assert.equal(alpha(300, 715), 255, "the shoes kept");
    const middle = (400 * info.width + 300) * 4;
    assert.ok(Math.abs(data[middle] - 128) <= 6 && Math.abs(data[middle + 1] - 22) <= 6, "its own colour, not evened out");
  } finally {
    for (const file of [photo, made]) await rm(file, { force: true });
  }
});

test("the hero ring: at most 8, staff picks first in their order, a sold-out pick drops out, the newest fill", async () => {
  const tenantId = config.TENANT_ID;
  const media = (name) => `${mediaBase(config)}/media/${name}`;
  await Settings.create({ tenantId, brandName: "The Hanger", onlineLocationCode: "ONL" });
  const [online] = await Location.create([{ tenantId, code: "ONL", name: "Online", kind: "warehouse", address: "Indore", pincode: "452001", invoicePrefix: "IN1" }]);
  // Twelve dresses with model photos, DRS-01 the oldest and DRS-12 the newest; DRS-03 is sold out.
  const codes = Array.from({ length: 12 }, (_, index) => `DRS-${String(index + 1).padStart(2, "0")}`);
  const made = {};
  await withTransaction(async (session) => {
    for (const [index, code] of codes.entries()) {
      const result = await createStyle({ tenantId, data: { code, name: `Dress ${code}`, category: "dresses", pricePaise: 199900, images: [media(`${code}-model-1.jpg`)] }, sizes: ["M"], session });
      Object.assign(result.style, { status: "live", liveAt: new Date(Date.now() - (codes.length - index) * 60000) });
      await result.style.save({ session });
      made[code] = result;
    }
    const stocked = codes.filter((code) => code !== "DRS-03");
    await receiveStock({ tenantId, locationId: online._id, items: stocked.map((code) => ({ sku: made[code].skus[0], qty: 1 })), by: "test", session });
  });
  for (const code of codes) {
    await StudioJob.create({ tenantId, sources: [media(`${code}-front.jpg`)], outputs: [{ kind: "model", key: "model-1", status: "done", url: media(`${code}-model-1.jpg`), generated: true }], copyStatus: "done", appliedTo: made[code].style._id, appliedAt: new Date() });
  }
  const api = apiClient(baseUrl);

  // Nothing picked: the 8 newest in stock.
  let home = await showcase({ tenantId, config });
  assert.deepEqual(home.hero.map((look) => look.key), ["DRS-12", "DRS-11", "DRS-10", "DRS-09", "DRS-08", "DRS-07", "DRS-06", "DRS-05"]);
  assert.equal(home.looks.length, 11, "Try the look keeps every look (12 at most), not the ring's 8");

  // Staff pick three (one sold out): the two in stock lead, in the staff's order, then the newest.
  await Settings.updateOne({ tenantId }, { $set: { "shop.heroRing": ["DRS-01", "DRS-03", "DRS-04"] } });
  home = await showcase({ tenantId, config });
  assert.deepEqual(home.hero.map((look) => look.key), ["DRS-01", "DRS-04", "DRS-12", "DRS-11", "DRS-10", "DRS-09", "DRS-08", "DRS-07"]);

  // The public endpoint carries it; the picker's list needs a staff sign-in and lists the 11 in stock.
  const { status, data } = await api("/api/shop/showcase");
  assert.equal(status, 200);
  assert.equal(data.hero.length, 8);
  assert.equal((await api("/api/showcase/hero-options")).status, 401);
  const { heroOptions } = await import("../src/commerce/showcase.js");
  const options = await heroOptions({ tenantId, config });
  assert.equal(options.length, 11);
  assert.deepEqual(options[0], { code: "DRS-12", name: "Dress DRS-12", category: "dresses", pricePaise: 199900, photo: media("DRS-12-model-1.jpg") });
});
