import { calculateChargeMicros } from "./products.mjs";

const DEFAULT_AGENT_MAX_COST_USD = 0.25;
const DEFAULT_USD_CNY = 7.2;
const DEFAULT_TEXT_MARKUP = 1.25;
const TEXT_SYSTEM_TOOL_OVERHEAD_TOKENS = 256;

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizedUsage(raw = {}) {
  const inputTokens = Number(raw.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens ?? 0);
  const outputTokens = Number(raw.outputTokens ?? raw.output_tokens ?? raw.completion_tokens ?? 0);
  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens >= 0 ? Math.trunc(inputTokens) : 0,
    outputTokens: Number.isFinite(outputTokens) && outputTokens >= 0 ? Math.trunc(outputTokens) : 0,
  };
}

function errorUsage(error) {
  for (const candidate of [
    error?.usage,
    error?.result?.usage,
    error?.data?.usage,
    error?.response?.usage,
    error?.response?.data?.usage,
    error?.cause?.usage,
    error?.cause?.data?.usage,
  ]) {
    if (!candidate || typeof candidate !== "object") continue;
    const usage = normalizedUsage(candidate);
    if (usage.inputTokens > 0 || usage.outputTokens > 0) return usage;
  }
  return null;
}

function agentAuthorizationMicros(gateway, product) {
  if (typeof gateway?.getAgentAuthorizationMicros === "function") {
    const exposed = Number(gateway.getAgentAuthorizationMicros(product));
    if (Number.isSafeInteger(exposed) && exposed >= 0) return exposed;
  }
  const maxCostUsd = positiveNumber(gateway?.config?.agent?.maxCostUsd, DEFAULT_AGENT_MAX_COST_USD);
  const usdCny = positiveNumber(gateway?.config?.pricing?.usdCny, DEFAULT_USD_CNY);
  const textMarkup = positiveNumber(gateway?.config?.pricing?.textMarkup, DEFAULT_TEXT_MARKUP);
  const calculated = Math.ceil(maxCostUsd * usdCny * textMarkup * 1_000_000);
  if (!Number.isSafeInteger(calculated) || calculated < 0) {
    throw new BillingError("INVALID_AGENT_BUDGET", "Agent billing budget is invalid");
  }
  return calculated;
}

function textAuthorizationMicros(product, messages, maxOutputTokens) {
  let serialized;
  try {
    serialized = JSON.stringify(Array.isArray(messages) ? messages : []);
  } catch {
    throw new BillingError("INVALID_MESSAGES", "Messages must be JSON serializable");
  }
  const outputTokens = Number(maxOutputTokens ?? 0);
  if (!Number.isFinite(outputTokens) || outputTokens < 0) {
    throw new BillingError("INVALID_MAX_OUTPUT_TOKENS", "maxOutputTokens must be non-negative");
  }
  const inputTokenUpperBound =
    Buffer.byteLength(serialized || "[]", "utf8") + TEXT_SYSTEM_TOOL_OVERHEAD_TOKENS;
  const calculated = Math.ceil(
    inputTokenUpperBound * positiveNumber(product.inputCnyPerMillion, 0) +
    Math.ceil(outputTokens) * positiveNumber(product.outputCnyPerMillion, 0),
  );
  const authorization = Math.max(
    usageAuthorizationMinimum(product),
    calculated,
  );
  if (!Number.isSafeInteger(authorization) || authorization < 0) {
    throw new BillingError("INVALID_TEXT_BUDGET", "Text billing budget is invalid");
  }
  return authorization;
}

function usageAuthorizationMinimum(product) {
  const minimum = Number(product.minimumChargeMicros || 0);
  if (!Number.isSafeInteger(minimum) || minimum < 0) {
    throw new BillingError("INVALID_TEXT_BUDGET", "Minimum charge is invalid");
  }
  return minimum;
}

export class BillingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BillingError";
    this.code = code;
  }
}

export class BillingService {
  constructor({ store, gateway }) {
    this.store = store;
    this.gateway = gateway;
    this.queues = new Map();
  }

  run(userId, task) {
    const id = String(userId);
    const previous = this.queues.get(id) || Promise.resolve();
    const current = previous.then(task);
    const queued = current.catch(() => undefined).finally(() => {
      if (this.queues.get(id) === queued) this.queues.delete(id);
    });
    this.queues.set(id, queued);
    return current;
  }

  async complete({
    userId,
    productId,
    messages,
    source = "bot",
    maxOutputTokens = 1400,
    agent = false,
  }) {
    return this.run(userId, async () => {
      const user = await this.store.getRawUser(userId);
      if (!user) throw new BillingError("USER_NOT_FOUND", "User not found");
      const product = await this.store.getProduct(productId || user.selectedProductId);
      if (!product?.enabled) throw new BillingError("PRODUCT_DISABLED", "This model is currently unavailable");
      if (!this.gateway.isConfigured(product.provider, product)) {
        throw new BillingError("PROVIDER_UNAVAILABLE", `${product.shortName} is not fully configured`);
      }

      const startedAt = Date.now();
      const supportsReservations =
        typeof this.store.reserveUsage === "function" &&
        typeof this.store.finalizeUsage === "function" &&
        typeof this.store.failUsage === "function";
      let reservation = null;
      const textAuthorization = textAuthorizationMicros(product, messages, maxOutputTokens);
      const authorizationMicros = agent
        ? Math.max(
            textAuthorization,
            agentAuthorizationMicros(this.gateway, product),
          )
        : textAuthorization;

      if (supportsReservations) {
        try {
          reservation = await this.store.reserveUsage(userId, {
            productId: product.id,
            provider: product.provider,
            model: product.model,
            minimumChargeMicros: authorizationMicros,
            source,
          });
        } catch (error) {
          if (error?.code === "INSUFFICIENT_BALANCE") {
            throw new BillingError("INSUFFICIENT_BALANCE", "Insufficient balance. Please add credits first");
          }
          throw error;
        }
      } else if (user.balanceMicros < authorizationMicros) {
        throw new BillingError("INSUFFICIENT_BALANCE", "Insufficient balance. Please add credits first");
      }

      let result;
      try {
        result = await this.gateway.complete({
          product,
          messages,
          userId,
          maxOutputTokens,
          agent,
        });
      } catch (error) {
        const partialUsage = errorUsage(error);
        if (reservation) {
          if (partialUsage) {
            try {
              await this.store.finalizeUsage(reservation.reservationId, {
                productId: product.id,
                provider: error?.provider || product.provider,
                model: error?.model || product.model,
                ...partialUsage,
                costMicros: calculateChargeMicros(product, partialUsage),
                source,
                success: false,
                latencyMs: Date.now() - startedAt,
              });
            } catch (billingError) {
              throw Object.assign(
                new BillingError(
                  "BILLING_FINALIZATION_PENDING",
                  "The upstream request partially ran, but billing could not be finalized.",
                ),
                { cause: billingError, upstreamError: error },
              );
            }
          } else {
            await this.store.failUsage(reservation.reservationId, {
              reason: error?.message || "upstream_failed",
              latencyMs: Date.now() - startedAt,
            });
          }
        } else {
          const failedCostMicros = partialUsage
            ? Math.min(
                Math.max(0, Number(user.balanceMicros || 0)),
                calculateChargeMicros(product, partialUsage),
              )
            : 0;
          await this.store.recordUsage(userId, {
            productId: product.id,
            provider: error?.provider || product.provider,
            model: error?.model || product.model,
            ...(partialUsage || {}),
            costMicros: failedCostMicros,
            source,
            success: false,
            latencyMs: Date.now() - startedAt,
          });
        }
        throw error;
      }

      const costMicros = calculateChargeMicros(product, result.usage);
      try {
        const entry = {
          productId: product.id,
          provider: result.provider || product.provider,
          model: result.model || product.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costMicros,
          source,
          success: true,
          latencyMs: Date.now() - startedAt,
        };
        const billed = reservation
          ? await this.store.finalizeUsage(reservation.reservationId, entry)
          : await this.store.recordUsage(userId, entry);
        return { ...result, product, ...billed };
      } catch (error) {
        if (reservation) {
          throw new BillingError(
            "BILLING_FINALIZATION_PENDING",
            "The upstream request succeeded, but billing has not been finalized. Please contact support",
          );
        }
        throw error;
      }
    });
  }
}
