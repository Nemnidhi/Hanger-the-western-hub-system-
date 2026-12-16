import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { outlinerFromConfig, outlineMask } from "../src/studio/outline.js";

// Gemini's outline of the model in a ring photo (studio/outline.js): what is asked, what is trusted.

const figure = [[188, 333], [188, 500], [188, 667], [375, 667], [563, 667], [563, 633], [770, 633], [975, 633], [975, 500], [975, 367], [770, 367], [563, 367], [563, 333], [375, 333]];
const photo = () => sharp({ create: { width: 300, height: 400, channels: 3, background: "#fafafa" } }).jpeg().toBuffer();
const config = { GEMINI_API_KEY: "test-gemini-key-0123456789", GEMINI_API_BASE: "https://gemini.test", GEMINI_COPY_MODEL: "flash-test" };
const answer = (text, status = 200) => async () => new Response(JSON.stringify(status === 200 ? { candidates: [{ content: { parts: [{ text, thought: false }] } }] } : { error: { message: "busy" } }), { status, headers: { "Content-Type": "application/json" } });

test("the outliner: none without a Gemini key; asks the copy model with the photo; keeps only a usable outline", async () => {
  assert.equal(outlinerFromConfig({ ...config, GEMINI_API_KEY: undefined }), null);
  let sent;
  const outliner = outlinerFromConfig(config, async (url, init) => {
    sent = { url, init };
    return answer(JSON.stringify({ outline: figure }))();
  });
  assert.deepEqual(await outliner.outline(await photo()), figure);
  assert.equal(sent.url, "https://gemini.test/v1beta/models/flash-test:generateContent");
  assert.equal(sent.init.headers["x-goog-api-key"], config.GEMINI_API_KEY);
  const body = JSON.parse(sent.init.body);
  assert.equal(body.contents[0].parts[0].inline_data.mime_type, "image/jpeg");
  assert.match(body.contents[0].parts[1].text, /outline of the person/);

  assert.equal(await outlinerFromConfig(config, answer(JSON.stringify({ outline: figure.slice(0, 5) }))).outline(await photo()), null, "too few points");
  assert.equal(await outlinerFromConfig(config, answer("not json")).outline(await photo()), null);
  await assert.rejects(outlinerFromConfig(config, answer("", 429)).outline(await photo()), /429/, "no answer: nothing kept, asked again next time");
});

test("the outline's mask: inside kept, pulled in a little from its edge", async () => {
  const mask = await outlineMask(figure, 600, 800);
  const at = (x, y) => mask[y * 600 + x];
  assert.equal(at(300, 300), 1, "the shirt");
  assert.equal(at(300, 700), 1, "the jeans");
  assert.equal(at(30, 30), 0, "the wall");
  assert.equal(at(205, 300), 0, "its very edge left to the colour steps");
  assert.equal(at(210, 700), 0, "beside the jeans");
});
