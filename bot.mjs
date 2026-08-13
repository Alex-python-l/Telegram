import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BillingError, BillingService } from "./src/billing.mjs";
import { loadConfig } from "./src/config.mjs";
import { getProviderTarget, ProviderGateway } from "./src/providers.mjs";
import { formatCny, TOPUP_PACKS } from "./src/products.mjs";
import { createStore } from "./src/store.mjs";
import { parsePaymentPayload, TelegramClient } from "./src/telegram-client.mjs";

const MESSAGE_LIMIT = 4096;
const HISTORY_TURNS = 8;
const MAX_INPUT_CHARS = 12_000;

function splitMessage(value) {
  const chunks = [];
  let text = String(value || "模型没有返回文字内容").trim();
  while (text.length > MESSAGE_LIMIT) {
    let cut = text.lastIndexOf("\n", MESSAGE_LIMIT);
    if (cut < MESSAGE_LIMIT * 0.6) cut = text.lastIndexOf("。", MESSAGE_LIMIT);
    if (cut < MESSAGE_LIMIT * 0.6) cut = MESSAGE_LIMIT;
    chunks.push(text.slice(0, cut).trim());
    text = text.slice(cut).trim();
  }
  if (text) chunks.push(text);
  return chunks;
}

function commandOf(text) {
  return String(text || "").trim().split(/\s+/, 1)[0].split("@", 1)[0].toLowerCase();
}

export class BotService {
  constructor({ config, store, billing, telegram }) {
    this.config = config;
    this.store = store;
    this.billing = billing;
    this.telegram = telegram;
    this.histories = new Map();
    this.running = false;
    this.offset = 0;
    this.pollPromise = null;
    this.chatQueues = new Map();
    this.me = null;
  }

  async availableProducts() {
    return (await this.store.listProducts())
      .filter((product) => product.enabled && this.billing.gateway.isConfigured(product.provider));
  }

  async mainKeyboard(user) {
    const rows = (await this.availableProducts()).map((product) => [
      {
        text: `${user.selectedProductId === product.id ? "✓ " : ""}${product.name}`,
        callback_data: `model:${product.id}`,
      },
    ]);
    const actions = [];
    if (this.config.publicBaseUrl) {
      actions.push({ text: "打开控制台", web_app: { url: this.config.publicBaseUrl } });
    }
    actions.push({ text: "充值余额", callback_data: "topup" });
    rows.push(actions);
    if (this.config.channelUrl) rows.push([{ text: "查看官方频道", url: this.config.channelUrl }]);
    return { inline_keyboard: rows };
  }

  async sendText(chatId, text, options = {}) {
    const chunks = splitMessage(text);
    for (let index = 0; index < chunks.length; index += 1) {
      await this.telegram.call("sendMessage", {
        chat_id: chatId,
        text: chunks[index],
        ...(index === 0 && options.replyTo
          ? { reply_parameters: { message_id: options.replyTo } }
          : {}),
        ...(index === chunks.length - 1 && options.replyMarkup
          ? { reply_markup: options.replyMarkup }
          : {}),
      });
    }
  }

  async configure() {
    const webhookMode = this.config.telegramUpdateMode === "webhook";
    if (!webhookMode) {
      await this.telegram.call("deleteWebhook", { drop_pending_updates: false });
    }
    await this.telegram.call("setMyDefaultAdministratorRights", {
      for_channels: true,
      rights: {
        is_anonymous: false,
        can_manage_chat: true,
        can_delete_messages: false,
        can_manage_video_chats: false,
        can_restrict_members: false,
        can_promote_members: false,
        can_change_info: false,
        can_invite_users: false,
        can_post_stories: false,
        can_edit_stories: false,
        can_delete_stories: false,
        can_post_messages: true,
        can_edit_messages: false,
        can_manage_direct_messages: false,
      },
    });
    await this.telegram.call("setMyCommands", {
      scope: { type: "all_private_chats" },
      commands: [
        { command: "start", description: "开始使用中转站" },
        { command: "models", description: "选择 AI 产品" },
        { command: "balance", description: "查看余额与用量" },
        { command: "topup", description: "充值服务额度" },
        { command: "console", description: "打开管理控制台" },
        { command: "clear", description: "清除对话上下文" },
        { command: "status", description: "查看服务状态" },
      ],
    });
    if (this.config.publicBaseUrl) {
      await this.telegram.call("setChatMenuButton", {
        menu_button: {
          type: "web_app",
          text: "打开控制台",
          web_app: { url: this.config.publicBaseUrl },
        },
      });
    }
    if (webhookMode) {
      const webhookUrl =
        this.config.telegramWebhookUrl ||
        `${this.config.publicBaseUrl}${this.config.telegramWebhookPath}`;
      if (!/^https:\/\//i.test(webhookUrl)) {
        throw new Error("Webhook 模式需要配置 HTTPS PUBLIC_BASE_URL 或 TELEGRAM_WEBHOOK_URL");
      }
      if (!/^[A-Za-z0-9_-]{16,256}$/.test(this.config.telegramWebhookSecret)) {
        throw new Error("Webhook 模式需要 16-256 位 TELEGRAM_WEBHOOK_SECRET");
      }
      await this.telegram.call("setWebhook", {
        url: webhookUrl,
        secret_token: this.config.telegramWebhookSecret,
        allowed_updates: ["message", "callback_query", "pre_checkout_query"],
        drop_pending_updates: false,
      });
    }
  }

  async start() {
    if (this.running) return;
    this.me = await this.telegram.getMe();
    this.running = true;
    try {
      await this.configure();
      if (this.config.telegramUpdateMode === "polling") this.pollPromise = this.poll();
    } catch (error) {
      this.running = false;
      throw error;
    }
    console.log(
      `[bot] @${this.me.username} 已启动（${this.config.telegramUpdateMode}），开放 ${(await this.availableProducts()).length} 个产品`,
    );
  }

  async stop() {
    this.running = false;
    await this.pollPromise?.catch(() => undefined);
  }

  enqueue(message) {
    const chatId = String(message?.chat?.id || "unknown");
    const previous = this.chatQueues.get(chatId) || Promise.resolve();
    const current = previous.then(() => this.handleMessage(message));
    const queued = current.catch((error) => {
      console.error("[bot] 消息处理失败：", error?.message || error);
    }).finally(() => {
      if (this.chatQueues.get(chatId) === queued) this.chatQueues.delete(chatId);
    });
    this.chatQueues.set(chatId, queued);
    return queued;
  }

  async poll() {
    let backoff = 1000;
    while (this.running) {
      try {
        const updates = await this.telegram.call(
          "getUpdates",
          {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ["message", "callback_query", "pre_checkout_query"],
          },
          35_000,
        );
        for (const update of updates) {
          this.offset = update.update_id + 1;
          if (update.message) this.enqueue(update.message);
          if (update.callback_query) await this.handleCallback(update.callback_query);
          if (update.pre_checkout_query) await this.handlePreCheckout(update.pre_checkout_query);
        }
        backoff = 1000;
      } catch (error) {
        if (!this.running) break;
        console.error("[bot] 轮询失败：", error?.message || error);
        await new Promise((resolvePromise) => setTimeout(resolvePromise, backoff));
        backoff = Math.min(backoff * 2, 15_000);
      }
    }
  }

  receiveUpdate(update) {
    if (!update || typeof update !== "object") return;
    if (update.message?.successful_payment) return this.enqueue(update.message);
    if (update.message) this.enqueue(update.message);
    if (update.callback_query) {
      this.handleCallback(update.callback_query).catch((error) => {
        console.error("[bot] 回调处理失败：", error?.message || error);
      });
    }
    if (update.pre_checkout_query) {
      this.handlePreCheckout(update.pre_checkout_query).catch((error) => {
        console.error("[bot] 预结账处理失败：", error?.message || error);
      });
    }
  }

  async ensureMessageUser(message) {
    return this.store.ensureUser({
      id: message.from.id,
      username: message.from.username,
      first_name: message.from.first_name,
      last_name: message.from.last_name,
    });
  }

  async sendWelcome(message, source = "direct") {
    const user = await this.ensureMessageUser(message);
    const product = await this.store.getProduct(user.selectedProductId);
    const sourceLine = source === "channel" ? "你已从官方频道进入。\n" : "";
    await this.sendText(
      message.chat.id,
      `${sourceLine}欢迎使用 Tele API 中转站。\n\n当前产品：${product?.name || "未选择"}\n账户余额：¥${formatCny(user.balanceMicros)}\n\n直接发送消息即可调用 AI；也可以在下方切换模型、充值或打开控制台。`,
      { replyTo: message.message_id, replyMarkup: await this.mainKeyboard(user) },
    );
  }

  async sendTopups(chatId) {
    await this.sendText(chatId, "请选择充值套餐。支付由 Telegram Stars 完成，到账后余额会自动更新。", {
      replyMarkup: {
        inline_keyboard: TOPUP_PACKS.map((pack) => [
          {
            text: `${pack.label} · ${pack.stars} Stars → ¥${formatCny(pack.creditsMicros)}`,
            callback_data: `pack:${pack.id}`,
          },
        ]),
      },
    });
  }

  async handleMessage(message) {
    if (!message?.chat || message.chat.type !== "private" || message.from?.is_bot) return;
    const user = await this.ensureMessageUser(message);

    if (message.successful_payment) {
      await this.handleSuccessfulPayment(message, user);
      return;
    }

    const text = message.text?.trim();
    if (!text) {
      await this.sendText(message.chat.id, "当前版本支持文字消息，请发送文字开始对话。", {
        replyTo: message.message_id,
      });
      return;
    }

    const command = commandOf(text);
    if (command === "/start") {
      const parameter = text.split(/\s+/, 2)[1] || "direct";
      if (parameter === "topup") await this.sendTopups(message.chat.id);
      else await this.sendWelcome(message, parameter);
      return;
    }
    if (command === "/models") {
      await this.sendText(message.chat.id, "选择一个 AI 产品：", {
        replyMarkup: await this.mainKeyboard(user),
      });
      return;
    }
    if (command === "/balance") {
      const dashboard = await this.store.getDashboard(user.id);
      await this.sendText(
        message.chat.id,
        `余额：¥${formatCny(dashboard.user.balanceMicros)}\n本月调用：${dashboard.metrics.calls} 次\n本月 Token：${dashboard.metrics.inputTokens + dashboard.metrics.outputTokens}\n本月消费：¥${formatCny(dashboard.metrics.spendMicros)}`,
        { replyMarkup: await this.mainKeyboard(dashboard.user) },
      );
      return;
    }
    if (command === "/topup") {
      await this.sendTopups(message.chat.id);
      return;
    }
    if (command === "/console") {
      if (!this.config.publicBaseUrl) {
        await this.sendText(message.chat.id, "控制台公网地址尚未配置，请联系管理员。", {
          replyTo: message.message_id,
        });
      } else {
        await this.sendText(message.chat.id, "点击下方按钮打开控制台：", {
          replyMarkup: {
            inline_keyboard: [
              [{ text: "打开 Tele API 控制台", web_app: { url: this.config.publicBaseUrl } }],
            ],
          },
        });
      }
      return;
    }
    if (command === "/clear") {
      await this.store.clearConversations(user.id);
      await this.sendText(message.chat.id, "当前账户的对话上下文已清除。", {
        replyTo: message.message_id,
      });
      return;
    }
    if (command === "/status") {
      const products = await this.availableProducts();
      await this.sendText(
        message.chat.id,
        `服务正常\n可用产品：${products.map((item) => item.name).join("、") || "暂无"}\n余额：¥${formatCny(user.balanceMicros)}`,
        { replyMarkup: await this.mainKeyboard(user) },
      );
      return;
    }

    const product = await this.store.getProduct(user.selectedProductId);
    const history = await this.store.getConversation(user.id, product?.id || "deepseek-v4-flash", HISTORY_TURNS * 2);
    const clipped = text.slice(0, MAX_INPUT_CHARS);
    await this.telegram.call("sendChatAction", { chat_id: message.chat.id, action: "typing" });
    try {
      const result = await this.billing.complete({
        userId: user.id,
        productId: user.selectedProductId,
        messages: [...history, { role: "user", content: clipped }],
        source: "bot",
      });
      await this.store.appendConversationTurn(
        user.id,
        product.id,
        clipped,
        result.text,
        HISTORY_TURNS * 2,
      );
      const lowBalance = result.balanceMicros < 100_000;
      await this.sendText(message.chat.id, result.text, {
        replyTo: message.message_id,
        ...(lowBalance
          ? { replyMarkup: { inline_keyboard: [[{ text: "余额较低，立即充值", callback_data: "topup" }]] } }
          : {}),
      });
    } catch (error) {
      const insufficient = error instanceof BillingError && error.code === "INSUFFICIENT_BALANCE";
      await this.sendText(
        message.chat.id,
        insufficient ? "账户余额不足，请先充值后继续使用。" : `模型服务暂时不可用：${error.message}`,
        {
          replyTo: message.message_id,
          replyMarkup: insufficient
            ? { inline_keyboard: [[{ text: "充值余额", callback_data: "topup" }]] }
            : await this.mainKeyboard(user),
        },
      );
    }
  }

  async handleCallback(query) {
    if (!query?.message?.chat || !query.from) return;
    const user = await this.store.ensureUser({
      id: query.from.id,
      username: query.from.username,
      first_name: query.from.first_name,
      last_name: query.from.last_name,
    });
    try {
      if (query.data === "topup") {
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        await this.sendTopups(query.message.chat.id);
        return;
      }
      if (query.data?.startsWith("model:")) {
        const productId = query.data.slice(6);
        const product = (await this.availableProducts()).find((item) => item.id === productId);
        if (!product) throw new Error("产品当前不可用");
        await this.store.selectProduct(user.id, productId);
        await this.telegram.call("answerCallbackQuery", {
          callback_query_id: query.id,
          text: `已切换到 ${product.name}`,
        });
        await this.sendText(query.message.chat.id, `已切换到 ${product.name}，现在可以直接发送消息。`, {
          replyMarkup: await this.mainKeyboard(await this.store.getUser(user.id)),
        });
        return;
      }
      if (query.data?.startsWith("pack:")) {
        const packId = query.data.slice(5);
        const invoice = await this.telegram.createTopupInvoiceLink(user.id, packId);
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        await this.sendText(
          query.message.chat.id,
          `${invoice.pack.label}：支付 ${invoice.pack.stars} Stars，到账 ¥${formatCny(invoice.pack.creditsMicros)} 服务额度。`,
          { replyMarkup: { inline_keyboard: [[{ text: "使用 Telegram Stars 支付", url: invoice.link }]] } },
        );
      }
    } catch (error) {
      await this.telegram.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: error.message.slice(0, 180),
        show_alert: true,
      });
    }
  }

  async handlePreCheckout(query) {
    const payload = parsePaymentPayload(query.invoice_payload);
    const pack = TOPUP_PACKS.find((item) => item.id === payload?.packId);
    const valid =
      payload &&
      pack &&
      String(payload.userId) === String(query.from?.id) &&
      query.currency === "XTR" &&
      query.total_amount === pack.stars;
    await this.telegram.call("answerPreCheckoutQuery", {
      pre_checkout_query_id: query.id,
      ok: Boolean(valid),
      ...(!valid ? { error_message: "充值订单校验失败，请重新选择套餐。" } : {}),
    });
  }

  async handleSuccessfulPayment(message, user) {
    const payment = message.successful_payment;
    const payload = parsePaymentPayload(payment.invoice_payload);
    const pack = TOPUP_PACKS.find((item) => item.id === payload?.packId);
    if (
      !payload ||
      !pack ||
      !String(payment.telegram_payment_charge_id || "").trim() ||
      String(payload.userId) !== String(user.id) ||
      payment.currency !== "XTR" ||
      payment.total_amount !== pack.stars
    ) {
      await this.sendText(message.chat.id, "已收到支付通知，但订单校验失败，请联系管理员处理。", {
        replyTo: message.message_id,
      });
      return;
    }
    const result = await this.store.applyTelegramPayment(user.id, payment, pack);
    await this.sendText(
      message.chat.id,
      result.duplicate
        ? "这笔充值已经入账，请勿重复提交。"
        : `充值成功：${pack.creditsMicros / 1_000_000} 元服务额度已到账。\n当前余额：¥${formatCny(result.user.balanceMicros)}`,
      { replyTo: message.message_id, replyMarkup: await this.mainKeyboard(result.user) },
    );
  }
}

async function main() {
  const config = loadConfig();
  const store = await createStore(config);
  const gateway = new ProviderGateway(config);
  const billing = new BillingService({ store, gateway });
  const telegram = new TelegramClient(config.telegramToken);
  const service = new BotService({ config, store, billing, telegram });

  if (process.argv.includes("--check")) {
    const me = await telegram.getMe();
    console.log(
      `[bot] 配置检查通过：@${me.username}，可用产品 ${(await service.availableProducts()).length} 个`,
    );
    return;
  }

  const smokeArg = process.argv.find((value) => value.startsWith("--smoke"));
  if (smokeArg) {
    const requestedProvider = smokeArg.split("=")[1] || "deepseek";
    const product = (await service.availableProducts()).find((item) => item.provider === requestedProvider);
    if (!product) throw new Error(`${requestedProvider} 产品不可用`);
    const owner = await store.ensureUser({ id: config.ownerTelegramId, first_name: "Owner" });
    const startedAt = Date.now();
    const { target } = getProviderTarget(config, requestedProvider, product.model);
    try {
      const result = await billing.complete({
        userId: owner.id,
        productId: product.id,
        messages: [{ role: "user", content: "仅回复：连接成功" }],
        source: "smoke",
        maxOutputTokens: 32,
      });
      await store.recordProviderCheck(requestedProvider, {
        success: true,
        model: result.model || product.model,
        message: "真实请求通过",
        target,
        latencyMs: Date.now() - startedAt,
      });
      console.log(`[bot] ${product.name} 真实请求通过，返回 ${result.text.length} 个字符`);
    } catch (error) {
      await store.recordProviderCheck(requestedProvider, {
        success: false,
        model: product.model,
        message: error?.message || "上游测试失败",
        target,
        latencyMs: Date.now() - startedAt,
      });
      throw error;
    }
    return;
  }

  await service.start();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => service.stop());
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[bot] 启动失败：", error?.message || error);
    process.exitCode = 1;
  });
}
