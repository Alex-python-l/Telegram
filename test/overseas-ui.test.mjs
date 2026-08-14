import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DOC_ENDPOINTS, docsCopy } from "../src/docs-content.mjs";
import { loadConfig } from "../src/config.mjs";
import { defaultProducts, publicProduct, TOPUP_PACKS } from "../src/products.mjs";

test("default overseas UI presents balances as service credits instead of currencies", async () => {
  const [html, app] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../app.js", import.meta.url), "utf8"),
  ]);

  assert.match(html, /<title>Tele API Relay<\/title>/);
  assert.match(html, /Service credits/);
  assert.doesNotMatch(html, /CNY|CN¥|人民币|美元|¥/);
  assert.match(app, /function formatCredits/);
  assert.doesNotMatch(app, /currency:\s*["']CNY["']/);
  assert.match(app, /function numericInputValue\(value\)/);
  assert.match(html, /20260814-developer-docs-v4/);
  assert.match(html, /data-page="docs"/);
  assert.match(html, /data-page-link="docs"/);
  assert.deepEqual(TOPUP_PACKS.map((pack) => pack.label), [
    "Starter pack",
    "Standard pack",
    "Power pack",
  ]);
});

test("developer docs cover only implemented endpoints in all supported languages", () => {
  assert.deepEqual(
    DOC_ENDPOINTS.map(({ method, path }) => `${method} ${path}`),
    [
      "GET /models",
      "POST /chat/completions",
      "POST /agent/chat/completions",
      "GET /videos/models",
      "POST /videos",
      "GET /videos/{video_id}",
      "DELETE /videos/{video_id}",
    ],
  );
  for (const locale of ["en", "zh-CN", "ja", "ru"]) {
    const copy = JSON.stringify(docsCopy(locale));
    assert.ok(copy.length > 500, `${locale} docs should be complete`);
    assert.equal(docsCopy(locale).billingValue, "Service credits");
    assert.doesNotMatch(copy, /CNY|CN¥|人民币|美元|¥/);
  }
});

test("public model metadata exposes generic credit pricing with legacy aliases intact", () => {
  const config = loadConfig({
    projectEnvPath: "test/missing.env",
    deepSeekEnvPath: "test/missing.env",
  });
  const product = publicProduct(defaultProducts(config)[0], true);
  assert.equal(product.inputCreditsPerMillion, product.inputCnyPerMillion);
  assert.equal(product.outputCreditsPerMillion, product.outputCnyPerMillion);
  assert.equal(product.available, true);
});
