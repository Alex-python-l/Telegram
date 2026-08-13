import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { defaultProducts } from "./products.mjs";

const clone = (value) => structuredClone(value);
const now = () => new Date().toISOString();

function hashKey(value) {
  return createHash("sha256").update(value).digest("hex");
}

function publicKey(key) {
  return {
    id: key.id,
    name: key.name,
    preview: `${key.prefix}••••${key.last4}`,
    active: key.active,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt || null,
  };
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username || "",
    firstName: user.firstName || "用户",
    lastName: user.lastName || "",
    role: user.role,
    balanceMicros: user.balanceMicros,
    selectedProductId: user.selectedProductId,
    createdAt: user.createdAt,
    lastSeenAt: user.lastSeenAt,
    apiKeys: user.apiKeys.filter((key) => key.active).map(publicKey),
  };
}

export class Store {
  constructor(config) {
    this.config = config;
    this.path = config.dataPath;
    this.state = null;
    this.mutationQueue = Promise.resolve();
    this.processedUpdates = new Set();
    this.conversations = new Map();
  }

  async init() {
    try {
      this.state = JSON.parse(await readFile(this.path, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      this.state = {
        version: 1,
        createdAt: now(),
        users: {},
        products: defaultProducts(this.config),
        providerChecks: {},
        usage: [],
        payments: [],
        ledger: [],
      };
      await this.save();
    }

    const defaults = defaultProducts(this.config);
    let changed = false;
    if (!this.state.providerChecks || typeof this.state.providerChecks !== "object") {
      this.state.providerChecks = {};
      changed = true;
    }
    for (const product of defaults) {
      const existing = this.state.products.find((item) => item.id === product.id);
      if (!existing) {
        this.state.products.push(product);
        changed = true;
      } else if (!existing.updatedAt && existing.model !== product.model) {
        // Models supplied by environment configuration remain managed until an
        // administrator explicitly edits that product in the console.
        existing.model = product.model;
        changed = true;
      }
    }
    if (changed) await this.save();
    return this;
  }

  async save() {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.state, null, 2)}\n`, "utf8");
    await rename(temporary, this.path);
  }

  mutate(callback) {
    const operation = this.mutationQueue.then(async () => {
      const result = await callback(this.state);
      await this.save();
      return result;
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  async ensureUser(profile) {
    const id = String(profile?.id || "");
    if (!id) throw new Error("缺少 Telegram 用户 ID");
    return this.mutate((state) => {
      let user = state.users[id];
      if (!user) {
        const isOwner = id === String(this.config.ownerTelegramId);
        user = {
          id,
          username: profile.username || "",
          firstName: profile.first_name || profile.firstName || "用户",
          lastName: profile.last_name || profile.lastName || "",
          role: isOwner ? "admin" : "user",
          balanceMicros: isOwner
            ? this.config.ownerCreditsMicros
            : this.config.welcomeCreditsMicros,
          selectedProductId: "deepseek-v4-flash",
          createdAt: now(),
          lastSeenAt: now(),
          apiKeys: [],
        };
        state.users[id] = user;
        state.ledger.push({
          id: randomUUID(),
          userId: id,
          type: "welcome_credit",
          amountMicros: user.balanceMicros,
          note: isOwner ? "管理员初始额度" : "新用户体验额度",
          createdAt: now(),
        });
      } else {
        user.username = profile.username || user.username;
        user.firstName = profile.first_name || profile.firstName || user.firstName;
        user.lastName = profile.last_name || profile.lastName || user.lastName;
        user.lastSeenAt = now();
        if (id === String(this.config.ownerTelegramId)) user.role = "admin";
      }
      return publicUser(user);
    });
  }

  getUser(userId) {
    const user = this.state.users[String(userId)];
    return user ? publicUser(user) : null;
  }

  getRawUser(userId) {
    return this.state.users[String(userId)] || null;
  }

  listProducts() {
    return clone(this.state.products).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  getProduct(productId) {
    const product = this.state.products.find((item) => item.id === productId);
    return product ? clone(product) : null;
  }

  getProviderChecks() {
    return clone(this.state.providerChecks || {});
  }

  async recordProviderCheck(provider, check) {
    const key = String(provider || "").slice(0, 32);
    if (!key) throw new Error("缺少供应商名称");
    return this.mutate((state) => {
      state.providerChecks ||= {};
      const record = {
        provider: key,
        success: check.success === true,
        model: String(check.model || "").slice(0, 120),
        message: String(check.message || "").slice(0, 240),
        target: String(check.target || "").slice(0, 320),
        latencyMs: Math.max(0, Number(check.latencyMs || 0)),
        checkedAt: now(),
      };
      state.providerChecks[key] = record;
      return clone(record);
    });
  }

  async selectProduct(userId, productId) {
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      const product = state.products.find((item) => item.id === productId);
      if (!user) throw new Error("用户不存在");
      if (!product?.enabled) throw new Error("产品当前不可用");
      user.selectedProductId = productId;
      return publicUser(user);
    });
  }

  async createApiKey(userId, name = "默认密钥") {
    const raw = `relay_${randomBytes(24).toString("base64url")}`;
    const record = {
      id: randomUUID(),
      name: String(name || "默认密钥").slice(0, 40),
      prefix: raw.slice(0, 12),
      last4: raw.slice(-4),
      hash: hashKey(raw),
      active: true,
      createdAt: now(),
      lastUsedAt: null,
    };
    await this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("用户不存在");
      if (user.apiKeys.filter((key) => key.active).length >= 5) {
        throw new Error("每个账户最多保留 5 个有效密钥");
      }
      user.apiKeys.push(record);
    });
    return { key: raw, record: publicKey(record) };
  }

  async revokeApiKey(userId, keyId) {
    return this.mutate((state) => {
      const key = state.users[String(userId)]?.apiKeys.find((item) => item.id === keyId);
      if (!key) throw new Error("密钥不存在");
      key.active = false;
      key.revokedAt = now();
      return publicKey(key);
    });
  }

  async authenticateApiKey(raw) {
    const keyHash = hashKey(raw || "");
    for (const user of Object.values(this.state.users)) {
      const key = user.apiKeys.find((item) => item.active && item.hash === keyHash);
      if (key) {
        await this.mutate(() => {
          key.lastUsedAt = now();
        });
        return { user: publicUser(user), key: publicKey(key) };
      }
    }
    return null;
  }

  async recordUsage(userId, entry) {
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("用户不存在");
      const charged = Math.min(
        Math.max(0, Number(entry.costMicros || 0)),
        Math.max(0, user.balanceMicros),
      );
      user.balanceMicros -= charged;
      const usage = {
        id: randomUUID(),
        userId: String(userId),
        productId: entry.productId,
        provider: entry.provider,
        model: entry.model,
        inputTokens: Number(entry.inputTokens || 0),
        outputTokens: Number(entry.outputTokens || 0),
        costMicros: charged,
        source: entry.source || "bot",
        success: entry.success !== false,
        latencyMs: Number(entry.latencyMs || 0),
        createdAt: now(),
      };
      state.usage.push(usage);
      if (charged > 0) {
        state.ledger.push({
          id: randomUUID(),
          userId: String(userId),
          type: "usage_charge",
          amountMicros: -charged,
          note: `${entry.provider}/${entry.model}`,
          usageId: usage.id,
          createdAt: now(),
        });
      }
      if (state.usage.length > 20_000) state.usage.splice(0, state.usage.length - 20_000);
      return { usage: clone(usage), balanceMicros: user.balanceMicros };
    });
  }

  async adjustBalance(userId, amountMicros, { type = "admin_adjustment", note = "" } = {}) {
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("用户不存在");
      const applied = Number(amountMicros || 0);
      user.balanceMicros += applied;
      state.ledger.push({
        id: randomUUID(),
        userId: String(userId),
        type,
        amountMicros: applied,
        note: String(note || "").slice(0, 160),
        createdAt: now(),
      });
      return publicUser(user);
    });
  }

  async applyTelegramPayment(userId, payment, pack) {
    return this.mutate((state) => {
      const chargeId = payment.telegram_payment_charge_id;
      const existing = state.payments.find((item) => item.telegramChargeId === chargeId);
      if (existing) return { duplicate: true, user: publicUser(state.users[String(userId)]) };
      const user = state.users[String(userId)];
      if (!user) throw new Error("用户不存在");
      user.balanceMicros += pack.creditsMicros;
      const record = {
        id: randomUUID(),
        userId: String(userId),
        packId: pack.id,
        stars: payment.total_amount,
        creditsMicros: pack.creditsMicros,
        telegramChargeId: chargeId,
        providerChargeId: payment.provider_payment_charge_id || "",
        createdAt: now(),
      };
      state.payments.push(record);
      state.ledger.push({
        id: randomUUID(),
        userId: String(userId),
        type: "telegram_stars_topup",
        amountMicros: pack.creditsMicros,
        note: `${pack.label} · ${pack.stars} Stars`,
        createdAt: now(),
      });
      return { duplicate: false, user: publicUser(user), payment: clone(record) };
    });
  }

  getDashboard(userId) {
    const user = this.getRawUser(userId);
    if (!user) return null;
    const usage = this.state.usage.filter((item) => item.userId === String(userId));
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const monthUsage = usage.filter((item) => item.createdAt.startsWith(monthPrefix));
    return {
      user: publicUser(user),
      metrics: {
        calls: monthUsage.length,
        inputTokens: monthUsage.reduce((sum, item) => sum + item.inputTokens, 0),
        outputTokens: monthUsage.reduce((sum, item) => sum + item.outputTokens, 0),
        spendMicros: monthUsage.reduce((sum, item) => sum + item.costMicros, 0),
      },
      recentUsage: clone(usage.slice(-20).reverse()),
      recentLedger: clone(
        this.state.ledger.filter((item) => item.userId === String(userId)).slice(-20).reverse(),
      ),
    };
  }

  getAdminOverview() {
    const usage = this.state.usage;
    return {
      metrics: {
        users: Object.keys(this.state.users).length,
        calls: usage.length,
        tokens: usage.reduce((sum, item) => sum + item.inputTokens + item.outputTokens, 0),
        revenueMicros: usage.reduce((sum, item) => sum + item.costMicros, 0),
        stars: this.state.payments.reduce((sum, item) => sum + item.stars, 0),
      },
      users: Object.values(this.state.users)
        .map((user) => ({
          ...publicUser(user),
          calls: usage.filter((item) => item.userId === user.id).length,
          spendMicros: usage
            .filter((item) => item.userId === user.id)
            .reduce((sum, item) => sum + item.costMicros, 0),
        }))
        .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)),
      payments: clone(this.state.payments.slice(-20).reverse()),
    };
  }

  async updateProduct(productId, patch) {
    const allowed = [
      "enabled",
      "model",
      "name",
      "description",
      "inputCnyPerMillion",
      "outputCnyPerMillion",
      "minimumChargeMicros",
    ];
    return this.mutate((state) => {
      const product = state.products.find((item) => item.id === productId);
      if (!product) throw new Error("产品不存在");
      for (const key of allowed) {
        if (Object.hasOwn(patch, key)) product[key] = patch[key];
      }
      product.updatedAt = now();
      return clone(product);
    });
  }

  async claimTelegramUpdate(updateId) {
    const id = String(updateId ?? "");
    if (!id) return true;
    if (this.processedUpdates.has(id)) return false;
    this.processedUpdates.add(id);
    return true;
  }

  async releaseTelegramUpdate(updateId) {
    this.processedUpdates.delete(String(updateId ?? ""));
  }

  async getBalanceAudit(userId) {
    const user = this.state.users[String(userId)];
    if (!user) return null;
    const ledgerBalanceMicros = this.state.ledger
      .filter((entry) => entry.userId === String(userId))
      .reduce((sum, entry) => sum + Number(entry.amountMicros || 0), 0);
    return {
      balanceMicros: user.balanceMicros,
      ledgerBalanceMicros,
      differenceMicros: user.balanceMicros - ledgerBalanceMicros,
    };
  }

  async recordAudit() {
    // JSON store remains a development fallback; production audit logs live in PostgreSQL.
  }

  async getConversation(userId, productId, limit = 16) {
    return clone((this.conversations.get(`${userId}:${productId}`) || []).slice(-limit));
  }

  async appendConversationTurn(userId, productId, userContent, assistantContent, keep = 16) {
    const key = `${userId}:${productId}`;
    const history = this.conversations.get(key) || [];
    this.conversations.set(key, [
      ...history,
      { role: "user", content: String(userContent) },
      { role: "assistant", content: String(assistantContent) },
    ].slice(-keep));
  }

  async clearConversations(userId) {
    for (const key of this.conversations.keys()) {
      if (key.startsWith(`${userId}:`)) this.conversations.delete(key);
    }
  }

  async close() {}
}

export async function createStore(config) {
  if (config.databaseUrl) {
    const { PostgresStore } = await import("./postgres-store.mjs");
    return new PostgresStore(config).init();
  }
  return new Store(config).init();
}
