import assert from "node:assert/strict";
import test from "node:test";
import {
  JA_MESSAGES,
  LANGUAGE_OPTIONS,
  RU_MESSAGES,
  normalizeLanguagePreference,
  normalizeLocale,
  resolveLocale,
} from "../src/i18n.mjs";

test("normalizes all supported Telegram and browser language tags", () => {
  assert.equal(normalizeLocale("zh-Hans"), "zh-CN");
  assert.equal(normalizeLocale("en-US"), "en");
  assert.equal(normalizeLocale("ja_JP"), "ja");
  assert.equal(normalizeLocale("ru-RU"), "ru");
  assert.equal(normalizeLocale("fr-FR"), "en");
});

test("manual preference wins over Telegram and browser locale", () => {
  assert.equal(resolveLocale({
    preference: "ja",
    telegramLocale: "ru",
    browserLocales: ["zh-CN"],
  }), "ja");
});

test("automatic mode prefers Telegram then browser and falls back to English", () => {
  assert.equal(resolveLocale({ preference: "auto", telegramLocale: "ru", browserLocales: ["ja"] }), "ru");
  assert.equal(resolveLocale({ preference: "auto", browserLocales: ["ja-JP", "en"] }), "ja");
  assert.equal(resolveLocale({ preference: "auto", browserLocales: [] }), "en");
});

test("invalid stored preferences safely return to automatic mode", () => {
  assert.equal(normalizeLanguagePreference("de"), "auto");
  assert.equal(normalizeLanguagePreference("auto"), "auto");
  assert.deepEqual(LANGUAGE_OPTIONS.map(({ value }) => value), ["auto", "zh-CN", "en", "ja", "ru"]);
});

test("Japanese and Russian catalogs include core user and billing flows", () => {
  const required = [
    "欢迎回来",
    "创建 API Key",
    "充值服务额度",
    "用量与账单",
    "余额流水",
    "支付成功，正在刷新余额",
    "确认撤销这个 API Key？撤销后不可恢复。",
    "控制台连接失败",
  ];
  for (const message of required) {
    assert.ok(JA_MESSAGES[message], `missing Japanese translation: ${message}`);
    assert.ok(RU_MESSAGES[message], `missing Russian translation: ${message}`);
    assert.notEqual(JA_MESSAGES[message], message);
    assert.notEqual(RU_MESSAGES[message], message);
  }
});
