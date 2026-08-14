import {
  JA_MESSAGES,
  LANGUAGE_STORAGE_KEY,
  RU_MESSAGES,
  isLanguageLaunchRoute,
  normalizeLanguagePreference,
  resolveLocale,
} from "./src/i18n.mjs";
import {
  DOC_ENDPOINTS,
  curlSample,
  docsCopy,
  quickstartSample,
} from "./src/docs-content.mjs";

const telegram = window.Telegram?.WebApp;
const EN_MESSAGES = Object.freeze({
  "跟随系统": "System default",
  "语言": "Language",
  "Tele API 中转站": "Tele API Relay",
  "Tele API 中转站用户与管理控制台": "Tele API Relay user and admin console",
  "返回首页": "Back to home",
  "服务在线": "Online",
  "控制台概览": "Dashboard overview",
  "欢迎回来": "Welcome back",
  "一个账户，连接三家主流 AI。": "One account for three leading AI providers.",
  "可用服务余额": "Available balance",
  "服务积分": "Service credits",
  "充值余额": "Add credits",
  "创建 API Key": "Create API key",
  "本月调用": "Calls this month",
  "Token 用量": "Token usage",
  "本月消费": "Spend this month",
  "选择路由": "Select route",
  "AI 产品": "AI products",
  "点击即可切换": "Tap to switch",
  "最近活动": "Recent activity",
  "调用记录": "Usage history",
  "全部用量": "All usage",
  "开发者中心": "Developer center",
  "开发者文档": "Developer documentation",
  "查看完整文档": "Open full documentation",
  "文档": "Docs",
  "公开文档": "Public docs",
  "API 密钥": "API keys",
  "新建密钥": "New key",
  "密钥只显示一次": "Keys are shown only once",
  "请在创建后立即复制并安全保存。服务器只存储不可逆哈希。": "Copy and store it securely after creation. The server stores only an irreversible hash.",
  "兼容接口": "Compatible API",
  "复制": "Copy",
  "你好": "Hello",
  "可观测性": "Observability",
  "用量与账单": "Usage and billing",
  "输入 Token": "Input tokens",
  "输出 Token": "Output tokens",
  "累计消费": "Total spend",
  "明细": "Details",
  "最近 20 次调用": "Last 20 calls",
  "资金": "Credits",
  "余额流水": "Balance history",
  "账户中心": "Account",
  "充值与服务": "Top up and services",
  "充值服务额度": "Add service credits",
  "选择套餐后在 Telegram 内完成支付，到账通知和余额更新均自动完成。": "Choose a package and pay in Telegram. Confirmation and balance updates are automatic.",
  "Telegram 用户": "Telegram user",
  "未设置用户名": "No username",
  "打开机器人": "Open bot",
  "官方频道": "Official channel",
  "计费说明": "Billing details",
  "平台根据供应商返回的输入/输出 Token 计费，每个产品的零售价由管理员在控制台配置。余额不足时 Bot 会提示充值。": "Charges are based on provider-reported input and output tokens. Retail prices are configured by the administrator, and the bot prompts users when credits are low.",
  "运营后台": "Operations",
  "管理控制台": "Admin console",
  "刷新": "Refresh",
  "用户数": "Users",
  "总调用": "Total calls",
  "服务收入": "Service revenue",
  "运行状态": "Runtime status",
  "系统配置": "System configuration",
  "PostgreSQL 数据库": "PostgreSQL database",
  "商品管理": "Product management",
  "模型、定价与开关": "Models, pricing and availability",
  "用户管理": "User management",
  "账户与余额": "Accounts and balances",
  "频道运营": "Channel operations",
  "发布宣传": "Publish promotion",
  "正在检查频道权限": "Checking channel permissions",
  "请稍候…": "Please wait…",
  "发布到官方频道": "Publish to official channel",
  "复制宣传文案": "Copy promotional text",
  "添加 Bot 管理员": "Add bot as admin",
  "打开频道手动发布": "Open channel for manual posting",
  "需要先把 Bot 设置为频道管理员，并配置频道 Chat ID。": "First make the bot a channel administrator and configure the channel chat ID.",
  "主导航": "Main navigation",
  "首页": "Home",
  "密钥": "Keys",
  "用量": "Usage",
  "我的": "Account",
  "管理": "Admin",
  "正在连接 Tele API...": "Connecting to Tele API…",
  "新密钥已创建": "New key created",
  "请立即保存": "Save it now",
  "关闭后将无法再次查看完整密钥。": "The full key cannot be viewed again after closing.",
  "关闭": "Close",
  "复制密钥": "Copy key",
  "浏览器预览模式不执行真实操作，请从 Telegram Bot 内打开": "Browser preview does not perform live actions. Open this app from the Telegram bot.",
  "请求失败（HTTP {status}）": "Request failed (HTTP {status})",
  "预览用户": "Preview user",
  "默认密钥": "Default key",
  "中文快速问答，响应快、费用低": "Fast, affordable answers and Chinese language support",
  "长文本、分析与自然写作": "Long documents, analysis and natural writing",
  "通用推理、知识问答与代码": "General reasoning, knowledge and coding",
  "标准包": "Standard",
  "标准包 · 100 Stars": "Standard · 100 Stars",
  "入门包": "Starter",
  "畅用包": "Power",
  "使用中": "Active",
  "选择": "Select",
  "未配置": "Not configured",
  "失败": "Failed",
  "用户": "User",
  "{name}，欢迎回来": "Welcome back, {name}",
  "还没有调用记录，去 Bot 里发送第一条消息吧。": "No calls yet. Send your first message to the bot.",
  "暂无用量记录": "No usage records",
  "暂无余额流水": "No balance history",
  "创建于 {date}": "Created {date}",
  "撤销": "Revoke",
  "还没有 API Key": "No API keys yet",
  "创建后即可通过统一网关调用三个 AI 产品。": "Create a key to access all three AI products through one gateway.",
  "创建后即可通过统一网关调用多种 AI 模型。": "Create a key to access multiple AI models through one gateway.",
  "{amount} 额度": "{amount} credits",
  "推荐": "Recommended",
  "公网控制台": "Public console",
  "待配置": "Needs setup",
  "已验证": "Verified",
  "检查失败": "Check failed",
  "待验证": "Not verified",
  "已配置": "Configured",
  "Bot 已连接，可自动发布": "Bot connected; automatic posting is available",
  "频道已配置，等待 Bot 管理员权限": "Channel configured; waiting for bot admin permission",
  "频道尚未配置": "Channel is not configured",
  "后台发布将自动附带“创建我的 AI 助手”按钮。": "Posts will automatically include a “Create my AI assistant” button.",
  "Telegram 权限检查暂时失败，可刷新后台重试。": "The Telegram permission check failed temporarily. Refresh to retry.",
  "当前可复制文案并由频道所有者手动发布。": "Copy the text and have the channel owner publish it manually.",
  "等待 Bot 管理员权限": "Waiting for bot admin permission",
  "Bot 将以频道身份发布，并附带用户创建入口。": "The bot will post as the channel and include a user entry point.",
  "自动发布需要把 @tele_api_relay_bot 设置为频道管理员并允许发布消息。": "Automatic posting requires @tele_api_relay_bot to be a channel administrator with permission to post messages.",
  "真实请求通过": "Live request passed",
  "最近检查失败": "Latest check failed",
  "尚未真实验证": "Not live-tested",
  "API Key 未配置": "API key not configured",
  "状态未知": "Unknown status",
  "尚无检查记录": "No checks yet",
  "未配置地址": "Address not configured",
  "上游模型": "Upstream model",
  "输入积分/百万 Token": "Input credits / million tokens",
  "输出积分/百万 Token": "Output credits / million tokens",
  "测试上游": "Test provider",
  "保存产品配置": "Save product settings",
  "{count} 次调用": "{count} calls",
  "调账": "Adjust",
  "预览模式：模型切换效果已展示": "Preview mode: model switching is shown",
  "已切换到 {name}": "Switched to {name}",
  "请输入密钥名称": "Enter a key name",
  "支付成功，正在刷新余额": "Payment successful. Refreshing balance…",
  "产品配置已保存": "Product settings saved",
  "确认撤销这个 API Key？撤销后不可恢复。": "Revoke this API key? This cannot be undone.",
  "密钥已撤销": "Key revoked",
  "将发送一次最小真实请求，可能产生少量上游费用。确认继续？": "This sends one minimal live request and may incur a small provider charge. Continue?",
  "检查中…": "Checking…",
  "上游真实请求通过": "Live provider request passed",
  "输入调账金额（正数加余额，负数扣余额）": "Enter adjustment amount (positive adds credit; negative deducts it)",
  "调账备注": "Adjustment note",
  "运营赠送": "Promotional credit",
  "手工调账": "Manual adjustment",
  "余额已调整": "Balance adjusted",
  "密钥已复制": "Key copied",
  "接口地址已复制": "Endpoint copied",
  "宣传文案已复制": "Promotional text copied",
  "后台数据已刷新": "Admin data refreshed",
  "宣传消息已发布到频道": "Promotional message published to the channel",
  "界面预览": "UI preview",
  "当前是浏览器预览；真实数据请从 Bot 内打开": "Browser preview only. Open from the bot to use live data.",
  "控制台连接失败": "Could not connect to the console",
  "重新加载": "Reload",
  "🚀 Tele API 中转站现已开放\n\n一个 Telegram Bot 即可使用 DeepSeek、Claude 与 OpenAI，支持余额、用量和 API Key 控制台。点击下方按钮创建你的 AI 助手。": "🚀 Tele API Relay is now live\n\nUse DeepSeek, Claude and OpenAI through one Telegram bot, with balance, usage and API key management. Tap below to create your AI assistant.",
  "一个账户，连接多家领先 AI。": "One account for leading AI models.",
  "多模型目录": "Model catalog",
  "查找最适合当前任务的模型": "Find the right model for every task",
  "搜索模型或提供商": "Search models or providers",
  "模型分类": "Model categories",
  "精选": "Featured",
  "推理": "Reasoning",
  "快速": "Fast",
  "编程": "Coding",
  "长上下文": "Long Context",
  "图像": "Image",
  "视频": "Video",
  "暂无匹配模型": "No matching models",
  "尝试其他关键词或分类。": "Try another keyword or category.",
  "文本": "Text",
  "多模态": "Multimodal",
  "仅 API": "API ONLY",
  "通过 API Key 调用": "Use with an API key",
  "该模型仅支持通过 API Key 调用，不能设为对话模型。": "This model is API-only and cannot be selected for chat.",
  "视频模型仅支持通过 API Key 调用，不能设为对话模型。": "Video models are API-only and cannot be selected for chat.",
  "输入 {input} · 输出 {output}": "Input {input} · output {output}",
  "按生成量计费": "Usage-based generation pricing",
});

function readLanguagePreference() {
  try {
    return normalizeLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return "en";
  }
}

function detectLocale(preference) {
  return resolveLocale({ preference });
}

const languagePreference = readLanguagePreference();
const activeLocale = detectLocale(languagePreference);
const ACTIVE_MESSAGES = activeLocale === "ja"
  ? Object.freeze({ ...EN_MESSAGES, ...JA_MESSAGES })
  : activeLocale === "ru"
    ? Object.freeze({ ...EN_MESSAGES, ...RU_MESSAGES })
    : activeLocale === "en"
      ? EN_MESSAGES
      : Object.freeze({});
const state = {
  data: null,
  docs: null,
  admin: null,
  preview: false,
  anonymous: false,
  page: "home",
  newSecret: "",
  locale: activeLocale,
  modelCategory: "featured",
  modelSearch: "",
};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let toastTimer;

function t(message, values = {}) {
  const template = ACTIVE_MESSAGES[message] || message;
  return template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? `{${key}}`));
}

function initializeLanguageControl() {
  const select = $("#languageSelect");
  if (!select) return;
  select.value = languagePreference;
  select.addEventListener("change", () => {
    const preference = normalizeLanguagePreference(select.value);
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, preference);
    } catch {
      // The selected language still applies for this reload when storage is unavailable.
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("lang");
    if (isLanguageLaunchRoute(url.searchParams.get("page"))) url.searchParams.delete("page");
    window.history.replaceState(null, "", url);
    if (telegram?.initData && !state.preview && !state.anonymous) {
      const preferenceUrl = new URL("api/preferences", document.baseURI);
      void fetch(preferenceUrl, {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Init-Data": telegram.initData,
        },
        body: JSON.stringify({ locale: preference }),
      }).catch(() => undefined);
    }
    window.location.reload();
  });
}

function expandLanguageControl() {
  const control = $(".language-control");
  const select = $("#languageSelect");
  if (!control || !select) return;
  control.classList.add("expanded");
  control.setAttribute("aria-expanded", "true");
  select.size = 4;
  requestAnimationFrame(() => {
    control.scrollIntoView({ behavior: "smooth", block: "nearest" });
    try {
      select.focus({ preventScroll: true });
    } catch {
      select.focus();
    }
  });
  select.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (control.contains(document.activeElement)) return;
      control.classList.remove("expanded");
      control.setAttribute("aria-expanded", "false");
      select.removeAttribute("size");
    }, 120);
  }, { once: true });
}

function applyLocale() {
  document.documentElement.lang = activeLocale;
  document.documentElement.dir = "ltr";
  document.documentElement.dataset.locale = activeLocale;
  document.title = t(document.title);
  const description = document.querySelector('meta[name="description"]');
  if (description) description.content = t(description.content);

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const source = node.nodeValue;
    const trimmed = source.trim();
    if (!trimmed || !ACTIVE_MESSAGES[trimmed]) continue;
    node.nodeValue = source.replace(trimmed, t(trimmed));
  }
  for (const element of $$('[aria-label], [title], [placeholder]')) {
    for (const attribute of ["aria-label", "title", "placeholder"]) {
      if (element.hasAttribute(attribute)) element.setAttribute(attribute, t(element.getAttribute(attribute)));
    }
  }
  const channelPost = $("#channelPost");
  if (channelPost) channelPost.value = t(channelPost.value.trim());
  const balanceBadge = $(".balance-badge");
  if (balanceBadge) balanceBadge.textContent = creditLabel();
  if (activeLocale !== "zh-CN") {
    const codeSample = $(".docs-card pre code");
    if (codeSample) codeSample.textContent = codeSample.textContent.replace('"content":"你好"', `"content":"${t("你好")}"`);
  }
  document.documentElement.classList.remove("i18n-pending");
}

function creditUnit() {
  return {
    "zh-CN": "积分",
    ja: "クレジット",
    ru: "кредитов",
  }[activeLocale] || "credits";
}

function creditLabel() {
  return {
    "zh-CN": "服务积分",
    ja: "サービスクレジット",
    ru: "Сервисные кредиты",
  }[activeLocale] || "Service credits";
}

function packDisplayLabel(pack) {
  return t({ starter: "入门包", standard: "标准包", power: "畅用包" }[pack?.id] || pack?.label || "Credit pack");
}

function ledgerNote(item) {
  const note = String(item?.note || item?.type || "");
  const known = {
    "管理员初始额度": { en: "Administrator opening credits", "zh-CN": "管理员初始额度", ja: "管理者初期クレジット", ru: "Начальные кредиты администратора" },
    "新用户体验额度": { en: "Welcome credits", "zh-CN": "新用户体验额度", ja: "ウェルカムクレジット", ru: "Приветственные кредиты" },
    "Telegram Stars 退款扣回额度": { en: "Telegram Stars refund reversal", "zh-CN": "Telegram Stars 退款扣回额度", ja: "Telegram Stars 払い戻し調整", ru: "Списание при возврате Telegram Stars" },
  };
  if (known[note]) return known[note][activeLocale] || known[note].en;
  const packNames = {
    en: ["Starter pack", "Standard pack", "Power pack"],
    "zh-CN": ["入门包", "标准包", "畅用包"],
    ja: ["スターターパック", "スタンダードパック", "パワーパック"],
    ru: ["Стартовый пакет", "Стандартный пакет", "Расширенный пакет"],
  }[activeLocale] || ["Starter pack", "Standard pack", "Power pack"];
  return note
    .replace(/^入门包(?= · \d+ Stars$)/, packNames[0])
    .replace(/^标准包(?= · \d+ Stars$)/, packNames[1])
    .replace(/^畅用包(?= · \d+ Stars$)/, packNames[2]);
}

function formatCredits(micros, digits = 2, suffix = true) {
  const value = new Intl.NumberFormat(activeLocale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(micros || 0) / 1_000_000);
  return suffix ? `${value} ${creditUnit()}` : value;
}

function formatNumber(value) {
  return new Intl.NumberFormat(activeLocale, {
    notation: Number(value) > 9999 ? "compact" : "standard",
  }).format(Number(value || 0));
}

function numericInputValue(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  })[char]);
}

function showToast(message, type = "normal") {
  const toast = $("#toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add("show");
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function haptic(kind = "light") {
  if (state.preview || !telegram?.initData) return;
  try {
    telegram?.HapticFeedback?.impactOccurred(kind);
  } catch {
    // Haptics are optional.
  }
}

async function api(path, options = {}) {
  if (state.preview || state.anonymous) {
    throw new Error(t("浏览器预览模式不执行真实操作，请从 Telegram Bot 内打开"));
  }
  const appUrl = new URL(String(path || "").replace(/^\/+/, ""), document.baseURI);
  const response = await fetch(appUrl, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data": telegram?.initData || "",
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || t("请求失败（HTTP {status}）", { status: response.status }));
  return data;
}

async function publicApi(path) {
  const appUrl = new URL(String(path || "").replace(/^\/+/, ""), document.baseURI);
  const response = await fetch(appUrl, { headers: { Accept: "application/json" } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `Request failed (HTTP ${response.status})`);
  return data;
}

function previewData() {
  const now = new Date().toISOString();
  return {
    user: {
      id: "preview",
      firstName: t("预览用户"),
      username: "tele_preview",
      role: "admin",
      balanceMicros: 12_800_000,
      selectedProductId: "deepseek-v4-flash",
      apiKeys: [{
        id: "preview-key",
        name: t("默认密钥"),
        preview: "relay_A1B2••••9X7K",
        active: true,
        createdAt: now,
      }],
    },
    metrics: { calls: 128, inputTokens: 86_420, outputTokens: 24_750, spendMicros: 3_260_000 },
    products: [
      {
        id: "deepseek-v4-flash",
        provider: "deepseek",
        name: "DeepSeek V4 Flash",
        shortName: "DeepSeek",
        model: "deepseek-v4-flash",
        icon: "DS",
        description: t("中文快速问答，响应快、费用低"),
        enabled: true,
        available: true,
        modality: "text",
        featured: true,
        categories: ["featured", "fast", "reasoning"],
        inputCnyPerMillion: 2,
        outputCnyPerMillion: 8,
      },
      {
        id: "claude-sonnet",
        provider: "anthropic",
        name: "Claude Sonnet",
        shortName: "Claude",
        model: "claude-sonnet-4-6",
        icon: "CL",
        description: t("长文本、分析与自然写作"),
        enabled: true,
        available: true,
        modality: "text",
        featured: true,
        categories: ["featured", "reasoning", "long-context"],
        inputCnyPerMillion: 25,
        outputCnyPerMillion: 125,
      },
      {
        id: "openai-fast",
        provider: "openai",
        name: "OpenAI Fast",
        shortName: "OpenAI",
        model: "gpt-5.4-mini",
        icon: "OA",
        description: t("通用推理、知识问答与代码"),
        enabled: true,
        available: true,
        modality: "text",
        featured: true,
        categories: ["featured", "fast", "coding"],
        inputCnyPerMillion: 5,
        outputCnyPerMillion: 25,
      },
      {
        id: "gemini-pro",
        provider: "google",
        name: "Gemini 2.5 Pro",
        shortName: "Gemini",
        model: "google/gemini-2.5-pro",
        icon: "GM",
        description: "Long-context reasoning with multimodal input",
        enabled: true,
        available: true,
        modality: ["text", "image"],
        categories: ["reasoning", "long-context", "image"],
        inputCnyPerMillion: 9,
        outputCnyPerMillion: 72,
      },
      {
        id: "qwen-coder",
        provider: "alibaba",
        name: "Qwen Coder",
        shortName: "Qwen",
        model: "qwen/qwen3-coder",
        icon: "QW",
        description: "Fast coding, debugging and agentic workflows",
        enabled: true,
        available: true,
        modality: "text",
        categories: ["fast", "coding", "long-context"],
        inputCnyPerMillion: 4,
        outputCnyPerMillion: 16,
      },
      {
        id: "seedance-2",
        provider: "bytedance",
        name: "Seedance 2.0",
        shortName: "Seedance",
        model: "bytedance/seedance-2.0",
        icon: "SD",
        description: "Text, image and reference-guided video generation",
        enabled: true,
        available: true,
        modality: "video",
        apiOnly: true,
        categories: ["video"],
      },
    ],
    recentUsage: [
      {
        id: "1",
        productId: "deepseek-v4-flash",
        model: "deepseek-v4-flash",
        inputTokens: 820,
        outputTokens: 244,
        costMicros: 3592,
        success: true,
        source: "bot",
        createdAt: now,
      },
      {
        id: "2",
        productId: "claude-sonnet",
        model: "claude-sonnet-4-6",
        inputTokens: 1360,
        outputTokens: 486,
        costMicros: 94_750,
        success: true,
        source: "api",
        createdAt: now,
      },
    ],
    recentLedger: [{
      id: "1",
      type: "telegram_stars_topup",
      amountMicros: 12_000_000,
      note: t("标准包 · 100 Stars"),
      createdAt: now,
    }],
    topupPacks: [
      { id: "starter", label: t("入门包"), stars: 50, creditsMicros: 5_000_000 },
      { id: "standard", label: t("标准包"), stars: 100, creditsMicros: 12_000_000 },
      { id: "power", label: t("畅用包"), stars: 300, creditsMicros: 40_000_000 },
    ],
    links: { bot: "https://t.me/tele_api_relay_bot", channel: "", gateway: "/v1" },
  };
}

function docsResponseSample(endpointId) {
  if (["chat", "agent"].includes(endpointId)) {
    return JSON.stringify({
      object: "chat.completion",
      choices: [{ message: { role: "assistant", content: "Hello from Tele API Relay." } }],
      usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
      billing: { unit: "credits", cost_micros: 240, balance_micros: 9_999_760 },
    }, null, 2);
  }
  if (endpointId === "models") {
    return JSON.stringify({ object: "list", data: [{ id: "model-id", modality: "text->text" }] }, null, 2);
  }
  if (endpointId === "video-models") {
    return JSON.stringify({
      object: "list",
      data: [{
        id: "bytedance/seedance-2.0-mini",
        product_id: "bytedance/seedance-2.0-mini",
        modality: "text->video",
        video_attributes: { duration: [5, 10], resolution: ["720p"] },
      }],
    }, null, 2);
  }
  if (endpointId === "create-video") {
    return JSON.stringify({
      id: "local-video-id",
      object: "video",
      status: "pending",
      progress: 0,
      billing: { unit: "credits", reserved_micros: 1_200_000, cost_micros: 0 },
    }, null, 2);
  }
  if (endpointId === "get-video") {
    return JSON.stringify({
      id: "local-video-id",
      object: "video",
      status: "completed",
      progress: 100,
      output_url: "https://example.invalid/video.mp4",
      billing: { unit: "credits", reserved_micros: 1_200_000, cost_micros: 980_000 },
    }, null, 2);
  }
  return JSON.stringify({ id: "local-video-id", object: "video", status: "cancelled" }, null, 2);
}

function docsProductKind(product) {
  const outputs = Array.isArray(product.outputModalities) ? product.outputModalities : [];
  if (String(product.modality || "").includes("video") || outputs.includes("video")) return "video";
  if (!product.apiOnly && (outputs.length === 0 || outputs.includes("text"))) return "text";
  return "";
}

function docsModelPricing(product, copy) {
  if (docsProductKind(product) === "video") {
    return copy.variableVideoPrice;
  }
  const input = Number(product.pricing?.inputPerMillion || 0);
  const output = Number(product.pricing?.outputPerMillion || 0);
  return `${input} / ${output} ${copy.creditsPerM}`;
}

function renderDocs() {
  const root = $("#docsRoot");
  if (!root) return;
  const copy = docsCopy(activeLocale);
  const docs = state.docs || {};
  const apiBase = String(docs.apiBase || new URL("v1", document.baseURI)).replace(/\/$/, "");
  const products = Array.isArray(docs.products) && docs.products.length
    ? docs.products
    : (state.data?.products || []).filter((product) => product.available && docsProductKind(product)).map((product) => ({
        ...product,
        upstreamModel: product.model,
        pricing: {
          unit: "credits",
          inputPerMillion: product.inputCreditsPerMillion ?? product.inputCnyPerMillion,
          outputPerMillion: product.outputCreditsPerMillion ?? product.outputCnyPerMillion,
        },
      }));
  const member = Boolean(state.data && !state.anonymous);
  const botUrl = docs.botUrl || state.data?.links?.bot || "https://t.me/tele_api_relay_bot";
  const actionMarkup = member
    ? '<button class="button docs-primary" data-page-link="keys">' + escapeHtml(copy.createKey) + '</button>' +
      '<button class="button secondary" data-page-link="usage">' + escapeHtml(copy.viewUsage) + '</button>'
    : '<a class="button docs-primary" href="' + escapeHtml(botUrl) + '">' + escapeHtml(copy.openTelegram) + '</a>';
  const modelsMarkup = products.map((product) => {
    const video = docsProductKind(product) === "video";
    return '<article class="docs-model-card"><span class="docs-model-icon ' + escapeHtml(product.provider || "ai") + '">' +
      escapeHtml((product.shortName || product.name || "AI").slice(0, 2).toUpperCase()) + '</span><div><strong>' +
      escapeHtml(product.name || product.id) + '</strong><code>' + escapeHtml(product.id) + '</code><small>' +
      escapeHtml(docsModelPricing(product, copy)) + '</small></div><span class="docs-model-kind ' + (video ? "video" : "") + '">' +
      escapeHtml(video ? copy.videoModel : copy.textModel) + '</span></article>';
  }).join("");
  const endpointMarkup = DOC_ENDPOINTS.map((endpoint, index) => {
    const requestId = `docs-request-${endpoint.id}`;
    const responseId = `docs-response-${endpoint.id}`;
    return '<details class="docs-endpoint"' + (index === 0 ? " open" : "") + '><summary><span class="method ' +
      endpoint.method.toLowerCase() + '">' + endpoint.method + '</span><code>' + escapeHtml(endpoint.path) +
      '</code><span class="endpoint-chevron">⌄</span></summary><div class="endpoint-body"><p>' +
      escapeHtml(copy[endpoint.copyKey]) + '</p><div class="endpoint-note">' + escapeHtml(copy.authRequired) +
      (endpoint.idempotent ? '<br>' + escapeHtml(copy.idemRequired) : "") + '</div><div class="code-title"><span>' +
      escapeHtml(copy.request) + '</span><button data-copy-doc="' + requestId + '">' + escapeHtml(copy.copy) +
      '</button></div><pre><code id="' + requestId + '">' + escapeHtml(curlSample(apiBase, endpoint)) +
      '</code></pre><div class="code-title"><span>' + escapeHtml(copy.response) + '</span><button data-copy-doc="' +
      responseId + '">' + escapeHtml(copy.copy) + '</button></div><pre><code id="' + responseId + '">' +
      escapeHtml(docsResponseSample(endpoint.id)) + '</code></pre></div></details>';
  }).join("");
  const textProducts = products.filter((product) => docsProductKind(product) === "text");
  const selectedId = state.data?.user?.selectedProductId;
  const playgroundMarkup = member
    ? '<form class="playground-card" id="playgroundForm"><div class="playground-grid"><label><span>' +
      escapeHtml(copy.model) + '</span><select name="productId">' + textProducts.map((product) => '<option value="' +
      escapeHtml(product.id) + '"' + (product.id === selectedId ? " selected" : "") + '>' + escapeHtml(product.name) +
      '</option>').join("") + '</select></label><label><span>' + escapeHtml(copy.prompt) + '</span><textarea name="prompt" rows="4" maxlength="8000" placeholder="' +
      escapeHtml(copy.promptPlaceholder) + '"></textarea></label></div><button class="button full docs-primary" type="submit">' +
      escapeHtml(copy.run) + '</button><div class="playground-output" id="playgroundOutput"><span>' + escapeHtml(copy.result) +
      '</span><p>' + escapeHtml(copy.emptyResult) + '</p><small id="playgroundUsage"></small></div></form>'
    : '<div class="docs-locked"><span>↗</span><div><strong>' + escapeHtml(copy.playground) + '</strong><p>' +
      escapeHtml(copy.anonymousPlayground) + '</p></div><a class="button secondary" href="' + escapeHtml(botUrl) + '">' +
      escapeHtml(copy.openTelegram) + '</a></div>';

  root.innerHTML = '<header class="docs-hero" id="docs-overview"><div class="docs-access"><i></i>' +
    escapeHtml(member ? copy.memberMode : copy.publicMode) + '</div><p class="eyebrow">' + escapeHtml(copy.eyebrow) +
    '</p><h1>' + escapeHtml(copy.title) + '</h1><p class="docs-lede">' + escapeHtml(copy.intro) +
    '</p><div class="docs-actions">' + actionMarkup + '</div></header>' +
    '<nav class="docs-jump" aria-label="' + escapeHtml(copy.sectionsLabel) + '"><a href="#docs-overview">' + escapeHtml(copy.navOverview) +
    '</a><a href="#docs-models">' + escapeHtml(copy.navModels) + '</a><a href="#docs-reference">' + escapeHtml(copy.navReference) +
    '</a><a href="#docs-playground">' + escapeHtml(copy.navPlayground) + '</a></nav>' +
    '<section class="docs-facts"><article><span>' + escapeHtml(copy.apiBase) + '</span><code>' + escapeHtml(apiBase) +
    '</code></article><article><span>' + escapeHtml(copy.authentication) + '</span><strong>' + escapeHtml(copy.authValue) +
    '</strong></article><article><span>' + escapeHtml(copy.billing) + '</span><strong>' + escapeHtml(copy.billingValue) +
    '</strong></article></section>' +
    '<section class="docs-section"><p class="eyebrow">' + escapeHtml(copy.start) + '</p><h2>' + escapeHtml(copy.quickstart) +
    '</h2><p>' + escapeHtml(copy.quickstartBody) + '</p><div class="code-title"><span>cURL</span><button data-copy-doc="docs-quickstart-code">' +
    escapeHtml(copy.copy) + '</button></div><pre><code id="docs-quickstart-code">' + escapeHtml(quickstartSample(apiBase)) +
    '</code></pre></section>' +
    '<section class="docs-section" id="docs-models"><p class="eyebrow">' + escapeHtml(copy.models) + '</p><h2>' +
    escapeHtml(copy.models) + '</h2><p>' + escapeHtml(copy.modelsBody) + '</p><div class="docs-model-list">' + modelsMarkup +
    '</div></section>' +
    '<section class="docs-section" id="docs-reference"><p class="eyebrow">API</p><h2>' + escapeHtml(copy.endpoints) +
    '</h2><p>' + escapeHtml(copy.endpointsBody) + '</p><div class="docs-endpoints">' + endpointMarkup + '</div></section>' +
    '<section class="docs-safety"><article><span>◎</span><div><strong>' + escapeHtml(copy.billingTitle) + '</strong><p>' +
    escapeHtml(copy.billingBody) + '</p></div></article><article><span>!</span><div><strong>' + escapeHtml(copy.errorTitle) +
    '</strong><p>' + escapeHtml(copy.errorBody) + '</p><code>' + escapeHtml(copy.errorCodes) + '</code></div></article></section>' +
    '<section class="docs-section" id="docs-playground"><p class="eyebrow">' + escapeHtml(copy.playground) + '</p><h2>' +
    escapeHtml(copy.playgroundTitle) + '</h2><p>' + escapeHtml(member ? copy.playgroundBody : copy.anonymousPlayground) +
    '</p>' + playgroundMarkup + '</section>' +
    (member ? '<section class="docs-key-cta"><div><strong>' + escapeHtml(copy.keyCta) + '</strong><p>' + escapeHtml(copy.keyCtaBody) +
      '</p></div><button class="button secondary" data-page-link="keys">' + escapeHtml(copy.goKeys) + '</button></section>' : "") +
    '<footer class="docs-footer">' + escapeHtml(copy.footer) + '</footer>';
}

async function runPlayground(form) {
  const copy = docsCopy(activeLocale);
  const button = form.querySelector('button[type="submit"]');
  const output = $("#playgroundOutput");
  const usage = $("#playgroundUsage");
  const formData = new FormData(form);
  const prompt = String(formData.get("prompt") || "").trim();
  if (!prompt) throw new Error(copy.promptPlaceholder);
  button.disabled = true;
  button.textContent = copy.running;
  output.classList.add("loading-result");
  try {
    const result = state.preview
      ? {
          output: `Preview response: ${prompt}`,
          usage: { inputTokens: 8, outputTokens: 12 },
          billing: { costMicros: 420, balanceMicros: state.data.user.balanceMicros - 420 },
        }
      : await api("/api/playground/chat", {
          method: "POST",
          body: JSON.stringify({ productId: formData.get("productId"), prompt, maxTokens: 800 }),
        });
    output.querySelector("p").textContent = result.output;
    usage.textContent = `${copy.usage}: ${result.usage.inputTokens + result.usage.outputTokens} tokens · ${formatCredits(result.billing.costMicros, 4)}`;
    if (!state.preview) await refreshUser();
  } finally {
    output.classList.remove("loading-result");
    button.disabled = false;
    button.textContent = copy.run;
  }
}

function productById(id) {
  return state.data.products.find((product) => product.id === id) || {
    name: id,
    icon: "AI",
    provider: "",
  };
}

const MODEL_CATEGORIES = Object.freeze([
  { id: "featured", label: "精选" },
  { id: "reasoning", label: "推理" },
  { id: "fast", label: "快速" },
  { id: "coding", label: "编程" },
  { id: "long-context", label: "长上下文" },
  { id: "image", label: "图像" },
  { id: "video", label: "视频" },
]);

function normalizedProductModalities(product) {
  const source = product.modality ?? product.modalities ?? product.outputModality ?? "text";
  const declared = [
    ...(Array.isArray(product.inputModalities) ? product.inputModalities : []),
    ...(Array.isArray(product.outputModalities) ? product.outputModalities : []),
  ];
  const values = declared.length
    ? declared
    : Array.isArray(source)
      ? source
      : typeof source === "object" && source
        ? [...(Array.isArray(source.input) ? source.input : []), ...(Array.isArray(source.output) ? source.output : [])]
        : String(source).split(/[^a-z0-9]+/i);
  const normalized = values
    .map((value) => String(value || "").trim().toLowerCase())
    .filter(Boolean);
  return normalized.length ? [...new Set(normalized)] : ["text"];
}

function normalizedProductCategories(product) {
  const raw = [product.category, ...(Array.isArray(product.categories) ? product.categories : []), ...(Array.isArray(product.tags) ? product.tags : [])]
    .flatMap((value) => String(value || "").toLowerCase().split(/[,+/]/))
    .map((value) => value.trim().replace(/[ _]+/g, "-"))
    .filter(Boolean);
  const capabilities = Array.isArray(product.capabilities)
    ? product.capabilities.map((value) => String(value).toLowerCase().replace(/[ _]+/g, "-"))
    : [];
  const categories = new Set([...raw, ...capabilities]);
  const modalities = normalizedProductModalities(product);
  const searchText = [product.id, product.name, product.shortName, product.model, product.description]
    .map((value) => String(value || "").toLowerCase())
    .join(" ");
  if (product.featured === true) categories.add("featured");
  if (product.reasoning === true) categories.add("reasoning");
  if (product.fast === true) categories.add("fast");
  if (product.coding === true) categories.add("coding");
  if (product.longContext === true || product.long_context === true) categories.add("long-context");
  if (/\b(reason|reasoning|thinking)\b/.test(searchText)) categories.add("reasoning");
  if (/\b(fast|flash|mini|haiku|lightning|turbo)\b/.test(searchText)) categories.add("fast");
  if (/\b(code|coder|coding|programming)\b/.test(searchText)) categories.add("coding");
  if (/long[ -]?context/.test(searchText) || Number(product.inputSchema?.contextLength || product.contextLength) >= 128_000) categories.add("long-context");
  if (modalities.includes("image")) categories.add("image");
  if (modalities.includes("video")) categories.add("video");
  const hasDiscoveryMetadata = product.featured !== undefined || product.category || product.categories || product.tags || product.capabilities || product.modality || product.modalities;
  if (!hasDiscoveryMetadata) categories.add("featured");
  return categories;
}

function isApiOnlyProduct(product) {
  return Boolean(product.apiOnly || product.api_only || normalizedProductModalities(product).includes("video"));
}

function isSelectableProduct(product) {
  return product.available !== false && product.enabled !== false && !isApiOnlyProduct(product);
}

function apiOnlySelectionMessage(product) {
  const isVideo = normalizedProductModalities(product).includes("video") || normalizedProductCategories(product).has("video");
  return t(isVideo
    ? "视频模型仅支持通过 API Key 调用，不能设为对话模型。"
    : "该模型仅支持通过 API Key 调用，不能设为对话模型。");
}

function modalityLabel(product) {
  const modalities = normalizedProductModalities(product);
  if (modalities.includes("video")) return t("视频");
  if (modalities.includes("image") && modalities.includes("text")) return t("多模态");
  if (modalities.includes("image")) return t("图像");
  return t("文本");
}

function productPricingLabel(product) {
  if (normalizedProductModalities(product).includes("video")) return t("按生成量计费");
  const input = Number(product.inputCreditsPerMillion ?? product.inputCnyPerMillion);
  const output = Number(product.outputCreditsPerMillion ?? product.outputCnyPerMillion);
  if (!Number.isFinite(input) || !Number.isFinite(output)) return "";
  return t("输入 {input} · 输出 {output}", {
    input: `${input} ${creditUnit()}/M`,
    output: `${output} ${creditUnit()}/M`,
  });
}

function renderModelCategories() {
  const rail = $("#modelCategories");
  if (!rail) return;
  rail.innerHTML = MODEL_CATEGORIES.map((category) =>
    '<button class="model-category ' + (category.id === state.modelCategory ? "active" : "") +
    '" type="button" data-model-category="' + category.id + '" aria-pressed="' +
    String(category.id === state.modelCategory) + '">' + escapeHtml(t(category.label)) + "</button>"
  ).join("");
}

function renderProducts() {
  renderModelCategories();
  const grid = $("#productGrid");
  const previousScroll = grid.scrollLeft;
  const query = state.modelSearch.trim().toLocaleLowerCase(activeLocale);
  const products = state.data.products.filter((product) => {
    if (!normalizedProductCategories(product).has(state.modelCategory)) return false;
    if (!query) return true;
    return [product.name, product.shortName, product.model, product.provider, t(product.description)]
      .some((value) => String(value || "").toLocaleLowerCase(activeLocale).includes(query));
  });
  grid.innerHTML = products.length ? products.map((product) => {
    const selected = product.id === state.data.user.selectedProductId;
    const selectable = isSelectableProduct(product);
    const apiOnly = isApiOnlyProduct(product);
    const element = selectable ? "button" : "article";
    const pricing = productPricingLabel(product);
    return '<' + element + ' class="product-card ' +
      (selected ? "selected " : "") +
      (!selectable ? "disabled " : "") + (apiOnly ? "api-only " : "") +
      '"' + (selectable ? ' type="button" data-select-product="' + escapeHtml(product.id) + '" aria-pressed="' + String(selected) + '"' : ' aria-disabled="true" data-api-only-product="' + (apiOnly ? escapeHtml(product.id) : "") + '"') + ">" +
      '<span class="product-card-head"><span class="product-icon ' + escapeHtml(product.provider) + '">' +
      escapeHtml(product.icon || "AI") + '</span><span class="product-title"><strong>' + escapeHtml(product.name) +
      '</strong><small>' + escapeHtml(product.provider || "AI") + '</small></span>' +
      (apiOnly ? '<span class="api-only-badge">' + escapeHtml(t("仅 API")) + '</span>' : "") + '</span>' +
      '<span class="model-tags"><span>' + escapeHtml(modalityLabel(product)) + '</span>' +
      (product.featured ? '<span>' + escapeHtml(t("精选")) + '</span>' : "") + '</span>' +
      '<span class="product-description">' + escapeHtml(t(product.description || "")) + '</span>' +
      '<code class="product-model">' + escapeHtml(product.model) + '</code>' +
      '<span class="product-card-foot"><small>' + escapeHtml(pricing) + '</small><span class="product-state">' +
      escapeHtml(selected ? t("使用中") : apiOnly ? t("通过 API Key 调用") : selectable ? t("选择") : t("未配置")) +
      "</span></span></" + element + ">";
  }).join("") : '<div class="empty-state model-empty"><strong>' + escapeHtml(t("暂无匹配模型")) +
    '</strong><p>' + escapeHtml(t("尝试其他关键词或分类。")) + '</p></div>';
  grid.scrollLeft = Math.min(previousScroll, grid.scrollWidth);
}

function usageRow(item, compact = false) {
  const product = productById(item.productId);
  const time = new Date(item.createdAt).toLocaleString(activeLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return '<div class="activity-row ' + (item.success ? "" : "failed") + '">' +
    '<span class="product-icon tiny ' + escapeHtml(product.provider) + '">' +
    escapeHtml(product.icon) + "</span>" +
    '<span class="activity-copy"><strong>' + escapeHtml(product.name) +
    "</strong><small>" + escapeHtml(item.source) + " · " + time +
    (compact ? "" : " · " + formatNumber(item.inputTokens + item.outputTokens) + " tokens") +
    "</small></span>" +
    '<span class="activity-cost">' +
    (item.success ? formatCredits(item.costMicros, 4) : t("失败")) +
    "</span></div>";
}

function renderUser() {
  const { user, metrics } = state.data;
  const name = user.firstName || user.username || t("用户");
  $("#greeting").textContent = t("{name}，欢迎回来", { name });
  $("#avatar").textContent = name.slice(0, 1).toUpperCase();
  $("#profileAvatar").textContent = name.slice(0, 1).toUpperCase();
  $("#profileName").textContent = name;
  $("#profileUsername").textContent = user.username ? "@" + user.username : "Telegram ID " + user.id;
  $("#rolePill").textContent = user.role.toUpperCase();
  $("#balance").textContent = formatCredits(user.balanceMicros, 2, false);
  $("#metricCalls").textContent = formatNumber(metrics.calls);
  $("#metricTokens").textContent = formatNumber(metrics.inputTokens + metrics.outputTokens);
  $("#metricSpend").textContent = formatCredits(metrics.spendMicros, 2, false);
  $("#usageInput").textContent = formatNumber(metrics.inputTokens);
  $("#usageOutput").textContent = formatNumber(metrics.outputTokens);
  $("#usageSpend").textContent = formatCredits(metrics.spendMicros);
  $("#botLink").href = state.data.links.bot;
  const channelLink = $("#channelLink");
  channelLink.href = state.data.links.channel || "#";
  channelLink.classList.toggle("disabled", !state.data.links.channel);
  $("#gatewayEndpoint").textContent = state.data.links.gateway + "/chat/completions";
  $$(".admin-nav").forEach((node) => node.classList.toggle("visible", user.role === "admin"));
  renderProducts();

  $("#recentUsage").innerHTML = state.data.recentUsage.length
    ? state.data.recentUsage.slice(0, 5).map((item) => usageRow(item, true)).join("")
    : '<div class="empty-state">' + escapeHtml(t("还没有调用记录，去 Bot 里发送第一条消息吧。")) + '</div>';
  $("#usageList").innerHTML = state.data.recentUsage.length
    ? state.data.recentUsage.map((item) => usageRow(item)).join("")
    : '<div class="empty-state">' + escapeHtml(t("暂无用量记录")) + '</div>';
  $("#ledgerList").innerHTML = state.data.recentLedger.length
    ? state.data.recentLedger.map((item) =>
      '<div class="ledger-row"><span><strong>' + escapeHtml(ledgerNote(item)) +
      "</strong><small>" + new Date(item.createdAt).toLocaleString(activeLocale) +
      '</small></span><b class="' + (item.amountMicros >= 0 ? "positive" : "") + '">' +
      (item.amountMicros >= 0 ? "+" : "") + formatCredits(item.amountMicros) + "</b></div>"
    ).join("")
    : '<div class="empty-state">' + escapeHtml(t("暂无余额流水")) + '</div>';
  $("#keyList").innerHTML = user.apiKeys.length
    ? user.apiKeys.map((key) =>
      '<article class="key-card"><span class="key-symbol">SK</span><span><strong>' +
      escapeHtml(key.name) + "</strong><code>" + escapeHtml(key.preview) +
      "</code><small>" + escapeHtml(t("创建于 {date}", { date: new Date(key.createdAt).toLocaleDateString(activeLocale) })) +
      '</small></span><button data-revoke-key="' + escapeHtml(key.id) + '">' + escapeHtml(t("撤销")) + '</button></article>'
    ).join("")
    : '<div class="empty-state"><strong>' + escapeHtml(t("还没有 API Key")) + '</strong><p>' + escapeHtml(t("创建后即可通过统一网关调用多种 AI 模型。")) + '</p></div>';
  $("#packGrid").innerHTML = state.data.topupPacks.map((pack, index) =>
    '<button class="pack-card ' + (index === 1 ? "recommended" : "") +
    '" data-topup-pack="' + escapeHtml(pack.id) + '"><span>' + escapeHtml(packDisplayLabel(pack)) +
    "</span><strong>" + pack.stars + "<small> Stars</small></strong><b>" +
    escapeHtml(formatCredits(pack.creditsMicros)) + "</b>" +
    (index === 1 ? "<i>" + escapeHtml(t("推荐")) + "</i>" : "") + "</button>"
  ).join("");
}

async function loadAdmin() {
  if (state.data.user.role !== "admin") return;
  state.admin = state.preview ? {
    metrics: { users: 42, calls: 1864, revenueMicros: 28_640_000, stars: 1450 },
    configuration: {
      telegram: true,
      deepseek: true,
      anthropic: true,
      openai: true,
      database: true,
      publicBaseUrl: false,
      channel: false,
    },
    channelIntegration: {
      configured: true,
      channelUrl: "https://t.me/example",
      addBotUrl: "https://t.me/tele_api_relay_bot?startchannel&admin=post_messages",
      membership: "not_connected",
      botAdmin: false,
      canPost: false,
    },
    providerDiagnostics: [
      { provider: "deepseek", configured: true, status: "verified", host: "api.deepseek.com", model: "deepseek-v4-flash", protocol: "chat", lastCheck: { success: true, latencyMs: 860, checkedAt: new Date().toISOString() } },
      { provider: "anthropic", configured: true, status: "not_tested", host: "api.example.com", model: "claude-sonnet-4-6", protocol: "messages", lastCheck: null },
      { provider: "openai", configured: true, status: "failed", host: "api.example.com", model: "gpt-5.4-mini", protocol: "chat", lastCheck: { success: false, message: "鉴权失败", latencyMs: 420, checkedAt: new Date().toISOString() } },
    ],
    products: state.data.products,
    users: [{ ...state.data.user, calls: 128, spendMicros: 3_260_000 }],
  } : await api("/api/admin/overview");
  renderAdmin();
}

function renderAdmin() {
  const admin = state.admin;
  if (!admin) return;
  $("#adminUsers").textContent = formatNumber(admin.metrics.users);
  $("#adminCalls").textContent = formatNumber(admin.metrics.calls);
  $("#adminRevenue").textContent = formatCredits(admin.metrics.revenueMicros);
  $("#adminStars").textContent = formatNumber(admin.metrics.stars);
  const labels = {
    telegram: "Telegram Bot",
    deepseek: "DeepSeek",
    anthropic: "Claude",
    openai: "OpenAI",
      database: t("PostgreSQL 数据库"),
      publicBaseUrl: t("公网控制台"),
      channel: t("官方频道"),
  };
  const diagnostics = new Map((admin.providerDiagnostics || []).map((item) => [item.provider, item]));
  const diagnosticByConfigKey = {
    deepseek: diagnostics.get("deepseek"),
    anthropic: diagnostics.get("anthropic"),
    openai: diagnostics.get("openai"),
  };
  $("#configGrid").innerHTML = Object.entries(admin.configuration).map(([key, value]) => {
    const diagnostic = diagnosticByConfigKey[key];
    const status = diagnostic?.status;
    const statusText = !value
      ? t("待配置")
      : status === "verified"
        ? t("已验证")
        : status === "failed"
          ? t("检查失败")
          : diagnostic
            ? t("待验证")
            : t("已配置");
    const statusClass = status === "verified" || (!diagnostic && value)
      ? "ok"
      : status === "not_tested"
        ? "warn"
        : "";
    return '<div class="config-item"><i class="' + statusClass + '"></i><span>' +
      escapeHtml(labels[key] || key) + "</span><b>" + statusText + "</b></div>";
  }).join("");
  const channel = admin.channelIntegration || {
    configured: Boolean(admin.configuration.channel),
    channelUrl: state.data.links.channel || "",
    addBotUrl: "https://t.me/tele_api_relay_bot?startchannel&admin=post_messages",
    membership: "unknown",
    botAdmin: false,
    canPost: false,
  };
  const channelStatus = $("#channelIntegrationStatus");
  channelStatus.classList.toggle("ready", channel.canPost);
  $("strong", channelStatus).textContent = channel.canPost
    ? t("Bot 已连接，可自动发布")
    : channel.configured
      ? t("频道已配置，等待 Bot 管理员权限")
      : t("频道尚未配置");
  $("small", channelStatus).textContent = channel.canPost
    ? t("后台发布将自动附带“创建我的 AI 助手”按钮。")
    : channel.membership === "check_failed"
      ? t("Telegram 权限检查暂时失败，可刷新后台重试。")
      : t("当前可复制文案并由频道所有者手动发布。");
  const publishChannelButton = $("#publishChannelButton");
  publishChannelButton.disabled = !channel.canPost;
  publishChannelButton.textContent = channel.canPost ? t("发布到官方频道") : t("等待 Bot 管理员权限");
  const addChannelBotLink = $("#addChannelBotLink");
  addChannelBotLink.href = channel.addBotUrl || "#";
  addChannelBotLink.classList.toggle("disabled", !channel.addBotUrl);
  const manualChannelLink = $("#manualChannelLink");
  manualChannelLink.href = channel.channelUrl || state.data.links.channel || "#";
  manualChannelLink.classList.toggle("disabled", !manualChannelLink.getAttribute("href") || manualChannelLink.getAttribute("href") === "#");
  $("#channelPostHint").textContent = channel.canPost
    ? t("Bot 将以频道身份发布，并附带用户创建入口。")
    : t("自动发布需要把 @tele_api_relay_bot 设置为频道管理员并允许发布消息。");
  $("#adminProducts").innerHTML = admin.products.map((product) => {
    const diagnostic = diagnostics.get(product.provider) || {
      status: product.available ? "not_tested" : "not_configured",
      host: "",
      protocol: "",
      lastCheck: null,
    };
    const statusLabel = {
      verified: t("真实请求通过"),
      failed: t("最近检查失败"),
      not_tested: t("尚未真实验证"),
      not_configured: t("API Key 未配置"),
    }[diagnostic.status] || t("状态未知");
    const checkedAt = diagnostic.lastCheck?.checkedAt
      ? new Date(diagnostic.lastCheck.checkedAt).toLocaleString(activeLocale, { hour12: false })
      : t("尚无检查记录");
    return '<article class="admin-product" data-admin-product="' + escapeHtml(product.id) + '">' +
    '<div class="admin-product-head"><span class="product-icon ' +
    escapeHtml(product.provider) + '">' + escapeHtml(product.icon) +
    "</span><div><strong>" + escapeHtml(product.name) + "</strong><small>" +
    escapeHtml(product.provider) + '</small></div><label class="switch"><input type="checkbox" data-field="enabled" ' +
    (product.enabled ? "checked" : "") + '><span></span></label></div>' +
    '<label>' + escapeHtml(t("上游模型")) + '<input data-field="model" value="' + escapeHtml(product.model) + '"></label>' +
    '<div class="form-grid"><label>' + escapeHtml(t("输入积分/百万 Token")) + '<input type="number" step="0.01" data-field="inputCnyPerMillion" value="' +
    numericInputValue(product.inputCnyPerMillion) + '"></label><label>' + escapeHtml(t("输出积分/百万 Token")) + '<input type="number" step="0.01" data-field="outputCnyPerMillion" value="' +
    numericInputValue(product.outputCnyPerMillion) + '"></label></div>' +
    '<div class="provider-check ' + escapeHtml(diagnostic.status) + '"><span><i></i><b>' +
    escapeHtml(statusLabel) + '</b><small>' + escapeHtml(diagnostic.host || t("未配置地址")) + " · " +
    escapeHtml(diagnostic.protocol || "-") + " · " + escapeHtml(checkedAt) + '</small></span><button class="button ghost" data-test-provider="' +
    escapeHtml(product.provider) + '"' + (diagnostic.status === "not_configured" ? " disabled" : "") +
    '>' + escapeHtml(t("测试上游")) + '</button></div><button class="button secondary full" data-save-product="' +
    escapeHtml(product.id) + '">' + escapeHtml(t("保存产品配置")) + '</button></article>';
  }).join("");
  $("#adminUserList").innerHTML = admin.users.map((user) =>
    '<div class="admin-user"><span class="avatar">' +
    escapeHtml((user.firstName || "U").slice(0, 1)) +
    '</span><span><strong>' + escapeHtml(user.firstName) +
    (user.username ? " @" + escapeHtml(user.username) : "") +
    "</strong><small>ID " + escapeHtml(user.id) + " · " + escapeHtml(t("{count} 次调用", { count: user.calls })) +
    '</small></span><span class="user-balance"><b>' +
    formatCredits(user.balanceMicros) + '</b><button data-adjust-user="' +
    escapeHtml(user.id) + '">' + escapeHtml(t("调账")) + '</button></span></div>'
  ).join("");
}

function setPage(page) {
  if (state.anonymous && page !== "docs") page = "docs";
  if (page === "admin" && state.data?.user.role !== "admin") return;
  state.page = page;
  const url = new URL(window.location.href);
  if (page === "home") url.searchParams.delete("page");
  else url.searchParams.set("page", page);
  window.history.replaceState(null, "", url);
  $$(".page").forEach((node) => node.classList.toggle("active", node.dataset.page === page));
  $$(".nav-item").forEach((node) => node.classList.toggle("active", node.dataset.pageLink === page));
  window.scrollTo({ top: 0, behavior: "smooth" });
  haptic();
  if (page === "admin" && !state.admin) {
    loadAdmin().catch((error) => showToast(error.message, "error"));
  }
}

async function selectProduct(productId) {
  const product = state.data.products.find((item) => item.id === productId);
  if (!product || !isSelectableProduct(product)) {
    if (product && isApiOnlyProduct(product)) showToast(apiOnlySelectionMessage(product), "error");
    return;
  }
  haptic("medium");
  if (state.preview) {
    state.data.user.selectedProductId = productId;
    renderProducts();
    showToast(t("预览模式：模型切换效果已展示"));
    return;
  }
  const dashboard = await api("/api/selection", {
    method: "POST",
    body: JSON.stringify({ productId }),
  });
  state.data = { ...state.data, ...dashboard };
  renderUser();
  showToast(t("已切换到 {name}", { name: productById(productId).name }));
}

async function createKey() {
  const name = window.prompt(t("请输入密钥名称"), t("默认密钥"));
  if (name === null) return;
  const created = await api("/api/keys", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  state.newSecret = created.key;
  $("#newSecret").textContent = created.key;
  $("#secretModal").hidden = false;
  await refreshUser();
}

async function refreshUser() {
  if (state.preview) return renderUser();
  state.data = await api("/api/bootstrap");
  renderUser();
}

async function topup(packId) {
  const invoice = await api("/api/topups/invoice", {
    method: "POST",
    body: JSON.stringify({ packId }),
  });
  if (telegram?.openInvoice) {
    telegram.openInvoice(invoice.link, (status) => {
      if (status === "paid") {
        showToast(t("支付成功，正在刷新余额"));
        setTimeout(() => refreshUser().catch(() => undefined), 1200);
      }
    });
  } else {
    window.location.href = invoice.link;
  }
}

async function saveProduct(productId) {
  const card = document.querySelector('[data-admin-product="' + CSS.escape(productId) + '"]');
  const body = {};
  $$("[data-field]", card).forEach((field) => {
    body[field.dataset.field] = field.type === "checkbox"
      ? field.checked
      : field.type === "number"
        ? Number(field.value)
        : field.value.trim();
  });
  await api("/api/admin/products/" + encodeURIComponent(productId), {
    method: "PUT",
    body: JSON.stringify(body),
  });
  state.admin = null;
  await Promise.all([refreshUser(), loadAdmin()]);
  showToast(t("产品配置已保存"));
}

document.addEventListener("click", async (event) => {
  const pageLink = event.target.closest("[data-page-link]");
  if (pageLink) return setPage(pageLink.dataset.pageLink);

  const docsCopyButton = event.target.closest("[data-copy-doc]");
  if (docsCopyButton) {
    const source = document.getElementById(docsCopyButton.dataset.copyDoc);
    if (!source) return;
    try {
      await navigator.clipboard.writeText(source.textContent);
      const copy = docsCopy(activeLocale);
      const previous = docsCopyButton.textContent;
      docsCopyButton.textContent = copy.copied;
      window.setTimeout(() => { docsCopyButton.textContent = previous; }, 1200);
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }

  const product = event.target.closest("[data-select-product]");
  if (product) {
    return selectProduct(product.dataset.selectProduct)
      .catch((error) => showToast(error.message, "error"));
  }

  const apiOnlyProduct = event.target.closest("[data-api-only-product]");
  if (apiOnlyProduct?.dataset.apiOnlyProduct) {
    haptic();
    const product = state.data.products.find((item) => item.id === apiOnlyProduct.dataset.apiOnlyProduct);
    showToast(product ? apiOnlySelectionMessage(product) : t("该模型仅支持通过 API Key 调用，不能设为对话模型。"), "error");
    return;
  }

  const category = event.target.closest("[data-model-category]");
  if (category) {
    state.modelCategory = category.dataset.modelCategory;
    renderProducts();
    haptic();
    return;
  }

  const pack = event.target.closest("[data-topup-pack]");
  if (pack) {
    return topup(pack.dataset.topupPack)
      .catch((error) => showToast(error.message, "error"));
  }

  const revoke = event.target.closest("[data-revoke-key]");
  if (revoke && confirm(t("确认撤销这个 API Key？撤销后不可恢复。"))) {
    api("/api/keys/" + encodeURIComponent(revoke.dataset.revokeKey), { method: "DELETE" })
      .then(refreshUser)
      .then(() => showToast(t("密钥已撤销")))
      .catch((error) => showToast(error.message, "error"));
    return;
  }

  const save = event.target.closest("[data-save-product]");
  if (save) {
    return saveProduct(save.dataset.saveProduct)
      .catch((error) => showToast(error.message, "error"));
  }

  const providerTest = event.target.closest("[data-test-provider]");
  if (providerTest) {
    if (!window.confirm(t("将发送一次最小真实请求，可能产生少量上游费用。确认继续？"))) return;
    providerTest.disabled = true;
    providerTest.textContent = t("检查中…");
    return api("/api/admin/providers/" + encodeURIComponent(providerTest.dataset.testProvider) + "/test", {
      method: "POST",
    })
      .then(loadAdmin)
      .then(() => showToast(t("上游真实请求通过")))
      .catch((error) => loadAdmin().finally(() => showToast(error.message, "error")));
  }

  const adjust = event.target.closest("[data-adjust-user]");
  if (adjust) {
    const amount = prompt(t("输入调账金额（正数加余额，负数扣余额）"), "5");
    if (amount === null) return;
    const note = prompt(t("调账备注"), t("运营赠送")) || t("手工调账");
    api("/api/admin/users/" + encodeURIComponent(adjust.dataset.adjustUser) + "/balance", {
      method: "POST",
      body: JSON.stringify({ amountCredits: Number(amount), note }),
    })
      .then(loadAdmin)
      .then(() => showToast(t("余额已调整")))
      .catch((error) => showToast(error.message, "error"));
    return;
  }

  const action = event.target.closest("[data-action]")?.dataset.action;
  if (!action) return;
  try {
    if (action === "create-key") await createKey();
    if (action === "close-secret") $("#secretModal").hidden = true;
    if (action === "copy-secret") {
      await navigator.clipboard.writeText(state.newSecret);
      showToast(t("密钥已复制"));
    }
    if (action === "copy-endpoint") {
      await navigator.clipboard.writeText($("#gatewayEndpoint").textContent);
      showToast(t("接口地址已复制"));
    }
    if (action === "copy-channel-post") {
      await navigator.clipboard.writeText($("#channelPost").value);
      showToast(t("宣传文案已复制"));
    }
    if (action === "refresh-admin") {
      state.admin = null;
      await loadAdmin();
      showToast(t("后台数据已刷新"));
    }
    if (action === "publish-channel") {
      await api("/api/admin/channel/post", {
        method: "POST",
        body: JSON.stringify({ text: $("#channelPost").value }),
      });
      showToast(t("宣传消息已发布到频道"));
    }
  } catch (error) {
    showToast(error.message, "error");
  }
});

document.addEventListener("submit", (event) => {
  if (event.target.id !== "playgroundForm") return;
  event.preventDefault();
  runPlayground(event.target).catch((error) => showToast(error.message, "error"));
});

function initializeTelegram() {
  if (!telegram) return;
  telegram.ready();
  telegram.expand();
  try {
    if (telegram.isVersionAtLeast?.("6.1")) {
      telegram.setHeaderColor?.("#08111f");
      telegram.setBackgroundColor?.("#08111f");
    }
  } catch {
    // Older clients may not support custom colors.
  }
  document.documentElement.dataset.theme = telegram.colorScheme || "dark";
}

function initializeModelCatalog() {
  const search = $("#modelSearch");
  if (!search) return;
  search.addEventListener("input", () => {
    state.modelSearch = search.value;
    renderProducts();
  });
}

function applyInitialRoute() {
  const requestedPage = new URLSearchParams(window.location.search).get("page");
  if (state.anonymous) {
    setPage("docs");
    return;
  }
  if (isLanguageLaunchRoute(requestedPage)) {
    setPage("home");
    expandLanguageControl();
    return;
  }
  if (["keys", "docs", "usage", "account", "admin"].includes(requestedPage)) {
    setPage(requestedPage);
    return;
  }
  if (requestedPage !== "models") return;
  setPage("home");
  requestAnimationFrame(() => {
    const catalog = $("#modelCatalog");
    catalog?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      catalog?.focus({ preventScroll: true });
    } catch {
      catalog?.focus();
    }
  });
}

async function initialize() {
  applyLocale();
  initializeLanguageControl();
  initializeModelCatalog();
  initializeTelegram();
  const explicitPreview = new URLSearchParams(window.location.search).get("preview") === "1";
  state.docs = await publicApi("/api/public/docs").catch(() => ({
    apiBase: new URL("v1", document.baseURI).toString().replace(/\/$/, ""),
    botUrl: "https://t.me/tele_api_relay_bot",
    products: [],
  }));
  if (!telegram?.initData && !explicitPreview) {
    state.anonymous = true;
    state.page = "docs";
    document.documentElement.dataset.access = "public";
    const brand = $(".brand");
    brand.dataset.pageLink = "docs";
    brand.setAttribute("aria-label", "Tele API Relay");
    $("#serviceStatus").innerHTML = "<i></i>" + escapeHtml(t("公开文档"));
    renderDocs();
    $("#loading").classList.add("hidden");
    applyInitialRoute();
    return;
  }
  try {
    if (explicitPreview && !telegram?.initData) {
      state.preview = true;
      state.data = previewData();
      $("#serviceStatus").innerHTML = "<i></i>" + escapeHtml(t("界面预览"));
    } else {
      state.data = await api("/api/bootstrap");
    }
  } catch (error) {
    $("#loading").innerHTML =
      '<div class="fatal"><strong>' + escapeHtml(t("控制台连接失败")) + '</strong><p>' +
      escapeHtml(error.message) +
      '</p><button onclick="location.reload()">' + escapeHtml(t("重新加载")) + '</button></div>';
    return;
  }
  document.documentElement.dataset.access = "member";
  renderUser();
  renderDocs();
  $("#loading").classList.add("hidden");
  applyInitialRoute();
}

initialize();
