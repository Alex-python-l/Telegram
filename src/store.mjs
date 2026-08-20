import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { defaultProducts } from "./products.mjs";

const clone = (value) => structuredClone(value);
const now = () => new Date().toISOString();
const SUPPORTED_LOCALES = new Set(["en", "zh-CN", "ja", "ru"]);
const VIDEO_STATUSES = new Set(["pending", "processing", "completed", "failed", "cancelled", "expired"]);
const VIDEO_TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "expired"]);

function businessError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeLocale(value) {
  const normalized = String(value || "").trim();
  if (!SUPPORTED_LOCALES.has(normalized)) {
    throw businessError("INVALID_LOCALE", "Unsupported locale");
  }
  return normalized;
}

function normalizeVideoStatus(value) {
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

function conversationKey(userId, productId, messageThreadId = 0) {
  const threadId = conversationThreadId(messageThreadId);
  const base = `${userId}:${productId}`;
  return threadId === 0 ? base : `${base}:thread:${threadId}`;
}

function videoJobCutoff(value) {
  const parsed = value === undefined || value === null ? new Date() : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw businessError("INVALID_VIDEO_STALE_BEFORE", "Video job cutoff must be a valid date");
  }
  return parsed.getTime();
}

function inferModality(model) {
  const explicit = String(model.modality || "").toLowerCase();
  if (["text", "image", "video", "audio", "multimodal"].includes(explicit)) return explicit;
  const outputs = model.outputModalities || model.output_modalities || model.architecture?.output_modalities || [];
  if (outputs.includes("video")) return "video";
  if (outputs.includes("image")) return "image";
  if (outputs.includes("audio")) return "audio";
  return outputs.length > 1 ? "multimodal" : "text";
}

function normalizeProductMetadata(product, { source = "builtin", featured = false } = {}) {
  const modality = inferModality(product);
  const inputModalities = product.inputModalities || product.input_modalities ||
    product.architecture?.input_modalities || ["text"];
  const outputModalities = product.outputModalities || product.output_modalities ||
    product.architecture?.output_modalities || (modality === "multimodal" ? ["text"] : [modality]);
  const contextValue = product.contextLength ?? product.context_length ?? product.inputSchema?.contextLength;
  return {
    ...product,
    upstreamProvider: product.upstreamProvider || product.upstream_provider || product.owned_by ||
      String(product.model || product.id || "").split("/")[0] || product.provider || "",
    category: product.category || "general",
    modality,
    inputModalities: Array.isArray(inputModalities) ? inputModalities : ["text"],
    outputModalities: Array.isArray(outputModalities) ? outputModalities : [modality],
    supportedParameters: Array.isArray(product.supportedParameters || product.supported_parameters)
      ? product.supportedParameters || product.supported_parameters
      : [],
    apiOnly: product.apiOnly === true || product.api_only === true || modality === "video",
    featured: product.featured === true || featured,
    catalogSource: product.catalogSource || product.catalog_source || source,
    upstreamPricing: product.upstreamPricing || product.upstream_pricing || product.pricing || {},
    inputSchema: product.inputSchema || product.input_schema || {},
    contextLength: contextValue === undefined || contextValue === null
      ? null
      : Math.max(0, Math.trunc(Number(contextValue || 0))),
    catalogUpdatedAt: product.catalogUpdatedAt || product.catalog_updated_at || null,
  };
}

function normalizeCatalogModel(model, source = "ofox") {
  const id = String(model?.id || model?.model || "").trim();
  if (!id) throw businessError("INVALID_CATALOG_MODEL", "Catalog model id is required");
  const name = String(model.name || id).trim();
  return normalizeProductMetadata({
    id,
    provider: String(model.provider || source || "ofox").trim() || "ofox",
    model: String(model.model || id).trim(),
    name,
    shortName: String(model.shortName || model.short_name || name).slice(0, 80),
    icon: String(model.icon || model.owned_by || id.split("/")[0] || "AI").slice(0, 12).toUpperCase(),
    description: String(model.description || ""),
    enabled: model.enabled === true,
    inputCnyPerMillion: Math.max(0, Number(model.inputCnyPerMillion ?? model.input_cny_per_million ?? 0)),
    outputCnyPerMillion: Math.max(0, Number(model.outputCnyPerMillion ?? model.output_cny_per_million ?? 0)),
    minimumChargeMicros: Math.max(0, Math.trunc(Number(model.minimumChargeMicros ?? model.minimum_charge_micros ?? 0))),
    sortOrder: Math.trunc(Number(model.sortOrder ?? model.sort_order ?? 0)),
    upstreamProvider: model.upstreamProvider || model.upstream_provider || model.owned_by,
    category: model.category,
    modality: model.modality,
    inputModalities: model.inputModalities || model.input_modalities || model.architecture?.input_modalities,
    outputModalities: model.outputModalities || model.output_modalities || model.architecture?.output_modalities,
    supportedParameters: model.supportedParameters || model.supported_parameters,
    apiOnly: model.apiOnly === true || model.api_only === true,
    featured: model.featured === true,
    catalogSource: model.catalogSource || model.catalog_source || source,
    upstreamPricing: model.upstreamPricing || model.upstream_pricing || model.pricing,
    inputSchema: model.inputSchema || model.input_schema,
    contextLength: model.contextLength ?? model.context_length,
    catalogUpdatedAt: model.catalogUpdatedAt || model.catalog_updated_at || now(),
  }, { source });
}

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
    firstName: user.firstName || "User",
    lastName: user.lastName || "",
    role: user.role,
    locale: user.locale || "en",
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
        version: 3,
        createdAt: now(),
        users: {},
        products: defaultProducts(this.config).map((product) =>
          normalizeProductMetadata(product, { source: "builtin", featured: true })),
        providerChecks: {},
        usage: [],
        payments: [],
        ledger: [],
        videoJobs: [],
      };
      await this.save();
    }

    const defaults = defaultProducts(this.config).map((product) =>
      normalizeProductMetadata(product, { source: "builtin", featured: true }));
    let changed = false;
    if (!Array.isArray(this.state.products)) {
      this.state.products = [];
      changed = true;
    }
    if (!Array.isArray(this.state.videoJobs)) {
      this.state.videoJobs = [];
      changed = true;
    }
    if (this.state.version !== 3) {
      this.state.version = 3;
      changed = true;
    }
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
    for (const [id, user] of Object.entries(this.state.users || {})) {
      if (!SUPPORTED_LOCALES.has(user.locale)) {
        this.state.users[id].locale = "en";
        changed = true;
      }
    }
    this.state.products = this.state.products.map((product) => {
      const normalized = normalizeProductMetadata(product, {
        source: product.catalogSource || "builtin",
        featured: defaults.some((item) => item.id === product.id),
      });
      if (JSON.stringify(normalized) !== JSON.stringify(product)) changed = true;
      return normalized;
    });
    this.state.videoJobs = this.state.videoJobs.map((job) => {
      const resultUrls = job.resultUrls || [];
      const normalized = {
        ...job,
        responseSnapshot: job.responseSnapshot || {},
        status: VIDEO_STATUSES.has(normalizeVideoStatus(job.status))
          ? normalizeVideoStatus(job.status)
          : "pending",
        progress: Math.max(0, Math.min(100, Number(job.progress || 0))),
        resultUrls,
        outputUrl: job.outputUrl || (Array.isArray(resultUrls) ? resultUrls[0] : resultUrls?.url) || null,
        error: job.error || job.errorMessage || "",
        errorMessage: job.errorMessage || job.error || "",
      };
      if (JSON.stringify(normalized) !== JSON.stringify(job)) changed = true;
      return normalized;
    });
    if (changed) await this.save();
    return this;
  }

  async save(state = this.state) {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temporary, this.path);
  }

  mutate(callback) {
    const operation = this.mutationQueue.then(async () => {
      const draft = clone(this.state);
      const result = await callback(draft);
      await this.save(draft);
      this.state = draft;
      return result;
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  async ensureUser(profile) {
    const id = String(profile?.id || "");
    if (!id) throw new Error("Telegram user ID is missing");
    return this.mutate((state) => {
      let user = state.users[id];
      if (!user) {
        const isOwner = id === String(this.config.ownerTelegramId);
        user = {
          id,
          username: profile.username || "",
          firstName: profile.first_name || profile.firstName || "User",
          lastName: profile.last_name || profile.lastName || "",
          role: isOwner ? "admin" : "user",
          locale: "en",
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
          note: isOwner ? "Administrator opening credits" : "Welcome credits",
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

  async setUserLocale(userId, value) {
    const normalized = normalizeLocale(value);
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      user.locale = normalized;
      return publicUser(user);
    });
  }

  listProducts() {
    return clone(this.state.products).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  getProduct(productId) {
    const product = this.state.products.find((item) => item.id === productId);
    return product ? clone(product) : null;
  }

  async upsertCatalogModels(models, options = {}) {
    const source = typeof options === "string" ? options : options.source || "ofox";
    const normalized = Array.isArray(models)
      ? models.map((model) => normalizeCatalogModel(model, source))
      : [];
    if (!normalized.length) return [];
    return this.mutate((state) => {
      const result = [];
      for (const model of normalized) {
        const index = state.products.findIndex((item) => item.id === model.id);
        if (index < 0) {
          state.products.push(model);
          result.push(clone(model));
          continue;
        }
        const existing = state.products[index];
        const adminUpdated = existing.adminUpdated === true || Boolean(existing.updatedAt);
        const catalogFields = {
          provider: model.provider,
          upstreamProvider: model.upstreamProvider,
          category: model.category,
          modality: model.modality,
          inputModalities: model.inputModalities,
          outputModalities: model.outputModalities,
          supportedParameters: model.supportedParameters,
          apiOnly: model.apiOnly,
          catalogSource: model.catalogSource,
          upstreamPricing: model.upstreamPricing,
          inputSchema: model.inputSchema,
          contextLength: model.contextLength,
          catalogUpdatedAt: model.catalogUpdatedAt,
        };
        state.products[index] = adminUpdated
          ? { ...existing, ...catalogFields }
          : { ...existing, ...model, ...catalogFields };
        result.push(clone(state.products[index]));
      }
      return result;
    });
  }

  listCatalogModels(filters = {}) {
    let models = this.state.products;
    if (filters.enabled !== undefined) models = models.filter((item) => item.enabled === (filters.enabled === true));
    if (filters.apiOnly !== undefined) models = models.filter((item) => item.apiOnly === (filters.apiOnly === true));
    if (filters.featured !== undefined) models = models.filter((item) => item.featured === (filters.featured === true));
    if (filters.modality) models = models.filter((item) => item.modality === String(filters.modality));
    if (filters.source || filters.catalogSource) {
      const source = String(filters.source || filters.catalogSource);
      models = models.filter((item) => item.catalogSource === source);
    }
    if (filters.search) {
      const search = String(filters.search).toLowerCase();
      models = models.filter((item) =>
        [item.id, item.name, item.description].some((value) => String(value || "").toLowerCase().includes(search)));
    }
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(filters.limit || 500))));
    return clone(models)
      .sort((a, b) => Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  getProviderChecks() {
    return clone(this.state.providerChecks || {});
  }

  async recordProviderCheck(provider, check) {
    const key = String(provider || "").slice(0, 32);
    if (!key) throw new Error("Provider name is missing");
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
      if (!user) throw new Error("User not found");
      if (!product?.enabled) throw new Error("This model is currently unavailable");
      user.selectedProductId = productId;
      return publicUser(user);
    });
  }

  async createApiKey(userId, name = "Default key") {
    const raw = `relay_${randomBytes(24).toString("base64url")}`;
    const record = {
      id: randomUUID(),
      name: String(name || "Default key").slice(0, 40),
      prefix: raw.slice(0, 12),
      last4: raw.slice(-4),
      hash: hashKey(raw),
      active: true,
      createdAt: now(),
      lastUsedAt: null,
    };
    await this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("User not found");
      if (user.apiKeys.filter((key) => key.active).length >= 5) {
        throw new Error("Each account can have up to 5 active API keys");
      }
      user.apiKeys.push(record);
    });
    return { key: raw, record: publicKey(record) };
  }

  async revokeApiKey(userId, keyId) {
    return this.mutate((state) => {
      const key = state.users[String(userId)]?.apiKeys.find((item) => item.id === keyId);
      if (!key) throw new Error("API key not found");
      key.active = false;
      key.revokedAt = now();
      return publicKey(key);
    });
  }

  async authenticateApiKey(raw) {
    const keyHash = hashKey(raw || "");
    const candidate = Object.values(this.state.users).some((user) =>
      user.apiKeys.some((item) => item.active && item.hash === keyHash));
    if (!candidate) return null;
    return this.mutate((state) => {
      for (const user of Object.values(state.users)) {
        const key = user.apiKeys.find((item) => item.active && item.hash === keyHash);
        if (key) {
          key.lastUsedAt = now();
          return { user: publicUser(user), key: publicKey(key) };
        }
      }
      return null;
    });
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
    const snapshot = entry.requestSnapshot ?? entry.request_snapshot ?? {};
    if (!apiKeyId) throw businessError("API_KEY_REQUIRED", "API key id is required");
    if (!model) throw businessError("VIDEO_MODEL_REQUIRED", "Video model is required");
    if (clientRequestIdValue !== undefined && clientRequestIdValue !== null && !clientRequestId) {
      throw businessError("INVALID_IDEMPOTENCY_KEY", "Idempotency key cannot be empty");
    }
    if (upstreamIdValue !== undefined && upstreamIdValue !== null && !upstreamId) {
      throw businessError("INVALID_UPSTREAM_ID", "Upstream id cannot be empty");
    }
    if (!snapshot || Array.isArray(snapshot) || typeof snapshot !== "object") {
      throw businessError("INVALID_VIDEO_REQUEST", "Video request snapshot must be an object");
    }

    return this.mutate((state) => {
      const user = state.users[id];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      const apiKey = user.apiKeys.find((item) => item.id === apiKeyId && item.active);
      if (!apiKey) throw businessError("API_KEY_NOT_FOUND", "API key does not exist or is inactive");
      if (clientRequestId) {
        const existing = state.videoJobs.find((item) =>
          item.apiKeyId === apiKeyId && item.clientRequestId === clientRequestId);
        if (existing) return { ...clone(existing), duplicate: true, balanceMicros: user.balanceMicros };
      }
      if (upstreamId) {
        const existing = state.videoJobs.find((item) => item.upstreamId === upstreamId);
        if (existing) {
          if (existing.apiKeyId === apiKeyId) {
            return { ...clone(existing), duplicate: true, balanceMicros: user.balanceMicros };
          }
          throw businessError("VIDEO_JOB_CONFLICT", "Upstream job id is already associated with another request");
        }
      }
      if (user.balanceMicros < reserved) {
        throw businessError("INSUFFICIENT_BALANCE", "Insufficient balance");
      }
      const timestamp = now();
      const job = {
        id: entry.id || randomUUID(),
        userId: id,
        apiKeyId,
        clientRequestId,
        upstreamId,
        provider: String(entry.provider || "ofox"),
        productId: entry.productId || entry.product_id || null,
        model,
        prompt: String(entry.prompt || ""),
        requestSnapshot: clone(snapshot),
        responseSnapshot: {},
        status: "pending",
        progress: 0,
        reservedMicros: reserved,
        actualCostMicros: 0,
        requestedDurationSeconds: entry.requestedDurationSeconds ?? entry.requested_duration_seconds ?? null,
        videoSeconds: null,
        resultUrls: [],
        outputUrl: null,
        error: "",
        errorMessage: "",
        createdAt: timestamp,
        updatedAt: timestamp,
        processingAt: null,
        completedAt: null,
        expiresAt: entry.expiresAt || entry.expires_at || null,
        settledAt: null,
      };
      state.videoJobs.push(job);
      user.balanceMicros -= reserved;
      if (reserved > 0) {
        state.ledger.push({
          id: randomUUID(),
          userId: id,
          type: "video_reservation",
          amountMicros: -reserved,
          note: `${job.provider}/${job.model}`,
          videoJobId: job.id,
          createdAt: timestamp,
        });
      }
      return { ...clone(job), duplicate: false, balanceMicros: user.balanceMicros };
    });
  }

  getVideoJob(jobId, options = {}) {
    const filters = options && typeof options === "object" ? options : { userId: options };
    const job = this.state.videoJobs.find((item) =>
      item.id === jobId &&
      (filters.userId === undefined || String(filters.userId) === item.userId) &&
      (!(filters.apiKeyId || filters.api_key_id) || (filters.apiKeyId || filters.api_key_id) === item.apiKeyId));
    return job ? clone(job) : null;
  }

  getVideoJobByUpstreamId(upstreamId, options = {}) {
    const id = String(upstreamId || "").trim();
    if (!id) return null;
    const filters = options && typeof options === "object" ? options : { userId: options };
    const job = this.state.videoJobs.find((item) =>
      item.upstreamId === id &&
      (filters.userId === undefined || String(filters.userId) === item.userId) &&
      (!(filters.apiKeyId || filters.api_key_id) || (filters.apiKeyId || filters.api_key_id) === item.apiKeyId));
    return job ? clone(job) : null;
  }

  listReconcilableVideoJobs({ limit = 50, staleBefore } = {}) {
    const boundedLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
    const cutoff = videoJobCutoff(staleBefore);
    return clone(this.state.videoJobs
      .filter((job) =>
        (job.status === "pending" || job.status === "processing") &&
        typeof job.upstreamId === "string" &&
        job.upstreamId.trim() !== "" &&
        new Date(job.updatedAt || job.createdAt).getTime() <= cutoff)
      .sort((left, right) =>
        String(left.updatedAt || left.createdAt).localeCompare(String(right.updatedAt || right.createdAt)) ||
        String(left.createdAt).localeCompare(String(right.createdAt)) ||
        String(left.id).localeCompare(String(right.id)))
      .slice(0, boundedLimit));
  }

  listPendingVideoJobs({ limit = 100, olderThan } = {}) {
    return this.listReconcilableVideoJobs({ limit, staleBefore: olderThan });
  }

  async updateVideoJob(jobId, patch = {}) {
    return this.mutate((state) => {
      const job = state.videoJobs.find((item) => item.id === jobId);
      if (!job) throw businessError("VIDEO_JOB_NOT_FOUND", "Video job does not exist");
      const nextStatus = normalizeVideoStatus(patch.status || job.status);
      if (!VIDEO_STATUSES.has(nextStatus)) {
        throw businessError("INVALID_VIDEO_JOB_STATUS", "Invalid video job status");
      }
      const user = state.users[job.userId];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      if (VIDEO_TERMINAL_STATUSES.has(job.status)) {
        if (nextStatus !== job.status) {
          throw businessError("INVALID_VIDEO_JOB_TRANSITION", `Cannot change ${job.status} to ${nextStatus}`);
        }
        return { ...clone(job), duplicate: true, balanceMicros: user.balanceMicros };
      }
      const allowed = job.status === "pending"
        ? new Set(["pending", "processing", ...VIDEO_TERMINAL_STATUSES])
        : new Set(["processing", ...VIDEO_TERMINAL_STATUSES]);
      if (!allowed.has(nextStatus)) {
        throw businessError("INVALID_VIDEO_JOB_TRANSITION", `Cannot change ${job.status} to ${nextStatus}`);
      }
      const upstreamIdValue = patch.upstreamId ?? patch.upstream_id;
      if (upstreamIdValue !== undefined) {
        const upstreamId = String(upstreamIdValue || "").trim();
        if (!upstreamId) throw businessError("INVALID_UPSTREAM_ID", "Upstream id cannot be empty");
        const collision = state.videoJobs.find((item) => item.id !== job.id && item.upstreamId === upstreamId);
        if (collision) throw businessError("VIDEO_JOB_CONFLICT", "Upstream job id is already in use");
        job.upstreamId = upstreamId;
      }
      let resultUrls = patch.resultUrls ?? patch.result_urls;
      if (patch.resultUrl !== undefined) resultUrls = [patch.resultUrl];
      if (patch.outputUrl !== undefined) resultUrls = [patch.outputUrl];
      if (resultUrls !== undefined) {
        if (!Array.isArray(resultUrls) && (!resultUrls || typeof resultUrls !== "object")) {
          throw businessError("INVALID_VIDEO_RESULT", "Video result URLs must be an array or object");
        }
        job.resultUrls = clone(resultUrls);
        job.outputUrl = Array.isArray(resultUrls) ? resultUrls[0] || null : resultUrls.url || null;
      }
      const responseSnapshot = patch.responseSnapshot ?? patch.response_snapshot;
      if (responseSnapshot !== undefined) {
        if (!responseSnapshot || Array.isArray(responseSnapshot) || typeof responseSnapshot !== "object") {
          throw businessError("INVALID_VIDEO_RESPONSE", "Video response snapshot must be an object");
        }
        job.responseSnapshot = clone(responseSnapshot);
      }
      const secondsValue = patch.videoSeconds ?? patch.video_seconds;
      if (secondsValue !== undefined && secondsValue !== null) {
        job.videoSeconds = Math.max(0, Number(secondsValue || 0));
      }
      if (patch.progress !== undefined) {
        job.progress = Math.max(0, Math.min(100, Number(patch.progress || 0)));
      }
      if (patch.expiresAt || patch.expires_at) job.expiresAt = patch.expiresAt || patch.expires_at;
      if (patch.error !== undefined || patch.errorMessage !== undefined || patch.error_message !== undefined) {
        job.error = String(patch.error ?? patch.errorMessage ?? patch.error_message ?? "").slice(0, 2000);
        job.errorMessage = job.error;
      }

      const terminal = VIDEO_TERMINAL_STATUSES.has(nextStatus);
      if (terminal) {
        const actual = nextStatus === "completed"
          ? videoMicros(patch.actualCostMicros ?? patch.actual_cost_micros, "actualCostMicros")
          : 0;
        const adjustment = job.reservedMicros - actual;
        job.actualCostMicros = actual;
        if (adjustment !== 0) {
          user.balanceMicros += adjustment;
          state.ledger.push({
            id: randomUUID(),
            userId: job.userId,
            type: adjustment > 0 ? "video_reservation_release" : "video_charge_adjustment",
            amountMicros: adjustment,
            note: `${job.provider}/${job.model}`,
            videoJobId: job.id,
            createdAt: now(),
          });
        }
        job.completedAt ||= now();
        job.settledAt ||= now();
      }
      if (nextStatus === "processing") job.processingAt ||= now();
      job.status = nextStatus;
      job.updatedAt = now();
      return { ...clone(job), duplicate: false, balanceMicros: user.balanceMicros };
    });
  }

  async recordUsage(userId, entry) {
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("User not found");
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

  async reserveUsage(userId, entry) {
    const reserved = usageMicros(entry.minimumChargeMicros, "minimumChargeMicros");
    return this.mutate((state) => {
      const id = String(userId);
      const user = state.users[id];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      if (user.balanceMicros < reserved) {
        throw businessError("INSUFFICIENT_BALANCE", "Insufficient balance");
      }
      const timestamp = now();
      const usage = {
        id: randomUUID(),
        userId: id,
        productId: entry.productId,
        provider: entry.provider,
        model: entry.model,
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 0,
        reservedMicros: reserved,
        billingStatus: "reserved",
        source: entry.source || "bot",
        success: false,
        latencyMs: 0,
        createdAt: timestamp,
      };
      user.balanceMicros -= reserved;
      state.usage.push(usage);
      if (reserved > 0) {
        state.ledger.push({
          id: randomUUID(),
          userId: id,
          type: "usage_reservation",
          amountMicros: -reserved,
          note: `${entry.provider}/${entry.model}`,
          usageId: usage.id,
          createdAt: timestamp,
        });
      }
      return {
        reservationId: usage.id,
        reservedMicros: reserved,
        balanceMicros: user.balanceMicros,
        usage: clone(usage),
      };
    });
  }

  async finalizeUsage(reservationId, entry) {
    const actual = usageMicros(entry.costMicros, "costMicros");
    return this.mutate((state) => {
      const usage = state.usage.find((item) => item.id === reservationId);
      if (!usage) throw businessError("USAGE_RESERVATION_NOT_FOUND", "Usage reservation does not exist");
      const user = state.users[usage.userId];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      if (usage.billingStatus === "succeeded" || usage.billingStatus === "failed") {
        return { usage: clone(usage), balanceMicros: user.balanceMicros };
      }
      if (usage.billingStatus !== "reserved") {
        throw businessError("USAGE_RESERVATION_CLOSED", "Usage reservation is already closed");
      }
      const reserved = usageMicros(usage.reservedMicros, "reservedMicros");
      const adjustment = actual - reserved;
      if (adjustment > user.balanceMicros) {
        throw businessError(
          "INSUFFICIENT_BALANCE_FINALIZATION",
          "Insufficient available balance to finalize usage",
        );
      }
      if (adjustment !== 0) {
        user.balanceMicros -= adjustment;
        state.ledger.push({
          id: randomUUID(),
          userId: usage.userId,
          type: adjustment > 0 ? "usage_charge_adjustment" : "usage_reservation_release",
          amountMicros: -adjustment,
          note: `${entry.provider || usage.provider}/${entry.model || usage.model}`,
          usageId: usage.id,
          createdAt: now(),
        });
      }
      usage.provider = entry.provider || usage.provider;
      usage.model = entry.model || usage.model;
      usage.inputTokens = Math.max(0, Math.trunc(Number(entry.inputTokens || 0)));
      usage.outputTokens = Math.max(0, Math.trunc(Number(entry.outputTokens || 0)));
      usage.costMicros = actual;
      usage.success = entry.success !== false;
      usage.latencyMs = Math.max(0, Number(entry.latencyMs || 0));
      usage.billingStatus = usage.success ? "succeeded" : "failed";
      return { usage: clone(usage), balanceMicros: user.balanceMicros };
    });
  }

  async failUsage(reservationId, entry = {}) {
    return this.mutate((state) => {
      const usage = state.usage.find((item) => item.id === reservationId);
      if (!usage) return null;
      const user = state.users[usage.userId];
      if (!user) throw businessError("USER_NOT_FOUND", "User does not exist");
      if (usage.billingStatus !== "reserved") return clone(usage);
      const reserved = usageMicros(usage.reservedMicros, "reservedMicros");
      user.balanceMicros += reserved;
      if (reserved > 0) {
        state.ledger.push({
          id: randomUUID(),
          userId: usage.userId,
          type: "usage_reservation_release",
          amountMicros: reserved,
          note: String(entry.reason || "upstream_failed").slice(0, 160),
          usageId: usage.id,
          createdAt: now(),
        });
      }
      usage.costMicros = 0;
      usage.success = false;
      usage.latencyMs = Math.max(0, Number(entry.latencyMs || 0));
      usage.billingStatus = "failed";
      return clone(usage);
    });
  }

  async adjustBalance(userId, amountMicros, { type = "admin_adjustment", note = "" } = {}) {
    return this.mutate((state) => {
      const user = state.users[String(userId)];
      if (!user) throw new Error("User not found");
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
      if (!user) throw new Error("User not found");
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
    const monthVideos = this.state.videoJobs.filter((item) =>
      item.userId === String(userId) &&
      item.status === "completed" &&
      String(item.completedAt || item.updatedAt || item.createdAt).startsWith(monthPrefix));
    return {
      user: publicUser(user),
      metrics: {
        calls: monthUsage.length + monthVideos.length,
        inputTokens: monthUsage.reduce((sum, item) => sum + item.inputTokens, 0),
        outputTokens: monthUsage.reduce((sum, item) => sum + item.outputTokens, 0),
        spendMicros:
          monthUsage.reduce((sum, item) => sum + item.costMicros, 0) +
          monthVideos.reduce((sum, item) => sum + Number(item.actualCostMicros || 0), 0),
      },
      recentUsage: clone(usage.slice(-20).reverse()),
      recentLedger: clone(
        this.state.ledger.filter((item) => item.userId === String(userId)).slice(-20).reverse(),
      ),
    };
  }

  getAdminOverview() {
    const usage = this.state.usage;
    const completedVideos = this.state.videoJobs.filter((item) => item.status === "completed");
    return {
      metrics: {
        users: Object.keys(this.state.users).length,
        calls: usage.length + completedVideos.length,
        tokens: usage.reduce((sum, item) => sum + item.inputTokens + item.outputTokens, 0),
        revenueMicros:
          usage.reduce((sum, item) => sum + item.costMicros, 0) +
          completedVideos.reduce((sum, item) => sum + Number(item.actualCostMicros || 0), 0),
        stars: this.state.payments.reduce((sum, item) => sum + item.stars, 0),
      },
      users: Object.values(this.state.users)
        .map((user) => {
          const userUsage = usage.filter((item) => item.userId === user.id);
          const userVideos = completedVideos.filter((item) => item.userId === user.id);
          return {
            ...publicUser(user),
            calls: userUsage.length + userVideos.length,
            spendMicros:
              userUsage.reduce((sum, item) => sum + item.costMicros, 0) +
              userVideos.reduce((sum, item) => sum + Number(item.actualCostMicros || 0), 0),
          };
        })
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
      "upstreamProvider",
      "category",
      "modality",
      "inputModalities",
      "outputModalities",
      "supportedParameters",
      "apiOnly",
      "featured",
      "catalogSource",
      "upstreamPricing",
      "inputSchema",
      "contextLength",
    ];
    return this.mutate((state) => {
      const product = state.products.find((item) => item.id === productId);
      if (!product) throw new Error("Model not found");
      for (const key of allowed) {
        if (Object.hasOwn(patch, key)) product[key] = patch[key];
      }
      product.adminUpdated = true;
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

  async getConversation(userId, productId, limit = 16, messageThreadId = 0) {
    const key = conversationKey(userId, productId, messageThreadId);
    return clone((this.conversations.get(key) || []).slice(-limit));
  }

  async appendConversationTurn(
    userId,
    productId,
    userContent,
    assistantContent,
    keep = 16,
    messageThreadId = 0,
  ) {
    const key = conversationKey(userId, productId, messageThreadId);
    const history = this.conversations.get(key) || [];
    this.conversations.set(key, [
      ...history,
      { role: "user", content: String(userContent) },
      { role: "assistant", content: String(assistantContent) },
    ].slice(-keep));
  }

  async clearConversations(userId, messageThreadId) {
    const normalizedThreadId = messageThreadId === undefined
      ? undefined
      : conversationThreadId(messageThreadId);
    const prefix = `${userId}:`;
    const threadSuffix = normalizedThreadId > 0 ? `:thread:${normalizedThreadId}` : "";
    for (const key of this.conversations.keys()) {
      if (!key.startsWith(prefix)) continue;
      if (normalizedThreadId === undefined) this.conversations.delete(key);
      else if (normalizedThreadId === 0 && !key.includes(":thread:")) this.conversations.delete(key);
      else if (normalizedThreadId > 0 && key.endsWith(threadSuffix)) this.conversations.delete(key);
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
