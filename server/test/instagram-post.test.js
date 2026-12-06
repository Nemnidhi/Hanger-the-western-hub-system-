import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import sharp from "sharp";
import { studioPlan } from "../src/studio/studio.js";
import { editFields } from "../src/studio/photoroom.js";
import { createInstagramClient } from "../src/instagram/instagram.js";
import { instagramPhoto } from "../src/instagram/photos.js";

test("studio plan: front and back make a white photo each, model shots in different poses, the last from the back", () => {
  const plan = studioPlan({ sources: 2, extras: { model: true, modelCount: 4 } });
  assert.deepEqual(plan.map((shot) => shot.key), ["white", "white-back", "studio", "model-1", "model-2", "model-3", "model-4"]);
  assert.deepEqual(plan.filter((shot) => shot.kind === "model").map((shot) => [shot.pose, shot.source]), [["standing", 0], ["34turn", 0], ["walkingforward", 0], ["back", 1]]);
  assert.equal(plan.find((shot) => shot.key === "white-back").source, 1);
  // One photo and one model shot: as before.
  assert.deepEqual(studioPlan({ sources: 1, extras: { model: true } }).map((shot) => shot.key), ["white", "studio", "model"]);
  // Every photo comes back as JPEG (Instagram takes only JPEG), the pose is passed on.
  assert.equal(editFields("model", { pose: "back" })["virtualModel.pose"], "back");
  assert.equal(editFields("white")["export.format"], "jpeg");
});

test("Instagram publish: photos as one carousel, waits until Meta has them, then publishes", async () => {
  const calls = [];
  let checks = 0;
  const reply = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetchImpl = async (url, options) => {
    const pathName = String(url).replace("https://graph.test/v24.0/", "");
    calls.push({ path: pathName, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    if (pathName === "1784/media") return reply({ id: `c${calls.length}` });
    if (pathName.endsWith("?fields=status_code")) return reply({ status_code: (checks += 1) < 2 ? "IN_PROGRESS" : "FINISHED" });
    if (pathName === "1784/media_publish") return reply({ id: "1790001" });
    if (pathName === "1790001?fields=permalink") return reply({ permalink: "https://www.instagram.com/p/abc/" });
    return reply({});
  };
  const waits = [];
  const client = createInstagramClient({ config: { INSTAGRAM_ACCOUNT_ID: "1784", INSTAGRAM_ACCESS_TOKEN: "key", INSTAGRAM_GRAPH_BASE: "https://graph.test", META_GRAPH_VERSION: "v24.0" }, fetchImpl, wait: async (ms) => waits.push(ms) });
  const result = await client.publish({ imageUrls: ["https://shop.test/media/a.jpg", "https://shop.test/media/b.jpg"], caption: "New in" });
  const creates = calls.filter((call) => call.path === "1784/media");
  assert.deepEqual(creates.slice(0, 2).map((call) => call.body), [{ image_url: "https://shop.test/media/a.jpg", is_carousel_item: true }, { image_url: "https://shop.test/media/b.jpg", is_carousel_item: true }]);
  assert.equal(creates[2].body.media_type, "CAROUSEL");
  assert.equal(creates[2].body.caption, "New in");
  assert.equal(waits.length, 1, "waited once while Meta fetched the photos");
  assert.deepEqual(result, { id: "1790001", permalink: "https://www.instagram.com/p/abc/" });

  // A single photo: one post, no carousel.
  calls.length = 0;
  await client.publish({ imageUrls: ["https://shop.test/media/a.jpg"], caption: "One" });
  assert.deepEqual(calls[0].body, { image_url: "https://shop.test/media/a.jpg", caption: "One" });
});

test("Instagram photos: a tall PNG becomes a 1080 x 1350 JPEG, uncropped, made once", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hanger-ig-"));
  try {
    await writeFile(path.join(dir, "model.png"), await sharp({ create: { width: 400, height: 600, channels: 4, background: { r: 200, g: 30, b: 60, alpha: 1 } } }).png().toBuffer());
    const config = { UPLOAD_DIR: dir, PUBLIC_BASE_URL: "https://staff.test", PORT: 4000 };
    const url = await instagramPhoto(config, "https://staff.test/media/model.png", { backdrop: "F4ECE6" });
    assert.match(url, /^https:\/\/staff\.test\/media\/ig-[0-9a-f]{20}\.jpg$/);
    const made = await sharp(await readFile(path.join(dir, path.basename(url)))).metadata();
    assert.deepEqual([made.format, made.width, made.height], ["jpeg", 1080, 1350]);
    assert.equal(await instagramPhoto(config, "https://staff.test/media/model.png", { backdrop: "F4ECE6" }), url, "the same copy again");
    await assert.rejects(() => instagramPhoto(config, "https://elsewhere.test/x.jpg"), /shop's own photos/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
