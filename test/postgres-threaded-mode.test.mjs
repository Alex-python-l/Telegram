import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import pg from "pg";
import { loadConfig } from "../src/config.mjs";
import { PostgresStore } from "../src/postgres-store.mjs";

const { Pool } = pg;
const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
if (
  !databaseUrl &&
  [process.env.CI, process.env.REQUIRE_POSTGRES_TESTS].some((value) => /^(1|true)$/i.test(value || ""))
) {
  throw new Error("CI/required mode needs TEST_DATABASE_URL or DATABASE_URL for Topic tests");
}

async function harness(t) {
  if (!databaseUrl) {
    t.skip("TEST_DATABASE_URL or DATABASE_URL is required for PostgreSQL Topic tests");
    return null;
  }
  const schema = `test_topics_${randomUUID().replaceAll("-", "")}`;
  const administrator = new Pool({ connectionString: databaseUrl, max: 2 });
  await administrator.query(`CREATE SCHEMA ${schema}`);
  const config = loadConfig({
    databaseUrl,
    databaseSchema: schema,
    databasePoolMax: 10,
    ownerTelegramId: "990000000001",
    ownerCreditsMicros: 10_000_000,
    telegramToken: "123456:test_threaded_postgres_token",
    mockProviders: true,
  });
  const store = await new PostgresStore(config).init();
  t.after(async () => {
    await store.close();
    await administrator.query(`DROP SCHEMA ${schema} CASCADE`);
    await administrator.end();
  });
  return { store };
}

test("PostgreSQL migration and Store isolate conversation history by private-chat Topic", async (t) => {
  const context = await harness(t);
  if (!context) return;
  const { store } = context;
  const user = await store.ensureUser({ id: "990000000401", first_name: "Topic User" });
  const productId = user.selectedProductId;

  await store.appendConversationTurn(user.id, productId, "general", "general-answer", 16, 0);
  await store.appendConversationTurn(user.id, productId, "alpha", "alpha-answer", 16, 101);
  await store.appendConversationTurn(user.id, productId, "beta", "beta-answer", 16, 202);
  await Promise.all([
    store.appendConversationTurn(user.id, productId, "gamma-1", "gamma-answer-1", 16, 303),
    store.appendConversationTurn(user.id, productId, "gamma-2", "gamma-answer-2", 16, 303),
  ]);

  assert.deepEqual(await store.getConversation(user.id, productId, 16, 0), [
    { role: "user", content: "general" },
    { role: "assistant", content: "general-answer" },
  ]);
  assert.deepEqual(await store.getConversation(user.id, productId, 16, 101), [
    { role: "user", content: "alpha" },
    { role: "assistant", content: "alpha-answer" },
  ]);
  assert.deepEqual(await store.getConversation(user.id, productId, 16, 202), [
    { role: "user", content: "beta" },
    { role: "assistant", content: "beta-answer" },
  ]);
  assert.equal((await store.getConversation(user.id, productId, 16, 303)).length, 4);

  const sessions = await store.pool.query(
    `SELECT message_thread_id,COUNT(*)::INT AS count
     FROM conversation_sessions WHERE user_id=$1
     GROUP BY message_thread_id ORDER BY message_thread_id`,
    [String(user.id)],
  );
  assert.deepEqual(
    sessions.rows.map((row) => [Number(row.message_thread_id), row.count]),
    [[0, 1], [101, 1], [202, 1], [303, 1]],
  );
  assert.equal(
    Number((await store.pool.query("SELECT COUNT(*) FROM schema_migrations WHERE version=4")).rows[0].count),
    1,
  );

  await store.clearConversations(user.id, 101);
  assert.deepEqual(await store.getConversation(user.id, productId, 16, 101), []);
  assert.equal((await store.getConversation(user.id, productId, 16, 202)).length, 2);
  assert.equal((await store.getConversation(user.id, productId, 16, 0)).length, 2);

  await store.clearConversations(user.id);
  assert.equal(
    Number((await store.pool.query("SELECT COUNT(*) FROM conversation_sessions WHERE user_id=$1", [String(user.id)])).rows[0].count),
    0,
  );
});

test("PostgreSQL v3 to v4 upgrade preserves existing All Messages history", async (t) => {
  if (!databaseUrl) {
    t.skip("TEST_DATABASE_URL or DATABASE_URL is required for PostgreSQL Topic migration tests");
    return;
  }
  const schema = `test_topics_upgrade_${randomUUID().replaceAll("-", "")}`;
  const administrator = new Pool({ connectionString: databaseUrl, max: 2 });
  await administrator.query(`CREATE SCHEMA ${schema}`);
  let legacyPool = new Pool({
    connectionString: databaseUrl,
    options: `-c search_path=${schema}`,
    max: 2,
  });
  let store;
  t.after(async () => {
    if (store) await store.close();
    if (legacyPool) await legacyPool.end();
    await administrator.query(`DROP SCHEMA ${schema} CASCADE`);
    await administrator.end();
  });

  for (const file of ["001_initial.sql", "002_money_safety.sql", "003_ofox_multimodel.sql"]) {
    await legacyPool.query(await readFile(resolve("migrations", file), "utf8"));
  }
  const userId = "990000000402";
  const productId = "legacy-topic-product";
  const sessionId = randomUUID();
  await legacyPool.query(
    `INSERT INTO products(id,provider,name,short_name,model,icon)
     VALUES ($1,'deepseek','Legacy Topic Product','Legacy','legacy-model','AI')`,
    [productId],
  );
  await legacyPool.query(
    `INSERT INTO users(telegram_id,first_name,selected_product_id)
     VALUES ($1,'Legacy Topic User',$2)`,
    [userId, productId],
  );
  await legacyPool.query(
    `INSERT INTO conversation_sessions(id,user_id,product_id) VALUES ($1,$2,$3)`,
    [sessionId, userId, productId],
  );
  await legacyPool.query(
    `INSERT INTO conversation_messages(session_id,role,content)
     VALUES ($1,'user','before-upgrade'),($1,'assistant','preserved-answer')`,
    [sessionId],
  );
  await legacyPool.end();
  legacyPool = null;

  const config = loadConfig({
    databaseUrl,
    databaseSchema: schema,
    databasePoolMax: 5,
    ownerTelegramId: "990000000001",
    ownerCreditsMicros: 10_000_000,
    telegramToken: "123456:test_threaded_upgrade_token",
    mockProviders: true,
  });
  store = await new PostgresStore(config).init();

  assert.deepEqual(await store.getConversation(userId, productId, 16, 0), [
    { role: "user", content: "before-upgrade" },
    { role: "assistant", content: "preserved-answer" },
  ]);
  const migrated = await store.pool.query(
    "SELECT message_thread_id FROM conversation_sessions WHERE id=$1",
    [sessionId],
  );
  assert.equal(Number(migrated.rows[0].message_thread_id), 0);
  assert.equal(
    Number((await store.pool.query("SELECT COUNT(*) FROM schema_migrations WHERE version=4")).rows[0].count),
    1,
  );
});
