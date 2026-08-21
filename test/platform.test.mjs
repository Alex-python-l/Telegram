import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { resolve } from "node:path";
import test from "node:test";
import { BillingService } from "../src/billing.mjs";
import { loadConfig } from "../src/config.mjs";
import { getProviderTarget, ProviderGateway, resolveProviderEndpoint } from "../src/providers.mjs";
import { TOPUP_PACKS } from "../src/products.mjs";
import { Store } from "../src/store.mjs";
import { signTelegramInitData, verifyTelegramInitData } from "../src/telegram-auth.mjs";
import { createPlatformServer } from "../server.mjs";

const token = "123456:test_bot_token_for_local_tests";

function testConfig(name) {
  return loadConfig({
    projectEnvPath: resolve("test", "missing.env"),
    deepSeekEnvPath: resolve("test", "missing-deepseek.env"),
    telegramToken: token,
    ownerTelegramId: "42",
    dataPath: resolve("data", "test-" + name + "-" + process.pid + ".json"),
    mockProviders: true,
    port: 0,
    publicBaseUrl: "https://example.test",
    channelUrl: "https://t.me/example-channel",
    channelChatId: "-1001234567890",
  });
}

test("Telegram Mini App 签名可验证且篡改会失败", () => {
  const initData = signTelegramInitData({ id: 42, first_name: "Owner" }, token);
  const result = verifyTelegramInitData(initData, token);
  assert.equal(result.user.id, 42);
  assert.throws(
    () => verifyTelegramInitData(initData.replace("Owner", "Attacker"), token),
    /Invalid Telegram authentication signature/,
  );
});

test("Store 支持用户、API Key、计费和支付幂等", async (context) => {
  const config = testConfig("store");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const user = await store.ensureUser({ id: 42, first_name: "Owner" });
  assert.equal(user.role, "admin");
  const created = await store.createApiKey(user.id, "测试 Key");
  assert.match(created.key, /^relay_/);
  assert.equal((await store.authenticateApiKey(created.key)).user.id, "42");

  const gateway = new ProviderGateway(config);
  const billing = new BillingService({ store, gateway });
  const completion = await billing.complete({
    userId: user.id,
    productId: "deepseek-v4-flash",
    messages: [{ role: "user", content: "测试" }],
    source: "test",
  });
  assert.match(completion.text, /Preview response/);
  assert.ok(completion.usage.costMicros > 0);

  const pack = TOPUP_PACKS[0];
  const payment = {
    telegram_payment_charge_id: "tg-charge-1",
    provider_payment_charge_id: "",
    total_amount: pack.stars,
  };
  const first = await store.applyTelegramPayment(user.id, payment, pack);
  const second = await store.applyTelegramPayment(user.id, payment, pack);
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
});

test("Store 固定 oFox 产品模型且保留管理员手动覆盖", async (context) => {
  const config = testConfig("product-model-sync");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  config.providers.anthropic.model = "claude-config-v1";
  const initial = await new Store(config).init();
  assert.equal((await initial.getProduct("claude-sonnet")).model, "anthropic/claude-sonnet-4.6");

  const updatedConfig = testConfig("product-model-sync");
  updatedConfig.providers.anthropic.model = "claude-config-v2";
  const synchronized = await new Store(updatedConfig).init();
  assert.equal((await synchronized.getProduct("claude-sonnet")).model, "anthropic/claude-sonnet-4.6");

  await synchronized.updateProduct("claude-sonnet", { model: "claude-admin-choice" });
  const laterConfig = testConfig("product-model-sync");
  laterConfig.providers.anthropic.model = "claude-config-v3";
  const preserved = await new Store(laterConfig).init();
  assert.equal((await preserved.getProduct("claude-sonnet")).model, "claude-admin-choice");
});

test("Claude 与 OpenAI 双协议适配器使用正确接口并脱敏上游错误", async (context) => {
  assert.equal(
    resolveProviderEndpoint("https://gateway.example/v1", "/v1/messages"),
    "https://gateway.example/v1/messages",
  );
  const targetConfig = testConfig("provider-target");
  targetConfig.providers.openai.baseUrl = "https://gateway.example/v1";
  targetConfig.providers.openai.apiMode = "chat";
  assert.deepEqual(getProviderTarget(targetConfig, "openai", "gpt-test"), {
    host: "gateway.example",
    model: "gpt-test",
    protocol: "chat",
    target: "gateway.example|gpt-test|chat",
  });
  const requests = [];
  const upstream = createHttpServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ path: request.url, body });
    response.setHeader("Content-Type", "application/json");
    if (body.model === "force-auth-error") {
      response.statusCode = 401;
      response.end(JSON.stringify({ error: { message: "Incorrect key test-openai-secret" } }));
      return;
    }
    if (request.url === "/v1/messages") {
      response.end(
        JSON.stringify({
          model: body.model,
          content: [{ type: "text", text: "Claude OK" }],
          usage: { input_tokens: 3, output_tokens: 2 },
        }),
      );
      return;
    }
    if (request.url === "/v1/chat/completions") {
      response.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { content: "OpenAI chat OK" } }],
          usage: { prompt_tokens: 4, completion_tokens: 3 },
        }),
      );
      return;
    }
    if (request.url === "/v1/responses") {
      response.end(
        JSON.stringify({
          model: body.model,
          output_text: "OpenAI responses OK",
          usage: { input_tokens: 5, output_tokens: 4 },
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: { message: "unexpected path" } }));
  });
  await new Promise((resolveListen) => upstream.listen(0, "127.0.0.1", resolveListen));
  context.after(() => new Promise((resolveClose) => upstream.close(resolveClose)));
  const port = upstream.address().port;
  const config = testConfig("provider-adapters");
  config.mockProviders = false;
  config.providers.anthropic = {
    ...config.providers.anthropic,
    apiKey: "test-anthropic-key",
    baseUrl: `http://127.0.0.1:${port}/v1`,
  };
  config.providers.openai = {
    ...config.providers.openai,
    apiKey: "test-openai-secret",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiMode: "chat",
  };
  const gateway = new ProviderGateway(config);
  const messages = [{ role: "user", content: "ping" }];

  const claude = await gateway.complete({
    product: { provider: "anthropic", model: "claude-test" },
    messages,
  });
  assert.equal(claude.text, "Claude OK");

  const openAIChat = await gateway.complete({
    product: { provider: "openai", model: "gpt-chat-test" },
    messages,
  });
  assert.equal(openAIChat.text, "OpenAI chat OK");

  config.providers.openai.apiMode = "responses";
  const openAIResponses = await gateway.complete({
    product: { provider: "openai", model: "gpt-responses-test" },
    messages,
  });
  assert.equal(openAIResponses.text, "OpenAI responses OK");
  assert.deepEqual(
    requests.slice(0, 3).map((item) => item.path),
    ["/v1/messages", "/v1/chat/completions", "/v1/responses"],
  );

  await assert.rejects(
    () =>
      gateway.complete({
        product: { provider: "openai", model: "force-auth-error" },
        messages,
      }),
    (error) => error.status === 401 && /\[redacted\]/.test(error.message) && !/test-openai-secret/.test(error.message),
  );
});

test("Mini App、管理员和兼容网关端到端通过", async (context) => {
  const config = testConfig("http");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const fakeTelegram = {
    async createTopupInvoiceLink(userId, packId) {
      return {
        link: "https://t.me/$invoice-test",
        pack: TOPUP_PACKS.find((item) => item.id === packId),
        payload: String(userId),
      };
    },
    async call(method) {
      if (method === "getMe") return { id: 9001, username: "tele_api_relay_bot" };
      if (method === "getChatMember") {
        return { status: "administrator", can_post_messages: true };
      }
      if (method === "sendMessage") return { message_id: 1 };
      throw new Error("Unexpected Telegram method: " + method);
    },
  };
  const app = await createPlatformServer({ config, store, telegram: fakeTelegram });
  const address = await app.start({ startBot: false });
  context.after(() => app.stop());
  const base = "http://127.0.0.1:" + address.port;
  const initData = signTelegramInitData(
    { id: 42, first_name: "Owner", username: "owner" },
    token,
  );
  const headers = {
    "Content-Type": "application/json",
    "X-Telegram-Init-Data": initData,
  };

  const bootstrapResponse = await fetch(base + "/api/bootstrap", { headers });
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap = await bootstrapResponse.json();
  assert.equal(bootstrap.products.length, 3);
  assert.equal(bootstrap.user.role, "admin");

  const keyResponse = await fetch(base + "/api/keys", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "E2E" }),
  });
  assert.equal(keyResponse.status, 201);
  const key = await keyResponse.json();

  const modelsResponse = await fetch(base + "/v1/models", {
    headers: { Authorization: "Bearer " + key.key },
  });
  assert.equal(modelsResponse.status, 200);
  assert.equal((await modelsResponse.json()).data.length, 3);

  const completionResponse = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key.key,
    },
    body: JSON.stringify({
      model: "openai-fast",
      messages: [{ role: "user", content: "只回复测试" }],
    }),
  });
  assert.equal(completionResponse.status, 200);
  const completion = await completionResponse.json();
  assert.equal(completion.object, "chat.completion");
  assert.match(completion.choices[0].message.content, /Preview response/);
  assert.ok(completion.billing.cost_micros_cny > 0);
  assert.equal(completion.billing.unit, "credits");
  assert.equal(completion.billing.cost_micros, completion.billing.cost_micros_cny);
  assert.equal(completion.billing.balance_micros, completion.billing.balance_micros_cny);

  const adminResponse = await fetch(base + "/api/admin/overview", { headers });
  assert.equal(adminResponse.status, 200);
  const admin = await adminResponse.json();
  assert.equal(admin.metrics.users, 1);
  assert.equal(admin.channelIntegration.membership, "administrator");
  assert.equal(admin.channelIntegration.canPost, true);
  assert.equal(admin.providerDiagnostics.length, 4);
  assert.equal(
    admin.providerDiagnostics.find((item) => item.provider === "openai").status,
    "not_tested",
  );

  const providerTestResponse = await fetch(base + "/api/admin/providers/openai/test", {
    method: "POST",
    headers,
  });
  assert.equal(providerTestResponse.status, 200);
  const providerTest = await providerTestResponse.json();
  assert.equal(providerTest.ok, true);
  assert.equal(providerTest.check.success, true);

  const checkedAdminResponse = await fetch(base + "/api/admin/overview", { headers });
  const checkedAdmin = await checkedAdminResponse.json();
  assert.equal(
    checkedAdmin.providerDiagnostics.find((item) => item.provider === "openai").status,
    "verified",
  );

  const changeModelResponse = await fetch(base + "/api/admin/products/openai-fast", {
    method: "PUT",
    headers,
    body: JSON.stringify({ model: "openai-mock-next" }),
  });
  assert.equal(changeModelResponse.status, 200);
  const staleCheckOverviewResponse = await fetch(base + "/api/admin/overview", { headers });
  const staleCheckOverview = await staleCheckOverviewResponse.json();
  assert.equal(
    staleCheckOverview.providerDiagnostics.find((item) => item.provider === "openai").status,
    "not_tested",
  );

  const channelPostResponse = await fetch(base + "/api/admin/channel/post", {
    method: "POST",
    headers,
    body: JSON.stringify({ text: "频道 E2E 测试" }),
  });
  assert.equal(channelPostResponse.status, 201);
  assert.equal((await channelPostResponse.json()).messageId, 1);

  const miniAppResponse = await fetch(base + "/");
  assert.equal(miniAppResponse.status, 200);
  assert.match(await miniAppResponse.text(), /channelIntegrationStatus/);
  const miniAppScriptResponse = await fetch(base + "/app.js");
  assert.equal(miniAppScriptResponse.status, 200);
  assert.match(await miniAppScriptResponse.text(), /data-test-provider/);

  const invoiceResponse = await fetch(base + "/api/topups/invoice", {
    method: "POST",
    headers,
    body: JSON.stringify({ packId: "starter" }),
  });
  assert.equal(invoiceResponse.status, 201);
  assert.match((await invoiceResponse.json()).link, /^https:\/\/t\.me\//);
});

test("频道未授权时返回可诊断状态并阻止自动发布", async (context) => {
  const config = testConfig("channel-permission");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const fakeTelegram = {
    async call(method) {
      if (method === "getMe") return { id: 9001, username: "tele_api_relay_bot" };
      if (method === "getChatMember" || method === "sendMessage") {
        throw new Error("Telegram " + method + " failed: Bad Request: chat not found");
      }
      throw new Error("Unexpected Telegram method: " + method);
    },
  };
  const app = await createPlatformServer({ config, store, telegram: fakeTelegram });
  const address = await app.start({ startBot: false });
  context.after(() => app.stop());
  const base = "http://127.0.0.1:" + address.port;
  const initData = signTelegramInitData({ id: 42, first_name: "Owner" }, token);
  const headers = {
    "Content-Type": "application/json",
    "X-Telegram-Init-Data": initData,
  };

  const overviewResponse = await fetch(base + "/api/admin/overview", { headers });
  assert.equal(overviewResponse.status, 200);
  const overview = await overviewResponse.json();
  assert.equal(overview.channelIntegration.membership, "not_connected");
  assert.equal(overview.channelIntegration.canPost, false);

  const postResponse = await fetch(base + "/api/admin/channel/post", {
    method: "POST",
    headers,
    body: JSON.stringify({ text: "不会被发送" }),
  });
  assert.equal(postResponse.status, 409);
  const body = await postResponse.json();
  assert.equal(body.code, "CHANNEL_BOT_NOT_ADMIN");
  assert.match(body.error, /channel administrator/);
});

test("Webhook 仅接受正确 Secret Token 并把更新交给 Bot", async (context) => {
  const config = testConfig("webhook");
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  config.telegramUpdateMode = "webhook";
  config.telegramWebhookPath = "/telegram/webhook/random-path";
  config.telegramWebhookSecret = "test_webhook_secret_1234567890";
  const store = await new Store(config).init();
  const received = [];
  let failNext = true;
  const fakeBot = {
    async receiveUpdate(update) {
      received.push(update);
      if (update.update_id === 3 && failNext) {
        failNext = false;
        throw new Error("transient bot failure");
      }
    },
  };
  const app = await createPlatformServer({ config, store, bot: fakeBot });
  const address = await app.start({ startBot: false });
  context.after(() => app.stop());
  const url = `http://127.0.0.1:${address.port}${config.telegramWebhookPath}`;

  const wrongSecretResponse = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": "wrong",
    },
    body: JSON.stringify({ update_id: 1 }),
  });
  assert.equal(wrongSecretResponse.status, 403);
  assert.equal(received.length, 0);

  const acceptedResponse = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": config.telegramWebhookSecret,
    },
    body: JSON.stringify({ update_id: 2, message: { message_id: 9 } }),
  });
  assert.equal(acceptedResponse.status, 200);
  assert.deepEqual(received, [{ update_id: 2, message: { message_id: 9 } }]);

  const retryBody = JSON.stringify({ update_id: 3, message: { message_id: 10 } });
  const failedResponse = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": config.telegramWebhookSecret,
    },
    body: retryBody,
  });
  assert.equal(failedResponse.status, 500);
  const retriedResponse = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": config.telegramWebhookSecret,
    },
    body: retryBody,
  });
  assert.equal(retriedResponse.status, 200, "failed update claims must be released for Telegram retry");
  assert.equal(received.filter((update) => update.update_id === 3).length, 2);

  const getResponse = await fetch(url);
  assert.equal(getResponse.status, 405);
});
