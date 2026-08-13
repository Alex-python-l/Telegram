import { randomUUID } from "node:crypto";
import { TOPUP_PACKS } from "./products.mjs";

export class TelegramClient {
  constructor(token) {
    this.token = token;
    this.baseUrl = token ? `https://api.telegram.org/bot${token}` : "";
  }

  async call(method, payload = {}, timeoutMs = 35_000) {
    if (!this.token) throw new Error("Telegram Bot Token 未配置");
    const response = await fetch(`${this.baseUrl}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      const description = data?.description || `HTTP ${response.status}`;
      throw new Error(`Telegram ${method} 失败：${description}`);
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
    if (!pack) throw new Error("充值套餐不存在");
    const payload = JSON.stringify({
      v: 1,
      type: "topup",
      packId: pack.id,
      userId: String(userId),
      nonce: randomUUID().slice(0, 8),
    });
    const link = await this.call("createInvoiceLink", {
      title: `Tele API ${pack.label}`,
      description: `${pack.stars} Stars 兑换 ¥${(pack.creditsMicros / 1_000_000).toFixed(2)} 服务额度`,
      payload,
      provider_token: "",
      currency: "XTR",
      prices: [{ label: pack.label, amount: pack.stars }],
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
