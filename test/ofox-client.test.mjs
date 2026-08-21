import assert from "node:assert/strict";
import test from "node:test";
import { OfoxClient, OfoxError, redactOfoxSecrets } from "../src/ofox-client.mjs";

function jsonResponse(status, value) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async text() {
      return value === null || value === undefined ? "" : JSON.stringify(value);
    },
  };
}

test("listModels is public and does not send an API key", async () => {
  const requests = [];
  const client = new OfoxClient({
    baseUrl: "https://gateway.example/v1",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse(200, { object: "list", data: [{ id: "bytedance/seedance-2.0" }] });
    },
  });

  const result = await client.listModels();
  assert.equal(result.data[0].id, "bytedance/seedance-2.0");
  assert.equal(requests[0].url, "https://gateway.example/v1/models");
  assert.equal(requests[0].options.method, "GET");
  assert.equal(requests[0].options.headers.Authorization, undefined);
});

test("authenticated requests use Bearer auth and reject unknown request fields", async () => {
  const requests = [];
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    baseUrl: "https://gateway.example/v1",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return jsonResponse(200, {
        model: "openai/gpt-test",
        choices: [{ message: { role: "assistant", content: "ok" } }],
      });
    },
  });

  await client.chat({
    model: "openai/gpt-test",
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 32,
    stream: false,
  });
  assert.equal(requests[0].options.headers.Authorization, "Bearer sk-of-unit-test-key-123456");
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    model: "openai/gpt-test",
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 32,
    stream: false,
  });

  await assert.rejects(
    () =>
      client.chat({
        model: "openai/gpt-test",
        messages: [{ role: "user", content: "ping" }],
        arbitrary_passthrough: true,
      }),
    (error) => error instanceof OfoxError && error.code === "invalid_request" && /unsupported field/.test(error.message),
  );
  assert.equal(requests.length, 1, "invalid input must be rejected before fetch");
});

test("upstream and network errors redact oFox and relay secrets", async () => {
  const apiKey = "sk-of-unit-test-super-secret-987654";
  const leakedRelay = "relay_unit_test_secret_123456";
  const client = new OfoxClient({
    apiKey,
    fetchImpl: async () =>
      jsonResponse(401, {
        error: {
          code: "invalid_api_key",
          message: `Incorrect key ${apiKey}; forwarded ${leakedRelay}`,
        },
      }),
  });

  await assert.rejects(
    () => client.responses({ model: "openai/gpt-test", input: "hello", store: false }),
    (error) => {
      assert.ok(error instanceof OfoxError);
      assert.equal(error.status, 401);
      assert.equal(error.code, "invalid_api_key");
      assert.match(error.message, /\[REDACTED\]/);
      assert.doesNotMatch(error.message, /unit-test-super-secret|relay_unit_test_secret/);
      return true;
    },
  );

  assert.equal(
    redactOfoxSecrets(`Authorization: Bearer ${apiKey}`, [apiKey]),
    "Authorization: Bearer [REDACTED]",
  );
});

test("requests time out even when an injected fetch ignores AbortSignal", async () => {
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    timeoutMs: 10,
    fetchImpl: () => new Promise(() => undefined),
  });

  await assert.rejects(
    () => client.chat({ model: "test/model", messages: [{ role: "user", content: "ping" }] }),
    (error) => error instanceof OfoxError && error.code === "timeout" && /timed out/.test(error.message),
  );
});

test("the timeout also covers a stalled response body", async () => {
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    timeoutMs: 10,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      text: () => new Promise(() => undefined),
    }),
  });

  await assert.rejects(
    () => client.responses({ model: "test/model", input: "ping" }),
    (error) => error instanceof OfoxError && error.code === "timeout",
  );
});

test("video validation rejects reference and sizing conflicts before any request", async () => {
  let fetchCount = 0;
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    fetchImpl: async () => {
      fetchCount += 1;
      return jsonResponse(202, { id: "unused" });
    },
  });
  const frame = {
    type: "image_url",
    image_url: { url: "https://assets.example/first.jpg" },
    frame_type: "first_frame",
  };
  const reference = {
    type: "image_url",
    image_url: { url: "https://assets.example/reference.jpg" },
  };

  await assert.rejects(
    () =>
      client.createVideo({
        model: "bytedance/seedance-2.0",
        prompt: "Animate the scene",
        frame_images: [frame],
        input_references: [reference],
      }),
    /mutually exclusive/,
  );
  await assert.rejects(
    () =>
      client.createVideo({
        model: "bytedance/seedance-2.0",
        prompt: "Animate the scene",
        size: "1280x720",
        resolution: "720p",
      }),
    /cannot be combined/,
  );
  assert.equal(fetchCount, 0);
});

test("video create, retrieve, and cancel use the documented async endpoints", async () => {
  const requests = [];
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    baseUrl: "https://gateway.example/v1",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (options.method === "POST") {
        return jsonResponse(202, {
          id: "video_test_1",
          status: "pending",
          polling_url: "https://gateway.example/v1/videos/video_test_1",
        });
      }
      if (options.method === "GET") {
        return jsonResponse(200, { id: "video_test_1", status: "in_progress" });
      }
      return jsonResponse(204, null);
    },
  });

  const created = await client.createVideo({
    model: "bytedance/seedance-2.0",
    prompt: "A paper boat crossing a quiet pond",
    duration: 5,
    aspect_ratio: "16:9",
    generate_audio: false,
    callback_url: "https://app.example/webhooks/ofox",
  });
  const retrieved = await client.getVideo(created.id);
  const cancelled = await client.cancelVideo(created.id);

  assert.equal(created.status, "pending");
  assert.equal(retrieved.status, "in_progress");
  assert.deepEqual(cancelled, { id: "video_test_1", status: "cancelled" });
  assert.deepEqual(
    requests.map(({ url, options }) => [options.method, url]),
    [
      ["POST", "https://gateway.example/v1/videos"],
      ["GET", "https://gateway.example/v1/videos/video_test_1"],
      ["DELETE", "https://gateway.example/v1/videos/video_test_1"],
    ],
  );
  assert.equal(JSON.parse(requests[0].options.body).model, "bytedance/seedance-2.0");
});

test("video creation accepts values advertised by the live Seedance catalog", async () => {
  let sent;
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      return jsonResponse(202, { id: "video_catalog_values", status: "pending" });
    },
  });

  await client.createVideo({
    model: "bytedance/seedance-2.5",
    prompt: "Use an automatically selected composition",
    resolution: "720p",
    aspect_ratio: "adaptive",
    real_person: true,
  });
  assert.equal(sent.aspect_ratio, "adaptive");
  assert.equal(sent.real_person, true);
});

test("video reference limits match the documented oFox gateway caps", async () => {
  let fetchCount = 0;
  const client = new OfoxClient({
    apiKey: "sk-of-unit-test-key-123456",
    fetchImpl: async () => {
      fetchCount += 1;
      return jsonResponse(202, { id: "unused", status: "pending" });
    },
  });
  const reference = (type, index) => ({
    type,
    [type]: { url: `https://assets.example/${type}-${index}` },
  });

  for (const [type, maximum] of [["image_url", 9], ["audio_url", 3], ["video_url", 1]]) {
    await assert.rejects(
      () => client.createVideo({
        model: "bytedance/seedance-2.0",
        prompt: "Too many references",
        input_references: Array.from({ length: maximum + 1 }, (_, index) => reference(type, index)),
      }),
      /too many/,
    );
  }
  assert.equal(fetchCount, 0);
});
