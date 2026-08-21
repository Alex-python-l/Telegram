import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import pg from "pg";
import { PostgresStore } from "../src/postgres-store.mjs";
import { Store } from "../src/store.mjs";

const { Pool } = pg;
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";

function config(name) {
  return {
    dataPath: resolve("data", `test-ofox-${name}-${process.pid}.json`),
    ownerTelegramId: "42",
    ownerCreditsMicros: 100_000,
    welcomeCreditsMicros: 10_000,
    providers: {
      deepseek: { model: "deepseek-v4-flash" },
      anthropic: { model: "claude-sonnet-4.6" },
      openai: { model: "gpt-5.4-mini" },
    },
  };
}

async function harness(context, name) {
  const options = config(name);
  context.after(() => unlink(options.dataPath).catch(() => undefined));
  const store = await new Store(options).init();
  const user = await store.ensureUser({ id: "7", first_name: "Video user" });
  const apiKey = await store.createApiKey(user.id, "video");
  return { store, user, apiKey };
}

test("JSON Store defaults to English and validates persisted locale", async (context) => {
  const { store, user } = await harness(context, "locale");
  assert.equal(user.locale, "en");
  assert.equal((await store.setUserLocale(user.id, "zh-CN")).locale, "zh-CN");
  assert.equal((await store.getUser(user.id)).locale, "zh-CN");
  await assert.rejects(
    () => store.setUserLocale(user.id, "follow-system"),
    (error) => error.code === "INVALID_LOCALE",
  );
});

test("catalog upsert exposes multimodal metadata and preserves administrator overrides", async (context) => {
  const { store } = await harness(context, "catalog");
  const [seedance] = await store.upsertCatalogModels([{
    id: "bytedance/seedance-2.0",
    name: "Seedance 2.0",
    owned_by: "bytedance",
    output_modalities: ["video"],
    supported_parameters: ["prompt", "duration"],
    pricing: { second: "0.07" },
    context_length: 32_000,
    inputSchema: { videoAttributes: { max_duration_seconds: 12 } },
    enabled: true,
  }], { source: "ofox" });
  assert.equal(seedance.modality, "video");
  assert.equal(seedance.apiOnly, true);
  assert.equal(seedance.catalogSource, "ofox");
  assert.deepEqual(seedance.upstreamPricing, { second: "0.07" });
  assert.equal(seedance.inputSchema.videoAttributes.max_duration_seconds, 12);

  await store.updateProduct(seedance.id, { name: "Curated Seedance", featured: true });
  await store.upsertCatalogModels([{
    id: seedance.id,
    name: "Upstream renamed model",
    output_modalities: ["video"],
    pricing: { second: "0.08" },
    enabled: false,
  }], "ofox");
  const preserved = store.getProduct(seedance.id);
  assert.equal(preserved.name, "Curated Seedance");
  assert.equal(preserved.enabled, true);
  assert.deepEqual(preserved.upstreamPricing, { second: "0.08" });
  assert.deepEqual(
    store.listCatalogModels({ modality: "video", apiOnly: true }).map((item) => item.id),
    [seedance.id],
  );
});

test("video jobs reserve and settle funds once across idempotent requests and callbacks", async (context) => {
  const { store, user, apiKey } = await harness(context, "video-settlement");
  await store.upsertCatalogModels([{
    id: "bytedance/seedance-2.0",
    output_modalities: ["video"],
    enabled: true,
  }]);
  const entry = {
    apiKeyId: apiKey.record.id,
    productId: "bytedance/seedance-2.0",
    clientRequestId: "request-1",
    model: "bytedance/seedance-2.0",
    prompt: "A paper boat",
    requestSnapshot: { prompt: "A paper boat", duration: 5 },
    requestedDurationSeconds: 5,
    reservedMicros: 4_000,
  };
  const created = await store.createVideoJob(user.id, entry);
  assert.equal(created.duplicate, false);
  assert.equal(created.balanceMicros, 6_000);
  assert.equal(created.productId, entry.productId);

  const duplicate = await store.createVideoJob(user.id, entry);
  assert.equal(duplicate.id, created.id);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.balanceMicros, 6_000);

  const processing = await store.updateVideoJob(created.id, {
    upstreamId: "ofox-job-1",
    status: "in_progress",
    progress: 40,
    responseSnapshot: { status: "processing" },
  });
  assert.equal(processing.status, "processing");
  assert.equal(processing.progress, 40);
  assert.equal((await store.getVideoJobByUpstreamId("ofox-job-1")).id, created.id);
  await assert.rejects(
    () => store.updateVideoJob(created.id, { status: "pending" }),
    (error) => error.code === "INVALID_VIDEO_JOB_TRANSITION",
  );

  const completed = await store.updateVideoJob(created.id, {
    status: "completed",
    actualCostMicros: 6_000,
    videoSeconds: 5,
    outputUrl: "https://cdn.example/video.mp4",
    responseSnapshot: { status: "completed" },
  });
  assert.equal(completed.balanceMicros, 4_000);
  assert.deepEqual(completed.resultUrls, ["https://cdn.example/video.mp4"]);

  const callbackRetry = await store.updateVideoJob(created.id, {
    status: "completed",
    actualCostMicros: 6_000,
  });
  assert.equal(callbackRetry.duplicate, true);
  assert.equal(callbackRetry.balanceMicros, 4_000);
  assert.equal(
    store.state.ledger.filter((item) => item.videoJobId === created.id).length,
    2,
  );
  const dashboard = store.getDashboard(user.id);
  assert.equal(dashboard.metrics.calls, 1);
  assert.equal(dashboard.metrics.spendMicros, 6_000);
  const admin = store.getAdminOverview();
  assert.equal(admin.metrics.calls, 1);
  assert.equal(admin.metrics.revenueMicros, 6_000);
  assert.equal(admin.users.find((item) => item.id === user.id).spendMicros, 6_000);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("video reconciliation lists only linked non-terminal jobs before the cutoff", async (context) => {
  const { store, user, apiKey } = await harness(context, "video-reconciliation");
  const linked = await store.createVideoJob(user.id, {
    apiKeyId: apiKey.record.id,
    clientRequestId: "linked-job",
    model: "bytedance/seedance-2.0",
    requestSnapshot: { prompt: "linked" },
    reservedMicros: 0,
  });
  const unlinked = await store.createVideoJob(user.id, {
    apiKeyId: apiKey.record.id,
    clientRequestId: "unlinked-job",
    model: "bytedance/seedance-2.0",
    requestSnapshot: { prompt: "unlinked" },
    reservedMicros: 0,
  });
  await store.updateVideoJob(linked.id, {
    upstreamId: "linked-upstream",
    status: "processing",
  });

  const cutoff = new Date(Date.now() + 1_000).toISOString();
  assert.deepEqual(
    store.listReconcilableVideoJobs({ limit: 500, staleBefore: cutoff }).map((item) => item.id),
    [linked.id],
  );
  assert.deepEqual(
    store.listPendingVideoJobs({ limit: 100, olderThan: cutoff }).map((item) => item.id),
    [linked.id],
  );
  assert.equal(store.listReconcilableVideoJobs({ staleBefore: new Date(0) }).length, 0);
  assert.equal(store.getVideoJob(unlinked.id).upstreamId, null);
  await assert.rejects(
    async () => store.listReconcilableVideoJobs({ staleBefore: "not-a-date" }),
    (error) => error.code === "INVALID_VIDEO_STALE_BEFORE",
  );
});

test("failed video jobs fully release their reservation exactly once", async (context) => {
  const { store, user, apiKey } = await harness(context, "video-failure");
  const created = await store.createVideoJob(user.id, {
    apiKeyId: apiKey.record.id,
    clientRequestId: "request-failed",
    model: "bytedance/seedance-2.0",
    requestSnapshot: { prompt: "fail" },
    reservedMicros: 3_000,
  });
  assert.equal(created.balanceMicros, 7_000);
  const failed = await store.updateVideoJob(created.id, {
    status: "failed",
    errorMessage: "upstream unavailable",
  });
  assert.equal(failed.balanceMicros, 10_000);
  assert.equal(failed.actualCostMicros, 0);
  assert.equal((await store.updateVideoJob(created.id, { status: "failed" })).balanceMicros, 10_000);
  assert.equal(
    store.state.ledger.filter((item) => item.videoJobId === created.id && item.type === "video_reservation_release").length,
    1,
  );
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});

test("PostgreSQL catalog and video settlement stay transactional and idempotent", async (context) => {
  if (!databaseUrl) {
    context.skip("TEST_DATABASE_URL or DATABASE_URL is required for PostgreSQL integration");
    return;
  }
  const schema = `test_ofox_${randomUUID().replaceAll("-", "")}`;
  const administrator = new Pool({ connectionString: databaseUrl, max: 2 });
  await administrator.query(`CREATE SCHEMA ${schema}`);
  const options = {
    ...config("postgres"),
    databaseUrl,
    databaseSchema: schema,
    databasePoolMax: 6,
  };
  const store = new PostgresStore(options);
  context.after(async () => {
    await store.close();
    await administrator.query(`DROP SCHEMA ${schema} CASCADE`);
    await administrator.end();
  });
  await store.init();

  const user = await store.ensureUser({ id: "7001", first_name: "Postgres video" });
  assert.equal(user.locale, "en");
  assert.equal((await store.setUserLocale(user.id, "ja")).locale, "ja");
  const apiKey = await store.createApiKey(user.id, "video");
  const [product] = await store.upsertCatalogModels([{
    id: "bytedance/seedance-2.0",
    model: "bytedance/seedance-2.0",
    outputModalities: ["video"],
    enabled: true,
    inputSchema: { videoAttributes: { max_duration_seconds: 12 } },
    upstreamPricing: { output_video_per_second: "0.07" },
  }]);
  assert.equal(product.apiOnly, true);
  assert.equal(product.inputSchema.videoAttributes.max_duration_seconds, 12);

  const entry = {
    apiKeyId: apiKey.record.id,
    productId: product.id,
    clientRequestId: "postgres-idempotency",
    model: product.model,
    prompt: "A kite",
    requestSnapshot: { prompt: "A kite" },
    reservedMicros: 4_000,
  };
  const requests = await Promise.all(
    Array.from({ length: 12 }, () => store.createVideoJob(user.id, entry)),
  );
  assert.equal(new Set(requests.map((item) => item.id)).size, 1);
  assert.equal(requests.filter((item) => item.duplicate === false).length, 1);
  const job = requests[0];
  const processing = await store.updateVideoJob(job.id, {
    upstreamId: "postgres-upstream-id",
    status: "queued",
    progress: 10,
  });
  assert.equal(processing.status, "pending");
  assert.equal(processing.progress, 10);
  assert.equal((await store.getVideoJobByUpstreamId("postgres-upstream-id")).id, job.id);
  assert.deepEqual(
    (await store.listReconcilableVideoJobs({ staleBefore: new Date(Date.now() + 1_000) }))
      .map((item) => item.id),
    [job.id],
  );
  assert.deepEqual(
    (await store.listPendingVideoJobs({ olderThan: new Date(Date.now() + 1_000) }))
      .map((item) => item.id),
    [job.id],
  );
  const completed = await store.updateVideoJob(job.id, {
    status: "completed",
    actualCostMicros: 6_000,
    outputUrl: "https://cdn.example/postgres.mp4",
  });
  assert.equal(completed.balanceMicros, 4_000);
  assert.equal((await store.updateVideoJob(job.id, { status: "completed", actualCostMicros: 6_000 })).duplicate, true);
  const ledger = await store.pool.query(
    "SELECT type,amount_micros FROM balance_ledger WHERE video_job_id=$1 ORDER BY created_at",
    [job.id],
  );
  assert.deepEqual(
    ledger.rows.map((row) => ({ type: row.type, amount: Number(row.amount_micros) })),
    [
      { type: "video_reservation", amount: -4_000 },
      { type: "video_charge_adjustment", amount: -2_000 },
    ],
  );
  const dashboard = await store.getDashboard(user.id);
  assert.equal(dashboard.metrics.calls, 1);
  assert.equal(dashboard.metrics.spendMicros, 6_000);
  const admin = await store.getAdminOverview();
  assert.equal(admin.metrics.calls, 1);
  assert.equal(admin.metrics.revenueMicros, 6_000);
  assert.equal(admin.users.find((item) => item.id === user.id).spendMicros, 6_000);
  assert.equal((await store.getBalanceAudit(user.id)).differenceMicros, 0);
});
