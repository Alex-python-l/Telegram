import assert from "node:assert/strict";
import test from "node:test";
import {
  JA_MESSAGES,
  LANGUAGE_OPTIONS,
  RU_MESSAGES,
  isLanguageLaunchRoute,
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

test("the first visit always defaults to English instead of device language", () => {
  assert.equal(resolveLocale({ preference: "auto", telegramLocale: "ru", browserLocales: ["ja"] }), "en");
  assert.equal(resolveLocale({ telegramLocale: "ja", browserLocales: ["zh-CN"] }), "en");
  assert.equal(resolveLocale({ preference: "auto", browserLocales: [] }), "en");
});

test("invalid stored preferences safely return to English", () => {
  assert.equal(normalizeLanguagePreference("de"), "en");
  assert.equal(normalizeLanguagePreference("auto"), "en");
  assert.equal(normalizeLanguagePreference(null), "en");
  assert.deepEqual(LANGUAGE_OPTIONS.map(({ value }) => value), ["en", "zh-CN", "ja", "ru"]);
});

test("recognizes only the language launch route", () => {
  assert.equal(isLanguageLaunchRoute("language"), true);
  assert.equal(isLanguageLaunchRoute(" Language "), true);
  assert.equal(isLanguageLaunchRoute("models"), false);
  assert.equal(isLanguageLaunchRoute(null), false);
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

test("Japanese and Russian catalogs include the multi-model picker", () => {
  const required = [
    "多模型目录",
    "搜索模型或提供商",
    "精选",
    "推理",
    "快速",
    "编程",
    "长上下文",
    "图像",
    "视频",
    "图像生成",
    "视频生成",
    "多模态输入",
    "视频模型仅支持通过 API Key 调用，不能设为对话模型。",
  ];
  for (const message of required) {
    assert.ok(JA_MESSAGES[message], `missing Japanese translation: ${message}`);
    assert.ok(RU_MESSAGES[message], `missing Russian translation: ${message}`);
  }
});
