import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { BillingService } from "../src/billing.mjs";
import { Store } from "../src/store.mjs";

function options(name, welcomeCreditsMicros = 10_000) {
  return {
    dataPath: resolve("data", `test-agent-money-${name}-${process.pid}.json`),
    ownerTelegramId: "42",
    ownerCreditsMicros: 100_000,
    welcomeCreditsMicros,
    providers: {
      deepseek: { model: "deepseek-v4-flash" },
      anthropic: { model: "claude-sonnet-4.6" },
      openai: { model: "gpt-5.4-mini" },
    },
  };
}

async function harness(context, name, welcomeCreditsMicros) {
  const config = options(name, welcomeCreditsMicros);
  context.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const user = await store.ensureUser({ id: `agent-${name}`, first_name: "Agent user" });
  return { store, user };
}

function fixedGateway(store, {
  maxCostUsd = 0.001,
  usdCny = 2,
  textMarkup = 1.5,
  inputTokens = 200,
  outputTokens = 100,
  error = null,
} = {}) {
  let calls = 0;
  let observedBalanceMicros = null;
  return {
    config: {
      agent: { maxCostUsd },
      pricing: { usdCny, textMarkup },
    },
    get calls() { return calls; },
    get observedBalanceMicros() { return observedBalanceMicros; },
    isConfigured() { return true; },
    async complete({ product, userId }) {
      calls += 1;
      observedBalanceMicros = (await store.getUser(userId)).balanceMicros;
      if (error) throw error;
      return {
        text: "ok",
        provider: "ofox",
        model: product.model,
        usage: { inputTokens, outputTokens },
      };
    },
  };
}

test("Agent calls reserve the configured maximum budget and refund the unused amount", async (context) => {
  const { store, user } = await harness(context, "success");
  const gateway = fixedGateway(store);
  const result = await new BillingService({ store, gateway }).complete({
    userId: user.id,
    productId: "deepseek-v4-flash",
    messages: [{ role: "user", content: "run an agent" }],
    maxOutputTokens: 100,
    agent: true,
  });

  assert.equal(gateway.calls, 1);
  assert.equal(gateway.observedBalanceMicros, 7_000);
  assert.equal(result.usage.costMicros, 1_200);
  assert.equal(result.usage.billingStatus, "succeeded");
  assert.equal(result.balanceMicros, 8_800);
  assert.deepEqual(
    store.state.ledger
      .filter((item) => item.usageId === result.usage.id)
      .map((item) => [item.type, item.amountMicros]),
    [
      ["usage_reservation", -3_000],
      ["usage_reservation_release", 1_800],
    ],
  );
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("Text calls authorize their input and output token ceiling before going upstream", async (context) => {
  const { store, user } = await harness(context, "text-ceiling");
  const gateway = fixedGateway(store);
  const result = await new BillingService({ store, gateway }).complete({
    userId: user.id,
    productId: "deepseek-v4-flash",
    messages: [{ role: "user", content: "bounded text" }],
    maxOutputTokens: 100,
  });
  assert.equal(gateway.calls, 1);
  assert.ok(gateway.observedBalanceMicros < 9_000);
  assert.equal(result.usage.costMicros, 1_200);
  assert.equal(result.balanceMicros, 8_800);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);

  const { store: deniedStore, user: deniedUser } = await harness(context, "text-denied");
  const deniedGateway = fixedGateway(deniedStore);
  await assert.rejects(
    () => new BillingService({ store: deniedStore, gateway: deniedGateway }).complete({
      userId: deniedUser.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "large output ceiling" }],
      maxOutputTokens: 1_400,
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(deniedGateway.calls, 0);
  assert.equal((await deniedStore.getUser(deniedUser.id)).balanceMicros, 10_000);
});

test("Agent calls with insufficient authorization funds fail before the upstream request", async (context) => {
  const { store, user } = await harness(context, "insufficient");
  const gateway = fixedGateway(store, { maxCostUsd: 0.004 });
  await assert.rejects(
    () => new BillingService({ store, gateway }).complete({
      userId: user.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "too expensive" }],
      maxOutputTokens: 100,
      agent: true,
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE",
  );
  assert.equal(gateway.calls, 0);
  assert.equal((await store.getUser(user.id)).balanceMicros, 10_000);
  assert.equal(store.state.usage.length, 0);
});

test("Upstream failures carrying usage settle a charged failed record", async (context) => {
  const { store, user } = await harness(context, "partial-failure");
  const upstreamError = Object.assign(new Error("upstream disconnected"), {
    usage: { prompt_tokens: 200, completion_tokens: 100 },
  });
  const gateway = fixedGateway(store, { error: upstreamError });
  await assert.rejects(
    () => new BillingService({ store, gateway }).complete({
      userId: user.id,
      productId: "deepseek-v4-flash",
      messages: [{ role: "user", content: "partial" }],
      maxOutputTokens: 100,
      agent: true,
    }),
    (error) => error === upstreamError,
  );

  assert.equal(gateway.calls, 1);
  const [usage] = store.state.usage;
  assert.equal(usage.billingStatus, "failed");
  assert.equal(usage.success, false);
  assert.equal(usage.costMicros, 1_200);
  assert.equal((await store.getUser(user.id)).balanceMicros, 8_800);
  assert.deepEqual(
    store.state.ledger
      .filter((item) => item.usageId === usage.id)
      .map((item) => [item.type, item.amountMicros]),
    [
      ["usage_reservation", -3_000],
      ["usage_reservation_release", 1_800],
    ],
  );
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("Usage finalization never overdraws and a rejected settlement leaves the reservation recoverable", async (context) => {
  const { store, user } = await harness(context, "overrun", 1_000);
  const reservation = await store.reserveUsage(user.id, {
    productId: "deepseek-v4-flash",
    provider: "ofox",
    model: "deepseek/deepseek-v4-flash",
    minimumChargeMicros: 1_000,
    source: "api",
  });
  await assert.rejects(
    () => store.finalizeUsage(reservation.reservationId, {
      provider: "ofox",
      model: "deepseek/deepseek-v4-flash",
      inputTokens: 1_000,
      outputTokens: 0,
      costMicros: 2_000,
      success: true,
    }),
    (error) => error.code === "INSUFFICIENT_BALANCE_FINALIZATION",
  );
  assert.equal((await store.getUser(user.id)).balanceMicros, 0);
  assert.equal(store.state.usage[0].billingStatus, "reserved");

  await store.failUsage(reservation.reservationId, { reason: "manual recovery" });
  await store.failUsage(reservation.reservationId, { reason: "retry" });
  assert.equal((await store.getUser(user.id)).balanceMicros, 1_000);
  assert.equal(
    store.state.ledger.filter((item) =>
      item.usageId === reservation.reservationId && item.type === "usage_reservation_release").length,
    1,
  );
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});
