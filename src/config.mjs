import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function parseEnvFile(path, { optional = false } = {}) {
  let content;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if (optional && error?.code === "ENOENT") return {};
    throw new Error(`无法读取环境配置：${path}`);
  }

  const values = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function first(...values) {
  return values.find((value) => typeof value === "string" && value.trim())?.trim() || "";
}

function int(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function decimal(value, fallback) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeWebhookPath(value) {
  const path = String(value || "").trim();
  if (!path) return "/telegram/webhook";
  return `/${path.replace(/^\/+|\/+$/g, "")}`;
}

export function loadConfig(overrides = {}) {
  const projectEnvPath = resolve(overrides.projectEnvPath || ".env");
  const project = parseEnvFile(projectEnvPath, { optional: true });
  const runtime = parseEnvFile(resolve(".runtime.env"), { optional: true });
  const secretPath = first(
    overrides.deepSeekEnvPath,
    process.env.DEEPSEEK_ENV_PATH,
    project.DEEPSEEK_ENV_PATH,
    "C:\\Users\\L\\Desktop\\Confidential.env",
  );
  const secrets = parseEnvFile(secretPath, { optional: true });

  const config = {
    host: first(overrides.host, process.env.HOST, project.HOST, "127.0.0.1"),
    port: int(first(overrides.port, process.env.PORT, project.PORT), 4173),
    dataPath: resolve(
      first(overrides.dataPath, process.env.DATA_PATH, project.DATA_PATH, "data/store.json"),
    ),
    databaseUrl: first(
      overrides.databaseUrl,
      process.env.DATABASE_URL,
      project.DATABASE_URL,
    ),
    databaseSchema: first(
      overrides.databaseSchema,
      process.env.DATABASE_SCHEMA,
      project.DATABASE_SCHEMA,
    ),
    databasePoolMax: int(
      first(overrides.databasePoolMax, process.env.DATABASE_POOL_MAX, project.DATABASE_POOL_MAX),
      10,
    ),
    telegramToken: first(
      overrides.telegramToken,
      process.env.TELEGRAM_BOT_TOKEN,
      project.TELEGRAM_BOT_TOKEN,
    ),
    ownerTelegramId: first(
      overrides.ownerTelegramId,
      process.env.OWNER_TELEGRAM_ID,
      project.OWNER_TELEGRAM_ID,
    ),
    publicBaseUrl: first(
      overrides.publicBaseUrl,
      process.env.PUBLIC_BASE_URL,
      runtime.PUBLIC_BASE_URL,
      project.PUBLIC_BASE_URL,
    ).replace(/\/$/, ""),
    channelUrl: first(
      overrides.channelUrl,
      process.env.TELEGRAM_CHANNEL_URL,
      runtime.TELEGRAM_CHANNEL_URL,
      project.TELEGRAM_CHANNEL_URL,
    ),
    channelChatId: first(
      overrides.channelChatId,
      process.env.TELEGRAM_CHANNEL_CHAT_ID,
      runtime.TELEGRAM_CHANNEL_CHAT_ID,
      project.TELEGRAM_CHANNEL_CHAT_ID,
    ),
    telegramUpdateMode:
      first(
        overrides.telegramUpdateMode,
        process.env.TELEGRAM_UPDATE_MODE,
        runtime.TELEGRAM_UPDATE_MODE,
        project.TELEGRAM_UPDATE_MODE,
        "polling",
      ).toLowerCase() === "webhook"
        ? "webhook"
        : "polling",
    telegramWebhookPath: normalizeWebhookPath(
      first(
        overrides.telegramWebhookPath,
        process.env.TELEGRAM_WEBHOOK_PATH,
        runtime.TELEGRAM_WEBHOOK_PATH,
        project.TELEGRAM_WEBHOOK_PATH,
      ),
    ),
    telegramWebhookSecret: first(
      overrides.telegramWebhookSecret,
      process.env.TELEGRAM_WEBHOOK_SECRET,
      runtime.TELEGRAM_WEBHOOK_SECRET,
      project.TELEGRAM_WEBHOOK_SECRET,
    ),
    telegramWebhookUrl: first(
      overrides.telegramWebhookUrl,
      process.env.TELEGRAM_WEBHOOK_URL,
      runtime.TELEGRAM_WEBHOOK_URL,
      project.TELEGRAM_WEBHOOK_URL,
    ).replace(/\/$/, ""),
    telegramAuthMaxAgeSeconds: int(
      first(process.env.TELEGRAM_AUTH_MAX_AGE_SECONDS, project.TELEGRAM_AUTH_MAX_AGE_SECONDS),
      86_400,
    ),
    welcomeCreditsMicros: int(
      first(process.env.WELCOME_CREDITS_MICROS, project.WELCOME_CREDITS_MICROS),
      1_000_000,
    ),
    ownerCreditsMicros: int(
      first(process.env.OWNER_CREDITS_MICROS, project.OWNER_CREDITS_MICROS),
      100_000_000,
    ),
    mockProviders:
      overrides.mockProviders === true ||
      first(process.env.MOCK_PROVIDERS, project.MOCK_PROVIDERS).toLowerCase() === "true",
    ofoxWebhookSecret: first(
      overrides.ofoxWebhookSecret,
      process.env.OFOX_WEBHOOK_SECRET,
      project.OFOX_WEBHOOK_SECRET,
    ),
    videoReconcileIntervalMs: int(
      first(overrides.videoReconcileIntervalMs, process.env.VIDEO_RECONCILE_INTERVAL_MS, project.VIDEO_RECONCILE_INTERVAL_MS),
      30_000,
    ),
    videoReconcileStaleMs: int(
      first(overrides.videoReconcileStaleMs, process.env.VIDEO_RECONCILE_STALE_MS, project.VIDEO_RECONCILE_STALE_MS),
      15_000,
    ),
    videoReconcileBatchSize: int(
      first(overrides.videoReconcileBatchSize, process.env.VIDEO_RECONCILE_BATCH_SIZE, project.VIDEO_RECONCILE_BATCH_SIZE),
      50,
    ),
    videoReconcileRequestGapMs: int(
      first(overrides.videoReconcileRequestGapMs, process.env.VIDEO_RECONCILE_REQUEST_GAP_MS, project.VIDEO_RECONCILE_REQUEST_GAP_MS),
      250,
    ),
    pricing: {
      usdCny: decimal(
        first(overrides.usdCny, process.env.OFOX_USD_CNY, project.OFOX_USD_CNY),
        7.2,
      ),
      textMarkup: decimal(
        first(overrides.textMarkup, process.env.TEXT_PRICE_MARKUP, project.TEXT_PRICE_MARKUP),
        1.25,
      ),
      mediaMarkup: decimal(
        first(overrides.mediaMarkup, process.env.MEDIA_PRICE_MARKUP, project.MEDIA_PRICE_MARKUP),
        1.3,
      ),
      videoReserveMultiplier: decimal(
        first(
          overrides.videoReserveMultiplier,
          process.env.VIDEO_RESERVE_MULTIPLIER,
          project.VIDEO_RESERVE_MULTIPLIER,
        ),
        1.2,
      ),
    },
    agent: {
      maxSteps: int(first(overrides.agentMaxSteps, process.env.AGENT_MAX_STEPS, project.AGENT_MAX_STEPS), 6),
      maxCostUsd: decimal(
        first(overrides.agentMaxCostUsd, process.env.AGENT_MAX_COST_USD, project.AGENT_MAX_COST_USD),
        0.25,
      ),
    },
    providers: {
      ofox: {
        apiKey: first(
          overrides.ofoxApiKey,
          process.env.OFOX_API_KEY,
          project.OFOX_API_KEY,
          secrets.OFOX_API_KEY,
        ),
        baseUrl: first(
          overrides.ofoxBaseUrl,
          process.env.OFOX_BASE_URL,
          project.OFOX_BASE_URL,
          "https://api.ofox.ai/v1",
        ).replace(/\/$/, ""),
        model: first(
          overrides.ofoxModel,
          process.env.OFOX_DEFAULT_MODEL,
          project.OFOX_DEFAULT_MODEL,
          "deepseek/deepseek-v4-flash",
        ),
      },
      deepseek: {
        apiKey: first(
          overrides.deepSeekApiKey,
          process.env.DEEPSEEK_API_KEY,
          process.env.DeepSeek_API_KEY,
          project.DEEPSEEK_API_KEY,
          project.DeepSeek_API_KEY,
          secrets.DEEPSEEK_API_KEY,
          secrets.DeepSeek_API_KEY,
        ),
        baseUrl: first(
          process.env.DEEPSEEK_BASE_URL,
          project.DEEPSEEK_BASE_URL,
          "https://api.deepseek.com",
        ).replace(/\/$/, ""),
        model: first(
          process.env.DEEPSEEK_MODEL,
          project.DEEPSEEK_MODEL,
          "deepseek-v4-flash",
        ),
      },
      anthropic: {
        apiKey: first(
          overrides.anthropicApiKey,
          process.env.ANTHROPIC_API_KEY,
          process.env.KuLa_Claude_key,
          project.ANTHROPIC_API_KEY,
          project.KuLa_Claude_key,
        ),
        baseUrl: first(
          process.env.ANTHROPIC_BASE_URL,
          project.ANTHROPIC_BASE_URL,
          "https://api.anthropic.com",
        ).replace(/\/$/, ""),
        model: first(
          process.env.ANTHROPIC_MODEL,
          project.ANTHROPIC_MODEL,
          "claude-sonnet-4-5",
        ),
      },
      openai: {
        apiKey: first(
          overrides.openAIApiKey,
          process.env.OPENAI_API_KEY,
          process.env.KuLa_OpenAI_key,
          project.OPENAI_API_KEY,
          project.KuLa_OpenAI_key,
        ),
        baseUrl: first(
          process.env.OPENAI_BASE_URL,
          project.OPENAI_BASE_URL,
          "https://api.openai.com",
        ).replace(/\/$/, ""),
        model: first(
          process.env.OPENAI_MODEL,
          project.OPENAI_MODEL,
          "gpt-5.6-luna",
        ),
        apiMode:
          first(process.env.OPENAI_API_MODE, project.OPENAI_API_MODE, "responses").toLowerCase() ===
          "chat"
            ? "chat"
            : "responses",
      },
    },
  };

  return {
    ...config,
    ...overrides,
    pricing: { ...config.pricing, ...overrides.pricing },
    agent: { ...config.agent, ...overrides.agent },
    providers: { ...config.providers, ...overrides.providers },
  };
}

export function getConfigurationStatus(config) {
  return {
    telegram: Boolean(config.telegramToken),
    ofox: Boolean(config.providers.ofox.apiKey),
    deepseek: Boolean(config.providers.deepseek.apiKey),
    anthropic: Boolean(config.providers.anthropic.apiKey),
    openai: Boolean(config.providers.openai.apiKey),
    database: Boolean(config.databaseUrl),
    publicBaseUrl: Boolean(config.publicBaseUrl),
    channel: Boolean(config.channelUrl || config.channelChatId),
  };
}
