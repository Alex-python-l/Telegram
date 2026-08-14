import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import {
  actualVideoCostMicros,
  buildCatalogProducts,
  estimateVideoReserveMicros,
  mapOfoxModel,
} from "../src/catalog.mjs";
import { loadConfig } from "../src/config.mjs";
import { ProviderGateway } from "../src/providers.mjs";
import { Store } from "../src/store.mjs";
import { signTelegramInitData } from "../src/telegram-auth.mjs";
import { VideoService } from "../src/video-service.mjs";
import { createPlatformServer } from "../server.mjs";
import { BotService } from "../bot.mjs";

const token = "123456:test_bot_token_for_ofox_integration";

function configFor(name, overrides = {}) {
  return loadConfig({
    projectEnvPath: resolve("test", "missing.env"),
    deepSeekEnvPath: resolve("test", "missing-secrets.env"),
    dataPath: resolve("data", `test-ofox-${name}-${process.pid}.json`),
    telegramToken: token,
    ownerTelegramId: "42",
    ownerCreditsMicros: 10_000_000,
    publicBaseUrl: "https://example.test",
    port: 0,
    providers: {
      ofox: { apiKey: "test-ofox-key", baseUrl: "https://api.ofox.ai/v1" },
      deepseek: { apiKey: "test-direct-key", baseUrl: "https://direct.test", model: "direct-model" },
      anthropic: { apiKey: "", baseUrl: "https://api.anthropic.com", model: "claude" },
      openai: { apiKey: "", baseUrl: "https://api.openai.com", model: "gpt", apiMode: "responses" },
    },
    ...overrides,
  });
}

function liveLikeSeedance() {
  return {
    id: "bytedance/seedance-2.0-mini",
    name: "Seedance 2.0 Mini",
    description: "Fast text and image to video",
    architecture: {
      modality: "text+image->video",
      input_modalities: ["text", "image"],
      output_modalities: ["video"],
    },
    pricing: { prompt: "0", completion: "0", output_video_per_second: "0.04" },
    supported_parameters: ["prompt", "duration", "resolution", "aspect_ratio"],
    video_attributes: {
      min_duration_seconds: 3,
      max_duration_seconds: 15,
      resolutions: ["720p", "1080p"],
      aspect_ratios: ["16:9", "9:16"],
    },
  };
}

test("catalog keeps a curated text/video set and converts oFox USD prices to retail CNY", () => {
  const textModel = {
    id: "deepseek/deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    pricing: { prompt: "0.000001", completion: "0.000002" },
    supported_parameters: ["messages"],
  };
  const products = buildCatalogProducts({ data: [textModel, liveLikeSeedance()] }, {
    usdCny: 7.2,
    textMarkup: 1.25,
    mediaMarkup: 1.3,
    videoReserveMultiplier: 1.2,
  });
  assert.equal(products.length, 2);
  const text = products.find((item) => item.id === "deepseek-v4-flash");
  const video = products.find((item) => item.model.includes("seedance"));
  assert.equal(text.inputCnyPerMillion, 9);
  assert.equal(text.outputCnyPerMillion, 18);
  assert.equal(video.apiOnly, true);
  assert.equal(video.modality, "video");
  assert.equal(estimateVideoReserveMicros(video, 5, {
    usdCny: 7.2,
    mediaMarkup: 1.3,
    videoReserveMultiplier: 1.2,
  }), 2_246_400);
  assert.equal(actualVideoCostMicros({ usage: { video_cost: "0.1" } }, {
    usdCny: 7.2,
    mediaMarkup: 1.3,
  }), 936_000);
});

test("legacy products use oFox first, preserve agent usage, and fall back to the original direct provider", async () => {
  const config = configFor("provider");
  const calls = [];
  const ofoxClient = {
    async chat(body) {
      calls.push(body.model);
      return {
        model: body.model,
        choices: [{ message: { content: "oFox OK" } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      };
    },
    async responses() {
      return {};
    },
  };
  const agentRunner = {
    async run(options) {
      return {
        text: "Agent OK",
        model: options.model,
        usage: { inputTokens: 5, outputTokens: 4, totalTokens: 9 },
        cost: 0.0001,
        costKnown: true,
        steps: 2,
        stopReason: "completed",
      };
    },
  };
  const product = {
    id: "deepseek-v4-flash",
    provider: "deepseek",
    model: "deepseek/deepseek-v4-flash",
  };
  const gateway = new ProviderGateway(config, { ofoxClient, agentRunner });
  const normal = await gateway.complete({ product, messages: [{ role: "user", content: "ping" }] });
  assert.equal(normal.text, "oFox OK");
  assert.deepEqual(calls, [product.model]);
  const agent = await gateway.complete({
    product,
    messages: [{ role: "user", content: "time?" }],
    agent: true,
  });
  assert.equal(agent.text, "Agent OK");
  assert.equal(agent.agent.steps, 2);

  const unavailableOfox = {
    async chat() {
      throw Object.assign(new Error("temporary"), { status: 503 });
    },
    async responses() {
      return {};
    },
  };
  const fallback = new ProviderGateway(config, { ofoxClient: unavailableOfox, agentRunner });
  fallback.completeDeepSeek = async (directProduct) => ({
    text: "Direct OK",
    model: directProduct.model,
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const result = await fallback.complete({
    product,
    messages: [{ role: "user", content: "ping" }],
  });
  assert.equal(result.text, "Direct OK");
  assert.equal(result.model, "direct-model");
});

test("video service reserves once, polls a real-shaped result, settles once, and verifies webhooks", async (context) => {
  const config = configFor("video");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  config.ofoxWebhookSecret = "test_webhook_secret_123456789";
  const store = await new Store(config).init();
  const user = await store.ensureUser({ id: 42, first_name: "Owner" });
  const key = await store.createApiKey(user.id, "video-test");
  const videoProduct = mapOfoxModel(liveLikeSeedance(), config.pricing);
  await store.upsertCatalogModels([videoProduct], { source: "ofox" });
  let createCalls = 0;
  const client = {
    async createVideo(body) {
      createCalls += 1;
      assert.equal(body.model, videoProduct.model);
      return { id: "video_upstream_1", status: "queued", progress: 0 };
    },
    async getVideo() {
      return {
        id: "video_upstream_1",
        status: "completed",
        progress: 100,
        mirror_urls: ["https://cdn.example/video.mp4"],
        unsigned_urls: ["https://origin.example/video.mp4"],
        usage: { video_seconds: 5, video_cost: "0.1" },
      };
    },
    async cancelVideo() {
      return { id: "video_upstream_1", status: "cancelled" };
    },
  };
  const service = new VideoService({ store, client, config });
  const auth = await store.authenticateApiKey(key.key);
  const initialBalance = (await store.getUser(user.id)).balanceMicros;
  await assert.rejects(
    () => service.create({
      auth,
      body: { model: videoProduct.model, prompt: "Missing idempotency key", duration: 5 },
    }),
    (error) => error.status === 400 && error.code === "INVALID_IDEMPOTENCY_KEY",
  );
  assert.equal(createCalls, 0);
  const first = await service.create({
    auth,
    body: { model: videoProduct.model, prompt: "A blue bird", duration: 5 },
    idempotencyKey: "same-video-request",
  });
  assert.equal(first.status, "pending");
  assert.ok((await store.getUser(user.id)).balanceMicros < initialBalance);
  const duplicate = await service.create({
    auth,
    body: { model: videoProduct.model, prompt: "A blue bird", duration: 5 },
    idempotencyKey: "same-video-request",
  });
  assert.equal(duplicate.id, first.id);
  assert.equal(createCalls, 1);
  await assert.rejects(
    () => service.create({
      auth,
      body: { model: videoProduct.model, prompt: "A different request", duration: 5 },
      idempotencyKey: "same-video-request",
    }),
    (error) => error.status === 409 && error.code === "IDEMPOTENCY_CONFLICT",
  );
  await assert.rejects(
    () => service.create({
      auth,
      body: { model: videoProduct.model, prompt: "Fractional duration", duration: 4.5 },
      idempotencyKey: "fractional-duration",
    }),
    (error) => error.status === 400 && error.code === "INVALID_DURATION",
  );
  assert.equal(createCalls, 1);

  const completed = await service.get({ auth, id: first.id });
  assert.equal(completed.status, "completed");
  assert.equal(completed.output_url, "https://cdn.example/video.mp4");
  assert.equal(completed.billing.cost_micros_cny, 936_000);
  const settledBalance = (await store.getUser(user.id)).balanceMicros;
  assert.equal(settledBalance, initialBalance - 936_000);
  await service.get({ auth, id: first.id });
  assert.equal((await store.getUser(user.id)).balanceMicros, settledBalance);

  const payload = Buffer.from(JSON.stringify({ data: { id: "unknown", status: "completed" } }));
  const signature = createHmac("sha256", config.ofoxWebhookSecret).update(payload).digest("base64url");
  assert.equal((await service.receiveWebhook(payload, signature)).unknown, true);
  await assert.rejects(
    () => service.receiveWebhook(payload, "invalid"),
    (error) => error.status === 403 && error.code === "INVALID_WEBHOOK_SIGNATURE",
  );
});

test("ambiguous video creation retains the reservation and cannot be resubmitted or refunded", async (context) => {
  const config = configFor("video-ambiguous");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const user = await store.ensureUser({ id: 42, first_name: "Owner" });
  const key = await store.createApiKey(user.id, "video-ambiguous");
  const product = mapOfoxModel(liveLikeSeedance(), config.pricing);
  await store.upsertCatalogModels([product], { source: "ofox" });
  let createCalls = 0;
  const service = new VideoService({
    store,
    config,
    client: {
      async createVideo() {
        createCalls += 1;
        throw Object.assign(new Error("request timed out"), {
          code: "timeout",
          operation: "create_video",
        });
      },
      async getVideo() {
        throw new Error("A job without an upstream id must not be polled");
      },
    },
  });
  const auth = await store.authenticateApiKey(key.key);
  const initialBalance = (await store.getUser(user.id)).balanceMicros;
  let pendingError;
  await assert.rejects(
    () => service.create({
      auth,
      body: { model: product.model, prompt: "May have been accepted", duration: 5 },
      idempotencyKey: "ambiguous-create-1",
    }),
    (error) => {
      pendingError = error;
      return error.status === 503 &&
        error.code === "VIDEO_RECONCILIATION_PENDING" &&
        error.reconciliationRequired === true &&
        Boolean(error.videoId);
    },
  );
  const pending = await store.getVideoJob(pendingError.videoId);
  assert.equal(pending.status, "pending");
  assert.equal(pending.upstreamId, null);
  assert.equal(pending.settledAt, null);
  assert.match(pending.errorMessage, /manual reconciliation/);
  assert.equal((await store.getUser(user.id)).balanceMicros, initialBalance - pending.reservedMicros);

  const duplicate = await service.create({
    auth,
    body: { model: product.model, prompt: "May have been accepted", duration: 5 },
    idempotencyKey: "ambiguous-create-1",
  });
  assert.equal(duplicate.id, pending.id);
  assert.equal(duplicate.status, "pending");
  assert.equal(createCalls, 1);
  await assert.rejects(
    () => service.cancel({ auth, id: pending.id }),
    (error) => error.status === 409 && error.code === "VIDEO_RECONCILIATION_PENDING",
  );
  assert.equal((await store.getUser(user.id)).balanceMicros, initialBalance - pending.reservedMicros);
});

test("video reconciler retries transient polling failures and settles without a webhook or client poll", async (context) => {
  const config = configFor("video-reconciler");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const user = await store.ensureUser({ id: 42, first_name: "Owner" });
  const key = await store.createApiKey(user.id, "video-reconciler");
  const product = mapOfoxModel(liveLikeSeedance(), config.pricing);
  await store.upsertCatalogModels([product], { source: "ofox" });
  let getCalls = 0;
  const service = new VideoService({
    store,
    config,
    client: {
      async createVideo() {
        return { id: "video_reconciler_1", status: "pending", progress: 0 };
      },
      async getVideo() {
        getCalls += 1;
        if (getCalls === 1) throw Object.assign(new Error("temporary upstream failure"), { status: 503 });
        return {
          id: "video_reconciler_1",
          status: "completed",
          progress: 100,
          mirror_urls: ["https://cdn.example/reconciled.mp4"],
          usage: { video_seconds: 5, video_cost: "0.1" },
        };
      },
    },
  });
  const auth = await store.authenticateApiKey(key.key);
  const initialBalance = (await store.getUser(user.id)).balanceMicros;
  const created = await service.create({
    auth,
    body: { model: product.model, prompt: "Reconcile me", duration: 5 },
    idempotencyKey: "reconciler-create-1",
  });

  const firstPass = await service.reconcilePending({ requestGapMs: 0 });
  assert.deepEqual(firstPass, { scanned: 1, refreshed: 0, terminal: 0, failed: 1 });
  assert.equal((await store.getVideoJob(created.id)).status, "pending");
  const secondPass = await service.reconcilePending({ requestGapMs: 0 });
  assert.deepEqual(secondPass, { scanned: 1, refreshed: 1, terminal: 1, failed: 0 });
  const completed = await store.getVideoJob(created.id);
  assert.equal(completed.status, "completed");
  assert.equal(completed.outputUrl, "https://cdn.example/reconciled.mp4");
  assert.equal((await store.getUser(user.id)).balanceMicros, initialBalance - 936_000);
});

test("HTTP preferences persist locale and API chat rejects an API-only video model", async (context) => {
  const config = configFor("http", { mockProviders: true });
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  await store.upsertCatalogModels([mapOfoxModel(liveLikeSeedance(), config.pricing)]);
  const telegram = {
    async call(method) {
      if (method === "getMe") return { id: 1, username: "bot" };
      if (method === "getChatMember") return { status: "administrator", can_post_messages: true };
      throw new Error(`Unexpected Telegram method ${method}`);
    },
  };
  const unavailableVideoService = {
    async create() {
      throw Object.assign(new Error("Insufficient balance"), { code: "INSUFFICIENT_BALANCE" });
    },
    async listModels() {
      return [];
    },
  };
  const app = await createPlatformServer({
    config,
    store,
    telegram,
    ofoxClient: null,
    videoService: unavailableVideoService,
  });
  const address = await app.start({ startBot: false });
  context.after(() => app.stop());
  const base = `http://127.0.0.1:${address.port}`;
  const initData = signTelegramInitData({ id: 42, first_name: "Owner" }, token);
  const telegramHeaders = {
    "Content-Type": "application/json",
    "X-Telegram-Init-Data": initData,
  };
  const preference = await fetch(`${base}/api/preferences`, {
    method: "POST",
    headers: telegramHeaders,
    body: JSON.stringify({ locale: "ja" }),
  });
  assert.equal(preference.status, 200);
  assert.equal((await preference.json()).user.locale, "ja");
  const createdKey = await fetch(`${base}/api/keys`, {
    method: "POST",
    headers: telegramHeaders,
    body: JSON.stringify({ name: "video-reject" }),
  }).then((response) => response.json());
  const missingIdempotency = await fetch(`${base}/v1/videos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
    body: JSON.stringify({ model: "bytedance/seedance-2.0-mini", prompt: "test" }),
  });
  assert.equal(missingIdempotency.status, 400);
  assert.equal((await missingIdempotency.json()).code, "INVALID_IDEMPOTENCY_KEY");
  const rejected = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
    body: JSON.stringify({
      model: "bytedance/seedance-2.0-mini",
      messages: [{ role: "user", content: "make a video" }],
    }),
  });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /does not support text chat/);
  const insufficientVideo = await fetch(`${base}/v1/videos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${createdKey.key}`,
      "Idempotency-Key": "insufficient-video-balance",
    },
    body: JSON.stringify({ model: "bytedance/seedance-2.0-mini", prompt: "test" }),
  });
  assert.equal(insufficientVideo.status, 402);
  assert.equal((await insufficientVideo.json()).code, "INSUFFICIENT_BALANCE");
});

test("every Bot home action remains English even when the Mini App locale is Chinese", async (context) => {
  const config = configFor("bot-home", { mockProviders: true });
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const sent = [];
  const callbackAnswers = [];
  const telegram = {
    async call(method, body) {
      if (method === "sendMessage") {
        sent.push(body);
        return { message_id: sent.length };
      }
      if (method === "answerCallbackQuery") {
        callbackAnswers.push(body);
        return true;
      }
      throw new Error(`Unexpected Telegram method ${method}`);
    },
    async createTopupInvoiceLink() {
      return {
        link: "https://t.me/$english-invoice",
        pack: { id: "starter", label: "入门包", stars: 50, creditsMicros: 5_000_000 },
      };
    },
  };
  const service = new BotService({
    config,
    store,
    billing: { gateway: { isConfigured: () => true } },
    telegram,
  });
  await store.ensureUser({ id: 42, first_name: "Owner" });
  await store.setUserLocale(42, "zh-CN");
  await service.sendWelcome({
    message_id: 7,
    chat: { id: 42, type: "private" },
    from: { id: 42, first_name: "Owner" },
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^Welcome to Tele API Relay\./);
  const buttons = sent[0].reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((button) => button.text.includes("Choose model") && button.web_app.url.includes("page=models")));
  assert.ok(buttons.some((button) => button.text.includes("API keys") && button.web_app.url.includes("page=keys")));
  assert.ok(buttons.some((button) => button.text.includes("Developer docs") && button.web_app.url.includes("page=docs")));
  assert.ok(buttons.some((button) => button.text.includes("Language") && button.web_app.url.includes("page=language")));
  assert.equal(buttons.some((button) => button.callback_data?.startsWith("model:")), false);

  await service.handleMessage({
    message_id: 8,
    text: "/docs",
    chat: { id: 42, type: "private" },
    from: { id: 42, first_name: "Owner" },
  });

  const callback = (data, id) => service.handleCallback({
    id,
    data,
    from: { id: 42, first_name: "Owner" },
    message: { message_id: 7, chat: { id: 42, type: "private" } },
  });
  await callback("balance", "balance-callback");
  await callback("topup", "topup-callback");
  await callback("clear", "clear-callback");
  await callback("help", "help-callback");
  await callback("model:deepseek-v4-flash", "model-callback");
  await callback("pack:starter", "pack-callback");

  const botText = sent
    .flatMap((message) => [
      message.text,
      ...(message.reply_markup?.inline_keyboard?.flat().map((button) => button.text) || []),
    ])
    .filter(Boolean)
    .join("\n");
  const callbackText = callbackAnswers.map((answer) => answer.text || "").join("\n");
  assert.doesNotMatch(botText, /[\u3400-\u9fff]/);
  assert.doesNotMatch(callbackText, /[\u3400-\u9fff]/);
  assert.match(botText, /Balance:/);
  assert.match(botText, /Starter pack · 50 Stars/);
  assert.match(botText, /Conversation context cleared/);
  assert.match(botText, /Switched to DeepSeek V4 Flash/);
  assert.match(botText, /Open the Tele API Relay developer documentation/);
});

test("Bot receiveUpdate propagates queued processing failures to the webhook", async () => {
  const service = new BotService({
    config: configFor("bot-webhook-failure"),
    store: {},
    billing: {},
    telegram: {},
  });
  service.handleMessage = async () => {
    throw new Error("temporary payment database failure");
  };
  await assert.rejects(
    () => service.receiveUpdate({ message: { chat: { id: 42 }, successful_payment: {} } }),
    /temporary payment database failure/,
  );
});
