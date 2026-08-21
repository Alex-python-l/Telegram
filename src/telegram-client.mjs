import { randomUUID } from "node:crypto";
import { TOPUP_PACKS } from "./products.mjs";

export class TelegramClient {
  constructor(token) {
    this.token = token;
    this.baseUrl = token ? `https://api.telegram.org/bot${token}` : "";
  }

  async call(method, payload = {}, timeoutMs = 35_000) {
    if (!this.token) throw new Error("Telegram Bot token is not configured");
    const response = await fetch(`${this.baseUrl}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      const description = data?.description || `HTTP ${response.status}`;
      throw new Error(`Telegram ${method} failed: ${description}`);
    }
    return data.result;
  }

  getMe() {
    return this.call("getMe");
  }

  refundStarPayment(userId, telegramPaymentChargeId) {
    return this.call("refundStarPayment", {
      user_id: Number(userId),
      telegram_payment_charge_id: telegramPaymentChargeId,
    });
  }

  async createTopupInvoiceLink(userId, packId) {
    const pack = TOPUP_PACKS.find((item) => item.id === packId);
    if (!pack) throw new Error("Top-up pack not found");
    const label = {
      starter: "Starter pack",
      standard: "Standard pack",
      power: "Power pack",
    }[pack.id] || "Credit pack";
    const payload = JSON.stringify({
      v: 1,
      type: "topup",
      packId: pack.id,
      userId: String(userId),
      nonce: randomUUID().slice(0, 8),
    });
    const link = await this.call("createInvoiceLink", {
      title: `Tele API ${label}`,
      description: `${pack.stars} Stars for ${(pack.creditsMicros / 1_000_000).toFixed(2)} service credits`,
      payload,
      provider_token: "",
      currency: "XTR",
      prices: [{ label, amount: pack.stars }],
    });
    return { link, pack, payload };
  }
}

export function parsePaymentPayload(payload) {
  try {
    const parsed = JSON.parse(payload);
    if (parsed?.v !== 1 || parsed?.type !== "topup" || !parsed.packId || !parsed.userId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
