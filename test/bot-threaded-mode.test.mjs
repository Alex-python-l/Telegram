import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { BotService } from "../bot.mjs";
import { loadConfig } from "../src/config.mjs";
import { Store } from "../src/store.mjs";

function configFor(name) {
  return loadConfig({
    projectEnvPath: resolve("test", "missing.env"),
    deepSeekEnvPath: resolve("test", "missing-secrets.env"),
    dataPath: resolve("data", `test-threaded-${name}-${process.pid}.json`),
    telegramToken: "123456:test_threaded_mode_token",
    ownerTelegramId: "42",
    ownerCreditsMicros: 10_000_000,
    welcomeCreditsMicros: 10_000_000,
    publicBaseUrl: "https://example.test/tele-api",
    channelUrl: "https://t.me/example_channel",
    mockProviders: true,
  });
}

function privateMessage({ id, text, threadId, userId = 42 }) {
  return {
    message_id: id,
    ...(threadId === undefined ? {} : { message_thread_id: threadId, is_topic_message: true }),
    text,
    chat: { id: userId, type: "private" },
    from: { id: userId, first_name: "Topic User", is_bot: false },
  };
}

function telegramDouble() {
  const calls = [];
  return {
    calls,
    async call(method, body) {
      calls.push({ method, body: structuredClone(body) });
      if (method === "sendMessage") return { message_id: calls.length };
      if (method === "answerCallbackQuery") return true;
      if (method === "sendChatAction") return true;
      throw new Error(`Unexpected Telegram method ${method}`);
    },
    async createTopupInvoiceLink() {
      return {
        link: "https://t.me/$threaded-test-invoice",
        pack: { id: "starter", stars: 50, creditsMicros: 5_000_000 },
      };
    },
  };
}

async function harness(t, name) {
  const config = configFor(name);
  t.after(() => unlink(config.dataPath).catch(() => undefined));
  const store = await new Store(config).init();
  const telegram = telegramDouble();
  const requests = [];
  const billing = {
    gateway: { isConfigured: () => true },
    async complete({ messages }) {
      requests.push(structuredClone(messages));
      const prompt = messages.at(-1)?.content || "";
      return { text: `answer:${prompt}`, balanceMicros: 1_000_000 };
    },
  };
  const service = new BotService({ config, store, billing, telegram });
  return { config, store, telegram, requests, service };
}

test("sendText keeps every chunk in its Topic and omits thread id for All Messages", async () => {
  const telegram = telegramDouble();
  const service = new BotService({ config: configFor("chunks"), store: {}, billing: {}, telegram });

  await service.sendText(42, "x".repeat(5_000), {
    messageThreadId: 9001,
    replyTo: 77,
    replyMarkup: { inline_keyboard: [[{ text: "OK", callback_data: "ok" }]] },
  });
  const topicSends = telegram.calls.filter(({ method }) => method === "sendMessage");
  assert.equal(topicSends.length, 2);
  assert.deepEqual(topicSends.map(({ body }) => body.message_thread_id), [9001, 9001]);
  assert.equal(topicSends[0].body.reply_parameters.message_id, 77);
  assert.equal(topicSends[1].body.reply_markup.inline_keyboard[0][0].text, "OK");

  await service.sendText(42, "ordinary private chat", { messageThreadId: 0 });
  const ordinary = telegram.calls.at(-1).body;
  assert.equal(Object.hasOwn(ordinary, "message_thread_id"), false);
});

test("AI history is isolated by user and private-chat Topic while All Messages stays compatible", async (t) => {
  const { store, telegram, requests, service } = await harness(t, "history");

  await service.receiveUpdate({ update_id: 1, message: privateMessage({ id: 1, text: "alpha", threadId: 101 }) });
  await service.receiveUpdate({ update_id: 2, message: privateMessage({ id: 2, text: "beta", threadId: 202 }) });
  await service.receiveUpdate({ update_id: 3, message: privateMessage({ id: 3, text: "alpha-2", threadId: 101 }) });
  await service.receiveUpdate({ update_id: 4, message: privateMessage({ id: 4, text: "general" }) });

  assert.equal(requests.length, 4);
  assert.deepEqual(requests[0], [{ role: "user", content: "alpha" }]);
  assert.deepEqual(requests[1], [{ role: "user", content: "beta" }]);
  assert.ok(requests[2].some(({ content }) => content === "alpha"));
  assert.ok(requests[2].every(({ content }) => content !== "beta"));
  assert.deepEqual(requests[3], [{ role: "user", content: "general" }]);

  const actions = telegram.calls.filter(({ method }) => method === "sendChatAction");
  assert.deepEqual(
    actions.map(({ body }) => body.message_thread_id ?? null),
    [101, 202, 101, null],
  );
  const replies = telegram.calls.filter(({ method }) => method === "sendMessage");
  assert.deepEqual(
    replies.map(({ body }) => body.message_thread_id ?? null),
    [101, 202, 101, null],
  );

  await service.receiveUpdate({ update_id: 5, message: privateMessage({ id: 5, text: "/clear", threadId: 101 }) });
  assert.deepEqual(await store.getConversation("42", "deepseek-v4-flash", 16, 101), []);
  assert.notDeepEqual(await store.getConversation("42", "deepseek-v4-flash", 16, 202), []);
  assert.notDeepEqual(await store.getConversation("42", "deepseek-v4-flash", 16, 0), []);
  assert.equal(telegram.calls.at(-1).body.message_thread_id, 101);
});

test("/start and button callbacks reply inside the originating Topic; legacy private chat remains unchanged", async (t) => {
  const { telegram, service } = await harness(t, "commands");
  const topic = privateMessage({ id: 10, text: "/start", threadId: 303 });
  await service.receiveUpdate({ update_id: 10, message: topic });
  await service.receiveUpdate({
    update_id: 11,
    message: privateMessage({ id: 11, text: "/start topup", threadId: 303 }),
  });

  for (const [index, data] of ["balance", "topup", "clear", "help", "model:deepseek-v4-flash", "pack:starter"].entries()) {
    const sendsBefore = telegram.calls.filter(({ method }) => method === "sendMessage").length;
    await service.receiveUpdate({
      update_id: 20 + index,
      callback_query: {
        id: `callback-${index}`,
        data,
        from: topic.from,
        message: topic,
      },
    });
    const newSends = telegram.calls
      .filter(({ method }) => method === "sendMessage")
      .slice(sendsBefore);
    assert.ok(newSends.length > 0, `${data} should send a follow-up message`);
    assert.ok(newSends.every(({ body }) => body.message_thread_id === 303));
  }

  await service.receiveUpdate({
    update_id: 30,
    message: privateMessage({ id: 30, text: "/start" }),
  });
  const ordinaryReply = telegram.calls.filter(({ method }) => method === "sendMessage").at(-1).body;
  assert.equal(Object.hasOwn(ordinaryReply, "message_thread_id"), false);
  assert.ok(telegram.calls.some(({ method }) => method === "answerCallbackQuery"));

  const sendsBeforeInaccessible = telegram.calls.filter(({ method }) => method === "sendMessage").length;
  await service.receiveUpdate({
    update_id: 31,
    callback_query: {
      id: "inaccessible-callback",
      data: "balance",
      from: topic.from,
      message: { message_id: 1, date: 0, chat: topic.chat },
    },
  });
  assert.equal(
    telegram.calls.filter(({ method }) => method === "sendMessage").length,
    sendsBeforeInaccessible,
  );
  assert.match(telegram.calls.at(-1).body.text, /no longer accessible/i);
});

test("different Topics use independent queues and diagnostic logs expose ids without message text", async (t) => {
  const service = new BotService({ config: configFor("queues"), store: {}, billing: {}, telegram: {} });
  const events = [];
  const logs = [];
  let releaseFirst;
  const firstGate = new Promise((resolveGate) => { releaseFirst = resolveGate; });
  service.handleMessage = async (message) => {
    events.push(`start:${message.message_thread_id}`);
    if (message.message_thread_id === 701) await firstGate;
    events.push(`done:${message.message_thread_id}`);
  };
  const originalInfo = console.info;
  console.info = (...values) => logs.push(values.join(" "));
  t.after(() => { console.info = originalInfo; });

  const first = service.receiveUpdate({
    update_id: 40,
    message: privateMessage({ id: 40, text: "secret-alpha", threadId: 701 }),
  });
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  await service.receiveUpdate({
    update_id: 41,
    message: privateMessage({ id: 41, text: "secret-beta", threadId: 702 }),
  });
  assert.deepEqual(events, ["start:701", "start:702", "done:702"]);
  releaseFirst();
  await first;

  assert.ok(logs.some((line) => line.includes("chat_id=42 message_thread_id=701")));
  assert.ok(logs.some((line) => line.includes("chat_id=42 message_thread_id=702")));
  assert.ok(logs.every((line) => !line.includes("secret-alpha") && !line.includes("secret-beta")));
});

test("updates inside the same Topic remain strictly ordered", async () => {
  const service = new BotService({ config: configFor("same-queue"), store: {}, billing: {}, telegram: {} });
  const events = [];
  let releaseFirst;
  const firstGate = new Promise((resolveGate) => { releaseFirst = resolveGate; });
  service.handleMessage = async (message) => {
    events.push(`start:${message.message_id}`);
    if (message.message_id === 50) await firstGate;
    events.push(`done:${message.message_id}`);
  };

  const first = service.receiveUpdate({
    update_id: 50,
    message: privateMessage({ id: 50, text: "first", threadId: 801 }),
  });
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  const second = service.receiveUpdate({
    update_id: 51,
    message: privateMessage({ id: 51, text: "second", threadId: 801 }),
  });
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  assert.deepEqual(events, ["start:50"]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["start:50", "done:50", "start:51", "done:51"]);
});
