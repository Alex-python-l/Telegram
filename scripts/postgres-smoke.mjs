import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { TOPUP_PACKS } from "../src/products.mjs";
import { PostgresStore } from "../src/postgres-store.mjs";

const config = loadConfig();
if (!config.databaseUrl) throw new Error("缺少 DATABASE_URL");

const store = await new PostgresStore(config).init();
try {
  const user = await store.ensureUser({ id: "900000000001", first_name: "Database Smoke" });
  const startingBalance = user.balanceMicros;
  const created = await store.createApiKey(user.id, "数据库冒烟测试");
  assert.match(created.key, /^relay_/);
  assert.equal((await store.authenticateApiKey(created.key)).user.id, user.id);

  const charged = await store.recordUsage(user.id, {
    productId: "deepseek-v4-flash",
    provider: "deepseek",
    model: "deepseek-v4-flash",
    inputTokens: 2,
    outputTokens: 1,
    costMicros: 100,
    source: "database-smoke",
    success: true,
    latencyMs: 1,
  });
  assert.equal(charged.balanceMicros, startingBalance - 100);

  const pack = TOPUP_PACKS[0];
  const payment = {
    invoice_payload: JSON.stringify({ v: 1, type: "topup", packId: pack.id, userId: user.id }),
    currency: "XTR",
    telegram_payment_charge_id: "database-smoke-charge",
    provider_payment_charge_id: "",
    total_amount: pack.stars,
  };
  assert.equal((await store.applyTelegramPayment(user.id, payment, pack)).duplicate, false);
  assert.equal((await store.applyTelegramPayment(user.id, payment, pack)).duplicate, true);

  assert.equal(await store.claimTelegramUpdate(900000000001), true);
  assert.equal(await store.claimTelegramUpdate(900000000001), false);
  await store.appendConversationTurn(user.id, "deepseek-v4-flash", "ping", "pong", 16);
  assert.deepEqual(await store.getConversation(user.id, "deepseek-v4-flash", 16), [
    { role: "user", content: "ping" },
    { role: "assistant", content: "pong" },
  ]);

  const dashboard = await store.getDashboard(user.id);
  assert.equal(dashboard.metrics.calls, 1);
  assert.equal(dashboard.recentUsage.length, 1);
  assert.equal(dashboard.recentLedger.length, 3);
  console.log(JSON.stringify({ ok: true, checks: 12 }));
} finally {
  await store.close();
}
