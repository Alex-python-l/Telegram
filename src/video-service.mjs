import { createHmac, timingSafeEqual } from "node:crypto";
import {
  actualVideoCostMicros,
  estimateVideoReserveMicros,
  videoPriceUsdPerSecond,
} from "./catalog.mjs";
import { isVideoProduct } from "./products.mjs";

const TERMINAL = new Set(["completed", "failed", "cancelled", "expired"]);
const AMBIGUOUS_CREATE_CODES = new Set([
  "aborted",
  "network_error",
  "timeout",
  "INVALID_VIDEO_RESPONSE",
]);
const VIDEO_FIELDS = new Set([
  "prompt",
  "duration",
  "resolution",
  "aspect_ratio",
  "size",
  "generate_audio",
  "seed",
  "frame_images",
  "input_references",
  "real_person",
  "provider",
]);

function apiError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function statusOf(video) {
  const value = String(video?.status || "pending").toLowerCase();
  return ["pending", "queued", "in_progress", "completed", "failed", "cancelled", "expired"].includes(value)
    ? value
    : "pending";
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function ambiguousCreateFailure(error) {
  if (error?.upstreamAccepted) return true;
  if (AMBIGUOUS_CREATE_CODES.has(String(error?.code || ""))) return true;
  if (String(error?.code || "") === "invalid_response") {
    const status = Number(error?.status || 0);
    return status === 0 || status >= 500 || (status >= 200 && status < 300);
  }
  return error?.operation === "create_video" && (Number(error?.status || 0) === 0 || Number(error.status) >= 500);
}

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}

function nonNegativeInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, maximum);
}

function wait(milliseconds) {
  return milliseconds > 0
    ? new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))
    : Promise.resolve();
}

function outputUrl(video) {
  return String(
    video?.mirror_urls?.[0] ||
      video?.unsigned_urls?.[0] ||
      video?.output?.url ||
      video?.output_url ||
      video?.video_url ||
      video?.data?.[0]?.url ||
      "",
  );
}

function normalizeDuration(value, attributes = {}) {
  const parsed = Number(value ?? attributes.min_duration_seconds ?? 5);
  if (!Number.isInteger(parsed)) {
    throw apiError(400, "INVALID_DURATION", "duration must be an integer number of seconds");
  }
  const minimum = Number(attributes.min_duration_seconds || 1);
  const maximum = Number(attributes.max_duration_seconds || 60);
  if (parsed < minimum || parsed > maximum) {
    throw apiError(400, "INVALID_DURATION", `duration must be between ${minimum} and ${maximum} seconds`);
  }
  return parsed;
}

function normalizeIdempotencyKey(value) {
  if (typeof value !== "string" || !/^[\x21-\x7e]{1,128}$/.test(value)) {
    throw apiError(
      400,
      "INVALID_IDEMPOTENCY_KEY",
      "Idempotency-Key is required and must contain 1 to 128 visible ASCII characters",
    );
  }
  return value;
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    object: "video",
    created: Math.floor(new Date(job.createdAt || Date.now()).getTime() / 1000),
    model: job.model,
    status: job.status,
    progress: Number(job.progress || 0),
    output_url: job.outputUrl || job.resultUrls?.[0] || null,
    error: job.errorMessage || job.error ? { message: job.errorMessage || job.error } : null,
    billing: {
      unit: "credits",
      reserved_micros: Number(job.reservedMicros || 0),
      cost_micros: Number(job.actualCostMicros || 0),
      reserved_micros_cny: Number(job.reservedMicros || 0),
      cost_micros_cny: Number(job.actualCostMicros || 0),
    },
  };
}

export class VideoService {
  constructor({ store, client, config }) {
    this.store = store;
    this.client = client;
    this.config = config;
    this.reconcilerTimer = null;
    this.reconcilerRun = null;
  }

  async getProduct(model) {
    const products = await this.store.listProducts();
    const requested = String(model || "");
    const product = products.find((item) => item.id === requested || item.model === requested);
    if (!product?.enabled || !product.apiOnly || !isVideoProduct(product)) {
      throw apiError(400, "VIDEO_MODEL_UNAVAILABLE", "Requested video model is unavailable");
    }
    if (!videoPriceUsdPerSecond(product)) {
      throw apiError(409, "VIDEO_PRICE_UNAVAILABLE", "Video price is unavailable; synchronize the catalog first");
    }
    return product;
  }

  async listModels() {
    return (await this.store.listProducts()).filter(
      (product) => product.enabled && product.apiOnly && isVideoProduct(product),
    );
  }

  async create({ auth, body, idempotencyKey }) {
    if (!this.client) throw apiError(503, "OFOX_UNAVAILABLE", "oFox is not configured");
    const clientRequestId = normalizeIdempotencyKey(idempotencyKey);
    if (
      this.config.ofoxWebhookSecret &&
      this.config.publicBaseUrl &&
      !/^https:\/\//i.test(this.config.publicBaseUrl)
    ) {
      throw apiError(503, "HTTPS_REQUIRED", "Video callbacks require an HTTPS public URL");
    }
    const prompt = String(body?.prompt || "").trim();
    if (!prompt || prompt.length > 12_000) {
      throw apiError(400, "INVALID_PROMPT", "prompt is required and must not exceed 12000 characters");
    }
    const product = await this.getProduct(body.model);
    const attributes = product.inputSchema?.videoAttributes || {};
    const duration = normalizeDuration(body.duration, attributes);
    const reserve = estimateVideoReserveMicros(product, duration, this.config.pricing);
    const upstreamBody = { model: product.model };
    for (const field of VIDEO_FIELDS) {
      if (body[field] !== undefined) upstreamBody[field] = body[field];
    }
    upstreamBody.prompt = prompt;
    upstreamBody.duration = duration;
    if (this.config.ofoxWebhookSecret && this.config.publicBaseUrl) {
      upstreamBody.callback_url = `${this.config.publicBaseUrl}/webhooks/ofox/videos`;
    }

    const created = await this.store.createVideoJob(auth.user.id, {
      apiKeyId: auth.key.id,
      productId: product.id,
      clientRequestId,
      model: product.model,
      prompt,
      requestSnapshot: upstreamBody,
      requestedDurationSeconds: duration,
      reservedMicros: reserve,
      status: "pending",
    });
    const job = created?.job || created;
    if (created?.duplicate || job?.upstreamId) {
      if (created?.duplicate && stableJson(job.requestSnapshot || {}) !== stableJson(upstreamBody)) {
        throw apiError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was already used with a different video request",
        );
      }
      return publicJob(await this.refresh(job));
    }

    try {
      const upstream = await this.client.createVideo(upstreamBody);
      const upstreamId = String(upstream?.id || "").trim();
      if (!upstreamId) throw apiError(502, "INVALID_VIDEO_RESPONSE", "oFox did not return a video id");
      let updated;
      let storageError;
      for (let attempt = 0; attempt < 3 && !updated; attempt += 1) {
        try {
          updated = await this.applyUpstream(
            { ...job, upstreamId },
            { ...upstream, id: upstreamId },
          );
        } catch (error) {
          storageError = error;
        }
      }
      if (!updated) {
        throw Object.assign(
          new Error(
            `oFox accepted video ${upstreamId}, but the local job could not be linked; billing is pending manual reconciliation`,
          ),
          {
            status: 503,
            code: "VIDEO_LINK_PERSISTENCE_PENDING",
            cause: storageError,
            upstreamAccepted: true,
            upstreamId,
          },
        );
      }
      return publicJob(updated);
    } catch (error) {
      if (error?.upstreamAccepted) {
        await this.store.updateVideoJob(job.id, {
          upstreamId: error.upstreamId,
          status: "pending",
          errorMessage: "Upstream accepted the task; local linkage and billing reconciliation are pending",
        }).catch(() => undefined);
        error.videoId = job.id;
        error.reconciliationRequired = true;
        throw error;
      }
      if (!error?.upstreamAccepted && ambiguousCreateFailure(error)) {
        const message = "Upstream acceptance is unknown; the reservation is retained for manual reconciliation";
        await this.store.updateVideoJob(job.id, {
          status: "pending",
          errorMessage: message,
        }).catch(() => undefined);
        throw Object.assign(new Error(message), {
          status: 503,
          code: "VIDEO_RECONCILIATION_PENDING",
          cause: error,
          videoId: job.id,
          reconciliationRequired: true,
        });
      }
      if (!error?.upstreamAccepted) {
        await this.store.updateVideoJob(job.id, {
          status: "failed",
          actualCostMicros: 0,
          errorMessage: String(error?.message || "Upstream video creation failed").slice(0, 500),
        }).catch(() => undefined);
      }
      throw error;
    }
  }

  async refresh(job) {
    if (!job?.upstreamId || TERMINAL.has(job.status)) return job;
    const upstream = await this.client.getVideo(job.upstreamId);
    return this.applyUpstream(job, upstream);
  }

  async reconcilePending({ limit = 50, olderThan, requestGapMs = 0 } = {}) {
    if (typeof this.store.listPendingVideoJobs !== "function") {
      return { scanned: 0, refreshed: 0, terminal: 0, failed: 0, unavailable: true };
    }
    const jobs = await this.store.listPendingVideoJobs({
      limit: positiveInteger(limit, 50, 200),
      ...(olderThan ? { olderThan } : {}),
    });
    const pendingJobs = Array.isArray(jobs) ? jobs : [];
    const result = { scanned: pendingJobs.length, refreshed: 0, terminal: 0, failed: 0 };
    const gap = nonNegativeInteger(requestGapMs, 0, 60_000);
    for (let index = 0; index < pendingJobs.length; index += 1) {
      const job = pendingJobs[index];
      if (!job?.upstreamId || TERMINAL.has(job.status)) continue;
      try {
        const updated = await this.refresh(job);
        result.refreshed += 1;
        if (TERMINAL.has(updated?.status)) result.terminal += 1;
      } catch (error) {
        result.failed += 1;
        console.warn(
          `[video-reconciler] Failed to refresh ${job.id} (${job.upstreamId}):`,
          error?.message || error,
        );
      }
      if (gap > 0 && index + 1 < pendingJobs.length) await wait(gap);
    }
    return result;
  }

  startReconciler(options = {}) {
    if (this.reconcilerTimer || this.reconcilerRun) return false;
    if (typeof this.store.listPendingVideoJobs !== "function") return false;
    const intervalMs = nonNegativeInteger(
      options.intervalMs ?? this.config.videoReconcileIntervalMs,
      30_000,
      86_400_000,
    );
    if (intervalMs === 0) return false;
    const staleMs = nonNegativeInteger(
      options.staleMs ?? this.config.videoReconcileStaleMs,
      15_000,
      86_400_000,
    );
    const limit = positiveInteger(
      options.limit ?? this.config.videoReconcileBatchSize,
      50,
      200,
    );
    const requestGapMs = nonNegativeInteger(
      options.requestGapMs ?? this.config.videoReconcileRequestGapMs,
      250,
      60_000,
    );
    const run = () => {
      if (this.reconcilerRun) return this.reconcilerRun;
      const task = this.reconcilePending({
        limit,
        olderThan: new Date(Date.now() - staleMs),
        requestGapMs,
      })
        .catch((error) => {
          console.warn("[video-reconciler] Reconciliation pass failed:", error?.message || error);
          return { scanned: 0, refreshed: 0, terminal: 0, failed: 1 };
        })
        .finally(() => {
          if (this.reconcilerRun === task) this.reconcilerRun = null;
        });
      this.reconcilerRun = task;
      return task;
    };
    void run();
    this.reconcilerTimer = setInterval(() => void run(), intervalMs);
    this.reconcilerTimer.unref?.();
    return true;
  }

  async stopReconciler() {
    if (this.reconcilerTimer) clearInterval(this.reconcilerTimer);
    this.reconcilerTimer = null;
    if (this.reconcilerRun) await this.reconcilerRun;
  }

  async applyUpstream(job, upstream) {
    const status = statusOf(upstream);
    let actualCostMicros;
    if (status === "completed") {
      actualCostMicros = actualVideoCostMicros(upstream, this.config.pricing);
      if (!actualCostMicros) {
        actualCostMicros = Math.ceil(
          Number(job.reservedMicros || 0) / Number(this.config.pricing.videoReserveMultiplier || 1.2),
        );
      }
    } else if (TERMINAL.has(status)) {
      actualCostMicros = 0;
    }
    return this.store.updateVideoJob(job.id, {
      ...(String(upstream?.id || job?.upstreamId || "").trim()
        ? { upstreamId: String(upstream?.id || job.upstreamId).trim() }
        : {}),
      status,
      progress: Number(upstream?.progress || (status === "completed" ? 100 : 0)),
      resultUrls: [
        ...(Array.isArray(upstream?.mirror_urls) ? upstream.mirror_urls : []),
        ...(Array.isArray(upstream?.unsigned_urls) ? upstream.unsigned_urls : []),
        ...(!upstream?.mirror_urls?.length && !upstream?.unsigned_urls?.length && outputUrl(upstream)
          ? [outputUrl(upstream)]
          : []),
      ],
      responseSnapshot: upstream,
      videoSeconds: Number(upstream?.usage?.video_seconds || 0) || undefined,
      ...(actualCostMicros === undefined ? {} : { actualCostMicros }),
      errorMessage: String(upstream?.error?.message || upstream?.error || "").slice(0, 500),
    });
  }

  async get({ auth, id }) {
    const job = await this.store.getVideoJob(id, {
      userId: auth.user.id,
      apiKeyId: auth.key.id,
    });
    if (!job) throw apiError(404, "VIDEO_NOT_FOUND", "Video job not found");
    return publicJob(await this.refresh(job));
  }

  async cancel({ auth, id }) {
    const job = await this.store.getVideoJob(id, {
      userId: auth.user.id,
      apiKeyId: auth.key.id,
    });
    if (!job) throw apiError(404, "VIDEO_NOT_FOUND", "Video job not found");
    if (!TERMINAL.has(job.status) && !job.upstreamId) {
      throw apiError(
        409,
        "VIDEO_RECONCILIATION_PENDING",
        "The upstream task cannot be safely cancelled until its upstream id is reconciled",
      );
    }
    if (!TERMINAL.has(job.status) && job.upstreamId) await this.client.cancelVideo(job.upstreamId);
    const updated = TERMINAL.has(job.status)
      ? job
      : await this.store.updateVideoJob(job.id, {
          status: "cancelled",
          actualCostMicros: 0,
          errorMessage: "Cancelled by API user",
        });
    return publicJob(updated);
  }

  verifyWebhook(rawBody, signature) {
    if (!this.config.ofoxWebhookSecret) return false;
    const expected = createHmac("sha256", this.config.ofoxWebhookSecret)
      .update(rawBody)
      .digest("base64url");
    return safeEqual(String(signature || "").replace(/^sha256=/i, ""), expected);
  }

  async receiveWebhook(rawBody, signature) {
    if (!this.verifyWebhook(rawBody, signature)) {
      throw apiError(403, "INVALID_WEBHOOK_SIGNATURE", "Invalid oFox webhook signature");
    }
    let event;
    try {
      event = JSON.parse(Buffer.from(rawBody).toString("utf8"));
    } catch {
      throw apiError(400, "INVALID_WEBHOOK_BODY", "Invalid webhook JSON");
    }
    const upstream = event?.data || event;
    const upstreamId = String(upstream?.id || upstream?.task_id || event?.task_id || "");
    if (!upstreamId) throw apiError(400, "INVALID_WEBHOOK_BODY", "Missing video task id");
    const job = await this.store.getVideoJobByUpstreamId(upstreamId);
    if (!job) return { accepted: true, unknown: true };
    const updated = await this.applyUpstream(job, upstream);
    return { accepted: true, video: publicJob(updated) };
  }
}

export { publicJob as publicVideoJob };
