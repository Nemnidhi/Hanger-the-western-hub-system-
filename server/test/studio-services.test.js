import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { geminiFromConfig, modelPrompt } from "../src/studio/gemini.js";
import { cutoutFromConfig } from "../src/studio/photoroom.js";
import { composeOnColour } from "../src/studio/compose.js";

const config = {
  GEMINI_API_KEY: "test-gemini-key-0123456789",
  GEMINI_API_BASE: "https://gemini.test",
  GEMINI_IMAGE_MODEL: "gemini-nano-banana-2.1",
  GEMINI_IMAGE_SIZE: "2K",
  PHOTOROOM_API_KEY: "test-photoroom-key",
  PHOTOROOM_SEGMENT_BASE: "https://sdk.photoroom.test",
};

test("Gemini: the front and back photos and the pose go to the interactions API; the photo comes back from the answer", async () => {
  const photo = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#aa3344" } }).jpeg().toBuffer();
  const made = Buffer.from("made-photo-bytes-".repeat(20));
  let sent;
  const client = geminiFromConfig(config, async (url, options) => {
    sent = { url, headers: options.headers, body: JSON.parse(options.body) };
    return { ok: true, status: 200, json: async () => ({ id: "i1", steps: [{ type: "model_output", content: [{ type: "text", text: "Here it is" }, { type: "image", mime_type: "image/jpeg", data: made.toString("base64") }] }] }) };
  });
  const result = await client.model({ images: [{ buffer: photo }, { buffer: photo }], pose: "back", notes: "rayon" });
  assert.equal(sent.url, "https://gemini.test/v1beta/interactions");
  assert.equal(sent.headers["x-goog-api-key"], config.GEMINI_API_KEY);
  assert.equal(sent.body.model, "gemini-nano-banana-2.1");
  assert.deepEqual(sent.body.response_format, { type: "image", aspect_ratio: "4:5", image_size: "2K", mime_type: "image/jpeg" });
  assert.deepEqual(sent.body.input.map((part) => part.type), ["text", "image", "image"]);
  assert.match(sent.body.input[0].text, /seen from behind/);
  assert.match(sent.body.input[0].text, /first photo: the front, second: the back/);
  const sentPhoto = await sharp(Buffer.from(sent.body.input[1].data, "base64")).metadata();
  assert.ok(Math.max(sentPhoto.width, sentPhoto.height) <= 1536, "a smaller copy is sent");
  assert.deepEqual(result.buffer, made);
  assert.match(modelPrompt({ look: "a woman in her 30s" }), /worn by a woman in her 30s/);

  // A refusal or an empty answer is a clear, final error; a busy service is retried.
  const empty = geminiFromConfig(config, async () => ({ ok: true, status: 200, json: async () => ({ steps: [] }) }));
  await assert.rejects(() => empty.model({ images: [{ buffer: photo }] }), /no photo back/);
  const busy = geminiFromConfig(config, async () => ({ ok: false, status: 503, json: async () => ({ error: { message: "overloaded" } }) }));
  await assert.rejects(() => busy.model({ images: [{ buffer: photo }] }), (error) => error.constructor.name === "RetryableError");
});

test("Photoroom cut-out: the basic Remove Background call, and the white and backdrop photos made from it", async () => {
  const png = await sharp({ create: { width: 300, height: 600, channels: 4, background: { r: 10, g: 120, b: 60, alpha: 1 } } }).png().toBuffer();
  let sent;
  const client = cutoutFromConfig(config, async (url, options) => {
    sent = { url, headers: options.headers, form: options.body };
    return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => png };
  });
  const cut = await client.cutout({ image: { buffer: Buffer.from("photo"), mediaType: "image/jpeg", name: "a.jpg" } });
  assert.equal(sent.url, "https://sdk.photoroom.test/v1/segment");
  assert.equal(sent.headers["x-api-key"], "test-photoroom-key");
  assert.deepEqual([sent.form.get("format"), sent.form.get("crop"), sent.form.get("size")], ["png", "true", "hd"]);
  assert.ok(sent.form.get("image_file"));

  const white = await sharp(await composeOnColour(cut.buffer, { kind: "white" })).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([white.info.width, white.info.height], [1200, 1500]);
  assert.ok([...white.data.subarray(0, 3)].every((value) => value >= 252), "white around the piece");
  const backdrop = await sharp(await composeOnColour(cut.buffer, { kind: "studio", colour: "F4ECE6" })).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([backdrop.info.width, backdrop.info.height], [1080, 1350]);
  assert.ok([...backdrop.data.subarray(0, 3)].every((value, index) => Math.abs(value - [0xf4, 0xec, 0xe6][index]) <= 3), "the brand colour around the piece (JPEG rounds a shade)");
  // A large cut-out (a full-size phone photo) gets a large photo, at the piece's own sharpness, up to 2000 x 2500.
  const big = await sharp({ create: { width: 1200, height: 2000, channels: 4, background: { r: 10, g: 120, b: 60, alpha: 1 } } }).png().toBuffer();
  assert.deepEqual((({ width, height }) => [width, height])(await sharp(await composeOnColour(big, { kind: "white" })).metadata()), [1904, 2380]);
  const huge = await sharp({ create: { width: 3000, height: 4000, channels: 4, background: { r: 10, g: 120, b: 60, alpha: 1 } } }).png().toBuffer();
  assert.deepEqual((({ width, height }) => [width, height])(await sharp(await composeOnColour(huge, { kind: "studio" })).metadata()), [2000, 2500]);
  const centre = (540 + 675 * 1080) * 3;
  assert.ok(backdrop.data[centre + 1] > 100 && backdrop.data[centre] < 40, "the piece in the middle");
});

test("Gemini write-up: the photos and the shop's facts go in, a checked listing comes out; Claude only when chosen", async () => {
  const { createGeminiCopywriter, copywriterFromConfig } = await import("../src/studio/copywriter.js");
  const listing = {
    name: "Satin slip dress", category: "dresses", outfitPart: "dress", colour: "dusty rose", pattern: "solid", fabricLooksLike: "satin-finish",
    neckline: "cowl", sleeve: "strappy", fit: "relaxed", occasion: ["date"], websiteDescription: "A slip dress.", highlights: ["Cowl neck"],
    instagramCaption: "New in", hashtags: ["thehanger"], altText: "A rose slip dress on a hanger", toCheck: ["Fabric: looks like satin, please confirm"],
  };
  let sent;
  const writer = createGeminiCopywriter({
    apiKey: "test-gemini-key-0123456789",
    base: "https://gemini.test",
    model: "gemini-3.8-flash",
    fetchImpl: async (url, options) => {
      sent = { url, headers: options.headers, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "thinking", thought: true }, { text: JSON.stringify(listing) }] } }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 600, thoughtsTokenCount: 400 }, modelVersion: "gemini-3.8-flash" }) };
    },
  });
  const result = await writer.write({ images: [{ mediaType: "image/jpeg", base64: "AAAA" }], context: { brandName: "The Hanger", city: "Indore", notes: "rayon", hashtags: ["thehanger"] } });
  assert.equal(sent.url, "https://gemini.test/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(sent.headers["x-goog-api-key"], "test-gemini-key-0123456789");
  assert.deepEqual(sent.body.contents[0].parts[0], { inline_data: { mime_type: "image/jpeg", data: "AAAA" } });
  assert.match(sent.body.contents[0].parts[1].text, /Brand: The Hanger, Indore\.[\s\S]*Staff notes: rayon/);
  assert.equal(sent.body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(sent.body.generationConfig.responseJsonSchema.properties.category.enum.slice(0, 2), ["dresses", "tops"]);
  assert.equal(sent.body.generationConfig.responseJsonSchema.$schema, undefined);
  assert.equal(result.name, "Satin slip dress");
  assert.deepEqual(result.usage, { input: 2000, output: 1000, model: "gemini-3.8-flash" });

  // A listing that does not fit the schema is retried; no credit on the project is a clear, final error.
  const bad = createGeminiCopywriter({ apiKey: "k".repeat(20), fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"name":"x"}' }] } }] }) }) });
  await assert.rejects(() => bad.write({ images: [], context: {} }), (error) => error.constructor.name === "RetryableError");
  const broke = createGeminiCopywriter({ apiKey: "k".repeat(20), fetchImpl: async () => ({ ok: false, status: 402, json: async () => ({ error: { message: "Your prepayment credits are depleted." } }) }) });
  await assert.rejects(() => broke.write({ images: [], context: {} }), /needs credit/);

  // Who writes: Gemini when only its key is set or when chosen; Claude when its key is set on "auto".
  const keys = { GEMINI_API_KEY: "g".repeat(30), GEMINI_API_BASE: "https://gemini.test", GEMINI_COPY_MODEL: "gemini-3.8-flash", STUDIO_COPY_MODEL: "claude-sonnet-5-5" };
  assert.equal(copywriterFromConfig({ ...keys, STUDIO_COPY_BY: "auto" }).name, "gemini");
  assert.equal(copywriterFromConfig({ ...keys, ANTHROPIC_API_KEY: "a".repeat(30), STUDIO_COPY_BY: "auto" }).name, "claude");
  assert.equal(copywriterFromConfig({ ...keys, ANTHROPIC_API_KEY: "a".repeat(30), STUDIO_COPY_BY: "gemini" }).name, "gemini");
  assert.equal(copywriterFromConfig({ ...keys, STUDIO_COPY_BY: "claude" }), null);
});

test("Product photos with no model: a co-ord's top and bottom each alone and a close-up, all by Gemini, at Gemini's price", async () => {
  const { studioPlan, routeFor, estimateUsd } = await import("../src/studio/studio.js");
  const { productPrompt } = await import("../src/studio/gemini.js");
  const plan = studioPlan({ sources: 2, extras: { model: false, separates: true, detail: true } });
  const products = plan.filter((shot) => shot.kind === "product");
  assert.deepEqual(products.map((shot) => [shot.key, shot.part]), [["product-top", "top"], ["product-bottom", "bottom"], ["product-detail", "detail"]]);
  const services = { studioGemini: { name: "gemini" }, studioCutout: { name: "photoroom-cutout" } };
  assert.ok(products.every((shot) => routeFor(shot, services) === "gemini"));
  assert.equal(routeFor(products[0], { studioCutout: services.studioCutout }), null, "no Gemini key: not made");
  const prices = { STUDIO_PRICE_CUTOUT_USD: 0.02, STUDIO_PRICE_GEMINI_USD: 0.05, STUDIO_PRICE_PHOTOROOM_EDIT_USD: 0.1 };
  assert.equal(Math.round(estimateUsd(plan, { config: prices, services, copy: false }) * 1000), 190, "2 cut-outs + 3 Gemini photos");

  assert.match(productPrompt({ part: "top" }), /only the TOP[\s\S]*Leave out the bottom[\s\S]*No model, no hanger/);
  assert.match(productPrompt({ part: "bottom", hasBack: true }), /first photo: the front[\s\S]*only the BOTTOM/);
  assert.match(productPrompt({ part: "detail", notes: "gold buttons" }), /close-up[\s\S]*texture[\s\S]*gold buttons/);
  // The piece alone follows what staff said it is: a cardigan comes without the wearer's trousers (CRD-005).
  assert.match(productPrompt({ part: "piece", piece: "layer" }), /worn by someone[\s\S]*only the outer layer for sale[\s\S]*Leave out the top under it, the trousers/);
  assert.match(productPrompt({ part: "piece", piece: "top" }), /only the TOP for sale[\s\S]*Leave out the trousers/);
  assert.match(productPrompt({ part: "piece", piece: "bottom" }), /only the BOTTOM for sale/);
  assert.match(productPrompt({ part: "piece", piece: "dress" }), /only the DRESS for sale/);
  for (const piece of ["set", ""]) assert.match(productPrompt({ part: "piece", piece }), /the WHOLE piece exactly as sold/, "a set (or no type) keeps every garment");
  const { modelPrompt } = await import("../src/studio/gemini.js");
  assert.match(modelPrompt({ pose: "34turn" }), /standing still[\s\S]*both feet planted[\s\S]*true-to-life body proportions/);

  // The Gemini client sends the product prompt with the photos.
  let sent;
  const photo = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#7a1f2b" } }).jpeg().toBuffer();
  const client = geminiFromConfig(config, async (url, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ steps: [{ content: [{ type: "image", mime_type: "image/jpeg", data: Buffer.from("x".repeat(300)).toString("base64") }] }] }) };
  });
  await client.product({ images: [{ buffer: photo }], part: "bottom" });
  assert.match(sent.input[0].text, /only the BOTTOM/);
  assert.equal(sent.input.length, 2);
});
