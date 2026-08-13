import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { BotService } from "../bot.mjs";
import { BillingService } from "../src/billing.mjs";
import { loadConfig } from "../src/config.mjs";
import { refundTelegramPayment } from "../src/payments.mjs";
import { PostgresStore } from "../src/postgres-store.mjs";
import { TOPUP_PACKS } from "../src/products.mjs";

const { Pool } = pg;
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
if (
  !databaseUrl &&
  [process.env.CI, process.env.REQUIRE_POSTGRES_TESTS].some((value) => /^(1|true)$/i.test(value || ""))
) {
  throw new Error("CI/强制模式缺少 TEST_DATABASE_URL 或 DATABASE_URL，拒绝跳过 PostgreSQL 资金测试");
}

async function harness(t, options = {}) {
  if (!databaseUrl) {
    t.skip("需要 TEST_DATABASE_URL 或 DATABASE_URL 才能运行 PostgreSQL 集成测试");
    return null;
  }
  const schema = `test_money_${randomUUID().replaceAll("-", "")}`;
  const administrator = new Pool({ connectionString: databaseUrl, max: 2 });
  await administrator.query(`CREATE SCHEMA ${schema}`);
  const config = loadConfig({
    databaseUrl,
    databaseSchema: schema,
    databasePoolMax: 10,
    ownerTelegramId: "990000000001",
    welcomeCreditsMicros: options.welcomeCreditsMicros ?? 1_000_000,
    ownerCreditsMicros: options.ownerCreditsMicros ?? 100_000_000,
    telegramToken: "123456:test-token",
    mockProviders: true,
  });
  const store = await new PostgresStore(config).init();
  t.after(async () => {
    await store.close();
    await administrator.query(`DROP SCHEMA ${schema} CASCADE`);
    await administrator.end();
  });
  return { config, schema, store };
}

function successfulPayment(userId, pack = TOPUP_PACKS[0], chargeId = `charge-${randomUUID()}`) {
  return {
    invoice_payload: JSON.stringify({
      v: 1,
      type: "topup",
      packId: pack.id,
      userId: String(userId),
      nonce: randomUUID().slice(0, 8),
    }),
    currency: "XTR",
    total_amount: pack.stars,
    telegram_payment_charge_id: chargeId,
    provider_payment_charge_id: "",
  };
}

function fixedGateway({ inputTokens = 0, outputTokens = 0, error = null, delayMs = 0 } = {}) {
  let calls = 0;
  return {
    get calls() { return calls; },
    isConfigured() { return true; },
    async complete({ product }) {
      calls += 1;
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (error) throw error;
      return {
        text: "ok",
        model: product.model,
        usage: { inputTokens, outputTokens },
      };
    },
  };
}

test("PostgreSQL：同一 Telegram 交易并发提交 50 次只入账一次", async (t) => {
  const context = await harness(t);
  if (!context) return;
  const { store } = context;
  const user = await store.ensureUser({ id: "990000000101", first_name: "Concurrent Pay" });
  const pack = TOPUP_PACKS[0];
  const before = user.balanceMicros;
  const payment = successfulPayment(user.id, pack);

  const results = await Promise.all(
    Array.from({ length: 50 }, () => store.applyTelegramPayment(user.id, payment, pack)),
  );
  assert.equal(results.filter((item) => item.duplicate === false).length, 1);
  assert.equal(results.filter((item) => item.duplicate === true).length, 49);

  const counts = await store.pool.query(
    `SELECT
       (SELECT COUNT(*)::INT FROM payments WHERE telegram_charge_id=$1) AS payments,
       (SELECT COUNT(*)::INT FROM balance_ledger WHERE user_id=$2 AND type='telegram_stars_topup') AS topup_ledger`,
    [payment.telegram_payment_charge_id, user.id],
  );
  assert.deepEqual(counts.rows[0], { payments: 1, topup_ledger: 1 });
  assert.equal((await store.getUser(user.id)).balanceMicros, before + pack.creditsMicros);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("PostgreSQL：支付参数攻击、伪造成功通知和仅预结账都不会入账", async (t) => {
  const context = await harness(t);
  if (!context) return;
  const { config, store } = context;
  const first = await store.ensureUser({ id: "990000000201", first_name: "Pay A" });
  const second = await store.ensureUser({ id: "990000000202", first_name: "Pay B" });
  const pack = TOPUP_PACKS[0];
  const base = successfulPayment(first.id, pack);

  const attacks = [
    [{ ...base, invoice_payload: successfulPayment(second.id, pack).invoice_payload }, pack, "PAYMENT_ORDER_MISMATCH"],
    [{ ...base, currency: "USD" }, pack, "INVALID_PAYMENT_CURRENCY"],
    [{ ...base, total_amount: pack.stars + 1 }, pack, "INVALID_PAYMENT_AMOUNT"],
    [successfulPayment(first.id, { id: "missing", stars: 1, creditsMicros: 1 }), { id: "missing", stars: 1, creditsMicros: 1 }, "INVALID_PAYMENT_PACK"],
    [{ ...base, telegram_payment_charge_id: "" }, pack, "INVALID_PAYMENT_CHARGE_ID"],
  ];
  for (const [payment, attackedPack, code] of attacks) {
    await assert.rejects(
      () => store.applyTelegramPayment(first.id, payment, attackedPack),
      (error) => error.code === code,
    );
  }

  const valid = successfulPayment(first.id, pack, "shared-charge");
  await store.applyTelegramPayment(first.id, valid, pack);
  await assert.rejects(
    () => store.applyTelegramPayment(second.id, successfulPayment(second.id, pack, "shared-charge"), pack),
    (error) => error.code === "PAYMENT_CHARGE_REUSED",
  );

  const telegramCalls = [];
  const telegram = {
    async call(method, payload) {
      telegramCalls.push({ method, payload });
      return true;
    },
  };
  const bot = new BotService({ config, store, billing: {}, telegram });
  const beforePreCheckout = await store.pool.query("SELECT COUNT(*)::INT AS count FROM payments");
  await bot.handlePreCheckout({
    id: "precheckout-only",
    from: { id: Number(second.id) },
    invoice_payload: successfulPayment(second.id, pack).invoice_payload,
    currency: "XTR",
    total_amount: pack.stars,
  });
  assert.equal(telegramCalls.at(-1).method, "answerPreCheckoutQuery");
  assert.equal(telegramCalls.at(-1).payload.ok, true);
  assert.equal((await store.pool.query("SELECT COUNT(*)::INT AS count FROM payments")).rows[0].count, beforePreCheckout.rows[0].count);

  await bot.handleSuccessfulPayment(
    {
      chat: { id: Number(second.id) },
      message_id: 1,
      successful_payment: { ...successfulPayment(second.id, pack), currency: "EUR" },
    },
    second,
  );
  assert.equal((await store.pool.query("SELECT COUNT(*)::INT AS count FROM payments")).rows[0].count, beforePreCheckout.rows[0].count);
});

test("PostgreSQL：余额等于最低费、零余额、超额实际费用和上游失败边界", async (t) => {
  const context = await harness(t, { welcomeCreditsMicros: 1_000 });
  if (!context) return;
  const { store } = context;

  const exact = await store.ensureUser({ id: "990000000301", first_name: "Exact" });
  const exactGateway = fixedGateway();
  const exactResult = await new BillingService({ store, gateway: exactGateway }).complete({
    userId: exact.id,
    productId: "deepseek-v4-flash",
    messages: [{ role: "user", content: "exact" }],
    maxOutputTokens: 0,
  });
  assert.equal(exactResult.usage.costMicros, 1_000);
  assert.equal(exactResult.balanceMicros, 0);

  const zero = await store.ensureUser({ id: "990000000302", first_name: "Zero" });
  await store.adjustBalance(zero.id, -1_000, { note: "set zero" });
  const zeroGateway = fixedGateway();
  await assert.rejects(
    () => new BillingService({ store, gateway: zeroGateway }).complete({
      userId: zero.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "zero" }],
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(zeroGateway.calls, 0);

  const over = await store.ensureUser({ id: "990000000303", first_name: "Over" });
  const overGateway = fixedGateway({ inputTokens: 2_000 });
  await assert.rejects(
    () => new BillingService({ store, gateway: overGateway }).complete({
      userId: over.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "over" }],
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(overGateway.calls, 0);
  assert.equal((await store.getUser(over.id)).balanceMicros, 1_000);
  const overUsage = await store.pool.query(
    "SELECT COUNT(*)::INT AS count FROM usage_records WHERE user_id=$1",
    [over.id],
  );
  assert.equal(overUsage.rows[0].count, 0);

  const failed = await store.ensureUser({ id: "990000000304", first_name: "Failed" });
  const failedBefore = failed.balanceMicros;
  const upstreamError = new Error("upstream unavailable");
  await assert.rejects(
    () => new BillingService({ store, gateway: fixedGateway({ error: upstreamError }) }).complete({
      userId: failed.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "fail" }],
      maxOutputTokens: 0,
    }),
    upstreamError,
  );
  assert.equal((await store.getUser(failed.id)).balanceMicros, failedBefore);
  const failedUsage = await store.pool.query(
    "SELECT billing_status,cost_micros FROM usage_records WHERE user_id=$1",
    [failed.id],
  );
  assert.deepEqual(failedUsage.rows[0], { billing_status: "failed", cost_micros: "0" });

  for (const userId of [exact.id, zero.id, over.id, failed.id]) {
    assert.equal((await store.getBalanceAudit(userId)).differenceMicros, 0);
  }
});

test("PostgreSQL：Agent 最大预算预授权、部分失败结算与余额下界一致", async (t) => {
  const context = await harness(t, { welcomeCreditsMicros: 10_000 });
  if (!context) return;
  const { store } = context;
  const billingConfig = {
    agent: { maxCostUsd: 0.001 },
    pricing: { usdCny: 2, textMarkup: 1.5 },
  };

  const success = await store.ensureUser({ id: "990000000351", first_name: "Agent Success" });
  const successGateway = fixedGateway({ inputTokens: 200, outputTokens: 100 });
  successGateway.config = billingConfig;
  const successResult = await new BillingService({ store, gateway: successGateway }).complete({
    userId: success.id,
    productId: "deepseek-v4-flash",
    messages: [{ role: "user", content: "agent success" }],
    maxOutputTokens: 100,
    agent: true,
  });
  assert.equal(successResult.usage.costMicros, 1_200);
  assert.equal(successResult.balanceMicros, 8_800);

  const partial = await store.ensureUser({ id: "990000000352", first_name: "Agent Partial" });
  const partialError = Object.assign(new Error("partial upstream failure"), {
    usage: { prompt_tokens: 200, completion_tokens: 100 },
  });
  const partialGateway = fixedGateway({ error: partialError });
  partialGateway.config = billingConfig;
  await assert.rejects(
    () => new BillingService({ store, gateway: partialGateway }).complete({
      userId: partial.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "agent partial" }],
      maxOutputTokens: 100,
      agent: true,
    }),
    partialError,
  );
  const partialUsage = await store.pool.query(
    "SELECT billing_status,success,cost_micros FROM usage_records WHERE user_id=$1",
    [partial.id],
  );
  assert.deepEqual(partialUsage.rows[0], {
    billing_status: "failed",
    success: false,
    cost_micros: "1200",
  });
  assert.equal((await store.getUser(partial.id)).balanceMicros, 8_800);

  const denied = await store.ensureUser({ id: "990000000353", first_name: "Agent Denied" });
  const deniedGateway = fixedGateway();
  deniedGateway.config = {
    agent: { maxCostUsd: 0.004 },
    pricing: { usdCny: 2, textMarkup: 1.5 },
  };
  await assert.rejects(
    () => new BillingService({ store, gateway: deniedGateway }).complete({
      userId: denied.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "agent denied" }],
      maxOutputTokens: 100,
      agent: true,
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(deniedGateway.calls, 0);
  assert.equal((await store.getUser(denied.id)).balanceMicros, 10_000);

  for (const userId of [success.id, partial.id, denied.id]) {
    assert.equal((await store.getBalanceAudit(userId)).differenceMicros, 0);
  }
});

test("PostgreSQL：十个独立计费实例并发消费仍受数据库余额锁约束", async (t) => {
  const context = await harness(t, { welcomeCreditsMicros: 3_000 });
  if (!context) return;
  const { config, store } = context;
  const user = await store.ensureUser({ id: "990000000401", first_name: "Concurrent Usage" });
  const gateways = Array.from({ length: 10 }, () => fixedGateway({ delayMs: 20 }));
  const stores = Array.from({ length: 10 }, () => new PostgresStore({ ...config, databasePoolMax: 2 }));
  const services = stores.map((instance, index) => new BillingService({ store: instance, gateway: gateways[index] }));
  try {
    const results = await Promise.allSettled(services.map((service, index) => service.complete({
      userId: user.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: `request-${index}` }],
      maxOutputTokens: 0,
    })));
    assert.equal(results.filter((item) => item.status === "fulfilled").length, 3);
    assert.equal(results.filter((item) => item.status === "rejected" && item.reason?.code === "INSUFFICIENT_BALANCE").length, 7);
    assert.equal(gateways.reduce((sum, gateway) => sum + gateway.calls, 0), 3);
  } finally {
    await Promise.all(stores.map((instance) => instance.close()));
  }
  const usage = await store.pool.query(
    "SELECT COUNT(*)::INT AS count FROM usage_records WHERE user_id=$1 AND billing_status='succeeded'",
    [user.id],
  );
  assert.equal(usage.rows[0].count, 3);
  assert.equal((await store.getUser(user.id)).balanceMicros, 0);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("PostgreSQL：资金写入中途失败时用户、用量和账本整体回滚", async (t) => {
  const context = await harness(t);
  if (!context) return;
  const { store } = context;
  const user = await store.ensureUser({ id: "990000000501", first_name: "Rollback" });
  const before = await store.pool.query(
    `SELECT u.balance_micros,
       (SELECT COUNT(*)::INT FROM usage_records WHERE user_id=u.telegram_id) AS usage,
       (SELECT COUNT(*)::INT FROM balance_ledger WHERE user_id=u.telegram_id) AS ledger
     FROM users u WHERE telegram_id=$1`,
    [user.id],
  );
  await store.pool.query(`
    CREATE FUNCTION reject_usage_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.type = 'usage_charge' THEN RAISE EXCEPTION 'forced ledger failure'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER reject_usage_ledger_trigger BEFORE INSERT ON balance_ledger
    FOR EACH ROW EXECUTE FUNCTION reject_usage_ledger()
  `);
  await assert.rejects(
    () => store.recordUsage(user.id, {
      productId: "deepseek-v4-flash",
      provider: "deepseek",
      model: "deepseek-v4-flash",
      inputTokens: 1,
      outputTokens: 1,
      costMicros: 2_000,
      success: true,
    }),
    /forced ledger failure/,
  );
  const after = await store.pool.query(
    `SELECT u.balance_micros,
       (SELECT COUNT(*)::INT FROM usage_records WHERE user_id=u.telegram_id) AS usage,
       (SELECT COUNT(*)::INT FROM balance_ledger WHERE user_id=u.telegram_id) AS ledger
     FROM users u WHERE telegram_id=$1`,
    [user.id],
  );
  assert.deepEqual(after.rows[0], before.rows[0]);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("PostgreSQL：退款并发、失败重试、负余额规则和账本不变量", async (t) => {
  const context = await harness(t, { welcomeCreditsMicros: 0 });
  if (!context) return;
  const { store } = context;
  const user = await store.ensureUser({ id: "990000000601", first_name: "Refund" });
  const pack = TOPUP_PACKS[0];
  const paid = await store.applyTelegramPayment(user.id, successfulPayment(user.id, pack), pack);
  await store.recordUsage(user.id, {
    productId: "deepseek-v4-flash",
    provider: "deepseek",
    model: "deepseek-v4-flash",
    inputTokens: 3_000_000,
    outputTokens: 0,
    costMicros: 6_000_000,
    success: true,
  });
  assert.equal((await store.getUser(user.id)).balanceMicros, -1_000_000);

  let refundCalls = 0;
  const telegram = {
    async refundStarPayment(refundUserId, chargeId) {
      refundCalls += 1;
      assert.equal(refundUserId, user.id);
      assert.equal(chargeId, paid.payment.telegramChargeId);
      await new Promise((resolve) => setTimeout(resolve, 25));
      return true;
    },
  };
  const concurrent = await Promise.all(
    Array.from({ length: 20 }, () => refundTelegramPayment({
      store,
      telegram,
      paymentId: paid.payment.id,
      actorId: user.id,
    })),
  );
  assert.equal(refundCalls, 1);
  assert.equal(
    concurrent.filter((item) => item.duplicate === false && item.refund.status === "completed").length,
    1,
  );
  assert.ok(concurrent.every((item) =>
    item.refund.status === "pending" || item.refund.status === "completed"));
  assert.equal((await store.getUser(user.id)).balanceMicros, -6_000_000);
  const duplicate = await refundTelegramPayment({ store, telegram, paymentId: paid.payment.id, actorId: user.id });
  assert.equal(duplicate.duplicate, true);
  assert.equal(refundCalls, 1);

  const refundCounts = await store.pool.query(
    `SELECT
       (SELECT COUNT(*)::INT FROM payment_refunds WHERE payment_id=$1) AS refunds,
       (SELECT COUNT(*)::INT FROM balance_ledger WHERE payment_id=$1 AND type='telegram_stars_refund') AS refund_ledger,
       (SELECT status FROM payments WHERE id=$1) AS payment_status`,
    [paid.payment.id],
  );
  assert.deepEqual(refundCounts.rows[0], { refunds: 1, refund_ledger: 1, payment_status: "refunded" });

  const secondPaid = await store.applyTelegramPayment(user.id, successfulPayment(user.id, pack), pack);
  const balanceBeforeFailedRefund = (await store.getUser(user.id)).balanceMicros;
  const failingTelegram = { async refundStarPayment() { throw new Error("Telegram unavailable"); } };
  await assert.rejects(
    () => refundTelegramPayment({ store, telegram: failingTelegram, paymentId: secondPaid.payment.id, actorId: user.id }),
    /Telegram unavailable/,
  );
  assert.equal((await store.getUser(user.id)).balanceMicros, balanceBeforeFailedRefund);
  const failedState = await store.pool.query(
    `SELECT p.status AS payment_status,r.status AS refund_status
     FROM payments p JOIN payment_refunds r ON r.payment_id=p.id WHERE p.id=$1`,
    [secondPaid.payment.id],
  );
  assert.deepEqual(failedState.rows[0], { payment_status: "refund_failed", refund_status: "failed" });
  await refundTelegramPayment({
    store,
    telegram: { async refundStarPayment() { return true; } },
    paymentId: secondPaid.payment.id,
    actorId: user.id,
  });

  const audit = await store.getBalanceAudit(user.id);
  assert.equal(audit.differenceMicros, 0);
  const components = await store.pool.query(
    `SELECT
       COALESCE(SUM(amount_micros) FILTER (WHERE type='welcome_credit'),0) AS initial,
       COALESCE(SUM(amount_micros) FILTER (WHERE type='telegram_stars_topup'),0) AS topups,
       COALESCE(SUM(amount_micros) FILTER (WHERE type='admin_adjustment'),0) AS adjustments,
       COALESCE(SUM(amount_micros) FILTER (WHERE type LIKE 'usage_%'),0) AS usage,
       COALESCE(SUM(amount_micros) FILTER (WHERE type='telegram_stars_refund'),0) AS refunds
     FROM balance_ledger WHERE user_id=$1`,
    [user.id],
  );
  const expected = Object.values(components.rows[0]).reduce((sum, value) => sum + Number(value), 0);
  assert.equal(audit.balanceMicros, expected);
});
