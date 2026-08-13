import { calculateChargeMicros } from "./products.mjs";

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

  async complete({ userId, productId, messages, source = "bot", maxOutputTokens = 1400 }) {
    return this.run(userId, async () => {
      const user = await this.store.getRawUser(userId);
      if (!user) throw new BillingError("USER_NOT_FOUND", "用户不存在");
      const product = await this.store.getProduct(productId || user.selectedProductId);
      if (!product?.enabled) throw new BillingError("PRODUCT_DISABLED", "产品当前不可用");
      if (!this.gateway.isConfigured(product.provider)) {
        throw new BillingError("PROVIDER_UNAVAILABLE", `${product.shortName} 尚未配置完成`);
      }

      const startedAt = Date.now();
      const supportsReservations =
        typeof this.store.reserveUsage === "function" &&
        typeof this.store.finalizeUsage === "function" &&
        typeof this.store.failUsage === "function";
      let reservation = null;

      if (supportsReservations) {
        try {
          reservation = await this.store.reserveUsage(userId, {
            productId: product.id,
            provider: product.provider,
            model: product.model,
            minimumChargeMicros: product.minimumChargeMicros,
            source,
          });
        } catch (error) {
          if (error?.code === "INSUFFICIENT_BALANCE") {
            throw new BillingError("INSUFFICIENT_BALANCE", "余额不足，请先充值");
          }
          throw error;
        }
      } else if (user.balanceMicros < Number(product.minimumChargeMicros || 0)) {
        throw new BillingError("INSUFFICIENT_BALANCE", "余额不足，请先充值");
      }

      let result;
      try {
        result = await this.gateway.complete({
          product,
          messages,
          userId,
          maxOutputTokens,
        });
      } catch (error) {
        if (reservation) {
          await this.store.failUsage(reservation.reservationId, {
            reason: error?.message || "upstream_failed",
            latencyMs: Date.now() - startedAt,
          });
        } else {
          await this.store.recordUsage(userId, {
            productId: product.id,
            provider: product.provider,
            model: product.model,
            costMicros: 0,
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
          provider: product.provider,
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
            "上游调用成功，但计费结算暂未完成，请联系管理员核对预留记录",
          );
        }
        throw error;
      }
    });
  }
}
