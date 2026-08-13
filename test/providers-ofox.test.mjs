import assert from "node:assert/strict";
import test from "node:test";
import { AgentRunnerError } from "../src/agent-runner.mjs";
import { ProviderGateway } from "../src/providers.mjs";

function makeConfig({ ofoxKey = "test-ofox-key" } = {}) {
  return {
    mockProviders: false,
    agent: { maxSteps: 5, maxCostUsd: 0.25 },
    providers: {
      ofox: { apiKey: ofoxKey, baseUrl: "https://api.ofox.example/v1" },
      deepseek: {
        apiKey: "test-deepseek-key",
        baseUrl: "https://deepseek.example",
        model: "configured-deepseek-model",
      },
      anthropic: {
        apiKey: "test-anthropic-key",
        baseUrl: "https://anthropic.example",
        model: "configured-anthropic-model",
      },
      openai: {
        apiKey: "test-openai-key",
        baseUrl: "https://openai.example",
        model: "configured-openai-model",
        apiMode: "responses",
      },
    },
  };
}

function legacyProduct(
  id = "deepseek-v4-flash",
  provider = "deepseek",
  model = "deepseek/deepseek-v4-flash",
) {
  return {
    id,
    provider,
    model,
    upstreamPricing: { prompt: "0.000001", completion: "0.000002" },
  };
}

function inertOfoxClient() {
  return {
    async chat() {
      throw new Error("Unexpected oFox chat call");
    },
    async responses() {
      throw new Error("Unexpected oFox responses call");
    },
  };
}

test("an Agent failure is propagated with billable metadata and never retried through a direct provider", async () => {
  const failure = new AgentRunnerError("second step timed out", {
    code: "timeout",
    status: 0,
    usage: { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
    cost: 0.012,
    steps: 1,
    attemptedSteps: 2,
    billable: true,
    model: "deepseek/deepseek-v4-flash",
  });
  const agentRunner = {
    async run() {
      throw failure;
    },
  };
  const gateway = new ProviderGateway(makeConfig(), {
    ofoxClient: inertOfoxClient(),
    agentRunner,
  });
  let directCalls = 0;
  gateway.completeDeepSeek = async () => {
    directCalls += 1;
    return { text: "must not happen", usage: {} };
  };

  await assert.rejects(
    gateway.complete({
      product: legacyProduct(),
      messages: [{ role: "user", content: "continue the tool loop" }],
      agent: true,
    }),
    (error) => {
      assert.equal(error, failure);
      assert.equal(error.billable, true);
      assert.equal(error.steps, 1);
      assert.equal(error.attemptedSteps, 2);
      assert.equal(error.cost, 0.012);
      return true;
    },
  );
  assert.equal(directCalls, 0);
});

test("an Agent stop without text becomes a billable AgentRunnerError without direct fallback", async () => {
  const agentRunner = {
    async run() {
      return {
        text: "",
        model: "deepseek/deepseek-v4-flash",
        usage: { inputTokens: 15, outputTokens: 3, totalTokens: 18 },
        cost: 0.004,
        costKnown: true,
        steps: 1,
        stopReason: "max_steps",
      };
    },
  };
  const gateway = new ProviderGateway(makeConfig(), {
    ofoxClient: inertOfoxClient(),
    agentRunner,
  });
  let directCalls = 0;
  gateway.completeDeepSeek = async () => {
    directCalls += 1;
    return { text: "must not happen", usage: {} };
  };

  await assert.rejects(
    gateway.complete({
      product: legacyProduct(),
      messages: [{ role: "user", content: "use a tool" }],
      agent: true,
    }),
    (error) => {
      assert.equal(error instanceof AgentRunnerError, true);
      assert.equal(error.code, "agent_no_text");
      assert.equal(error.stopReason, "max_steps");
      assert.equal(error.billable, true);
      assert.equal(error.steps, 1);
      assert.equal(error.cost, 0.004);
      return true;
    },
  );
  assert.equal(directCalls, 0);
});

test("a status-0 timeout or network error on simple oFox text is not retried through a direct provider", async () => {
  const ambiguous = Object.assign(new Error("network response lost"), {
    code: "network_error",
    status: 0,
  });
  const ofoxClient = {
    async chat() {
      throw ambiguous;
    },
    async responses() {
      throw new Error("Unexpected responses call");
    },
  };
  const gateway = new ProviderGateway(makeConfig(), { ofoxClient });
  let directCalls = 0;
  gateway.completeDeepSeek = async () => {
    directCalls += 1;
    return { text: "must not happen", usage: {} };
  };

  await assert.rejects(
    gateway.complete({
      product: legacyProduct(),
      messages: [{ role: "user", content: "hello" }],
    }),
    (error) => error === ambiguous,
  );
  assert.equal(directCalls, 0);
});

test("an Agent request fails explicitly instead of degrading to a direct completion when oFox is absent", async () => {
  const gateway = new ProviderGateway(makeConfig({ ofoxKey: "" }));
  let directCalls = 0;
  gateway.completeDeepSeek = async () => {
    directCalls += 1;
    return { text: "must not happen", usage: {} };
  };

  await assert.rejects(
    gateway.complete({
      product: legacyProduct(),
      messages: [{ role: "user", content: "use Agent tools" }],
      agent: true,
    }),
    (error) => {
      assert.equal(error.provider, "oFox Agent");
      assert.equal(error.status, 0);
      assert.match(error.message, /not configured/i);
      return true;
    },
  );
  assert.equal(directCalls, 0);
});

test("without oFox, all three legacy products use each direct provider's configured model", async () => {
  const gateway = new ProviderGateway(makeConfig({ ofoxKey: "" }));
  const seen = [];
  const response = async (provider, product) => {
    seen.push({ provider, model: product.model });
    return { text: `${provider} ok`, model: product.model, usage: {} };
  };
  gateway.completeDeepSeek = (product) => response("deepseek", product);
  gateway.completeAnthropic = (product) => response("anthropic", product);
  gateway.completeOpenAI = (product) => response("openai", product);

  const cases = [
    legacyProduct(),
    legacyProduct("claude-sonnet", "anthropic", "anthropic/claude-sonnet-4.6"),
    legacyProduct("openai-fast", "openai", "openai/gpt-5.4-mini"),
  ];
  for (const product of cases) {
    await gateway.complete({
      product,
      messages: [{ role: "user", content: "hello" }],
    });
  }

  assert.deepEqual(seen, [
    { provider: "deepseek", model: "configured-deepseek-model" },
    { provider: "anthropic", model: "configured-anthropic-model" },
    { provider: "openai", model: "configured-openai-model" },
  ]);
});
