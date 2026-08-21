import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { createPlatformServer } from "../server.mjs";
import { loadConfig } from "../src/config.mjs";
import { Store } from "../src/store.mjs";
import { signTelegramInitData } from "../src/telegram-auth.mjs";

const token = "123456:test_bot_token_for_docs_tests";

function docsConfig(name) {
  return loadConfig({
    projectEnvPath: resolve("test", "missing.env"),
    deepSeekEnvPath: resolve("test", "missing-deepseek.env"),
    telegramToken: token,
    ownerTelegramId: "42",
    dataPath: resolve("data", `test-docs-${name}-${process.pid}.json`),
    mockProviders: true,
    port: 0,
    publicBaseUrl: "https://relay.example/tele-api",
  });
}

test("public docs are anonymous and Playground requires a verified paid session", async (context) => {
  const config = docsConfig("access");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  await store.upsertCatalogModels([{
    id: "ofox/image-preview",
    name: "Image Preview",
    enabled: true,
    modality: "image",
    outputModalities: ["image"],
    apiOnly: true,
  }]);
  const app = await createPlatformServer({ config, store });
  const address = await app.start({ startBot: false });
  context.after(() => app.stop());
  const base = `http://127.0.0.1:${address.port}`;

  const publicResponse = await fetch(`${base}/api/public/docs`);
  assert.equal(publicResponse.status, 200);
  const publicDocs = await publicResponse.json();
  assert.equal(publicDocs.apiBase, "https://relay.example/tele-api/v1");
  assert.equal(publicDocs.products.length, 3);
  assert.equal(publicDocs.products.some((product) => product.id === "ofox/image-preview"), false);
  assert.ok(publicDocs.products.every((product) => product.pricing.unit === "credits"));
  const serialized = JSON.stringify(publicDocs);
  assert.doesNotMatch(serialized, /balance|apiKeys|recentUsage|recentLedger|inputCny|outputCny/i);

  const docsModuleResponse = await fetch(`${base}/src/docs-content.mjs`);
  assert.equal(docsModuleResponse.status, 200);
  assert.match(await docsModuleResponse.text(), /export const DOC_ENDPOINTS/);

  const anonymousPlayground = await fetch(`${base}/api/playground/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ productId: "deepseek-v4-flash", prompt: "Hello" }),
  });
  assert.equal(anonymousPlayground.status, 401);
  assert.equal(Object.keys(store.state.users).length, 0, "anonymous docs must not create a user");

  const initData = signTelegramInitData({ id: 42, first_name: "Owner" }, token);
  const headers = {
    "Content-Type": "application/json",
    "X-Telegram-Init-Data": initData,
  };
  const paidResponse = await fetch(`${base}/api/playground/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ productId: "deepseek-v4-flash", prompt: "Reply briefly" }),
  });
  assert.equal(paidResponse.status, 200);
  const paid = await paidResponse.json();
  assert.match(paid.output, /Preview response/);
  assert.equal(paid.billing.unit, "credits");
  assert.ok(paid.billing.costMicros > 0);
  assert.ok(paid.billing.balanceMicros >= 0);

  const dashboardResponse = await fetch(`${base}/api/bootstrap`, { headers });
  assert.equal(dashboardResponse.status, 200);
  const dashboard = await dashboardResponse.json();
  assert.equal(dashboard.recentUsage[0].source, "playground");

  const invalidModel = await fetch(`${base}/api/playground/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ productId: "not-a-text-model", prompt: "Hello" }),
  });
  assert.equal(invalidModel.status, 400);
  assert.equal((await invalidModel.json()).code, "PLAYGROUND_MODEL_UNAVAILABLE");

  const invalidMaxTokens = await fetch(`${base}/api/playground/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify({ productId: "deepseek-v4-flash", prompt: "Hello", maxTokens: "many" }),
  });
  assert.equal(invalidMaxTokens.status, 400);
  assert.equal((await invalidMaxTokens.json()).code, "INVALID_MAX_TOKENS");
});
