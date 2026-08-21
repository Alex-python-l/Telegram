import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createPlatformServer } from "../server.mjs";
import {
  isApiOnlyProduct,
  isSelectableProduct,
  normalizedProductCategories,
  normalizedProductInputModalities,
  normalizedProductOutputModalities,
} from "../src/model-discovery.mjs";

test("vision input does not turn Claude into an image-generation model", () => {
  const claude = {
    id: "anthropic/claude-sonnet-4.6",
    name: "Claude Sonnet 4.6",
    description: "Reasoning model with image and file understanding",
    inputModalities: ["text", "image", "file"],
    outputModalities: ["text"],
    categories: ["reasoning", "image"], // stale metadata must not win
    enabled: true,
    available: true,
  };

  assert.deepEqual(normalizedProductInputModalities(claude), ["text", "image", "file"]);
  assert.deepEqual(normalizedProductOutputModalities(claude), ["text"]);
  assert.equal(normalizedProductCategories(claude).has("image"), false);
  assert.equal(normalizedProductCategories(claude).has("reasoning"), true);
  assert.equal(isApiOnlyProduct(claude), false);
  assert.equal(isSelectableProduct(claude), true);
});

test("only generated media enters image and video generation categories", () => {
  const imageGenerator = {
    name: "Image Generator",
    inputModalities: ["text", "image"],
    outputModalities: ["image"],
    available: true,
  };
  const videoGenerator = {
    name: "Seedance 2.0 Fast",
    category: "video",
    inputModalities: ["text", "image", "video"],
    outputModalities: ["video"],
    available: true,
  };

  assert.equal(normalizedProductCategories(imageGenerator).has("image"), true);
  assert.equal(normalizedProductCategories(imageGenerator).has("video"), false);
  assert.equal(normalizedProductCategories(videoGenerator).has("video"), true);
  assert.equal(normalizedProductCategories(videoGenerator).has("fast"), false);
  assert.equal(isApiOnlyProduct(imageGenerator), true);
  assert.equal(isApiOnlyProduct(videoGenerator), true);
});

test("legacy multimodal and shorthand declarations keep input and output separate", () => {
  const legacyArray = { modality: ["text", "image"], categories: ["image"] };
  const shorthand = { modality: "text+image+file->text", category: "reasoning" };

  assert.deepEqual(normalizedProductInputModalities(legacyArray), ["text", "image"]);
  assert.deepEqual(normalizedProductOutputModalities(legacyArray), ["text"]);
  assert.equal(normalizedProductCategories(legacyArray).has("image"), false);
  assert.deepEqual(normalizedProductInputModalities(shorthand), ["text", "image", "file"]);
  assert.deepEqual(normalizedProductOutputModalities(shorthand), ["text"]);
  assert.equal(isSelectableProduct(shorthand), true);
});

test("text discovery heuristics remain available without leaking into media models", () => {
  const textModel = {
    id: "vendor/coder-flash",
    name: "Coder Flash",
    outputModalities: ["text"],
    inputSchema: { contextLength: 200_000 },
  };
  const categories = normalizedProductCategories(textModel);

  assert.equal(categories.has("coding"), true);
  assert.equal(categories.has("fast"), true);
  assert.equal(categories.has("long-context"), true);
  assert.equal(categories.has("image"), false);
  assert.equal(categories.has("video"), false);
});

test("the browser discovery module is served as an allowed static resource", async () => {
  const app = await createPlatformServer({
    config: {
      host: "127.0.0.1",
      port: 0,
      telegramUpdateMode: "polling",
      telegramWebhookPath: "/telegram/webhook/test",
      telegramWebhookSecret: "test-secret",
    },
    store: {},
    ofoxClient: null,
    gateway: {},
    billing: {},
    telegram: {},
    bot: null,
    videoService: null,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  try {
    const { port } = app.server.address();
    const response = await fetch(`http://127.0.0.1:${port}/src/model-discovery.mjs`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /text\/javascript/);
    assert.match(await response.text(), /normalizedProductOutputModalities/);
  } finally {
    await new Promise((resolve, reject) => app.server.close((error) => error ? reject(error) : resolve()));
  }
});
