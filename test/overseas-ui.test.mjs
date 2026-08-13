import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadConfig } from "../src/config.mjs";
import { defaultProducts, publicProduct, TOPUP_PACKS } from "../src/products.mjs";

test("default overseas UI presents balances as service credits instead of CNY", async () => {
  const [html, app] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../app.js", import.meta.url), "utf8"),
  ]);

  assert.match(html, /<title>Tele API Relay<\/title>/);
  assert.match(html, /Service credits/);
  assert.doesNotMatch(html, /CNY|CN¥|¥|人民币/);
  assert.match(app, /function formatCredits/);
  assert.doesNotMatch(app, /currency:\s*["']CNY["']/);
  assert.doesNotMatch(app, /`¥\$\{/);
  assert.match(app, /function numericInputValue\(value\)/);
  assert.match(html, /20260813-overseas-credits/);
  assert.deepEqual(TOPUP_PACKS.map((pack) => pack.label), [
    "Starter pack",
    "Standard pack",
    "Power pack",
  ]);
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
