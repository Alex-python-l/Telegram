import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { defaultProducts, TOPUP_PACKS } from "./products.mjs";

const { Pool } = pg;
const migrations = [
  { version: 1, name: "initial", path: fileURLToPath(new URL("../migrations/001_initial.sql", import.meta.url)) },
  { version: 2, name: "money_safety", path: fileURLToPath(new URL("../migrations/002_money_safety.sql", import.meta.url)) },
  { version: 3, name: "ofox_multimodel", path: fileURLToPath(new URL("../migrations/003_ofox_multimodel.sql", import.meta.url)) },
  { version: 4, name: "private_chat_topics", path: fileURLToPath(new URL("../migrations/004_private_chat_topics.sql", import.meta.url)) },
];

const SUPPORTED_LOCALES = new Set(["en", "zh-CN", "ja", "ru"]);
const VIDEO_STATUSES = new Set(["pending", "processing", "completed", "failed", "cancelled", "expired"]);
const VIDEO_TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "expired"]);

function hashKey(value) {
  return createHash("sha256").update(value).digest("hex");
}

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function number(value) {
  return Number(value || 0);
}

function businessError(code, message) {
  return Object.assign(new Error(message), { code });
}

function locale(value) {
  const normalized = String(value || "").trim();
  if (!SUPPORTED_LOCALES.has(normalized)) {
    throw businessError("INVALID_LOCALE", "Unsupported locale");
  }
  return normalized;
}

function videoStatus(value) {
  const normalized = String(value || "").toLowerCase();
  if (normalized === "queued") return "pending";
  if (normalized === "in_progress") return "processing";
  return normalized;
}

function videoMicros(value, field) {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw businessError("INVALID_VIDEO_COST", `${field} must be a non-negative safe integer`);
  }
  return parsed;
}

function usageMicros(value, field) {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw businessError("INVALID_USAGE_COST", `${field} must be a non-negative safe integer`);
  }
  return parsed;
}

function conversationThreadId(value = 0) {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw businessError("INVALID_MESSAGE_THREAD_ID", "messageThreadId must be a non-negative safe integer");
  }
  return parsed;
}

function videoJobCutoff(value) {
  const parsed = value === undefined || value === null ? new Date() : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw businessError("INVALID_VIDEO_STALE_BEFORE", "Video job cutoff must be a valid date");
  }
  return parsed;
}

function json(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return value;
}

function jsonArray(value, fallback = []) {
  return Array.isArray(value) ? value : fallback;
}

function inferModality(model) {
  const explicit = String(model.modality || "").toLowerCase();
  if (["text", "image", "video", "audio", "multimodal"].includes(explicit)) return explicit;
  const outputs = jsonArray(model.outputModalities ?? model.output_modalities ?? model.architecture?.output_modalities);
  if (outputs.includes("video")) return "video";
  if (outputs.includes("image")) return "image";
  if (outputs.includes("audio")) return "audio";
  return outputs.length > 1 ? "multimodal" : "text";
}

function normalizeCatalogModel(model, source = "ofox") {
  const id = String(model?.id || model?.model || "").trim();
  if (!id) throw businessError("INVALID_CATALOG_MODEL", "Catalog model id is required");
  const modality = inferModality(model);
  const name = String(model.name || id).trim();
  const upstreamProvider = String(
    model.upstreamProvider || model.upstream_provider || model.owned_by || id.split("/")[0] || "",
  ).trim();
  const inputModalities = jsonArray(
    model.inputModalities ?? model.input_modalities ?? model.architecture?.input_modalities,
    ["text"],
  );
  const outputModalities = jsonArray(
    model.outputModalities ?? model.output_modalities ?? model.architecture?.output_modalities,
    modality === "multimodal" ? ["text"] : [modality],
  );
  const contextLengthValue = model.contextLength ?? model.context_length ?? model.inputSchema?.contextLength;
  const contextLength = contextLengthValue === undefined || contextLengthValue === null
    ? null
    : Math.max(0, Math.trunc(number(contextLengthValue)));
  return {
    id,
    provider: String(model.provider || source || "ofox").trim() || "ofox",
    upstreamProvider,
    name,
    shortName: String(model.shortName || model.short_name || name).slice(0, 80),
    model: String(model.model || id).trim(),
    icon: String(model.icon || upstreamProvider.slice(0, 2) || "AI").slice(0, 12).toUpperCase(),
    description: String(model.description || ""),
    enabled: model.enabled === true,
    inputCnyPerMillion: Math.max(0, number(model.inputCnyPerMillion ?? model.input_cny_per_million)),
    outputCnyPerMillion: Math.max(0, number(model.outputCnyPerMillion ?? model.output_cny_per_million)),
    minimumChargeMicros: Math.max(0, Math.trunc(number(model.minimumChargeMicros ?? model.minimum_charge_micros))),
    sortOrder: Math.trunc(number(model.sortOrder ?? model.sort_order)),
    category: String(model.category || "general"),
    modality,
    inputModalities,
    outputModalities,
    supportedParameters: jsonArray(model.supportedParameters ?? model.supported_parameters),
    apiOnly: model.apiOnly === true || model.api_only === true || modality === "video",
    featured: model.featured === true,
    catalogSource: String(model.catalogSource || model.catalog_source || source || "ofox"),
    upstreamPricing: json(model.upstreamPricing ?? model.upstream_pricing ?? model.pricing, {}),
    inputSchema: json(model.inputSchema ?? model.input_schema, {}),
    contextLength,
    catalogUpdatedAt: model.catalogUpdatedAt || model.catalog_updated_at || new Date(),
  };
}

function validateTelegramPayment(userId, payment, pack) {
  const chargeId = String(payment?.telegram_payment_charge_id || "").trim();
  if (!chargeId) throw businessError("INVALID_PAYMENT_CHARGE_ID", "Payment transaction ID cannot be empty");
  const canonicalPack = TOPUP_PACKS.find((item) => item.id === pack?.id);
  if (
    !canonicalPack ||
    number(pack?.stars) !== number(canonicalPack.stars) ||
    number(pack?.creditsMicros) !== number(canonicalPack.creditsMicros)
  ) {
    throw businessError("INVALID_PAYMENT_PACK", "Invalid top-up pack");
  }
  if (payment?.currency !== "XTR") {
    throw businessError("INVALID_PAYMENT_CURRENCY", "Top-up currency must be XTR");
  }
  if (number(payment?.total_amount) !== number(canonicalPack.stars)) {
    throw businessError("INVALID_PAYMENT_AMOUNT", "The Stars amount does not match the top-up pack");
  }
  let payload;
  try {
    payload = JSON.parse(String(payment?.invoice_payload || ""));
  } catch {
    throw businessError("INVALID_PAYMENT_PAYLOAD", "Invalid payment order payload");
  }
  if (
    payload?.v !== 1 ||
    payload?.type !== "topup" ||
    String(payload?.userId || "") !== String(userId) ||
    payload?.packId !== canonicalPack.id
  ) {
    throw businessError("PAYMENT_ORDER_MISMATCH", "The payment order does not match the user or top-up pack");
  }
  return { chargeId, invoicePayload: JSON.stringify(payload), pack: canonicalPack };
}

function mapKey(row) {
  return {
    id: row.id,
    name: row.name,
    preview: `${row.prefix}••••${row.last4}`,
    active: row.active,
    createdAt: iso(row.created_at),
    lastUsedAt: iso(row.last_used_at),
  };
}

function mapUser(row, apiKeys = []) {
  return {
    id: String(row.telegram_id),
    username: row.username || "",
    firstName: row.first_name || "User",
    lastName: row.last_name || "",
    role: row.role,
    locale: row.locale || "en",
    balanceMicros: number(row.balance_micros),
    selectedProductId: row.selected_product_id,
    createdAt: iso(row.created_at),
    lastSeenAt: iso(row.last_seen_at),
    apiKeys,
  };
}

function mapProduct(row) {
  return {
    id: row.id,
    provider: row.provider,
    upstreamProvider: row.upstream_provider || row.provider,
    category: row.category || "general",
    name: row.name,
    shortName: row.short_name,
    model: row.model,
    icon: row.icon,
    description: row.description,
    enabled: row.enabled,
    modality: row.modality || "text",
    inputModalities: jsonArray(row.input_modalities, ["text"]),
    outputModalities: jsonArray(row.output_modalities, ["text"]),
    supportedParameters: jsonArray(row.supported_parameters),
    apiOnly: row.api_only === true,
    featured: row.featured === true,
    catalogSource: row.catalog_source || "builtin",
    upstreamPricing: json(row.upstream_pricing, {}),
    inputSchema: json(row.input_schema, {}),
    contextLength: row.context_length === null || row.context_length === undefined
      ? null
      : number(row.context_length),
    catalogUpdatedAt: iso(row.catalog_updated_at),
    inputCnyPerMillion: number(row.input_cny_per_million),
    outputCnyPerMillion: number(row.output_cny_per_million),
    minimumChargeMicros: number(row.minimum_charge_micros),
    sortOrder: number(row.sort_order),
    updatedAt: iso(row.updated_at),
  };
}

function mapUsage(row) {
  return {
    id: row.id,
    userId: String(row.user_id),
    productId: row.product_id,
    provider: row.provider,
    model: row.model,
    inputTokens: number(row.input_tokens),
    outputTokens: number(row.output_tokens),
    costMicros: number(row.cost_micros),
    reservedMicros: number(row.reserved_micros),
    billingStatus: row.billing_status || (row.success ? "succeeded" : "failed"),
    source: row.source,
    success: row.success,
    latencyMs: number(row.latency_ms),
    createdAt: iso(row.created_at),
  };
}

function mapPayment(row) {
  return {
    id: row.id,
    userId: String(row.user_id),
    packId: row.pack_id,
    stars: number(row.stars),
    creditsMicros: number(row.credits_micros),
    telegramChargeId: row.telegram_charge_id,
    providerChargeId: row.provider_charge_id,
    status: row.status || "paid",
    refundedAt: iso(row.refunded_at),
    createdAt: iso(row.created_at),
  };
}

function mapRefund(row) {
  return {
    id: row.id,
    paymentId: row.payment_id,
    userId: String(row.user_id),
    telegramChargeId: row.telegram_charge_id,
    creditsMicros: number(row.credits_micros),
    status: row.status,
    failureMessage: row.failure_message || "",
    createdAt: iso(row.created_at),
    completedAt: iso(row.completed_at),
  };
}

function mapLedger(row) {
  return {
    id: row.id,
    userId: String(row.user_id),
    type: row.type,
    amountMicros: number(row.amount_micros),
    note: row.note,
    usageId: row.usage_id || null,
    paymentId: row.payment_id || null,
    refundId: row.refund_id || null,
    videoJobId: row.video_job_id || null,
    createdAt: iso(row.created_at),
  };
}

function mapVideoJob(row) {
  return {
    id: row.id,
    userId: String(row.user_id),
    apiKeyId: row.api_key_id,
    clientRequestId: row.client_request_id || null,
    upstreamId: row.upstream_id || null,
    provider: row.provider,
    productId: row.product_id || null,
    model: row.model,
    prompt: row.prompt || "",
    requestSnapshot: json(row.request_snapshot, {}),
    responseSnapshot: json(row.response_snapshot, {}),
    status: row.status,
    progress: number(row.progress),
    reservedMicros: number(row.reserved_micros),
    actualCostMicros: number(row.actual_cost_micros),
    requestedDurationSeconds: row.requested_duration_seconds === null || row.requested_duration_seconds === undefined
      ? null
      : number(row.requested_duration_seconds),
    videoSeconds: row.video_seconds === null || row.video_seconds === undefined
      ? null
      : number(row.video_seconds),
    resultUrls: json(row.result_urls, []),
    outputUrl: Array.isArray(row.result_urls)
      ? row.result_urls[0] || null
      : row.result_urls?.url || null,
    error: row.error_message || "",
    errorMessage: row.error_message || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    processingAt: iso(row.processing_at),
    completedAt: iso(row.completed_at),
    expiresAt: iso(row.expires_at),
    settledAt: iso(row.settled_at),
  };
}

export class PostgresStore {
  constructor(config) {
    if (!config.databaseUrl) throw new Error("DATABASE_URL is missing");
    const schema = String(config.databaseSchema || "").trim();
    if (schema && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
      throw new Error("Invalid DATABASE_SCHEMA format");
    }
    this.config = config;
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      ...(schema ? { options: `-c search_path=${schema}` } : {}),
      max: config.databasePoolMax || 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  async init() {
    await this.runMigrations();
    await this.seedProducts();
    return this;
  }

  async close() {
    await this.pool.end();
  }

  async runMigrations() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(746523901)");
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      for (const migration of migrations) {
        const applied = await client.query(
          "SELECT 1 FROM schema_migrations WHERE version = $1",
          [migration.version],
        );
        if (applied.rowCount) continue;
        const sql = await readFile(migration.path, "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(746523901)").catch(() => undefined);
      client.release();
    }
  }

  async seedProducts() {
    for (const product of defaultProducts(this.config)) {
      const seeded = normalizeCatalogModel(product, product.catalogSource || "builtin");
      await this.pool.query(
        `INSERT INTO products (
           id, provider, name, short_name, model, icon, description, enabled,
           input_cny_per_million, output_cny_per_million, minimum_charge_micros, sort_order,
           upstream_provider, category, modality, input_modalities, output_modalities,
           supported_parameters, api_only, featured, catalog_source, upstream_pricing,
           input_schema, context_length
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::JSONB,
           $17::JSONB,$18::JSONB,$19,$20,$21,$22::JSONB,$23::JSONB,$24)
         ON CONFLICT (id) DO UPDATE SET model=EXCLUDED.model,provider=EXCLUDED.provider,
           upstream_provider=EXCLUDED.upstream_provider,category=EXCLUDED.category,
           modality=EXCLUDED.modality,input_modalities=EXCLUDED.input_modalities,
           output_modalities=EXCLUDED.output_modalities,
           supported_parameters=EXCLUDED.supported_parameters,api_only=EXCLUDED.api_only,
           featured=EXCLUDED.featured,catalog_source=EXCLUDED.catalog_source,
           upstream_pricing=EXCLUDED.upstream_pricing,input_schema=EXCLUDED.input_schema,
           context_length=EXCLUDED.context_length
         WHERE products.admin_updated = FALSE`,
        [
          seeded.id, seeded.provider, seeded.name, seeded.shortName, seeded.model,
          seeded.icon, seeded.description, seeded.enabled, seeded.inputCnyPerMillion,
          seeded.outputCnyPerMillion, seeded.minimumChargeMicros, seeded.sortOrder,
          seeded.upstreamProvider, seeded.category, seeded.modality,
          JSON.stringify(seeded.inputModalities), JSON.stringify(seeded.outputModalities),
          JSON.stringify(seeded.supportedParameters), seeded.apiOnly, seeded.featured,
          seeded.catalogSource, JSON.stringify(seeded.upstreamPricing),
          JSON.stringify(seeded.inputSchema), seeded.contextLength,
        ],
      );
      await this.pool.query(
        `INSERT INTO product_price_versions (
           product_id, model, input_cny_per_million, output_cny_per_million,
           minimum_charge_micros
         )
         SELECT $1,$2,$3,$4,$5
         WHERE NOT EXISTS (SELECT 1 FROM product_price_versions WHERE product_id = $1)`,
        [
          seeded.id, seeded.model, seeded.inputCnyPerMillion,
          seeded.outputCnyPerMillion, seeded.minimumChargeMicros,
        ],
      );
    }
  }

  async withTransaction(callback) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async publicUser(client, userId) {
    const userResult = await client.query("SELECT * FROM users WHERE telegram_id = $1", [String(userId)]);
    if (!userResult.rowCount) return null;
    const keys = await client.query(
      "SELECT * FROM api_keys WHERE user_id = $1 AND active = TRUE ORDER BY created_at",
      [String(userId)],
    );
    return mapUser(userResult.rows[0], keys.rows.map(mapKey));
  }

  async ensureUser(profile) {
    const id = String(profile?.id || "");
    if (!id) throw new Error("Telegram user ID is missing");
    return this.withTransaction(async (client) => {
      const existing = await client.query("SELECT * FROM users WHERE telegram_id = $1 FOR UPDATE", [id]);
      if (!existing.rowCount) {
        const isOwner = id === String(this.config.ownerTelegramId);
        const balance = isOwner ? this.config.ownerCreditsMicros : this.config.welcomeCreditsMicros;
        await client.query(
          `INSERT INTO users (
             telegram_id, username, first_name, last_name, role, balance_micros,
             selected_product_id, created_at, last_seen_at
           ) VALUES ($1,$2,$3,$4,$5,$6,'deepseek-v4-flash',NOW(),NOW())`,
          [
            id, profile.username || "", profile.first_name || profile.firstName || "User",
            profile.last_name || profile.lastName || "", isOwner ? "admin" : "user", balance,
          ],
        );
        await client.query(
          `INSERT INTO balance_ledger (id, user_id, type, amount_micros, note)
           VALUES ($1,$2,'welcome_credit',$3,$4)`,
          [randomUUID(), id, balance, isOwner ? "Administrator opening credits" : "Welcome credits"],
        );
      } else {
        const current = existing.rows[0];
        await client.query(
          `UPDATE users SET username=$2, first_name=$3, last_name=$4,
             role=$5, last_seen_at=NOW() WHERE telegram_id=$1`,
          [
            id, profile.username || current.username,
            profile.first_name || profile.firstName || current.first_name,
            profile.last_name || profile.lastName || current.last_name,
            id === String(this.config.ownerTelegramId) ? "admin" : current.role,
          ],
        );
      }
      return this.publicUser(client, id);
    });
  }

  async getUser(userId) {
    return this.publicUser(this.pool, userId);
  }

  async getRawUser(userId) {
    const result = await this.pool.query("SELECT * FROM users WHERE telegram_id = $1", [String(userId)]);
    return result.rowCount ? mapUser(result.rows[0]) : null;
  }

  async setUserLocale(userId, value) {
    const normalized = locale(value);
    const result = await this.pool.query(
      "UPDATE users SET locale=$2 WHERE telegram_id=$1 RETURNING telegram_id",
      [String(userId), normalized],
    );
    if (!result.rowCount) throw businessError("USER_NOT_FOUND", "User does not exist");
    return this.getUser(userId);
  }

  async listProducts() {
    const result = await this.pool.query("SELECT * FROM products ORDER BY sort_order, id");
    return result.rows.map(mapProduct);
  }

  async getProduct(productId) {
    const result = await this.pool.query("SELECT * FROM products WHERE id = $1", [productId]);
    return result.rowCount ? mapProduct(result.rows[0]) : null;
  }

  async upsertCatalogModels(models, options = {}) {
    const source = typeof options === "string" ? options : options.source || "ofox";
    const normalized = jsonArray(models).map((model) => normalizeCatalogModel(model, source));
    if (!normalized.length) return [];
    return this.withTransaction(async (client) => {
      const result = [];
      for (const model of normalized) {
        const upserted = await client.query(
          `INSERT INTO products (
             id,provider,name,short_name,model,icon,description,enabled,
             input_cny_per_million,output_cny_per_million,minimum_charge_micros,sort_order,
             upstream_provider,category,modality,input_modalities,output_modalities,
             supported_parameters,api_only,featured,catalog_source,upstream_pricing,
             input_schema,context_length,catalog_updated_at
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::JSONB,$17::JSONB,
             $18::JSONB,$19,$20,$21,$22::JSONB,$23::JSONB,$24,$25
           )
           ON CONFLICT (id) DO UPDATE SET
             provider=EXCLUDED.provider,
             name=CASE WHEN products.admin_updated THEN products.name ELSE EXCLUDED.name END,
             short_name=CASE WHEN products.admin_updated THEN products.short_name ELSE EXCLUDED.short_name END,
             model=CASE WHEN products.admin_updated THEN products.model ELSE EXCLUDED.model END,
             icon=CASE WHEN products.admin_updated THEN products.icon ELSE EXCLUDED.icon END,
             description=CASE WHEN products.admin_updated THEN products.description ELSE EXCLUDED.description END,
             enabled=CASE WHEN products.admin_updated THEN products.enabled ELSE EXCLUDED.enabled END,
             input_cny_per_million=CASE WHEN products.admin_updated THEN products.input_cny_per_million ELSE EXCLUDED.input_cny_per_million END,
             output_cny_per_million=CASE WHEN products.admin_updated THEN products.output_cny_per_million ELSE EXCLUDED.output_cny_per_million END,
             minimum_charge_micros=CASE WHEN products.admin_updated THEN products.minimum_charge_micros ELSE EXCLUDED.minimum_charge_micros END,
             sort_order=CASE WHEN products.admin_updated THEN products.sort_order ELSE EXCLUDED.sort_order END,
             featured=CASE WHEN products.admin_updated THEN products.featured ELSE EXCLUDED.featured END,
             upstream_provider=EXCLUDED.upstream_provider,
             category=EXCLUDED.category,
             modality=EXCLUDED.modality,
             input_modalities=EXCLUDED.input_modalities,
             output_modalities=EXCLUDED.output_modalities,
             supported_parameters=EXCLUDED.supported_parameters,
             api_only=EXCLUDED.api_only,
             catalog_source=EXCLUDED.catalog_source,
             upstream_pricing=EXCLUDED.upstream_pricing,
             input_schema=EXCLUDED.input_schema,
             context_length=EXCLUDED.context_length,
             catalog_updated_at=EXCLUDED.catalog_updated_at
           RETURNING *`,
          [
            model.id, model.provider, model.name, model.shortName, model.model, model.icon,
            model.description, model.enabled, model.inputCnyPerMillion, model.outputCnyPerMillion,
            model.minimumChargeMicros, model.sortOrder, model.upstreamProvider, model.category,
            model.modality,
            JSON.stringify(model.inputModalities), JSON.stringify(model.outputModalities),
            JSON.stringify(model.supportedParameters), model.apiOnly, model.featured,
            model.catalogSource, JSON.stringify(model.upstreamPricing), JSON.stringify(model.inputSchema),
            model.contextLength,
            model.catalogUpdatedAt,
          ],
        );
        const row = upserted.rows[0];
        await client.query(
          `INSERT INTO product_price_versions (
             product_id,model,input_cny_per_million,output_cny_per_million,minimum_charge_micros
           ) SELECT $1,$2,$3,$4,$5
           WHERE NOT EXISTS (SELECT 1 FROM product_price_versions WHERE product_id=$1)`,
          [row.id, row.model, row.input_cny_per_million, row.output_cny_per_million, row.minimum_charge_micros],
        );
        result.push(mapProduct(row));
      }
      return result;
    });
  }

  async listCatalogModels(filters = {}) {
    const clauses = [];
    const values = [];
    const add = (sql, value) => {
      values.push(value);
      clauses.push(sql.replace("?", `$${values.length}`));
    };
    if (filters.enabled !== undefined) add("enabled=?", filters.enabled === true);
    if (filters.apiOnly !== undefined) add("api_only=?", filters.apiOnly === true);
    if (filters.featured !== undefined) add("featured=?", filters.featured === true);
    if (filters.modality) add("modality=?", String(filters.modality));
    if (filters.source || filters.catalogSource) {
      add("catalog_source=?", String(filters.source || filters.catalogSource));
    }
    if (filters.search) {
      values.push(`%${String(filters.search).slice(0, 120)}%`);
      clauses.push(`(id ILIKE $${values.length} OR name ILIKE $${values.length} OR description ILIKE $${values.length})`);
    }
    const limit = Math.max(1, Math.min(1000, Math.trunc(number(filters.limit || 500))));
    values.push(limit);
    const result = await this.pool.query(
      `SELECT * FROM products ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY featured DESC,sort_order,id LIMIT $${values.length}`,
      values,
    );
    return result.rows.map(mapProduct);
  }

  async getProviderChecks() {
    const result = await this.pool.query("SELECT * FROM provider_checks");
    return Object.fromEntries(result.rows.map((row) => [row.provider, {
      provider: row.provider,
      success: row.success,
      model: row.model,
      message: row.message,
      target: row.target,
      latencyMs: number(row.latency_ms),
      checkedAt: iso(row.checked_at),
    }]));
  }

  async recordProviderCheck(provider, check) {
    const key = String(provider || "").slice(0, 32);
    if (!key) throw new Error("Provider name is missing");
    const result = await this.pool.query(
      `INSERT INTO provider_checks (
         provider, success, model, message, target, latency_ms, checked_at
       ) VALUES ($1,$2,$3,$4,$5,$6,NOW())
       ON CONFLICT (provider) DO UPDATE SET success=EXCLUDED.success, model=EXCLUDED.model,
         message=EXCLUDED.message, target=EXCLUDED.target, latency_ms=EXCLUDED.latency_ms,
         checked_at=NOW()
       RETURNING *`,
      [
        key, check.success === true, String(check.model || "").slice(0, 120),
        String(check.message || "").slice(0, 240), String(check.target || "").slice(0, 320),
        Math.max(0, number(check.latencyMs)),
      ],
    );
    const row = result.rows[0];
    return { provider: row.provider, success: row.success, model: row.model, message: row.message,
      target: row.target, latencyMs: number(row.latency_ms), checkedAt: iso(row.checked_at) };
  }

  async selectProduct(userId, productId) {
    const result = await this.pool.query(
      `UPDATE users SET selected_product_id=$2
       WHERE telegram_id=$1 AND EXISTS (SELECT 1 FROM products WHERE id=$2 AND enabled=TRUE)
       RETURNING telegram_id`,
      [String(userId), productId],
    );
    if (!result.rowCount) {
      const user = await this.getRawUser(userId);
      if (!user) throw new Error("User not found");
      throw new Error("This model is currently unavailable");
    }
    return this.getUser(userId);
  }

  async createApiKey(userId, name = "Default key") {
    const raw = `relay_${randomBytes(24).toString("base64url")}`;
    const record = {
      id: randomUUID(), name: String(name || "Default key").slice(0, 40),
      prefix: raw.slice(0, 12), last4: raw.slice(-4), hash: hashKey(raw),
    };
    const row = await this.withTransaction(async (client) => {
      const user = await client.query("SELECT telegram_id FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!user.rowCount) throw new Error("User not found");
      const count = await client.query("SELECT COUNT(*)::INT AS count FROM api_keys WHERE user_id=$1 AND active=TRUE", [String(userId)]);
      if (count.rows[0].count >= 5) throw new Error("Each account can have up to 5 active API keys");
      const inserted = await client.query(
        `INSERT INTO api_keys (id,user_id,name,prefix,last4,key_hash)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [record.id, String(userId), record.name, record.prefix, record.last4, record.hash],
      );
      return inserted.rows[0];
    });
    return { key: raw, record: mapKey(row) };
  }

  async revokeApiKey(userId, keyId) {
    const result = await this.pool.query(
      `UPDATE api_keys SET active=FALSE, revoked_at=NOW()
       WHERE id=$1 AND user_id=$2 RETURNING *`,
      [keyId, String(userId)],
    );
    if (!result.rowCount) throw new Error("API key not found");
    return mapKey(result.rows[0]);
  }

  async authenticateApiKey(raw) {
    const result = await this.pool.query(
      `SELECT k.*, u.telegram_id FROM api_keys k JOIN users u ON u.telegram_id=k.user_id
       WHERE k.key_hash=$1 AND k.active=TRUE`,
      [hashKey(raw || "")],
    );
    if (!result.rowCount) return null;
    const key = result.rows[0];
    await this.pool.query("UPDATE api_keys SET last_used_at=NOW() WHERE id=$1", [key.id]);
    return { user: await this.getUser(key.telegram_id), key: mapKey({ ...key, last_used_at: new Date() }) };
  }

  async createVideoJob(userId, entry = {}) {
    const id = String(userId);
    const apiKeyId = String(entry.apiKeyId || entry.api_key_id || "").trim();
    const model = String(entry.model || "").trim();
    const clientRequestIdValue = entry.clientRequestId ?? entry.client_request_id;
    const clientRequestId = clientRequestIdValue === undefined || clientRequestIdValue === null
      ? null
      : String(clientRequestIdValue).trim().slice(0, 200);
    const upstreamIdValue = entry.upstreamId ?? entry.upstream_id;
    const upstreamId = upstreamIdValue === undefined || upstreamIdValue === null
      ? null
      : String(upstreamIdValue).trim();
    const reserved = videoMicros(entry.reservedMicros ?? entry.reserved_micros, "reservedMicros");
    if (!apiKeyId) throw businessError("API_KEY_REQUIRED", "API key id is required");
    if (!model) throw businessError("VIDEO_MODEL_REQUIRED", "Video model is required");
    if (clientRequestIdValue !== undefined && clientRequestIdValue !== null && !clientRequestId) {
      throw businessError("INVALID_IDEMPOTENCY_KEY", "Idempotency key cannot be empty");
    }
    if (upstreamIdValue !== undefined && upstreamIdValue !== null && !upstreamId) {
      throw businessError("INVALID_UPSTREAM_ID", "Upstream id cannot be empty");
    }
    const snapshot = entry.requestSnapshot ?? entry.request_snapshot ?? {};
    if (!snapshot || Array.isArray(snapshot) || typeof snapshot !== "object") {
      throw businessError("INVALID_VIDEO_REQUEST", "Video request snapshot must be an object");
    }

    return this.withTransaction(async (client) => {
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "User does not exist");
      const key = await client.query(
        "SELECT id FROM api_keys WHERE id=$1 AND user_id=$2 AND active=TRUE",
        [apiKeyId, id],
      );
      if (!key.rowCount) throw businessError("API_KEY_NOT_FOUND", "API key does not exist or is inactive");

      if (clientRequestId) {
        const existing = await client.query(
          "SELECT * FROM video_jobs WHERE api_key_id=$1 AND client_request_id=$2",
          [apiKeyId, clientRequestId],
        );
        if (existing.rowCount) {
          return {
            ...mapVideoJob(existing.rows[0]),
            duplicate: true,
            balanceMicros: number(user.rows[0].balance_micros),
          };
        }
      }
      if (upstreamId) {
        const existing = await client.query("SELECT * FROM video_jobs WHERE upstream_id=$1", [upstreamId]);
        if (existing.rowCount) {
          if (existing.rows[0].api_key_id === apiKeyId) {
            return {
              ...mapVideoJob(existing.rows[0]),
              duplicate: true,
              balanceMicros: number(user.rows[0].balance_micros),
            };
          }
          throw businessError("VIDEO_JOB_CONFLICT", "Upstream job id is already associated with another request");
        }
      }

      const balance = number(user.rows[0].balance_micros);
      if (balance < reserved) {
        throw businessError("INSUFFICIENT_BALANCE", "Insufficient balance");
      }
      const jobId = entry.id || randomUUID();
      const inserted = await client.query(
        `INSERT INTO video_jobs (
           id,user_id,api_key_id,client_request_id,upstream_id,provider,product_id,model,
           prompt,request_snapshot,status,reserved_micros,requested_duration_seconds,expires_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::JSONB,'pending',$11,$12,$13) RETURNING *`,
        [
          jobId, id, apiKeyId, clientRequestId, upstreamId,
          String(entry.provider || "ofox"), entry.productId || entry.product_id || null, model,
          String(entry.prompt || ""), JSON.stringify(snapshot), reserved,
          entry.requestedDurationSeconds ?? entry.requested_duration_seconds ?? null,
          entry.expiresAt || entry.expires_at || null,
        ],
      );
      if (reserved > 0) {
        await client.query(
          "UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1",
          [id, reserved],
        );
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,video_job_id)
           VALUES ($1,$2,'video_reservation',$3,$4,$5)`,
          [randomUUID(), id, -reserved, `${entry.provider || "ofox"}/${model}`, jobId],
        );
      }
      return {
        ...mapVideoJob(inserted.rows[0]),
        duplicate: false,
        balanceMicros: balance - reserved,
      };
    });
  }

  async getVideoJob(jobId, options = {}) {
    const filters = options && typeof options === "object" ? options : { userId: options };
    const values = [jobId];
    const clauses = ["id=$1"];
    if (filters.userId !== undefined && filters.userId !== null) {
      values.push(String(filters.userId));
      clauses.push(`user_id=$${values.length}`);
    }
    if (filters.apiKeyId || filters.api_key_id) {
      values.push(filters.apiKeyId || filters.api_key_id);
      clauses.push(`api_key_id=$${values.length}`);
    }
    const result = await this.pool.query(
      `SELECT * FROM video_jobs WHERE ${clauses.join(" AND ")}`,
      values,
    );
    return result.rowCount ? mapVideoJob(result.rows[0]) : null;
  }

  async getVideoJobByUpstreamId(upstreamId, options = {}) {
    const id = String(upstreamId || "").trim();
    if (!id) return null;
    const filters = options && typeof options === "object" ? options : { userId: options };
    const values = [id];
    const clauses = ["upstream_id=$1"];
    if (filters.userId !== undefined && filters.userId !== null) {
      values.push(String(filters.userId));
      clauses.push(`user_id=$${values.length}`);
    }
    if (filters.apiKeyId || filters.api_key_id) {
      values.push(filters.apiKeyId || filters.api_key_id);
      clauses.push(`api_key_id=$${values.length}`);
    }
    const result = await this.pool.query(
      `SELECT * FROM video_jobs WHERE ${clauses.join(" AND ")}`,
      values,
    );
    return result.rowCount ? mapVideoJob(result.rows[0]) : null;
  }

  async listReconcilableVideoJobs({ limit = 50, staleBefore } = {}) {
    const boundedLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
    const result = await this.pool.query(
      `SELECT * FROM video_jobs
       WHERE status IN ('pending','processing')
         AND upstream_id IS NOT NULL
         AND upstream_id <> ''
         AND updated_at <= $1
       ORDER BY updated_at ASC, created_at ASC, id ASC
       LIMIT $2`,
      [videoJobCutoff(staleBefore), boundedLimit],
    );
    return result.rows.map(mapVideoJob);
  }

  async listPendingVideoJobs({ limit = 100, olderThan } = {}) {
    return this.listReconcilableVideoJobs({ limit, staleBefore: olderThan });
  }

  async updateVideoJob(jobId, patch = {}) {
    return this.withTransaction(async (client) => {
      const result = await client.query("SELECT * FROM video_jobs WHERE id=$1 FOR UPDATE", [jobId]);
      if (!result.rowCount) throw businessError("VIDEO_JOB_NOT_FOUND", "Video job does not exist");
      const current = result.rows[0];
      const nextStatus = videoStatus(patch.status || current.status);
      if (!VIDEO_STATUSES.has(nextStatus)) {
        throw businessError("INVALID_VIDEO_JOB_STATUS", "Invalid video job status");
      }
      if (VIDEO_TERMINAL_STATUSES.has(current.status)) {
        if (nextStatus !== current.status) {
          throw businessError("INVALID_VIDEO_JOB_TRANSITION", `Cannot change ${current.status} to ${nextStatus}`);
        }
        const balance = await client.query("SELECT balance_micros FROM users WHERE telegram_id=$1", [current.user_id]);
        return {
          ...mapVideoJob(current),
          duplicate: true,
          balanceMicros: number(balance.rows[0]?.balance_micros),
        };
      }
      const allowed = current.status === "pending"
        ? new Set(["pending", "processing", ...VIDEO_TERMINAL_STATUSES])
        : new Set(["processing", ...VIDEO_TERMINAL_STATUSES]);
      if (!allowed.has(nextStatus)) {
        throw businessError("INVALID_VIDEO_JOB_TRANSITION", `Cannot change ${current.status} to ${nextStatus}`);
      }

      const upstreamIdValue = patch.upstreamId ?? patch.upstream_id;
      const upstreamId = upstreamIdValue === undefined
        ? current.upstream_id
        : String(upstreamIdValue || "").trim();
      if (upstreamIdValue !== undefined && !upstreamId) {
        throw businessError("INVALID_UPSTREAM_ID", "Upstream id cannot be empty");
      }
      let resultUrls = patch.resultUrls ?? patch.result_urls ?? current.result_urls;
      if (patch.resultUrl !== undefined) resultUrls = [patch.resultUrl];
      if (patch.outputUrl !== undefined) resultUrls = [patch.outputUrl];
      if (!Array.isArray(resultUrls) && (!resultUrls || typeof resultUrls !== "object")) {
        throw businessError("INVALID_VIDEO_RESULT", "Video result URLs must be an array or object");
      }
      const responseSnapshot = patch.responseSnapshot ?? patch.response_snapshot ?? current.response_snapshot;
      if (!responseSnapshot || Array.isArray(responseSnapshot) || typeof responseSnapshot !== "object") {
        throw businessError("INVALID_VIDEO_RESPONSE", "Video response snapshot must be an object");
      }
      const secondsValue = patch.videoSeconds ?? patch.video_seconds;
      const videoSeconds = secondsValue === undefined || secondsValue === null
        ? current.video_seconds
        : Math.max(0, number(secondsValue));
      const progress = patch.progress === undefined
        ? number(current.progress)
        : Math.max(0, Math.min(100, number(patch.progress)));
      const errorMessage = String(
        patch.error ?? patch.errorMessage ?? patch.error_message ?? current.error_message ?? "",
      ).slice(0, 2000);
      const terminal = VIDEO_TERMINAL_STATUSES.has(nextStatus);
      const actual = nextStatus === "completed"
        ? videoMicros(patch.actualCostMicros ?? patch.actual_cost_micros, "actualCostMicros")
        : number(current.actual_cost_micros);
      let balanceMicros;

      if (terminal) {
        const user = await client.query(
          "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
          [current.user_id],
        );
        if (!user.rowCount) throw businessError("USER_NOT_FOUND", "User does not exist");
        const reserved = number(current.reserved_micros);
        const settledCost = nextStatus === "completed" ? actual : 0;
        const adjustment = reserved - settledCost;
        if (adjustment !== 0) {
          await client.query(
            "UPDATE users SET balance_micros=balance_micros+$2 WHERE telegram_id=$1",
            [current.user_id, adjustment],
          );
          const type = adjustment > 0 ? "video_reservation_release" : "video_charge_adjustment";
          await client.query(
            `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,video_job_id)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [randomUUID(), current.user_id, type, adjustment, `${current.provider}/${current.model}`, current.id],
          );
        }
        balanceMicros = number(user.rows[0].balance_micros) + adjustment;
      } else {
        const user = await client.query("SELECT balance_micros FROM users WHERE telegram_id=$1", [current.user_id]);
        balanceMicros = number(user.rows[0]?.balance_micros);
      }

      const updated = await client.query(
        `UPDATE video_jobs SET
           upstream_id=$2,status=$3,actual_cost_micros=$4,progress=$5,video_seconds=$6,
           result_urls=$7::JSONB,response_snapshot=$8::JSONB,error_message=$9,updated_at=NOW(),
           processing_at=CASE WHEN $3='processing' THEN COALESCE(processing_at,NOW()) ELSE processing_at END,
           completed_at=CASE WHEN $10 THEN COALESCE(completed_at,NOW()) ELSE completed_at END,
           expires_at=COALESCE($11,expires_at),
           settled_at=CASE WHEN $10 THEN COALESCE(settled_at,NOW()) ELSE settled_at END
         WHERE id=$1 RETURNING *`,
        [
          current.id, upstreamId, nextStatus, nextStatus === "completed" ? actual : 0,
          progress, videoSeconds, JSON.stringify(resultUrls), JSON.stringify(responseSnapshot),
          errorMessage, terminal,
          patch.expiresAt || patch.expires_at || null,
        ],
      );
      return {
        ...mapVideoJob(updated.rows[0]),
        duplicate: false,
        balanceMicros,
      };
    });
  }

  async recordUsage(userId, entry) {
    return this.withTransaction(async (client) => {
      const userResult = await client.query("SELECT * FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!userResult.rowCount) throw new Error("User not found");
      const balance = number(userResult.rows[0].balance_micros);
      const charged = Math.max(0, number(entry.costMicros));
      const usageId = randomUUID();
      await client.query("UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1", [String(userId), charged]);
      const usageResult = await client.query(
        `INSERT INTO usage_records (
           id,user_id,product_id,provider,model,input_tokens,output_tokens,cost_micros,
           source,success,latency_ms,billing_status,reserved_micros
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0) RETURNING *`,
        [
          usageId, String(userId), entry.productId, entry.provider, entry.model,
          number(entry.inputTokens), number(entry.outputTokens), charged,
          entry.source || "bot", entry.success !== false, Math.max(0, number(entry.latencyMs)),
          entry.success === false ? "failed" : "succeeded",
        ],
      );
      if (charged > 0) {
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id)
           VALUES ($1,$2,'usage_charge',$3,$4,$5)`,
          [randomUUID(), String(userId), -charged, `${entry.provider}/${entry.model}`, usageId],
        );
      }
      return { usage: mapUsage(usageResult.rows[0]), balanceMicros: balance - charged };
    });
  }

  async reserveUsage(userId, entry) {
    return this.withTransaction(async (client) => {
      const id = String(userId);
      const minimum = usageMicros(entry.minimumChargeMicros, "minimumChargeMicros");
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "User not found");
      const balance = number(user.rows[0].balance_micros);
      if (balance < minimum) {
        throw businessError("INSUFFICIENT_BALANCE", "Insufficient balance. Please add credits first");
      }
      const usageId = randomUUID();
      await client.query(
        "UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1",
        [id, minimum],
      );
      const usage = await client.query(
        `INSERT INTO usage_records (
           id,user_id,product_id,provider,model,input_tokens,output_tokens,cost_micros,
           source,success,latency_ms,billing_status,reserved_micros
         ) VALUES ($1,$2,$3,$4,$5,0,0,0,$6,FALSE,0,'reserved',$7) RETURNING *`,
        [usageId, id, entry.productId, entry.provider, entry.model, entry.source || "bot", minimum],
      );
      if (minimum > 0) {
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id)
           VALUES ($1,$2,'usage_reservation',$3,$4,$5)`,
          [randomUUID(), id, -minimum, `${entry.provider}/${entry.model}`, usageId],
        );
      }
      return {
        reservationId: usageId,
        reservedMicros: minimum,
        balanceMicros: balance - minimum,
        usage: mapUsage(usage.rows[0]),
      };
    });
  }

  async finalizeUsage(reservationId, entry) {
    return this.withTransaction(async (client) => {
      const usageResult = await client.query(
        "SELECT * FROM usage_records WHERE id=$1 FOR UPDATE",
        [reservationId],
      );
      if (!usageResult.rowCount) throw businessError("USAGE_RESERVATION_NOT_FOUND", "Billing reservation not found");
      const current = usageResult.rows[0];
      if (current.billing_status === "succeeded" || current.billing_status === "failed") {
        const user = await client.query("SELECT balance_micros FROM users WHERE telegram_id=$1", [current.user_id]);
        return { usage: mapUsage(current), balanceMicros: number(user.rows[0]?.balance_micros) };
      }
      if (current.billing_status !== "reserved") {
        throw businessError("USAGE_RESERVATION_CLOSED", "The billing reservation is already closed");
      }
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [current.user_id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "User does not exist");
      const balance = number(user.rows[0].balance_micros);
      const reserved = usageMicros(current.reserved_micros, "reservedMicros");
      const actual = usageMicros(entry.costMicros, "costMicros");
      const adjustment = actual - reserved;
      if (adjustment > balance) {
        throw businessError(
          "INSUFFICIENT_BALANCE_FINALIZATION",
          "Insufficient available balance to finalize usage",
        );
      }
      if (adjustment !== 0) {
        await client.query(
          "UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1",
          [current.user_id, adjustment],
        );
        const type = adjustment > 0 ? "usage_charge_adjustment" : "usage_reservation_release";
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            randomUUID(), current.user_id, type, -adjustment,
            `${entry.provider || current.provider}/${entry.model || current.model}`, current.id,
          ],
        );
      }
      const succeeded = entry.success !== false;
      const updated = await client.query(
        `UPDATE usage_records SET provider=$2,model=$3,input_tokens=$4,output_tokens=$5,
           cost_micros=$6,success=$7,latency_ms=$8,billing_status=$9
         WHERE id=$1 RETURNING *`,
        [
          current.id, entry.provider || current.provider, entry.model || current.model,
          Math.max(0, Math.trunc(number(entry.inputTokens))),
          Math.max(0, Math.trunc(number(entry.outputTokens))),
          actual, succeeded, Math.max(0, number(entry.latencyMs)),
          succeeded ? "succeeded" : "failed",
        ],
      );
      return {
        usage: mapUsage(updated.rows[0]),
        balanceMicros: balance - adjustment,
      };
    });
  }

  async failUsage(reservationId, entry = {}) {
    return this.withTransaction(async (client) => {
      const usageResult = await client.query(
        "SELECT * FROM usage_records WHERE id=$1 FOR UPDATE",
        [reservationId],
      );
      if (!usageResult.rowCount) return null;
      const current = usageResult.rows[0];
      if (current.billing_status !== "reserved") return mapUsage(current);
      const reserved = number(current.reserved_micros);
      await client.query(
        "UPDATE users SET balance_micros=balance_micros+$2 WHERE telegram_id=$1",
        [current.user_id, reserved],
      );
      if (reserved > 0) {
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id)
           VALUES ($1,$2,'usage_reservation_release',$3,$4,$5)`,
          [randomUUID(), current.user_id, reserved, String(entry.reason || "upstream_failed").slice(0, 160), current.id],
        );
      }
      const updated = await client.query(
        `UPDATE usage_records SET cost_micros=0,success=FALSE,latency_ms=$2,
           billing_status='failed' WHERE id=$1 RETURNING *`,
        [current.id, Math.max(0, number(entry.latencyMs))],
      );
      return mapUsage(updated.rows[0]);
    });
  }

  async adjustBalance(userId, amountMicros, { type = "admin_adjustment", note = "", actorId = null } = {}) {
    return this.withTransaction(async (client) => {
      const user = await client.query("SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!user.rowCount) throw new Error("User not found");
      const oldBalance = number(user.rows[0].balance_micros);
      const applied = number(amountMicros);
      const nextBalance = oldBalance + applied;
      await client.query("UPDATE users SET balance_micros=$2 WHERE telegram_id=$1", [String(userId), nextBalance]);
      await client.query(
        "INSERT INTO balance_ledger (id,user_id,type,amount_micros,note) VALUES ($1,$2,$3,$4,$5)",
        [randomUUID(), String(userId), type, applied, String(note || "").slice(0, 160)],
      );
      if (actorId) await this.insertAudit(client, actorId, "balance.adjust", "user", String(userId), { requestedMicros: number(amountMicros), appliedMicros: applied });
      return this.publicUser(client, userId);
    });
  }

  async applyTelegramPayment(userId, payment, pack) {
    const validated = validateTelegramPayment(userId, payment, pack);
    const trustedPack = validated.pack;
    return this.withTransaction(async (client) => {
      const chargeId = validated.chargeId;
      const existing = await client.query("SELECT * FROM payments WHERE telegram_charge_id=$1", [chargeId]);
      if (existing.rowCount) {
        if (String(existing.rows[0].user_id) !== String(userId)) {
          throw businessError("PAYMENT_CHARGE_REUSED", "This payment transaction belongs to another user");
        }
        return { duplicate: true, user: await this.publicUser(client, userId), payment: mapPayment(existing.rows[0]) };
      }
      const user = await client.query("SELECT telegram_id FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!user.rowCount) throw new Error("User not found");
      const paymentId = randomUUID();
      const inserted = await client.query(
        `INSERT INTO payments (
           id,user_id,pack_id,stars,credits_micros,telegram_charge_id,provider_charge_id,
           invoice_payload,status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'paid')
         ON CONFLICT (telegram_charge_id) DO NOTHING RETURNING *`,
        [
          paymentId, String(userId), trustedPack.id, number(payment.total_amount), trustedPack.creditsMicros,
          chargeId, payment.provider_payment_charge_id || "", validated.invoicePayload,
        ],
      );
      if (!inserted.rowCount) {
        const winner = await client.query("SELECT * FROM payments WHERE telegram_charge_id=$1", [chargeId]);
        if (String(winner.rows[0]?.user_id) !== String(userId)) {
          throw businessError("PAYMENT_CHARGE_REUSED", "This payment transaction belongs to another user");
        }
        return { duplicate: true, user: await this.publicUser(client, userId), payment: mapPayment(winner.rows[0]) };
      }
      await client.query("UPDATE users SET balance_micros=balance_micros+$2 WHERE telegram_id=$1", [String(userId), trustedPack.creditsMicros]);
      await client.query(
        `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,payment_id)
         VALUES ($1,$2,'telegram_stars_topup',$3,$4,$5)`,
        [randomUUID(), String(userId), trustedPack.creditsMicros, `${trustedPack.label} · ${trustedPack.stars} Stars`, paymentId],
      );
      return { duplicate: false, user: await this.publicUser(client, userId), payment: mapPayment(inserted.rows[0]) };
    });
  }

  async beginTelegramRefund(paymentId, actorId = null) {
    return this.withTransaction(async (client) => {
      const paymentResult = await client.query(
        "SELECT * FROM payments WHERE id=$1 FOR UPDATE",
        [paymentId],
      );
      if (!paymentResult.rowCount) throw businessError("PAYMENT_NOT_FOUND", "Payment record not found");
      const payment = paymentResult.rows[0];
      const existing = await client.query(
        "SELECT * FROM payment_refunds WHERE payment_id=$1 FOR UPDATE",
        [payment.id],
      );
      if (existing.rowCount) {
        const refund = existing.rows[0];
        if (refund.status === "completed") {
          return { duplicate: true, shouldCallTelegram: false, refund: mapRefund(refund), payment: mapPayment(payment) };
        }
        if (refund.status === "pending") {
          return { inProgress: true, shouldCallTelegram: false, refund: mapRefund(refund), payment: mapPayment(payment) };
        }
        const retried = await client.query(
          `UPDATE payment_refunds SET status='pending',failure_message='',updated_at=NOW()
           WHERE id=$1 RETURNING *`,
          [refund.id],
        );
        await client.query("UPDATE payments SET status='refund_pending' WHERE id=$1", [payment.id]);
        return { shouldCallTelegram: true, refund: mapRefund(retried.rows[0]), payment: mapPayment({ ...payment, status: "refund_pending" }) };
      }
      if (payment.status === "refunded") {
        throw businessError("REFUND_STATE_INCONSISTENT", "The payment is refunded but its refund record is missing");
      }
      const refund = await client.query(
        `INSERT INTO payment_refunds (
           id,payment_id,user_id,telegram_charge_id,credits_micros,status,requested_by
         ) VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING *`,
        [randomUUID(), payment.id, payment.user_id, payment.telegram_charge_id, payment.credits_micros, actorId ? String(actorId) : null],
      );
      await client.query("UPDATE payments SET status='refund_pending' WHERE id=$1", [payment.id]);
      if (actorId) {
        await this.insertAudit(client, actorId, "payment.refund.request", "payment", payment.id, {
          userId: String(payment.user_id),
          creditsMicros: number(payment.credits_micros),
        });
      }
      return { shouldCallTelegram: true, refund: mapRefund(refund.rows[0]), payment: mapPayment({ ...payment, status: "refund_pending" }) };
    });
  }

  async completeTelegramRefund(refundId) {
    return this.withTransaction(async (client) => {
      const refundPointer = await client.query(
        "SELECT payment_id FROM payment_refunds WHERE id=$1",
        [refundId],
      );
      if (!refundPointer.rowCount) throw businessError("REFUND_NOT_FOUND", "Refund record not found");
      const payment = await client.query(
        "SELECT * FROM payments WHERE id=$1 FOR UPDATE",
        [refundPointer.rows[0].payment_id],
      );
      const refundResult = await client.query(
        "SELECT * FROM payment_refunds WHERE id=$1 FOR UPDATE",
        [refundId],
      );
      const refund = refundResult.rows[0];
      if (refund.status === "completed") {
        return {
          duplicate: true,
          refund: mapRefund(refund),
          payment: mapPayment(payment.rows[0]),
          user: await this.publicUser(client, refund.user_id),
        };
      }
      if (refund.status !== "pending") throw businessError("REFUND_NOT_PENDING", "This refund cannot be completed in its current state");
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [refund.user_id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "User not found");
      await client.query(
        "UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1",
        [refund.user_id, refund.credits_micros],
      );
      const completed = await client.query(
        `UPDATE payment_refunds SET status='completed',failure_message='',updated_at=NOW(),completed_at=NOW()
         WHERE id=$1 RETURNING *`,
        [refund.id],
      );
      const updatedPayment = await client.query(
        "UPDATE payments SET status='refunded',refunded_at=NOW() WHERE id=$1 RETURNING *",
        [refund.payment_id],
      );
      await client.query(
        `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,payment_id,refund_id)
         VALUES ($1,$2,'telegram_stars_refund',$3,$4,$5,$6)`,
        [randomUUID(), refund.user_id, -number(refund.credits_micros), "Telegram Stars refund reversal", refund.payment_id, refund.id],
      );
      return {
        duplicate: false,
        refund: mapRefund(completed.rows[0]),
        payment: mapPayment(updatedPayment.rows[0]),
        user: await this.publicUser(client, refund.user_id),
      };
    });
  }

  async failTelegramRefund(refundId, error) {
    return this.withTransaction(async (client) => {
      const refundPointer = await client.query(
        "SELECT payment_id FROM payment_refunds WHERE id=$1",
        [refundId],
      );
      if (!refundPointer.rowCount) throw businessError("REFUND_NOT_FOUND", "Refund record not found");
      await client.query(
        "SELECT id FROM payments WHERE id=$1 FOR UPDATE",
        [refundPointer.rows[0].payment_id],
      );
      const refund = await client.query(
        "SELECT * FROM payment_refunds WHERE id=$1 FOR UPDATE",
        [refundId],
      );
      if (refund.rows[0].status === "completed") return mapRefund(refund.rows[0]);
      const message = String(error?.message || error || "Telegram refund failed").slice(0, 240);
      const failed = await client.query(
        `UPDATE payment_refunds SET status='failed',failure_message=$2,updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [refundId, message],
      );
      await client.query("UPDATE payments SET status='refund_failed' WHERE id=$1", [refund.rows[0].payment_id]);
      return mapRefund(failed.rows[0]);
    });
  }

  async getBalanceAudit(userId) {
    const result = await this.pool.query(
      `SELECT u.balance_micros,
         COALESCE(SUM(l.amount_micros),0) AS ledger_balance_micros,
         u.balance_micros-COALESCE(SUM(l.amount_micros),0) AS difference_micros
       FROM users u LEFT JOIN balance_ledger l ON l.user_id=u.telegram_id
       WHERE u.telegram_id=$1 GROUP BY u.telegram_id`,
      [String(userId)],
    );
    if (!result.rowCount) return null;
    return {
      balanceMicros: number(result.rows[0].balance_micros),
      ledgerBalanceMicros: number(result.rows[0].ledger_balance_micros),
      differenceMicros: number(result.rows[0].difference_micros),
    };
  }

  async getDashboard(userId) {
    const user = await this.getUser(userId);
    if (!user) return null;
    const [metrics, usage, ledger] = await Promise.all([
      this.pool.query(
        `SELECT
           (
             (SELECT COUNT(*) FROM usage_records
              WHERE user_id=$1 AND created_at >= date_trunc('month', NOW())) +
             (SELECT COUNT(*) FROM video_jobs
              WHERE user_id=$1 AND status='completed'
                AND COALESCE(completed_at,updated_at,created_at) >= date_trunc('month', NOW()))
           )::INT AS calls,
           (SELECT COALESCE(SUM(input_tokens),0) FROM usage_records
            WHERE user_id=$1 AND created_at >= date_trunc('month', NOW())) AS input_tokens,
           (SELECT COALESCE(SUM(output_tokens),0) FROM usage_records
            WHERE user_id=$1 AND created_at >= date_trunc('month', NOW())) AS output_tokens,
           (
             (SELECT COALESCE(SUM(cost_micros),0) FROM usage_records
              WHERE user_id=$1 AND created_at >= date_trunc('month', NOW())) +
             (SELECT COALESCE(SUM(actual_cost_micros),0) FROM video_jobs
              WHERE user_id=$1 AND status='completed'
                AND COALESCE(completed_at,updated_at,created_at) >= date_trunc('month', NOW()))
           ) AS spend_micros`,
        [String(userId)],
      ),
      this.pool.query("SELECT * FROM usage_records WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20", [String(userId)]),
      this.pool.query("SELECT * FROM balance_ledger WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20", [String(userId)]),
    ]);
    const row = metrics.rows[0];
    return {
      user,
      metrics: { calls: row.calls, inputTokens: number(row.input_tokens), outputTokens: number(row.output_tokens), spendMicros: number(row.spend_micros) },
      recentUsage: usage.rows.map(mapUsage),
      recentLedger: ledger.rows.map(mapLedger),
    };
  }

  async getAdminOverview() {
    const [metrics, users, payments] = await Promise.all([
      this.pool.query(
        `SELECT
           (SELECT COUNT(*)::INT FROM users) AS users,
           ((SELECT COUNT(*) FROM usage_records) +
            (SELECT COUNT(*) FROM video_jobs WHERE status='completed'))::INT AS calls,
           (SELECT COALESCE(SUM(input_tokens+output_tokens),0) FROM usage_records) AS tokens,
           ((SELECT COALESCE(SUM(cost_micros),0) FROM usage_records) +
            (SELECT COALESCE(SUM(actual_cost_micros),0) FROM video_jobs
             WHERE status='completed')) AS revenue_micros,
           (SELECT COALESCE(SUM(stars),0) FROM payments) AS stars`,
      ),
      this.pool.query(
        `SELECT u.*,
           ((SELECT COUNT(*) FROM usage_records r WHERE r.user_id=u.telegram_id) +
            (SELECT COUNT(*) FROM video_jobs v
             WHERE v.user_id=u.telegram_id AND v.status='completed'))::INT AS calls,
           ((SELECT COALESCE(SUM(r.cost_micros),0) FROM usage_records r
             WHERE r.user_id=u.telegram_id) +
            (SELECT COALESCE(SUM(v.actual_cost_micros),0) FROM video_jobs v
             WHERE v.user_id=u.telegram_id AND v.status='completed')) AS spend_micros
         FROM users u ORDER BY u.last_seen_at DESC`,
      ),
      this.pool.query("SELECT * FROM payments ORDER BY created_at DESC LIMIT 20"),
    ]);
    const row = metrics.rows[0];
    return {
      metrics: { users: row.users, calls: row.calls, tokens: number(row.tokens), revenueMicros: number(row.revenue_micros), stars: number(row.stars) },
      users: users.rows.map((user) => ({ ...mapUser(user), calls: user.calls, spendMicros: number(user.spend_micros) })),
      payments: payments.rows.map(mapPayment),
    };
  }

  async updateProduct(productId, patch, { actorId = null } = {}) {
    const allowed = new Map([
      ["enabled", "enabled"], ["model", "model"], ["name", "name"],
      ["description", "description"], ["inputCnyPerMillion", "input_cny_per_million"],
      ["outputCnyPerMillion", "output_cny_per_million"],
      ["minimumChargeMicros", "minimum_charge_micros"],
      ["upstreamProvider", "upstream_provider"], ["category", "category"], ["modality", "modality"],
      ["inputModalities", "input_modalities"], ["outputModalities", "output_modalities"],
      ["supportedParameters", "supported_parameters"], ["apiOnly", "api_only"],
      ["featured", "featured"], ["catalogSource", "catalog_source"],
      ["upstreamPricing", "upstream_pricing"], ["inputSchema", "input_schema"],
      ["contextLength", "context_length"],
    ]);
    return this.withTransaction(async (client) => {
      const currentResult = await client.query("SELECT * FROM products WHERE id=$1 FOR UPDATE", [productId]);
      if (!currentResult.rowCount) throw new Error("Model not found");
      const entries = Object.entries(patch).filter(([key]) => allowed.has(key));
      if (!entries.length) return mapProduct(currentResult.rows[0]);
      const jsonFields = new Set([
        "inputModalities", "outputModalities", "supportedParameters", "upstreamPricing", "inputSchema",
      ]);
      const sets = entries.map(([key], index) =>
        `${allowed.get(key)}=$${index + 2}${jsonFields.has(key) ? "::JSONB" : ""}`);
      const values = entries.map(([key, value]) => jsonFields.has(key) ? JSON.stringify(value) : value);
      const updated = await client.query(
        `UPDATE products SET ${sets.join(",")}, admin_updated=TRUE, updated_at=NOW()
         WHERE id=$1 RETURNING *`,
        [productId, ...values],
      );
      const row = updated.rows[0];
      const priceFields = new Set(["model", "inputCnyPerMillion", "outputCnyPerMillion", "minimumChargeMicros"]);
      if (entries.some(([key]) => priceFields.has(key))) {
        await client.query(
          `INSERT INTO product_price_versions (
             product_id,model,input_cny_per_million,output_cny_per_million,
             minimum_charge_micros,changed_by
           ) VALUES ($1,$2,$3,$4,$5,$6)`,
          [productId, row.model, row.input_cny_per_million, row.output_cny_per_million, row.minimum_charge_micros, actorId],
        );
      }
      if (actorId) await this.insertAudit(client, actorId, "product.update", "product", productId, Object.fromEntries(entries));
      return mapProduct(row);
    });
  }

  async claimTelegramUpdate(updateId) {
    if (!Number.isSafeInteger(Number(updateId))) return true;
    const result = await this.pool.query(
      "INSERT INTO processed_updates(update_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING update_id",
      [String(updateId)],
    );
    return result.rowCount === 1;
  }

  async releaseTelegramUpdate(updateId) {
    if (!Number.isSafeInteger(Number(updateId))) return;
    await this.pool.query("DELETE FROM processed_updates WHERE update_id=$1", [String(updateId)]);
  }

  async insertAudit(client, actorId, action, targetType, targetId, details = {}) {
    await client.query(
      `INSERT INTO admin_audit_logs (id,actor_user_id,action,target_type,target_id,details)
       VALUES ($1,$2,$3,$4,$5,$6::JSONB)`,
      [randomUUID(), actorId ? String(actorId) : null, action, targetType, String(targetId || ""), JSON.stringify(details)],
    );
  }

  async recordAudit(actorId, action, targetType, targetId, details = {}) {
    return this.insertAudit(this.pool, actorId, action, targetType, targetId, details);
  }

  async getConversation(userId, productId, limit = 16, messageThreadId = 0) {
    const threadId = conversationThreadId(messageThreadId);
    const result = await this.pool.query(
      `SELECT m.role,m.content FROM conversation_sessions s
       JOIN LATERAL (
         SELECT role,content,id FROM conversation_messages
         WHERE session_id=s.id ORDER BY id DESC LIMIT $4
       ) m ON TRUE
       WHERE s.user_id=$1 AND s.product_id=$2 AND s.message_thread_id=$3 ORDER BY m.id`,
      [String(userId), productId, threadId, Math.max(1, Math.min(100, number(limit)))],
    );
    return result.rows.map(({ role, content }) => ({ role, content }));
  }

  async appendConversationTurn(
    userId,
    productId,
    userContent,
    assistantContent,
    keep = 16,
    messageThreadId = 0,
  ) {
    const threadId = conversationThreadId(messageThreadId);
    return this.withTransaction(async (client) => {
      const sessionId = randomUUID();
      const session = await client.query(
        `INSERT INTO conversation_sessions (id,user_id,product_id,message_thread_id)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id,product_id,message_thread_id) DO UPDATE SET updated_at=NOW()
         RETURNING id`,
        [sessionId, String(userId), productId, threadId],
      );
      const id = session.rows[0].id;
      await client.query(
        `INSERT INTO conversation_messages(session_id,role,content)
         VALUES ($1,'user',$2),($1,'assistant',$3)`,
        [id, String(userContent), String(assistantContent)],
      );
      await client.query(
        `DELETE FROM conversation_messages WHERE session_id=$1 AND id NOT IN (
           SELECT id FROM conversation_messages WHERE session_id=$1 ORDER BY id DESC LIMIT $2
         )`,
        [id, Math.max(2, number(keep))],
      );
    });
  }

  async clearConversations(userId, messageThreadId) {
    if (messageThreadId === undefined) {
      await this.pool.query("DELETE FROM conversation_sessions WHERE user_id=$1", [String(userId)]);
      return;
    }
    await this.pool.query(
      "DELETE FROM conversation_sessions WHERE user_id=$1 AND message_thread_id=$2",
      [String(userId), conversationThreadId(messageThreadId)],
    );
  }

  async importLegacyState(state) {
    return this.withTransaction(async (client) => {
      const counts = await client.query(
        `SELECT (SELECT COUNT(*) FROM users) AS users,
          (SELECT COUNT(*) FROM usage_records) AS usage,
          (SELECT COUNT(*) FROM payments) AS payments,
          (SELECT COUNT(*) FROM balance_ledger) AS ledger`,
      );
      if (Object.values(counts.rows[0]).some((value) => number(value) > 0)) {
        throw new Error("The target database already contains business data; duplicate import was rejected");
      }

      for (const product of state.products || []) {
        const normalizedProduct = normalizeCatalogModel({
          ...product,
          enabled: product.enabled !== false,
          catalogSource: product.catalogSource || "builtin",
        }, product.catalogSource || "builtin");
        await client.query(
          `INSERT INTO products (
             id,provider,name,short_name,model,icon,description,enabled,
             input_cny_per_million,output_cny_per_million,minimum_charge_micros,
             sort_order,admin_updated,created_at,updated_at,upstream_provider,category,modality,
             input_modalities,output_modalities,supported_parameters,api_only,featured,
             catalog_source,upstream_pricing,input_schema,context_length,catalog_updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
             $19::JSONB,$20::JSONB,$21::JSONB,$22,$23,$24,$25::JSONB,$26::JSONB,$27,$28)
           ON CONFLICT (id) DO UPDATE SET provider=EXCLUDED.provider,name=EXCLUDED.name,
             short_name=EXCLUDED.short_name,model=EXCLUDED.model,icon=EXCLUDED.icon,
             description=EXCLUDED.description,enabled=EXCLUDED.enabled,
             input_cny_per_million=EXCLUDED.input_cny_per_million,
             output_cny_per_million=EXCLUDED.output_cny_per_million,
             minimum_charge_micros=EXCLUDED.minimum_charge_micros,
             sort_order=EXCLUDED.sort_order,admin_updated=EXCLUDED.admin_updated,
             updated_at=EXCLUDED.updated_at,upstream_provider=EXCLUDED.upstream_provider,
             category=EXCLUDED.category,modality=EXCLUDED.modality,
             input_modalities=EXCLUDED.input_modalities,
             output_modalities=EXCLUDED.output_modalities,
             supported_parameters=EXCLUDED.supported_parameters,api_only=EXCLUDED.api_only,
             featured=EXCLUDED.featured,catalog_source=EXCLUDED.catalog_source,
             upstream_pricing=EXCLUDED.upstream_pricing,input_schema=EXCLUDED.input_schema,
             context_length=EXCLUDED.context_length,
             catalog_updated_at=EXCLUDED.catalog_updated_at`,
          [
            normalizedProduct.id, normalizedProduct.provider, normalizedProduct.name,
            normalizedProduct.shortName, normalizedProduct.model, normalizedProduct.icon,
            normalizedProduct.description, normalizedProduct.enabled,
            normalizedProduct.inputCnyPerMillion, normalizedProduct.outputCnyPerMillion,
            normalizedProduct.minimumChargeMicros, normalizedProduct.sortOrder,
            Boolean(product.adminUpdated || product.updatedAt), state.createdAt || new Date(),
            product.updatedAt || null, normalizedProduct.upstreamProvider,
            normalizedProduct.category, normalizedProduct.modality,
            JSON.stringify(normalizedProduct.inputModalities),
            JSON.stringify(normalizedProduct.outputModalities),
            JSON.stringify(normalizedProduct.supportedParameters), normalizedProduct.apiOnly,
            normalizedProduct.featured, normalizedProduct.catalogSource,
            JSON.stringify(normalizedProduct.upstreamPricing), JSON.stringify(normalizedProduct.inputSchema),
            normalizedProduct.contextLength,
            normalizedProduct.catalogUpdatedAt,
          ],
        );
      }

      for (const user of Object.values(state.users || {})) {
        await client.query(
           `INSERT INTO users (
              telegram_id,username,first_name,last_name,role,balance_micros,
              selected_product_id,created_at,last_seen_at,locale
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
           [
            String(user.id), user.username || "", user.firstName || "User", user.lastName || "",
            user.role === "admin" ? "admin" : "user", number(user.balanceMicros),
             user.selectedProductId || "deepseek-v4-flash", user.createdAt || new Date(),
             user.lastSeenAt || user.createdAt || new Date(),
             SUPPORTED_LOCALES.has(user.locale) ? user.locale : "en",
           ],
        );
        for (const key of user.apiKeys || []) {
          await client.query(
            `INSERT INTO api_keys (
               id,user_id,name,prefix,last4,key_hash,active,created_at,last_used_at,revoked_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [key.id, String(user.id), key.name, key.prefix, key.last4, key.hash, key.active !== false, key.createdAt, key.lastUsedAt || null, key.revokedAt || null],
          );
        }
      }

      for (const job of state.videoJobs || []) {
        await client.query(
          `INSERT INTO video_jobs (
             id,user_id,api_key_id,client_request_id,upstream_id,provider,product_id,
             model,prompt,request_snapshot,response_snapshot,status,reserved_micros,
             actual_cost_micros,progress,requested_duration_seconds,video_seconds,result_urls,
             error_message,created_at,updated_at,processing_at,completed_at,expires_at,settled_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::JSONB,$11::JSONB,$12,$13,$14,
             $15,$16,$17,$18::JSONB,$19,$20,$21,$22,$23,$24,$25)`,
          [
            job.id, String(job.userId), job.apiKeyId, job.clientRequestId || null,
            job.upstreamId || null, job.provider || "ofox", job.productId || null,
            job.model, job.prompt || "", JSON.stringify(job.requestSnapshot || {}),
            JSON.stringify(job.responseSnapshot || {}),
            VIDEO_STATUSES.has(videoStatus(job.status)) ? videoStatus(job.status) : "pending",
            Math.max(0, number(job.reservedMicros)), Math.max(0, number(job.actualCostMicros)),
            Math.max(0, Math.min(100, number(job.progress))),
            job.requestedDurationSeconds ?? null, job.videoSeconds ?? null,
            JSON.stringify(job.resultUrls || (job.outputUrl ? [job.outputUrl] : [])),
            job.error || job.errorMessage || "", job.createdAt || new Date(),
            job.updatedAt || job.createdAt || new Date(), job.processingAt || null,
            job.completedAt || null, job.expiresAt || null, job.settledAt || null,
          ],
        );
      }

      for (const usage of state.usage || []) {
        await client.query(
          `INSERT INTO usage_records (
             id,user_id,product_id,provider,model,input_tokens,output_tokens,cost_micros,
             source,success,latency_ms,created_at,billing_status,reserved_micros
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,0)`,
          [
            usage.id, String(usage.userId), usage.productId, usage.provider, usage.model,
            number(usage.inputTokens), number(usage.outputTokens), number(usage.costMicros),
            usage.source || "bot", usage.success !== false, Math.max(0, number(usage.latencyMs)), usage.createdAt,
            usage.success === false ? "failed" : "succeeded",
          ],
        );
        if (number(usage.costMicros) > 0) {
          await client.query(
            `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id,created_at)
             VALUES ($1,$2,'usage_charge',$3,$4,$5,$6)`,
            [randomUUID(), String(usage.userId), -number(usage.costMicros), `${usage.provider}/${usage.model}`, usage.id, usage.createdAt],
          );
        }
      }

      const paymentIds = new Map();
      for (const payment of state.payments || []) {
        await client.query(
          `INSERT INTO payments (
             id,user_id,pack_id,stars,credits_micros,telegram_charge_id,provider_charge_id,created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [payment.id, String(payment.userId), payment.packId, number(payment.stars), number(payment.creditsMicros), payment.telegramChargeId, payment.providerChargeId || "", payment.createdAt],
        );
        paymentIds.set(`${payment.userId}:${payment.createdAt}`, payment.id);
      }

      for (const entry of state.ledger || []) {
        await client.query(
          `INSERT INTO balance_ledger (
             id,user_id,type,amount_micros,note,payment_id,video_job_id,created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            entry.id, String(entry.userId), entry.type, number(entry.amountMicros),
            entry.note || "", paymentIds.get(`${entry.userId}:${entry.createdAt}`) || null,
            entry.videoJobId || null, entry.createdAt,
          ],
        );
      }

      for (const [provider, check] of Object.entries(state.providerChecks || {})) {
        await client.query(
          `INSERT INTO provider_checks(provider,success,model,message,target,latency_ms,checked_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT(provider) DO UPDATE SET success=EXCLUDED.success,model=EXCLUDED.model,
             message=EXCLUDED.message,target=EXCLUDED.target,latency_ms=EXCLUDED.latency_ms,
             checked_at=EXCLUDED.checked_at`,
          [provider, check.success === true, check.model || "", check.message || "", check.target || "", Math.max(0, number(check.latencyMs)), check.checkedAt || new Date()],
        );
      }

      await client.query("DELETE FROM product_price_versions");
      await client.query(
        `INSERT INTO product_price_versions (
           product_id,model,input_cny_per_million,output_cny_per_million,
           minimum_charge_micros,created_at
         ) SELECT id,model,input_cny_per_million,output_cny_per_million,
           minimum_charge_micros,COALESCE(updated_at,created_at) FROM products`,
      );
      return this.validationSummary(client);
    });
  }

  async validationSummary(client = this.pool) {
    const result = await client.query(
      `SELECT
        (SELECT COUNT(*)::INT FROM users) AS users,
        (SELECT COUNT(*)::INT FROM products) AS products,
        (SELECT COUNT(*)::INT FROM api_keys) AS api_keys,
        (SELECT COUNT(*)::INT FROM usage_records) AS usage,
        (SELECT COUNT(*)::INT FROM payments) AS payments,
        (SELECT COUNT(*)::INT FROM video_jobs) AS video_jobs,
        (SELECT COUNT(*)::INT FROM balance_ledger) AS ledger,
        (SELECT COUNT(*)::INT FROM provider_checks) AS provider_checks,
        (SELECT COALESCE(SUM(balance_micros),0) FROM users) AS total_balance_micros`,
    );
    const row = result.rows[0];
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, number(value)]));
  }
}
