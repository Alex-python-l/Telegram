import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig } from "../src/config.mjs";
import { PostgresStore } from "../src/postgres-store.mjs";

function sourceSummary(state) {
  const users = Object.values(state.users || {});
  const usage = state.usage || [];
  return {
    users: users.length,
    products: (state.products || []).length,
    api_keys: users.reduce((sum, user) => sum + (user.apiKeys || []).length, 0),
    usage: usage.length,
    payments: (state.payments || []).length,
    ledger: (state.ledger || []).length + usage.filter((item) => Number(item.costMicros) > 0).length,
    provider_checks: Object.keys(state.providerChecks || {}).length,
    total_balance_micros: users.reduce((sum, user) => sum + Number(user.balanceMicros || 0), 0),
  };
}

function assertSummary(expected, actual) {
  for (const [key, value] of Object.entries(expected)) {
    if (Number(actual[key]) !== Number(value)) {
      throw new Error(`迁移校验失败：${key} 预期 ${value}，实际 ${actual[key]}`);
    }
  }
}

const config = loadConfig();
if (!config.databaseUrl) throw new Error("缺少 DATABASE_URL");
const sourcePath = resolve(process.argv[2] || config.dataPath);
const state = JSON.parse(await readFile(sourcePath, "utf8"));
const expected = sourceSummary(state);
const store = await new PostgresStore(config).init();

try {
  const actual = await store.importLegacyState(state);
  assertSummary(expected, actual);
  console.log(JSON.stringify({ ok: true, source: sourcePath, counts: actual }));
} finally {
  await store.close();
}
