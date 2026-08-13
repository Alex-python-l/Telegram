import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BillingError, BillingService } from "./src/billing.mjs";
import { getConfigurationStatus, loadConfig } from "./src/config.mjs";
import { getProviderTarget, ProviderGateway } from "./src/providers.mjs";
import { publicProduct, TOPUP_PACKS } from "./src/products.mjs";
import { refundTelegramPayment } from "./src/payments.mjs";
import { createStore } from "./src/store.mjs";
import { TelegramClient } from "./src/telegram-client.mjs";
import { verifyTelegramInitData } from "./src/telegram-auth.mjs";
import { BotService } from "./bot.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicFiles = new Set(["index.html", "styles.css", "app.js", "src/i18n.mjs"]);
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

async function readJson(request, maxBytes = 256_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error("请求内容过大"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("JSON 格式无效"), { status: 400 });
  }
}

function providerConfigured(config, provider) {
  return config.mockProviders || Boolean(config.providers[provider]?.apiKey);
}

async function safeProducts(store, config) {
  return (await store.listProducts())
    .map((product) => publicProduct(product, providerConfigured(config, product.provider)));
}

function getBearer(request) {
  const header = request.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || "";
}

function safeSecretEqual(received, expected) {
  const left = Buffer.from(String(received || ""));
  const right = Buffer.from(String(expected || ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

export async function createPlatformServer(options = {}) {
  const config = options.config || loadConfig();
  const store = options.store || (await createStore(config));
  const gateway = options.gateway || new ProviderGateway(config);
  const billing = options.billing || new BillingService({ store, gateway });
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
    if (user.role !== "admin") throw Object.assign(new Error("需要管理员权限"), { status: 403 });
    return user;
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
      const configured = config.mockProviders || Boolean(settings?.apiKey);
      const model = products.find((item) => item.provider === provider)?.model || settings?.model || "";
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
        json(response, 403, { error: "Webhook secret 无效" });
        return true;
      }
      if (!bot?.receiveUpdate) {
        json(response, 503, { error: "Bot 尚未就绪" });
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

    if (request.method === "OPTIONS" && url.pathname.startsWith("/v1/")) {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      response.end();
      return true;
    }

    if (request.method === "GET" && url.pathname === "/api/health") {
      json(response, 200, {
        ok: true,
        service: "Tele API 中转站",
        configuration: getConfigurationStatus(config),
        products: (await safeProducts(store, config)).map(({ id, name, available }) => ({
          id,
          name,
          available,
        })),
      });
      return true;
    }

    if (url.pathname === "/api/bootstrap" && request.method === "GET") {
      const user = await authenticateMiniApp(request);
      json(response, 200, {
        ...(await store.getDashboard(user.id)),
        products: await safeProducts(store, config),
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
      const product = (await safeProducts(store, config)).find((item) => item.id === body.productId);
      if (!product?.available) throw Object.assign(new Error("产品当前不可用"), { status: 400 });
      await store.selectProduct(user.id, product.id);
      json(response, 200, await store.getDashboard(user.id));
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
        products: await safeProducts(store, config),
        configuration: getConfigurationStatus(config),
        providerDiagnostics: await getProviderDiagnostics(),
        channelIntegration: await getChannelIntegrationStatus(),
      });
      return true;
    }

    const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/balance$/);
    if (adminUserMatch && request.method === "POST") {
      const admin = await requireAdmin(request);
      const body = await readJson(request);
      const amountCny = Number(body.amountCny);
      if (!Number.isFinite(amountCny) || Math.abs(amountCny) > 10_000) {
        throw Object.assign(new Error("调账金额无效"), { status: 400 });
      }
      const updated = await store.adjustBalance(
        decodeURIComponent(adminUserMatch[1]),
        Math.round(amountCny * 1_000_000),
        { note: `管理员 ${admin.id}：${body.note || "手工调账"}`, actorId: admin.id },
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
      json(response, 200, publicProduct(updated, providerConfigured(config, updated.provider)));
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
      /^\/api\/admin\/providers\/(deepseek|anthropic|openai)\/test$/,
    );
    if (providerTestMatch && request.method === "POST") {
      await requireAdmin(request);
      const provider = providerTestMatch[1];
      const product = (await store.listProducts()).find((item) => item.provider === provider);
      if (!product || !providerConfigured(config, provider)) {
        throw Object.assign(new Error("该供应商尚未配置 API Key"), { status: 400 });
      }
      const startedAt = Date.now();
      const diagnostics = (await getProviderDiagnostics()).find((item) => item.provider === provider);
      try {
        const result = await gateway.complete({
          product,
          messages: [{ role: "user", content: "仅回复：OK" }],
          userId: config.ownerTelegramId,
          maxOutputTokens: 16,
        });
        const check = await store.recordProviderCheck(provider, {
          success: true,
          model: result.model || product.model,
          message: "真实请求通过",
          target: diagnostics.target,
          latencyMs: Date.now() - startedAt,
        });
        json(response, 200, { ok: true, check });
      } catch (error) {
        await store.recordProviderCheck(provider, {
          success: false,
          model: product.model,
          message: error?.message || "上游测试失败",
          target: diagnostics.target,
          latencyMs: Date.now() - startedAt,
        });
        throw Object.assign(new Error(error?.message || "上游测试失败"), {
          status: 502,
          code: "PROVIDER_TEST_FAILED",
        });
      }
      return true;
    }

    if (url.pathname === "/api/admin/channel/post" && request.method === "POST") {
      const admin = await requireAdmin(request);
      if (!config.channelChatId) {
        throw Object.assign(new Error("尚未配置频道 Chat ID"), { status: 400 });
      }
      const body = await readJson(request);
      const text = String(body.text || "").trim().slice(0, 3500);
      if (!text) throw Object.assign(new Error("宣传文案不能为空"), { status: 400 });
      let result;
      try {
        result = await telegram.call("sendMessage", {
          chat_id: config.channelChatId,
          text,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "创建我的 AI 助手",
                  url: "https://t.me/tele_api_relay_bot?start=channel",
                },
              ],
            ],
          },
        });
      } catch (error) {
        if (/chat not found|not enough rights|administrator/i.test(String(error?.message || ""))) {
          throw Object.assign(
            new Error("Bot 尚未获得频道发帖权限，请先把 @tele_api_relay_bot 设为频道管理员"),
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
      if (!auth) throw Object.assign(new Error("API Key 无效"), { status: 401 });
      json(
        response,
        200,
        {
          object: "list",
          data: (await safeProducts(store, config))
            .filter((product) => product.available)
            .map((product) => ({
              id: product.id,
              object: "model",
              owned_by: "tele-api-relay",
              provider: product.provider,
              upstream_model: product.model,
            })),
        },
        { "Access-Control-Allow-Origin": "*" },
      );
      return true;
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      const auth = await store.authenticateApiKey(getBearer(request));
      if (!auth) throw Object.assign(new Error("API Key 无效"), { status: 401 });
      const body = await readJson(request, 1_000_000);
      if (body.stream) throw Object.assign(new Error("当前版本暂不支持流式输出"), { status: 400 });
      const products = await safeProducts(store, config);
      const requested = String(body.model || auth.user.selectedProductId);
      const product = products.find(
        (item) => item.id === requested || item.model === requested || item.shortName === requested,
      );
      if (!product?.available) throw Object.assign(new Error("请求的模型不可用"), { status: 400 });
      const result = await billing.complete({
        userId: auth.user.id,
        productId: product.id,
        messages: body.messages,
        source: "api",
        maxOutputTokens: Math.min(Math.max(Number(body.max_tokens || 1400), 1), 8000),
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
        (error instanceof BillingError && error.code === "INSUFFICIENT_BALANCE" ? 402 : 0) ||
        (error instanceof BillingError && error.code === "PROVIDER_UNAVAILABLE" ? 503 : 0) ||
        (String(error?.message || "").includes("Telegram 身份") ? 401 : 500);
      if (status >= 500) console.error("[server] 请求失败：", error?.message || error);
      json(response, status, {
        error: error?.message || "服务器错误",
        ...(error?.code ? { code: error.code } : {}),
      });
    }
  });

  return {
    config,
    store,
    gateway,
    billing,
    telegram,
    server,
    async start({ startBot = true } = {}) {
      await new Promise((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, resolvePromise);
      });
      if (startBot && config.telegramToken) {
        bot ||= new BotService({ config, store, billing, telegram });
        await bot.start();
      }
      return server.address();
    },
    async stop() {
      if (typeof bot?.stop === "function") await bot.stop();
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
