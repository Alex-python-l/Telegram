import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BillingError, BillingService } from "./src/billing.mjs";
import { loadConfig } from "./src/config.mjs";
import { getProviderTarget, ProviderGateway } from "./src/providers.mjs";
import { formatCredits, isTextProduct, TOPUP_PACKS } from "./src/products.mjs";
import { createStore } from "./src/store.mjs";
import { parsePaymentPayload, TelegramClient } from "./src/telegram-client.mjs";

const MESSAGE_LIMIT = 4096;
const HISTORY_TURNS = 8;
const MAX_INPUT_CHARS = 12_000;

const BOT_TEXT = {
  en: {
    empty: "The model returned no text.",
    chooseModel: "Choose model",
    console: "Open console",
    docs: "Developer docs",
    apiKeys: "API keys",
    balanceButton: "Balance & usage",
    topupButton: "Top up",
    clearButton: "New conversation",
    languageButton: "Language",
    helpButton: "Help",
    channelButton: "Official channel",
    welcome: ({ sourceLine, product, balance }) => `${sourceLine}Welcome to Tele API Relay.\n\nCurrent model: ${product}\nBalance: ${balance} credits\n\nSend a message to use the AI agent, or use the buttons below to choose a model, manage API keys and billing.`,
    channelSource: "You came from the official channel.\n",
    topupIntro: "Choose a top-up pack. Telegram Stars handles payment and your balance updates automatically.",
    textOnly: "Text messages are supported here. Video models are available through your relay API key only.",
    modelsIntro: "Open the model catalog to search and choose a chat model. Video models are API-only.",
    consoleIntro: "Open the Tele API console:",
    docsIntro: "Open the Tele API Relay developer documentation:",
    consoleMissing: "The public console URL is not configured.",
    balance: ({ balance, calls, tokens, spend }) => `Balance: ${balance} credits\nCalls this month: ${calls}\nTokens this month: ${tokens}\nSpend this month: ${spend} credits`,
    cleared: "Conversation context cleared. Your next message starts a new conversation.",
    status: ({ models, balance }) => `Service is online\nAvailable chat models: ${models}\nBalance: ${balance} credits`,
    help: "Send a message to chat with the selected model. Use the Mini App to choose models, create relay API keys and manage billing. Video generation is intentionally available only through the relay API, not inside the Bot.",
    unavailable: "The model is temporarily unavailable. Please try again later.",
    insufficient: "Insufficient balance. Please top up to continue.",
    lowBalance: "Low balance · Top up",
    paymentButton: "Pay with Telegram Stars",
    paymentInvalid: "Payment validation failed. Please create a new order.",
    paymentNoticeInvalid: "A payment notification arrived but could not be validated. Please contact support.",
    paymentDuplicate: "This payment has already been credited.",
    paymentSuccess: ({ credit, balance }) => `Top-up successful: ${credit} credits added.\nCurrent balance: ${balance} credits`,
    productUnavailable: "This model is currently unavailable.",
    productSelected: ({ product }) => `Switched to ${product}. You can send a message now.`,
    inaccessibleButton: "This old button is no longer accessible. Open the latest Bot menu and try again.",
    actionFailed: "Unable to complete this action. Please try again.",
  },
  "zh-CN": {
    chooseModel: "选择模型", console: "打开控制台", docs: "开发者文档", apiKeys: "API 密钥", balanceButton: "余额与用量",
    topupButton: "充值", clearButton: "新对话", languageButton: "语言", helpButton: "帮助", channelButton: "官方频道",
    welcome: ({ sourceLine, product, balance }) => `${sourceLine}欢迎使用 Tele API 中转站。\n\n当前模型：${product}\n余额：${balance} 积分\n\n直接发送消息即可使用 AI Agent，也可以在下方选择模型、管理 API 密钥与余额。`,
    channelSource: "你已从官方频道进入。\n", topupIntro: "请选择充值套餐，支付由 Telegram Stars 完成。",
    textOnly: "Bot 内支持文字消息；视频模型仅能通过你的中转 API Key 调用。",
    modelsIntro: "打开模型目录进行搜索和选择；视频模型仅限 API。", consoleIntro: "打开 Tele API 控制台：", docsIntro: "打开 Tele API Relay 开发者文档：", consoleMissing: "控制台公网地址尚未配置。",
    balance: ({ balance, calls, tokens, spend }) => `余额：${balance} 积分\n本月调用：${calls} 次\n本月 Token：${tokens}\n本月消费：${spend} 积分`,
    cleared: "对话上下文已清除，下一条消息将开始新对话。", status: ({ models, balance }) => `服务正常\n可用聊天模型：${models}\n余额：${balance} 积分`,
    help: "发送文字即可与所选模型对话。Mini App 可选择模型、创建中转 API Key 和管理计费；视频生成只开放给中转 API。",
    unavailable: ({ message }) => `模型暂时不可用：${message}`, insufficient: "余额不足，请先充值。", lowBalance: "余额较低 · 充值",
    paymentButton: "使用 Telegram Stars 支付", paymentInvalid: "充值订单校验失败，请重新选择套餐。", paymentNoticeInvalid: "支付通知校验失败，请联系管理员。",
    paymentDuplicate: "这笔充值已经入账。", paymentSuccess: ({ credit, balance }) => `充值成功：${credit} 积分已到账。\n当前余额：${balance} 积分`,
  },
  ja: {
    chooseModel: "モデルを選択", console: "コンソール", docs: "開発者ドキュメント", apiKeys: "API キー", balanceButton: "残高と使用量", topupButton: "チャージ", clearButton: "新しい会話", languageButton: "言語", helpButton: "ヘルプ", channelButton: "公式チャンネル",
    welcome: ({ sourceLine, product, balance }) => `${sourceLine}Tele API Relay へようこそ。\n\n現在のモデル：${product}\n残高：${balance} クレジット\n\nメッセージを送るか、下のボタンからモデルと API キーを管理できます。`,
    channelSource: "公式チャンネルからアクセスしました。\n", topupIntro: "チャージプランを選択してください。", textOnly: "Bot はテキスト対応です。動画モデルは中継 API キー専用です。", modelsIntro: "モデル一覧を開いて選択してください。動画モデルは API 専用です。", consoleIntro: "Tele API コンソールを開く：", docsIntro: "Tele API Relay 開発者ドキュメントを開く：", consoleMissing: "公開コンソール URL が未設定です。",
    balance: ({ balance, calls, tokens, spend }) => `残高：${balance} クレジット\n今月の呼び出し：${calls}\n今月のトークン：${tokens}\n今月の利用額：${spend} クレジット`, cleared: "会話履歴を消去しました。", status: ({ models, balance }) => `サービス稼働中\n利用可能モデル：${models}\n残高：${balance} クレジット`, help: "メッセージで AI と会話できます。モデル・API キー・支払いは Mini App で管理します。動画生成は中継 API 専用です。", unavailable: ({ message }) => `モデルを利用できません：${message}`, insufficient: "残高が不足しています。", lowBalance: "残高不足 · チャージ", paymentButton: "Telegram Stars で支払う", paymentInvalid: "支払い情報を確認できません。", paymentNoticeInvalid: "支払い通知を確認できません。", paymentDuplicate: "この支払いは入金済みです。", paymentSuccess: ({ credit, balance }) => `${credit} クレジットを入金しました。\n残高：${balance} クレジット`,
  },
  ru: {
    chooseModel: "Выбрать модель", console: "Открыть консоль", docs: "Документация", apiKeys: "API-ключи", balanceButton: "Баланс и расход", topupButton: "Пополнить", clearButton: "Новый диалог", languageButton: "Язык", helpButton: "Помощь", channelButton: "Официальный канал",
    welcome: ({ sourceLine, product, balance }) => `${sourceLine}Добро пожаловать в Tele API Relay.\n\nТекущая модель: ${product}\nБаланс: ${balance} кредитов\n\nОтправьте сообщение или используйте кнопки для выбора модели и управления API-ключами.`,
    channelSource: "Вы пришли из официального канала.\n", topupIntro: "Выберите пакет пополнения.", textOnly: "Bot поддерживает текст. Видеомодели доступны только через relay API-ключ.", modelsIntro: "Откройте каталог для выбора модели. Видеомодели доступны только через API.", consoleIntro: "Открыть консоль Tele API:", docsIntro: "Открыть документацию разработчика Tele API Relay:", consoleMissing: "Публичный URL консоли не настроен.",
    balance: ({ balance, calls, tokens, spend }) => `Баланс: ${balance} кредитов\nВызовы за месяц: ${calls}\nТокены за месяц: ${tokens}\nРасход за месяц: ${spend} кредитов`, cleared: "Контекст диалога очищен.", status: ({ models, balance }) => `Сервис работает\nДоступные модели: ${models}\nБаланс: ${balance} кредитов`, help: "Отправьте сообщение для диалога. Модели, API-ключи и оплату можно управлять в Mini App. Генерация видео доступна только через relay API.", unavailable: ({ message }) => `Модель временно недоступна: ${message}`, insufficient: "Недостаточно средств.", lowBalance: "Мало средств · Пополнить", paymentButton: "Оплатить Telegram Stars", paymentInvalid: "Не удалось проверить платёж.", paymentNoticeInvalid: "Не удалось проверить уведомление об оплате.", paymentDuplicate: "Этот платёж уже зачислен.", paymentSuccess: ({ credit, balance }) => `Зачислено ${credit} кредитов.\nБаланс: ${balance} кредитов`,
  },
};

function localeOf() {
  // Product requirement: the Telegram Bot surface is English-only. Mini App
  // language preferences remain independent and must not leak into callbacks
  // triggered from an English Bot keyboard.
  return "en";
}

const ENGLISH_PACK_LABELS = Object.freeze({
  starter: "Starter pack",
  standard: "Standard pack",
  power: "Power pack",
});

function packLabel(pack) {
  return ENGLISH_PACK_LABELS[pack?.id] || "Credit pack";
}

function t(user, key, values = {}) {
  const value = BOT_TEXT[localeOf(user)]?.[key] ?? BOT_TEXT.en[key] ?? key;
  return typeof value === "function" ? value(values) : value;
}

function splitMessage(value) {
  const chunks = [];
  let text = String(value || BOT_TEXT.en.empty).trim();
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

function messageThreadIdOf(message) {
  const value = message?.message_thread_id;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function conversationThreadIdOf(message) {
  return messageThreadIdOf(message) ?? 0;
}

function threadSendOptions(message) {
  const messageThreadId = messageThreadIdOf(message);
  return messageThreadId === null ? {} : { messageThreadId };
}

function logUpdateContext(kind, message) {
  const chatId = message?.chat?.id ?? "unknown";
  const messageThreadId = messageThreadIdOf(message);
  console.info(
    `[bot] ${kind} chat_id=${chatId} message_thread_id=${messageThreadId ?? "all"}`,
  );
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
      .filter(
        (product) =>
          product.enabled &&
          isTextProduct(product) &&
          this.billing.gateway.isConfigured(product.provider, product),
      );
  }

  webAppUrl(page = "") {
    if (!this.config.publicBaseUrl) return "";
    const url = new URL(this.config.publicBaseUrl);
    if (page) url.searchParams.set("page", page);
    return url.toString();
  }

  async mainKeyboard(user) {
    const rows = [];
    if (this.config.publicBaseUrl) {
      rows.push([
        { text: `🧠 ${t(user, "chooseModel")}`, web_app: { url: this.webAppUrl("models") } },
        { text: `🖥 ${t(user, "console")}`, web_app: { url: this.webAppUrl() } },
      ]);
      rows.push([
        { text: `🔑 ${t(user, "apiKeys")}`, web_app: { url: this.webAppUrl("keys") } },
        { text: `📚 ${t(user, "docs")}`, web_app: { url: this.webAppUrl("docs") } },
      ]);
    }
    rows.push([
      { text: `📊 ${t(user, "balanceButton")}`, callback_data: "balance" },
      { text: `⭐ ${t(user, "topupButton")}`, callback_data: "topup" },
    ]);
    rows.push(this.config.publicBaseUrl
      ? [
          { text: `🌐 ${t(user, "languageButton")}`, web_app: { url: this.webAppUrl("language") } },
          { text: `❔ ${t(user, "helpButton")}`, callback_data: "help" },
        ]
      : [{ text: `❔ ${t(user, "helpButton")}`, callback_data: "help" }]);
    rows.push([{ text: `✨ ${t(user, "clearButton")}`, callback_data: "clear" }]);
    if (this.config.channelUrl) rows.push([{ text: t(user, "channelButton"), url: this.config.channelUrl }]);
    return { inline_keyboard: rows };
  }

  async sendText(chatId, text, options = {}) {
    const chunks = splitMessage(text);
    const messageThreadId = Number.isSafeInteger(options.messageThreadId) && options.messageThreadId > 0
      ? options.messageThreadId
      : null;
    for (let index = 0; index < chunks.length; index += 1) {
      await this.telegram.call("sendMessage", {
        chat_id: chatId,
        ...(messageThreadId === null ? {} : { message_thread_id: messageThreadId }),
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
    await this.telegram.call("setMyName", { name: "Tele API Relay" });
    await this.telegram.call("setMyShortDescription", {
      short_description:
        "AI models, Telegram Mini App tools, billing, usage and API keys in one place.",
    });
    await this.telegram.call("setMyDescription", {
      description:
        "Use leading AI models through Telegram or a compatible API. Open the Mini App to choose models, manage API keys, monitor usage and top up with Telegram Stars.",
    });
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
        { command: "start", description: "Open Tele API Relay" },
        { command: "models", description: "Choose an AI model" },
        { command: "balance", description: "View balance and usage" },
        { command: "topup", description: "Top up credits" },
        { command: "console", description: "Open the Mini App" },
        { command: "docs", description: "Read the developer documentation" },
        { command: "clear", description: "Start a new conversation" },
        { command: "help", description: "How to use this Bot" },
        { command: "status", description: "View service status" },
      ],
    });
    if (this.config.publicBaseUrl) {
      await this.telegram.call("setChatMenuButton", {
        menu_button: {
          type: "web_app",
          text: "Open console",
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
      `[bot] @${this.me.username} started mode=${this.config.telegramUpdateMode} ` +
      `private_topics=${Boolean(this.me.has_topics_enabled)} ` +
      `products=${(await this.availableProducts()).length}`,
    );
  }

  async stop() {
    this.running = false;
    await this.pollPromise?.catch(() => undefined);
  }

  enqueue(message, work = () => this.handleMessage(message)) {
    const chatId = String(message?.chat?.id || "unknown");
    const messageThreadId = messageThreadIdOf(message);
    const queueKey = `${chatId}:${messageThreadId ?? "all"}`;
    const previous = this.chatQueues.get(queueKey) || Promise.resolve();
    const current = previous.then(work);
    // Recover only the queue tail so later messages can continue. Webhook
    // callers receive `current` and can return a retryable error to Telegram.
    const queued = current.catch((error) => {
      console.error(
        `[bot] update failed chat_id=${chatId} message_thread_id=${messageThreadId ?? "all"}:`,
        error?.message || error,
      );
    }).finally(() => {
      if (this.chatQueues.get(queueKey) === queued) this.chatQueues.delete(queueKey);
    });
    this.chatQueues.set(queueKey, queued);
    return current;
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
          await this.receiveUpdate(update);
          this.offset = update.update_id + 1;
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

  async receiveUpdate(update) {
    if (!update || typeof update !== "object") return;
    const work = [];
    if (update.message) {
      logUpdateContext("message", update.message);
      work.push(this.enqueue(update.message));
    }
    if (update.callback_query) {
      const callbackMessage = update.callback_query.message;
      logUpdateContext("callback_query", callbackMessage);
      work.push(callbackMessage?.chat
        ? this.enqueue(callbackMessage, () => this.handleCallback(update.callback_query))
        : this.handleCallback(update.callback_query));
    }
    if (update.pre_checkout_query) work.push(this.handlePreCheckout(update.pre_checkout_query));
    await Promise.all(work);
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
    const sourceLine = source === "channel" ? t(user, "channelSource") : "";
    await this.sendText(
      message.chat.id,
      t(user, "welcome", {
        sourceLine,
        product: product?.name || "DeepSeek V4 Flash",
        balance: formatCredits(user.balanceMicros),
      }),
      {
        ...threadSendOptions(message),
        replyTo: message.message_id,
        replyMarkup: await this.mainKeyboard(user),
      },
    );
  }

  async sendTopups(chatId, user, options = {}) {
    await this.sendText(chatId, t(user, "topupIntro"), {
      ...options,
      replyMarkup: {
        inline_keyboard: TOPUP_PACKS.map((pack) => [
          {
            text: `${packLabel(pack)} · ${pack.stars} Stars → ${formatCredits(pack.creditsMicros)} credits`,
            callback_data: `pack:${pack.id}`,
          },
        ]),
      },
    });
  }

  async handleMessage(message) {
    if (!message?.chat || message.chat.type !== "private" || message.from?.is_bot) return;
    const user = await this.ensureMessageUser(message);
    const threadOptions = threadSendOptions(message);
    const conversationThreadId = conversationThreadIdOf(message);

    if (message.successful_payment) {
      await this.handleSuccessfulPayment(message, user);
      return;
    }

    const text = message.text?.trim();
    if (!text) {
      await this.sendText(message.chat.id, t(user, "textOnly"), {
        ...threadOptions,
        replyTo: message.message_id,
      });
      return;
    }

    const command = commandOf(text);
    if (command === "/start") {
      const parameter = text.split(/\s+/, 2)[1] || "direct";
      if (parameter === "topup") await this.sendTopups(message.chat.id, user, threadOptions);
      else await this.sendWelcome(message, parameter);
      return;
    }
    if (command === "/models") {
      await this.sendText(message.chat.id, t(user, "modelsIntro"), {
        ...threadOptions,
        replyMarkup: this.config.publicBaseUrl
          ? { inline_keyboard: [[{ text: t(user, "chooseModel"), web_app: { url: this.webAppUrl("models") } }]] }
          : await this.mainKeyboard(user),
      });
      return;
    }
    if (command === "/balance") {
      const dashboard = await this.store.getDashboard(user.id);
      await this.sendText(
        message.chat.id,
        t(dashboard.user, "balance", {
          balance: formatCredits(dashboard.user.balanceMicros),
          calls: dashboard.metrics.calls,
          tokens: dashboard.metrics.inputTokens + dashboard.metrics.outputTokens,
          spend: formatCredits(dashboard.metrics.spendMicros),
        }),
        { ...threadOptions, replyMarkup: await this.mainKeyboard(dashboard.user) },
      );
      return;
    }
    if (command === "/topup") {
      await this.sendTopups(message.chat.id, user, threadOptions);
      return;
    }
    if (command === "/console") {
      if (!this.config.publicBaseUrl) {
        await this.sendText(message.chat.id, t(user, "consoleMissing"), {
          ...threadOptions,
          replyTo: message.message_id,
        });
      } else {
        await this.sendText(message.chat.id, t(user, "consoleIntro"), {
          ...threadOptions,
          replyMarkup: {
            inline_keyboard: [
              [{ text: t(user, "console"), web_app: { url: this.webAppUrl() } }],
            ],
          },
        });
      }
      return;
    }
    if (command === "/docs") {
      if (!this.config.publicBaseUrl) {
        await this.sendText(message.chat.id, t(user, "consoleMissing"), {
          ...threadOptions,
          replyTo: message.message_id,
        });
      } else {
        await this.sendText(message.chat.id, t(user, "docsIntro"), {
          ...threadOptions,
          replyMarkup: {
            inline_keyboard: [
              [{ text: t(user, "docs"), web_app: { url: this.webAppUrl("docs") } }],
            ],
          },
        });
      }
      return;
    }
    if (command === "/clear") {
      await this.store.clearConversations(user.id, conversationThreadId);
      await this.sendText(message.chat.id, t(user, "cleared"), {
        ...threadOptions,
        replyTo: message.message_id,
      });
      return;
    }
    if (command === "/status") {
      const products = await this.availableProducts();
      await this.sendText(
        message.chat.id,
        t(user, "status", {
          models: products.map((item) => item.name).join(", ") || "—",
          balance: formatCredits(user.balanceMicros),
        }),
        { ...threadOptions, replyMarkup: await this.mainKeyboard(user) },
      );
      return;
    }
    if (command === "/help") {
      await this.sendText(message.chat.id, t(user, "help"), {
        ...threadOptions,
        replyMarkup: await this.mainKeyboard(user),
      });
      return;
    }

    const product = await this.store.getProduct(user.selectedProductId);
    const history = await this.store.getConversation(
      user.id,
      product?.id || "deepseek-v4-flash",
      HISTORY_TURNS * 2,
      conversationThreadId,
    );
    const clipped = text.slice(0, MAX_INPUT_CHARS);
    await this.telegram.call("sendChatAction", {
      chat_id: message.chat.id,
      ...(threadOptions.messageThreadId !== undefined
        ? { message_thread_id: threadOptions.messageThreadId }
        : {}),
      action: "typing",
    });
    try {
      const result = await this.billing.complete({
        userId: user.id,
        productId: user.selectedProductId,
        messages: [...history, { role: "user", content: clipped }],
        source: "bot",
        agent: true,
      });
      await this.store.appendConversationTurn(
        user.id,
        product.id,
        clipped,
        result.text,
        HISTORY_TURNS * 2,
        conversationThreadId,
      );
      const lowBalance = result.balanceMicros < 100_000;
      await this.sendText(message.chat.id, result.text, {
        ...threadOptions,
        replyTo: message.message_id,
        ...(lowBalance
          ? { replyMarkup: { inline_keyboard: [[{ text: t(user, "lowBalance"), callback_data: "topup" }]] } }
          : {}),
      });
    } catch (error) {
      const insufficient = error instanceof BillingError && error.code === "INSUFFICIENT_BALANCE";
      await this.sendText(
        message.chat.id,
        insufficient ? t(user, "insufficient") : t(user, "unavailable"),
        {
          ...threadOptions,
          replyTo: message.message_id,
          replyMarkup: insufficient
            ? { inline_keyboard: [[{ text: t(user, "topupButton"), callback_data: "topup" }]] }
            : await this.mainKeyboard(user),
        },
      );
    }
  }

  async handleCallback(query) {
    if (!query?.message?.chat || !query.from) return;
    if (query.message.date === 0) {
      await this.telegram.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: t(null, "inaccessibleButton"),
        show_alert: true,
      });
      return;
    }
    const threadOptions = threadSendOptions(query.message);
    const conversationThreadId = conversationThreadIdOf(query.message);
    const user = await this.store.ensureUser({
      id: query.from.id,
      username: query.from.username,
      first_name: query.from.first_name,
      last_name: query.from.last_name,
    });
    try {
      if (query.data === "topup") {
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        await this.sendTopups(query.message.chat.id, user, threadOptions);
        return;
      }
      if (query.data === "balance") {
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        const dashboard = await this.store.getDashboard(user.id);
        await this.sendText(query.message.chat.id, t(dashboard.user, "balance", {
          balance: formatCredits(dashboard.user.balanceMicros),
          calls: dashboard.metrics.calls,
          tokens: dashboard.metrics.inputTokens + dashboard.metrics.outputTokens,
          spend: formatCredits(dashboard.metrics.spendMicros),
        }), { ...threadOptions, replyMarkup: await this.mainKeyboard(dashboard.user) });
        return;
      }
      if (query.data === "clear") {
        await this.store.clearConversations(user.id, conversationThreadId);
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        await this.sendText(query.message.chat.id, t(user, "cleared"), {
          ...threadOptions,
          replyMarkup: await this.mainKeyboard(user),
        });
        return;
      }
      if (query.data === "help") {
        await this.telegram.call("answerCallbackQuery", { callback_query_id: query.id });
        await this.sendText(query.message.chat.id, t(user, "help"), {
          ...threadOptions,
          replyMarkup: await this.mainKeyboard(user),
        });
        return;
      }
      if (query.data?.startsWith("model:")) {
        const productId = query.data.slice(6);
        const product = (await this.availableProducts()).find((item) => item.id === productId);
        if (!product) throw new Error(t(user, "productUnavailable"));
        await this.store.selectProduct(user.id, productId);
        await this.telegram.call("answerCallbackQuery", {
          callback_query_id: query.id,
          text: t(user, "productSelected", { product: product.name }),
        });
        await this.sendText(query.message.chat.id, t(user, "productSelected", { product: product.name }), {
          ...threadOptions,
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
          `${packLabel(invoice.pack)} · ${invoice.pack.stars} Stars → ${formatCredits(invoice.pack.creditsMicros)} credits`,
          {
            ...threadOptions,
            replyMarkup: { inline_keyboard: [[{ text: t(user, "paymentButton"), url: invoice.link }]] },
          },
        );
      }
    } catch (error) {
      await this.telegram.call("answerCallbackQuery", {
        callback_query_id: query.id,
        text: /^[\x20-\x7E]+$/.test(String(error?.message || ""))
          ? String(error.message).slice(0, 180)
          : t(user, "actionFailed"),
        show_alert: true,
      });
    }
  }

  async handlePreCheckout(query) {
    const user = await this.store.getUser(query.from?.id);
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
      ...(!valid ? { error_message: t(user, "paymentInvalid") } : {}),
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
      await this.sendText(message.chat.id, t(user, "paymentNoticeInvalid"), {
        ...threadSendOptions(message),
        replyTo: message.message_id,
      });
      return;
    }
    const result = await this.store.applyTelegramPayment(user.id, payment, pack);
    await this.sendText(
      message.chat.id,
      result.duplicate
        ? t(user, "paymentDuplicate")
        : t(user, "paymentSuccess", {
            credit: formatCredits(pack.creditsMicros),
            balance: formatCredits(result.user.balanceMicros),
          }),
      {
        ...threadSendOptions(message),
        replyTo: message.message_id,
        replyMarkup: await this.mainKeyboard(result.user),
      },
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
