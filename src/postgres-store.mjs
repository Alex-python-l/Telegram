import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { defaultProducts, TOPUP_PACKS } from "./products.mjs";

const { Pool } = pg;
const migrations = [
  { version: 1, name: "initial", path: fileURLToPath(new URL("../migrations/001_initial.sql", import.meta.url)) },
  { version: 2, name: "money_safety", path: fileURLToPath(new URL("../migrations/002_money_safety.sql", import.meta.url)) },
];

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

function validateTelegramPayment(userId, payment, pack) {
  const chargeId = String(payment?.telegram_payment_charge_id || "").trim();
  if (!chargeId) throw businessError("INVALID_PAYMENT_CHARGE_ID", "支付交易 ID 不能为空");
  const canonicalPack = TOPUP_PACKS.find((item) => item.id === pack?.id);
  if (
    !canonicalPack ||
    number(pack?.stars) !== number(canonicalPack.stars) ||
    number(pack?.creditsMicros) !== number(canonicalPack.creditsMicros)
  ) {
    throw businessError("INVALID_PAYMENT_PACK", "充值套餐无效");
  }
  if (payment?.currency !== "XTR") {
    throw businessError("INVALID_PAYMENT_CURRENCY", "充值币种必须为 XTR");
  }
  if (number(payment?.total_amount) !== number(canonicalPack.stars)) {
    throw businessError("INVALID_PAYMENT_AMOUNT", "充值 Stars 金额与套餐不一致");
  }
  let payload;
  try {
    payload = JSON.parse(String(payment?.invoice_payload || ""));
  } catch {
    throw businessError("INVALID_PAYMENT_PAYLOAD", "支付订单载荷无效");
  }
  if (
    payload?.v !== 1 ||
    payload?.type !== "topup" ||
    String(payload?.userId || "") !== String(userId) ||
    payload?.packId !== canonicalPack.id
  ) {
    throw businessError("PAYMENT_ORDER_MISMATCH", "支付订单与用户或套餐不一致");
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
    firstName: row.first_name || "用户",
    lastName: row.last_name || "",
    role: row.role,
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
    name: row.name,
    shortName: row.short_name,
    model: row.model,
    icon: row.icon,
    description: row.description,
    enabled: row.enabled,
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
    createdAt: iso(row.created_at),
  };
}

export class PostgresStore {
  constructor(config) {
    if (!config.databaseUrl) throw new Error("缺少 DATABASE_URL");
    const schema = String(config.databaseSchema || "").trim();
    if (schema && !/^[a-z][a-z0-9_]{0,62}$/.test(schema)) {
      throw new Error("DATABASE_SCHEMA 格式无效");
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
      await this.pool.query(
        `INSERT INTO products (
           id, provider, name, short_name, model, icon, description, enabled,
           input_cny_per_million, output_cny_per_million, minimum_charge_micros, sort_order
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET model = EXCLUDED.model
         WHERE products.admin_updated = FALSE`,
        [
          product.id, product.provider, product.name, product.shortName, product.model,
          product.icon, product.description, product.enabled, product.inputCnyPerMillion,
          product.outputCnyPerMillion, product.minimumChargeMicros, product.sortOrder,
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
          product.id, product.model, product.inputCnyPerMillion,
          product.outputCnyPerMillion, product.minimumChargeMicros,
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
    if (!id) throw new Error("缺少 Telegram 用户 ID");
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
            id, profile.username || "", profile.first_name || profile.firstName || "用户",
            profile.last_name || profile.lastName || "", isOwner ? "admin" : "user", balance,
          ],
        );
        await client.query(
          `INSERT INTO balance_ledger (id, user_id, type, amount_micros, note)
           VALUES ($1,$2,'welcome_credit',$3,$4)`,
          [randomUUID(), id, balance, isOwner ? "管理员初始额度" : "新用户体验额度"],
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

  async listProducts() {
    const result = await this.pool.query("SELECT * FROM products ORDER BY sort_order, id");
    return result.rows.map(mapProduct);
  }

  async getProduct(productId) {
    const result = await this.pool.query("SELECT * FROM products WHERE id = $1", [productId]);
    return result.rowCount ? mapProduct(result.rows[0]) : null;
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
    if (!key) throw new Error("缺少供应商名称");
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
      if (!user) throw new Error("用户不存在");
      throw new Error("产品当前不可用");
    }
    return this.getUser(userId);
  }

  async createApiKey(userId, name = "默认密钥") {
    const raw = `relay_${randomBytes(24).toString("base64url")}`;
    const record = {
      id: randomUUID(), name: String(name || "默认密钥").slice(0, 40),
      prefix: raw.slice(0, 12), last4: raw.slice(-4), hash: hashKey(raw),
    };
    const row = await this.withTransaction(async (client) => {
      const user = await client.query("SELECT telegram_id FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!user.rowCount) throw new Error("用户不存在");
      const count = await client.query("SELECT COUNT(*)::INT AS count FROM api_keys WHERE user_id=$1 AND active=TRUE", [String(userId)]);
      if (count.rows[0].count >= 5) throw new Error("每个账户最多保留 5 个有效密钥");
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
    if (!result.rowCount) throw new Error("密钥不存在");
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

  async recordUsage(userId, entry) {
    return this.withTransaction(async (client) => {
      const userResult = await client.query("SELECT * FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!userResult.rowCount) throw new Error("用户不存在");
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
      const minimum = Math.max(0, number(entry.minimumChargeMicros));
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "用户不存在");
      const balance = number(user.rows[0].balance_micros);
      if (balance < minimum) {
        throw businessError("INSUFFICIENT_BALANCE", "余额不足，请先充值");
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
      if (!usageResult.rowCount) throw businessError("USAGE_RESERVATION_NOT_FOUND", "计费预留不存在");
      const current = usageResult.rows[0];
      if (current.billing_status === "succeeded") {
        const user = await client.query("SELECT balance_micros FROM users WHERE telegram_id=$1", [current.user_id]);
        return { usage: mapUsage(current), balanceMicros: number(user.rows[0]?.balance_micros) };
      }
      if (current.billing_status !== "reserved") {
        throw businessError("USAGE_RESERVATION_CLOSED", "计费预留已经关闭");
      }
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [current.user_id],
      );
      const reserved = number(current.reserved_micros);
      const actual = Math.max(reserved, Math.max(0, number(entry.costMicros)));
      const adjustment = actual - reserved;
      if (adjustment > 0) {
        await client.query(
          "UPDATE users SET balance_micros=balance_micros-$2 WHERE telegram_id=$1",
          [current.user_id, adjustment],
        );
        await client.query(
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,usage_id)
           VALUES ($1,$2,'usage_charge_adjustment',$3,$4,$5)`,
          [randomUUID(), current.user_id, -adjustment, `${entry.provider}/${entry.model}`, current.id],
        );
      }
      const updated = await client.query(
        `UPDATE usage_records SET provider=$2,model=$3,input_tokens=$4,output_tokens=$5,
           cost_micros=$6,success=TRUE,latency_ms=$7,billing_status='succeeded'
         WHERE id=$1 RETURNING *`,
        [
          current.id, entry.provider, entry.model, number(entry.inputTokens),
          number(entry.outputTokens), actual, Math.max(0, number(entry.latencyMs)),
        ],
      );
      return {
        usage: mapUsage(updated.rows[0]),
        balanceMicros: number(user.rows[0].balance_micros) - adjustment,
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
      if (!user.rowCount) throw new Error("用户不存在");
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
          throw businessError("PAYMENT_CHARGE_REUSED", "该支付交易已绑定其他用户");
        }
        return { duplicate: true, user: await this.publicUser(client, userId), payment: mapPayment(existing.rows[0]) };
      }
      const user = await client.query("SELECT telegram_id FROM users WHERE telegram_id=$1 FOR UPDATE", [String(userId)]);
      if (!user.rowCount) throw new Error("用户不存在");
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
          throw businessError("PAYMENT_CHARGE_REUSED", "该支付交易已绑定其他用户");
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
      if (!paymentResult.rowCount) throw businessError("PAYMENT_NOT_FOUND", "支付记录不存在");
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
        throw businessError("REFUND_STATE_INCONSISTENT", "支付已退款但缺少退款记录");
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
      if (!refundPointer.rowCount) throw businessError("REFUND_NOT_FOUND", "退款记录不存在");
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
      if (refund.status !== "pending") throw businessError("REFUND_NOT_PENDING", "退款当前不可完成");
      const user = await client.query(
        "SELECT balance_micros FROM users WHERE telegram_id=$1 FOR UPDATE",
        [refund.user_id],
      );
      if (!user.rowCount) throw businessError("USER_NOT_FOUND", "用户不存在");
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
        [randomUUID(), refund.user_id, -number(refund.credits_micros), "Telegram Stars 退款扣回额度", refund.payment_id, refund.id],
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
      if (!refundPointer.rowCount) throw businessError("REFUND_NOT_FOUND", "退款记录不存在");
      await client.query(
        "SELECT id FROM payments WHERE id=$1 FOR UPDATE",
        [refundPointer.rows[0].payment_id],
      );
      const refund = await client.query(
        "SELECT * FROM payment_refunds WHERE id=$1 FOR UPDATE",
        [refundId],
      );
      if (refund.rows[0].status === "completed") return mapRefund(refund.rows[0]);
      const message = String(error?.message || error || "Telegram 退款失败").slice(0, 240);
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
        `SELECT COUNT(*)::INT AS calls, COALESCE(SUM(input_tokens),0) AS input_tokens,
           COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(cost_micros),0) AS spend_micros
         FROM usage_records WHERE user_id=$1 AND created_at >= date_trunc('month', NOW())`,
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
        `SELECT (SELECT COUNT(*)::INT FROM users) AS users, COUNT(*)::INT AS calls,
           COALESCE(SUM(input_tokens+output_tokens),0) AS tokens,
           COALESCE(SUM(cost_micros),0) AS revenue_micros,
           (SELECT COALESCE(SUM(stars),0) FROM payments) AS stars FROM usage_records`,
      ),
      this.pool.query(
        `SELECT u.*, COUNT(r.id)::INT AS calls, COALESCE(SUM(r.cost_micros),0) AS spend_micros
         FROM users u LEFT JOIN usage_records r ON r.user_id=u.telegram_id
         GROUP BY u.telegram_id ORDER BY u.last_seen_at DESC`,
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
    ]);
    return this.withTransaction(async (client) => {
      const currentResult = await client.query("SELECT * FROM products WHERE id=$1 FOR UPDATE", [productId]);
      if (!currentResult.rowCount) throw new Error("产品不存在");
      const entries = Object.entries(patch).filter(([key]) => allowed.has(key));
      if (!entries.length) return mapProduct(currentResult.rows[0]);
      const sets = entries.map(([key], index) => `${allowed.get(key)}=$${index + 2}`);
      const values = entries.map(([, value]) => value);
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

  async getConversation(userId, productId, limit = 16) {
    const result = await this.pool.query(
      `SELECT m.role,m.content FROM conversation_sessions s
       JOIN LATERAL (
         SELECT role,content,id FROM conversation_messages
         WHERE session_id=s.id ORDER BY id DESC LIMIT $3
       ) m ON TRUE
       WHERE s.user_id=$1 AND s.product_id=$2 ORDER BY m.id`,
      [String(userId), productId, Math.max(1, Math.min(100, number(limit)))],
    );
    return result.rows.map(({ role, content }) => ({ role, content }));
  }

  async appendConversationTurn(userId, productId, userContent, assistantContent, keep = 16) {
    return this.withTransaction(async (client) => {
      const sessionId = randomUUID();
      const session = await client.query(
        `INSERT INTO conversation_sessions (id,user_id,product_id)
         VALUES ($1,$2,$3)
         ON CONFLICT (user_id,product_id) DO UPDATE SET updated_at=NOW()
         RETURNING id`,
        [sessionId, String(userId), productId],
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

  async clearConversations(userId) {
    await this.pool.query("DELETE FROM conversation_sessions WHERE user_id=$1", [String(userId)]);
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
        throw new Error("目标数据库已有业务数据，已拒绝重复导入");
      }

      for (const product of state.products || []) {
        await client.query(
          `INSERT INTO products (
             id,provider,name,short_name,model,icon,description,enabled,
             input_cny_per_million,output_cny_per_million,minimum_charge_micros,
             sort_order,admin_updated,created_at,updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (id) DO UPDATE SET provider=EXCLUDED.provider,name=EXCLUDED.name,
             short_name=EXCLUDED.short_name,model=EXCLUDED.model,icon=EXCLUDED.icon,
             description=EXCLUDED.description,enabled=EXCLUDED.enabled,
             input_cny_per_million=EXCLUDED.input_cny_per_million,
             output_cny_per_million=EXCLUDED.output_cny_per_million,
             minimum_charge_micros=EXCLUDED.minimum_charge_micros,
             sort_order=EXCLUDED.sort_order,admin_updated=EXCLUDED.admin_updated,
             updated_at=EXCLUDED.updated_at`,
          [
            product.id, product.provider, product.name, product.shortName, product.model,
            product.icon, product.description || "", product.enabled !== false,
            number(product.inputCnyPerMillion), number(product.outputCnyPerMillion),
            number(product.minimumChargeMicros), number(product.sortOrder), Boolean(product.updatedAt),
            state.createdAt || new Date(), product.updatedAt || null,
          ],
        );
      }

      for (const user of Object.values(state.users || {})) {
        await client.query(
          `INSERT INTO users (
             telegram_id,username,first_name,last_name,role,balance_micros,
             selected_product_id,created_at,last_seen_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            String(user.id), user.username || "", user.firstName || "用户", user.lastName || "",
            user.role === "admin" ? "admin" : "user", number(user.balanceMicros),
            user.selectedProductId || "deepseek-v4-flash", user.createdAt || new Date(),
            user.lastSeenAt || user.createdAt || new Date(),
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
          `INSERT INTO balance_ledger (id,user_id,type,amount_micros,note,payment_id,created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [entry.id, String(entry.userId), entry.type, number(entry.amountMicros), entry.note || "", paymentIds.get(`${entry.userId}:${entry.createdAt}`) || null, entry.createdAt],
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
        (SELECT COUNT(*)::INT FROM balance_ledger) AS ledger,
        (SELECT COUNT(*)::INT FROM provider_checks) AS provider_checks,
        (SELECT COALESCE(SUM(balance_micros),0) FROM users) AS total_balance_micros`,
    );
    const row = result.rows[0];
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, number(value)]));
  }
}
