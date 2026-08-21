import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BillingService } from "./src/billing.mjs";
import { buildCatalogProducts } from "./src/catalog.mjs";
import { getConfigurationStatus, loadConfig } from "./src/config.mjs";
import { OfoxClient } from "./src/ofox-client.mjs";
import { getProviderTarget, ProviderGateway } from "./src/providers.mjs";
import { isTextProduct, isVideoProduct, publicProduct, TOPUP_PACKS } from "./src/products.mjs";
import { refundTelegramPayment } from "./src/payments.mjs";
import { createStore } from "./src/store.mjs";
import { TelegramClient } from "./src/telegram-client.mjs";
import { verifyTelegramInitData } from "./src/telegram-auth.mjs";
import { VideoService } from "./src/video-service.mjs";
import { BotService } from "./bot.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicFiles = new Set([
  "index.html",
  "styles.css",
  "app.js",
  "src/i18n.mjs",
  "src/docs-content.mjs",
  "src/model-discovery.mjs",
]);
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function json(response, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  response.end(body);
}

async function readBody(request, maxBytes = 256_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error("Request body is too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, maxBytes = 256_000) {
  const raw = await readBody(request, maxBytes);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

function providerConfigured(config, provider, product, gateway) {
  return gateway?.isConfigured
    ? gateway.isConfigured(provider, product)
    : config.mockProviders || Boolean(config.providers[provider]?.apiKey);
}

async function safeProducts(store, config, gateway) {
  return (await store.listProducts())
    .map((product) =>
      publicProduct(product, providerConfigured(config, product.provider, product, gateway)),
    );
}

function publicDocsModel(product) {
  const video = isVideoProduct(product) ? product.inputSchema?.videoAttributes || null : null;
  return {
    id: product.id,
    name: product.name,
    shortName: product.shortName,
    provider: product.provider,
    modality: product.modality || "text->text",
    inputModalities: product.inputModalities || ["text"],
    outputModalities: product.outputModalities || ["text"],
    apiOnly: Boolean(product.apiOnly),
    category: product.category || "general",
    pricing: {
      unit: "credits",
      inputPerMillion: Number(product.inputCreditsPerMillion || 0),
      outputPerMillion: Number(product.outputCreditsPerMillion || 0),
      videoUsageBased: Boolean(product.upstreamPricing?.output_video_per_second),
    },
    ...(video ? { videoAttributes: video } : {}),
  };
}

function getBearer(request) {
  const header = request.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || "";
}

function getIdempotencyKey(request) {
  const value = request.headers["idempotency-key"];
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,128}$/.test(value)) {
    throw Object.assign(
      new Error("Idempotency-Key is required and must contain 1 to 128 visible ASCII characters"),
      { status: 400, code: "INVALID_IDEMPOTENCY_KEY" },
    );
  }
  return value;
}

function safeSecretEqual(received, expected) {
  const left = Buffer.from(String(received || ""));
  const right = Buffer.from(String(expected || ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function businessStatus(error) {
  const code = String(error?.code || "");
  if (code === "INSUFFICIENT_BALANCE") return 402;
  if (["USER_NOT_FOUND", "VIDEO_JOB_NOT_FOUND"].includes(code)) return 404;
  if (["API_KEY_NOT_FOUND", "API_KEY_REQUIRED"].includes(code)) return 401;
  if (
    [
      "IDEMPOTENCY_CONFLICT",
      "VIDEO_JOB_CONFLICT",
      "INVALID_VIDEO_JOB_TRANSITION",
      "USAGE_RESERVATION_CLOSED",
    ].includes(code)
  ) return 409;
  if (["PROVIDER_UNAVAILABLE", "OFOX_UNAVAILABLE", "BILLING_FINALIZATION_PENDING"].includes(code)) {
    return 503;
  }
  if (
    code.startsWith("INVALID_") ||
    ["VIDEO_MODEL_REQUIRED", "VIDEO_MODEL_UNAVAILABLE", "PRODUCT_DISABLED"].includes(code)
  ) return 400;
  return 0;
}

export async function createPlatformServer(options = {}) {
  const config = options.config || loadConfig();
  const store = options.store || (await createStore(config));
  const ofoxClient =
    options.ofoxClient !== undefined
      ? options.ofoxClient
      : config.providers.ofox?.apiKey
        ? new OfoxClient({
            apiKey: config.providers.ofox.apiKey,
            baseUrl: config.providers.ofox.baseUrl,
          })
        : null;
  const gateway = options.gateway || new ProviderGateway(config, { ofoxClient });
  const billing = options.billing || new BillingService({ store, gateway });
  const videoService =
    options.videoService || (ofoxClient ? new VideoService({ store, client: ofoxClient, config }) : null);
  const telegram = options.telegram || new TelegramClient(config.telegramToken);
  let bot = options.bot || null;

  async function authenticateMiniApp(request) {
    const initData = request.headers["x-telegram-init-data"];
    const verified = verifyTelegramInitData(String(initData || ""), config.telegramToken, {
      maxAgeSeconds: config.telegramAuthMaxAgeSeconds,
    });
    return store.ensureUser(verified.user);
  }

  async function requireAdmin(request) {
    const user = await authenticateMiniApp(request);
    if (user.role !== "admin") throw Object.assign(new Error("Administrator access is required"), { status: 403 });
    return user;
  }

  async function syncOfoxCatalog() {
    if (!ofoxClient || typeof store.upsertCatalogModels !== "function") {
      throw Object.assign(new Error("The oFox model catalog is not configured"), {
        status: 503,
        code: "OFOX_UNAVAILABLE",
      });
    }
    const payload = await ofoxClient.listModels();
    const products = buildCatalogProducts(payload, config.pricing);
    const result = await store.upsertCatalogModels(products, { source: "ofox" });
    return { source: "ofox", discovered: products.length, result };
  }

  async function getChannelIntegrationStatus() {
    const status = {
      configured: Boolean(config.channelChatId),
      channelUrl: config.channelUrl || "",
      addBotUrl: "https://t.me/tele_api_relay_bot?startchannel&admin=post_messages",
      membership: config.channelChatId ? "not_connected" : "not_configured",
      botAdmin: false,
      canPost: false,
    };
    if (!config.telegramToken || !config.channelChatId) return status;

    try {
      const me = await telegram.call("getMe", {}, 10_000);
      const member = await telegram.call(
        "getChatMember",
        { chat_id: config.channelChatId, user_id: me.id },
        10_000,
      );
      const botAdmin = member.status === "administrator" || member.status === "creator";
      return {
        ...status,
        membership: member.status || "unknown",
        botAdmin,
        canPost: botAdmin && member.can_post_messages !== false,
      };
    } catch (error) {
      const detail = String(error?.message || "");
      return {
        ...status,
        membership: /chat not found|participant_id_invalid/i.test(detail)
          ? "not_connected"
          : "check_failed",
      };
    }
  }

  async function getProviderDiagnostics() {
    const checks = await store.getProviderChecks();
    const products = await store.listProducts();
    return Object.entries(config.providers).map(([provider, settings]) => {
      const check = checks[provider] || null;
      const product = products.find((item) => item.provider === provider);
      const configured = product
        ? gateway.isConfigured(provider, product)
        : config.mockProviders || Boolean(settings?.apiKey);
      const model = product?.model || settings?.model || "";
      const { host, protocol, target } = getProviderTarget(config, provider, model);
      const currentCheck = check?.target === target ? check : null;
      return {
        provider,
        configured,
        status: !configured
          ? "not_configured"
          : currentCheck?.success
            ? "verified"
            : currentCheck
              ? "failed"
              : "not_tested",
        host,
        model,
        protocol,
        lastCheck: check,
        target,
      };
    });
  }

  async function handleApi(request, response, url) {
    if (url.pathname === config.telegramWebhookPath) {
      if (request.method !== "POST") {
        json(response, 405, { error: "Method not allowed" }, { Allow: "POST" });
        return true;
      }
      if (config.telegramUpdateMode !== "webhook") {
        json(response, 404, { error: "Not found" });
        return true;
      }
      if (
        !safeSecretEqual(
          request.headers["x-telegram-bot-api-secret-token"],
          config.telegramWebhookSecret,
        )
      ) {
        json(response, 403, { error: "Invalid webhook secret" });
        return true;
      }
      if (!bot?.receiveUpdate) {
        json(response, 503, { error: "The Bot is not ready" });
        return true;
      }
      const update = await readJson(request, 1_000_000);
      if (!(await store.claimTelegramUpdate(update.update_id))) {
        json(response, 200, { ok: true, duplicate: true });
        return true;
      }
      try {
        await bot.receiveUpdate(update);
      } catch (error) {
        await store.releaseTelegramUpdate(update.update_id).catch(() => undefined);
        throw error;
      }
      json(response, 200, { ok: true });
      return true;
    }

    if (url.pathname === "/webhooks/ofox/videos") {
      if (request.method !== "POST") {
        json(response, 405, { error: "Method not allowed" }, { Allow: "POST" });
        return true;
      }
      if (!videoService) {
        json(response, 503, { error: "oFox video service is unavailable" });
        return true;
      }
      const rawBody = await readBody(request, 1_000_000);
      const result = await videoService.receiveWebhook(
        rawBody,
        request.headers["x-ofox-signature"],
      );
      json(response, 200, result);
      return true;
    }

    if (request.method === "OPTIONS" && url.pathname.startsWith("/v1/")) {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      });
      response.end();
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      json(response, 200, {
        ok: true,
        service: "Tele API Relay",
        configuration: getConfigurationStatus(config),
        products: (await safeProducts(store, config, gateway)).map(({ id, name, available }) => ({
          id,
          name,
          available,
        })),
      });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/public/docs") {
      const products = (await safeProducts(store, config, gateway))
        .filter((product) => product.available && (isTextProduct(product) || isVideoProduct(product)))
        .map(publicDocsModel);
      json(response, 200, {
        service: "Tele API Relay",
        apiBase: config.publicBaseUrl ? `${config.publicBaseUrl}/v1` : "/v1",
        botUrl: "https://t.me/tele_api_relay_bot",
        products,
      });
      return true;
    }

    if (url.pathname === "/api/bootstrap" && request.method === "GET") {
      const user = await authenticateMiniApp(request);
      json(response, 200, {
        ...(await store.getDashboard(user.id)),
        products: await safeProducts(store, config, gateway),
        topupPacks: TOPUP_PACKS,
        links: {
          channel: config.channelUrl,
          bot: "https://t.me/tele_api_relay_bot",
          gateway: config.publicBaseUrl ? `${config.publicBaseUrl}/v1` : "/v1",
        },
      });
      return true;
    }

    if (url.pathname === "/api/selection" && request.method === "POST") {
      const user = await authenticateMiniApp(request);
      const body = await readJson(request);
      const product = (await safeProducts(store, config, gateway)).find((item) => item.id === body.productId);
      if (!product?.available || !isTextProduct(product)) {
        throw Object.assign(new Error("This product cannot be used for Bot conversations"), { status: 400 });
      }
      await store.selectProduct(user.id, product.id);
      json(response, 200, await store.getDashboard(user.id));
      return true;
    }

    if (url.pathname === "/api/preferences" && request.method === "POST") {
      const user = await authenticateMiniApp(request);
      const body = await readJson(request);
      const locale = String(body.locale || "");
      if (!["en", "zh-CN", "ja", "ru"].includes(locale)) {
        throw Object.assign(new Error("Unsupported language"), { status: 400, code: "INVALID_LOCALE" });
      }
      if (typeof store.setUserLocale !== "function") {
        throw Object.assign(new Error("Language preferences are temporarily unavailable"), { status: 503 });
      }
      await store.setUserLocale(user.id, locale);
      json(response, 200, await store.getDashboard(user.id));
      return true;
    }

    if (url.pathname === "/api/playground/chat" && request.method === "POST") {
      const user = await authenticateMiniApp(request);
      const body = await readJson(request, 64_000);
      const prompt = String(body.prompt || "").trim();
      if (!prompt || prompt.length > 8_000) {
        throw Object.assign(new Error("Prompt is required and must not exceed 8000 characters"), {
          status: 400,
          code: "INVALID_PROMPT",
        });
      }
      const requestedMaxTokens = body.maxTokens === undefined ? 800 : Number(body.maxTokens);
      if (!Number.isFinite(requestedMaxTokens) || requestedMaxTokens < 1) {
        throw Object.assign(new Error("maxTokens must be a positive number"), {
          status: 400,
          code: "INVALID_MAX_TOKENS",
        });
      }
      const products = await safeProducts(store, config, gateway);
      const requested = String(body.productId || user.selectedProductId || "");
      const product = products.find((item) => item.id === requested || item.model === requested);
      if (!product?.available || !isTextProduct(product) || product.apiOnly) {
        throw Object.assign(new Error("The requested model is not available in Playground"), {
          status: 400,
          code: "PLAYGROUND_MODEL_UNAVAILABLE",
        });
      }
      const result = await billing.complete({
        userId: user.id,
        productId: product.id,
        messages: [{ role: "user", content: prompt }],
        source: "playground",
        maxOutputTokens: Math.min(Math.floor(requestedMaxTokens), 2_000),
      });
      json(response, 200, {
        id: result.usage.id,
        model: product.id,
        output: result.text,
        usage: {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        },
        billing: {
          unit: "credits",
          costMicros: result.usage.costMicros,
          balanceMicros: result.balanceMicros,
        },
      });
      return true;
    }

    if (url.pathname === "/api/keys" && request.method === "POST") {
      const user = await authenticateMiniApp(request);
      const body = await readJson(request);
      const created = await store.createApiKey(user.id, body.name);
      json(response, 201, created);
      return true;
    }

    const keyMatch = url.pathname.match(/^\/api\/keys\/([^/]+)$/);
    if (keyMatch && request.method === "DELETE") {
      const user = await authenticateMiniApp(request);
      const revoked = await store.revokeApiKey(user.id, decodeURIComponent(keyMatch[1]));
      json(response, 200, revoked);
      return true;
    }

    if (url.pathname === "/api/topups/invoice" && request.method === "POST") {
      const user = await authenticateMiniApp(request);
      const body = await readJson(request);
      const invoice = await telegram.createTopupInvoiceLink(user.id, body.packId);
      json(response, 201, { link: invoice.link, pack: invoice.pack });
      return true;
    }

    if (url.pathname === "/api/admin/overview" && request.method === "GET") {
      await requireAdmin(request);
      json(response, 200, {
        ...(await store.getAdminOverview()),
        products: await safeProducts(store, config, gateway),
        configuration: getConfigurationStatus(config),
        providerDiagnostics: await getProviderDiagnostics(),
        channelIntegration: await getChannelIntegrationStatus(),
      });
      return true;
    }

    if (url.pathname === "/api/admin/catalog" && request.method === "GET") {
      await requireAdmin(request);
      const products =
        typeof store.listCatalogModels === "function"
          ? await store.listCatalogModels({ source: "ofox" })
          : (await store.listProducts()).filter((item) => item.catalogSource === "ofox");
      json(response, 200, { source: "ofox", products });
      return true;
    }

    if (url.pathname === "/api/admin/catalog/sync" && request.method === "POST") {
      await requireAdmin(request);
      json(response, 200, await syncOfoxCatalog());
      return true;
    }

    const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/balance$/);
    if (adminUserMatch && request.method === "POST") {
      const admin = await requireAdmin(request);
      const body = await readJson(request);
      const amountCredits = Number(body.amountCredits ?? body.amountCny);
      if (!Number.isFinite(amountCredits) || Math.abs(amountCredits) > 10_000) {
        throw Object.assign(new Error("Invalid credit adjustment amount"), { status: 400 });
      }
      const updated = await store.adjustBalance(
        decodeURIComponent(adminUserMatch[1]),
        Math.round(amountCredits * 1_000_000),
        { note: `Admin ${admin.id}: ${body.note || "manual credit adjustment"}`, actorId: admin.id },
      );
      json(response, 200, updated);
      return true;
    }

    const productMatch = url.pathname.match(/^\/api\/admin\/products\/([^/]+)$/);
    if (productMatch && request.method === "PUT") {
      const admin = await requireAdmin(request);
      const body = await readJson(request);
      const updated = await store.updateProduct(decodeURIComponent(productMatch[1]), body, {
        actorId: admin.id,
      });
      json(
        response,
        200,
        publicProduct(
          updated,
          providerConfigured(config, updated.provider, updated, gateway),
        ),
      );
      return true;
    }

    const paymentRefundMatch = url.pathname.match(/^\/api\/admin\/payments\/([^/]+)\/refund$/);
    if (paymentRefundMatch && request.method === "POST") {
      const admin = await requireAdmin(request);
      const result = await refundTelegramPayment({
        store,
        telegram,
        paymentId: decodeURIComponent(paymentRefundMatch[1]),
        actorId: admin.id,
      });
      json(response, 200, result);
      return true;
    }

    const providerTestMatch = url.pathname.match(
      /^\/api\/admin\/providers\/(ofox|deepseek|anthropic|openai)\/test$/,
    );
    if (providerTestMatch && request.method === "POST") {
      await requireAdmin(request);
      const provider = providerTestMatch[1];
      const product = (await store.listProducts()).find((item) => item.provider === provider);
      if (!product || !providerConfigured(config, provider, product, gateway)) {
        throw Object.assign(new Error("This provider does not have an API key configured"), { status: 400 });
      }
      const startedAt = Date.now();
      const diagnostics = (await getProviderDiagnostics()).find((item) => item.provider === provider);
      try {
        const result = await gateway.complete({
          product,
          messages: [{ role: "user", content: "Reply with only: OK" }],
          userId: config.ownerTelegramId,
          maxOutputTokens: 16,
        });
        const check = await store.recordProviderCheck(provider, {
          success: true,
          model: result.model || product.model,
          message: "Live request succeeded",
          target: diagnostics.target,
          latencyMs: Date.now() - startedAt,
        });
        json(response, 200, { ok: true, check });
      } catch (error) {
        await store.recordProviderCheck(provider, {
          success: false,
          model: product.model,
          message: error?.message || "Upstream test failed",
          target: diagnostics.target,
          latencyMs: Date.now() - startedAt,
        });
        throw Object.assign(new Error(error?.message || "Upstream test failed"), {
          status: 502,
          code: "PROVIDER_TEST_FAILED",
        });
      }
      return true;
    }

    if (url.pathname === "/api/admin/channel/post" && request.method === "POST") {
      const admin = await requireAdmin(request);
      if (!config.channelChatId) {
        throw Object.assign(new Error("The channel chat ID is not configured"), { status: 400 });
      }
      const body = await readJson(request);
      const text = String(body.text || "").trim().slice(0, 3500);
      if (!text) throw Object.assign(new Error("The channel post cannot be empty"), { status: 400 });
      let result;
      try {
        result = await telegram.call("sendMessage", {
          chat_id: config.channelChatId,
          text,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "Open Tele API Relay",
                  url: "https://t.me/tele_api_relay_bot?start=channel",
                },
              ],
            ],
          },
        });
      } catch (error) {
        if (/chat not found|not enough rights|administrator/i.test(String(error?.message || ""))) {
          throw Object.assign(
            new Error("The Bot cannot post to the channel. Add @tele_api_relay_bot as a channel administrator"),
            { status: 409, code: "CHANNEL_BOT_NOT_ADMIN" },
          );
        }
        throw error;
      }
      await store.recordAudit(admin.id, "channel.post", "channel", config.channelChatId, {
        messageId: result.message_id,
      });
      json(response, 201, { messageId: result.message_id });
      return true;
    }

    if (url.pathname === "/v1/models" && request.method === "GET") {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("Invalid API key"), { status: 401 });
      json(
        response,
        200,
        {
          object: "list",
          data: (await safeProducts(store, config, gateway))
            .filter((product) => product.available)
            .map((product) => ({
              id: product.id,
              object: "model",
              owned_by: "tele-api-relay",
              provider: product.provider,
              upstream_model: product.model,
              modality: product.modality || "text->text",
              input_modalities: product.inputModalities || ["text"],
              output_modalities: product.outputModalities || ["text"],
              api_only: Boolean(product.apiOnly),
              category: product.category || "general",
              pricing: {
                unit: "credits",
                input_per_million: product.inputCreditsPerMillion,
                output_per_million: product.outputCreditsPerMillion,
                // Deprecated compatibility aliases. New clients should use
                // the generic credit fields above.
                input_cny_per_million: product.inputCnyPerMillion,
                output_cny_per_million: product.outputCnyPerMillion,
                ...(product.upstreamPricing?.output_video_per_second
                  ? {
                      upstream_video_usd_per_second:
                        product.upstreamPricing.output_video_per_second,
                    }
                  : {}),
              },
            })),
        },
        { "Access-Control-Allow-Origin": "*" },
      );
      return true;
    }

    if (url.pathname === "/v1/videos/models" && request.method === "GET") {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("Invalid API key"), { status: 401 });
      if (!videoService) {
        throw Object.assign(new Error("The oFox video service is not configured"), {
          status: 503,
          code: "OFOX_UNAVAILABLE",
        });
      }
      json(response, 200, {
        object: "list",
        data: (await videoService.listModels()).map((product) => ({
          id: product.model,
          object: "model",
          owned_by: "tele-api-relay",
          product_id: product.id,
          modality: product.modality,
          video_attributes: product.inputSchema?.videoAttributes || null,
        })),
      }, { "Access-Control-Allow-Origin": "*" });
      return true;
    }

    if (url.pathname === "/v1/videos" && request.method === "POST") {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("Invalid API key"), { status: 401 });
      if (!videoService) {
        throw Object.assign(new Error("The oFox video service is not configured"), {
          status: 503,
          code: "OFOX_UNAVAILABLE",
        });
      }
      const idempotencyKey = getIdempotencyKey(request);
      const body = await readJson(request, 2_000_000);
      const video = await videoService.create({
        auth,
        body,
        idempotencyKey,
      });
      json(response, 202, video, { "Access-Control-Allow-Origin": "*" });
      return true;
    }

    const videoMatch = url.pathname.match(/^\/v1\/videos\/([^/]+)$/);
    if (videoMatch && (request.method === "GET" || request.method === "DELETE")) {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("Invalid API key"), { status: 401 });
      if (!videoService) {
        throw Object.assign(new Error("The oFox video service is not configured"), {
          status: 503,
          code: "OFOX_UNAVAILABLE",
        });
      }
      const id = decodeURIComponent(videoMatch[1]);
      const video =
        request.method === "DELETE"
          ? await videoService.cancel({ auth, id })
          : await videoService.get({ auth, id });
      json(response, 200, video, { "Access-Control-Allow-Origin": "*" });
      return true;
    }

    if (
      ["/v1/chat/completions", "/v1/agent/chat/completions"].includes(url.pathname) &&
      request.method === "POST"
    ) {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("Invalid API key"), { status: 401 });
      const body = await readJson(request, 1_000_000);
      if (body.stream) throw Object.assign(new Error("Streaming is not supported yet"), { status: 400 });
      const products = await safeProducts(store, config, gateway);
      const requested = String(body.model || auth.user.selectedProductId);
      const product = products.find(
        (item) => item.id === requested || item.model === requested || item.shortName === requested,
      );
      if (!product?.available || !isTextProduct(product)) {
        throw Object.assign(new Error("The requested model does not support text chat"), { status: 400 });
      }
      const result = await billing.complete({
        userId: auth.user.id,
        productId: product.id,
        messages: body.messages,
        source: "api",
        maxOutputTokens: Math.min(Math.max(Number(body.max_tokens || 1400), 1), 8000),
        agent: url.pathname === "/v1/agent/chat/completions",
      });
      json(
        response,
        200,
        {
          id: `chatcmpl_${result.usage.id.replaceAll("-", "")}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: product.id,
          choices: [
            { index: 0, message: { role: "assistant", content: result.text }, finish_reason: "stop" },
          ],
          usage: {
            prompt_tokens: result.usage.inputTokens,
            completion_tokens: result.usage.outputTokens,
            total_tokens: result.usage.inputTokens + result.usage.outputTokens,
          },
          billing: {
            unit: "credits",
            cost_micros: result.usage.costMicros,
            balance_micros: result.balanceMicros,
            cost_micros_cny: result.usage.costMicros,
            balance_micros_cny: result.balanceMicros,
          },
        },
        { "Access-Control-Allow-Origin": "*" },
      );
      return true;
    }

    return false;
  }

  async function handleStatic(request, response, url) {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    const relativePath = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const target = resolve(root, relativePath);
    const normalizedRoot = `${resolve(root)}${sep}`.toLowerCase();
    if (!publicFiles.has(relativePath) || !target.toLowerCase().startsWith(normalizedRoot)) return false;
    try {
      const fileStat = await stat(target);
      if (!fileStat.isFile()) return false;
      response.writeHead(200, {
        "Content-Type": mimeTypes[extname(target)] || "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
        "X-Content-Type-Options": "nosniff",
      });
      if (request.method === "HEAD") response.end();
      else createReadStream(target).pipe(response);
      return true;
    } catch {
      return false;
    }
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", `http://${request.headers.host || config.host}`);
    try {
      if (await handleApi(request, response, url)) return;
      if (await handleStatic(request, response, url)) return;
      json(response, 404, { error: "Not found" });
    } catch (error) {
      const status =
        error?.status ||
        businessStatus(error) ||
        (/Telegram (?:authentication|signature|user data)/i.test(String(error?.message || "")) ? 401 : 500);
      if (status >= 500) console.error("[server] 请求失败：", error?.message || error);
      json(response, status, {
        error: error?.message || "Server error",
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.videoId ? { video_id: error.videoId } : {}),
        ...(error?.upstreamId ? { upstream_id: error.upstreamId } : {}),
        ...(error?.reconciliationRequired ? { reconciliation_required: true } : {}),
      });
    }
  });

  return {
    config,
    store,
    gateway,
    billing,
    ofoxClient,
    videoService,
    telegram,
    server,
    async start({ startBot = true } = {}) {
      await new Promise((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, resolvePromise);
      });
      if (ofoxClient && typeof store.upsertCatalogModels === "function") {
        void syncOfoxCatalog().catch((error) => {
          console.warn("[catalog] oFox 模型目录同步失败：", error?.message || error);
        });
      }
      if (typeof videoService?.startReconciler === "function") {
        videoService.startReconciler({
          intervalMs: config.videoReconcileIntervalMs,
          staleMs: config.videoReconcileStaleMs,
          limit: config.videoReconcileBatchSize,
          requestGapMs: config.videoReconcileRequestGapMs,
        });
      }
      if (startBot && config.telegramToken) {
        bot ||= new BotService({ config, store, billing, telegram });
        await bot.start();
      }
      return server.address();
    },
    async stop() {
      if (typeof bot?.stop === "function") await bot.stop();
      if (typeof videoService?.stopReconciler === "function") await videoService.stopReconciler();
      if (server.listening) {
        await new Promise((resolvePromise) => server.close(resolvePromise));
      }
      if (!options.store && typeof store?.close === "function") await store.close();
    },
  };
}

async function main() {
  const app = await createPlatformServer();
  const address = await app.start();
  const port = typeof address === "object" ? address.port : app.config.port;
  console.log(`[platform] 控制台：http://${app.config.host}:${port}`);
  console.log("[platform] Bot、计费网关与 Mini App 已启动");
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      await app.stop();
      process.exit(0);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[platform] 启动失败：", error?.message || error);
    process.exitCode = 1;
  });
}
