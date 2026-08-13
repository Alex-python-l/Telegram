import assert from "node:assert/strict";
import test from "node:test";
import { AgentRunner, AgentRunnerError, getSafeAgentTools } from "../src/agent-runner.mjs";

function chatToolCall(name, args, { id = "call_1", cost = 0.001 } = {}) {
  return {
    model: "test/model",
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cost },
  };
}

function chatText(text, { model = "test/model", cost = 0.001 } = {}) {
  return {
    model,
    choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17, cost },
  };
}

function fakeClient(chatResponses = [], responseResponses = []) {
  return {
    chatCalls: [],
    responseCalls: [],
    async chat(body) {
      this.chatCalls.push(body);
      if (!chatResponses.length) throw new Error("Unexpected chat call");
      return chatResponses.shift();
    },
    async responses(body) {
      this.responseCalls.push(body);
      if (!responseResponses.length) throw new Error("Unexpected responses call");
      return responseResponses.shift();
    },
  };
}

test("AgentRunner performs a multi-step datetime tool loop and emits structured events", async () => {
  const client = fakeClient([
    chatToolCall("datetime", { timezone: "Asia/Shanghai" }),
    chatText("It is noon in Shanghai."),
  ]);
  const observed = [];
  const runner = new AgentRunner({
    client,
    now: () => new Date("2026-08-13T04:00:00.000Z"),
    maxSteps: 4,
    maxCost: 0.1,
    onEvent: (event) => observed.push(event),
  });

  const result = await runner.run({ model: "test/model-a", prompt: "What time is it in Shanghai?" });
  assert.equal(result.text, "It is noon in Shanghai.");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.steps, 2);
  assert.equal(client.chatCalls.length, 2);
  assert.equal(client.chatCalls[0].model, "test/model-a");
  assert.deepEqual(
    client.chatCalls[0].tools.map((tool) => tool.function.name),
    ["datetime"],
  );
  const toolMessage = client.chatCalls[1].messages.at(-1);
  assert.equal(toolMessage.role, "tool");
  assert.match(toolMessage.content, /2026-08-13T04:00:00\.000Z/);
  assert.deepEqual(
    observed.map((event) => event.type),
    [
      "run_start",
      "step_start",
      "budget_plan",
      "model_response",
      "tool_call",
      "tool_result",
      "step_start",
      "budget_plan",
      "model_response",
      "stop",
    ],
  );
  assert.equal(result.usage.totalTokens, 31);
  assert.equal(result.cost, 0.002);
});

test("web_search is injectable and no file, shell, or video tools are advertised", async () => {
  const client = fakeClient([
    chatToolCall("web_search", { query: "current API news", max_results: 2 }),
    chatText("Two current results were found."),
  ]);
  const searches = [];
  const runner = new AgentRunner({
    client,
    webSearch: async (request) => {
      searches.push(request);
      return { results: [{ title: "A" }, { title: "B" }] };
    },
    maxCost: 0.1,
  });

  const result = await runner.run({ model: "test/search-model", prompt: "Search for API news" });
  assert.equal(result.stopReason, "completed");
  assert.deepEqual(searches, [{ query: "current API news", maxResults: 2 }]);
  const names = client.chatCalls[0].tools.map((tool) => tool.function.name);
  assert.deepEqual(names, ["datetime", "web_search"]);
  assert.equal(names.some((name) => /file|shell|video|exec/.test(name)), false);
  assert.deepEqual(
    getSafeAgentTools({ protocol: "responses", webSearch: true }).map((tool) => tool.name),
    ["datetime", "web_search"],
  );
});

test("maxSteps stops before executing a tool that cannot receive a follow-up model turn", async () => {
  const client = fakeClient([chatToolCall("web_search", { query: "must not execute" })]);
  let executions = 0;
  const runner = new AgentRunner({
    client,
    webSearch: async () => {
      executions += 1;
      return { results: [] };
    },
    maxSteps: 1,
    maxCost: 1,
  });

  const result = await runner.run({ model: "test/model", prompt: "search" });
  assert.equal(result.stopReason, "max_steps");
  assert.equal(result.steps, 1);
  assert.equal(executions, 0);
  assert.equal(client.chatCalls.length, 1);
});

test("maxCost stops the loop before tool execution and another paid request", async () => {
  const client = fakeClient([chatToolCall("web_search", { query: "must not execute" }, { cost: 0 })]);
  let executions = 0;
  const runner = new AgentRunner({
    client,
    webSearch: async () => {
      executions += 1;
      return { results: [] };
    },
    maxSteps: 5,
    maxCost: 0.05,
    costCalculator: () => 0.05,
  });

  const result = await runner.run({ model: "test/cost-model", prompt: "search" });
  assert.equal(result.stopReason, "max_cost");
  assert.equal(result.cost, 0.05);
  assert.equal(executions, 0);
  assert.equal(client.chatCalls.length, 1);
});

test("hallucinated forbidden tool calls are denied without executing external capabilities", async () => {
  const client = fakeClient([
    chatToolCall("shell_exec", { command: "whoami" }),
    chatText("The unsafe tool was unavailable."),
  ]);
  const runner = new AgentRunner({ client, maxCost: 1 });
  const result = await runner.run({ model: "test/model", prompt: "run a command" });
  assert.equal(result.stopReason, "completed");
  const denied = JSON.parse(client.chatCalls[1].messages.at(-1).content);
  assert.equal(denied.error, "tool_not_allowed");
});

test("Responses protocol loops over function_call_output and allows dynamic models", async () => {
  const client = fakeClient([], [
    {
      model: "test/responses-a",
      output: [
        {
          type: "function_call",
          id: "fc_1",
          call_id: "call_resp_1",
          name: "datetime",
          arguments: "{\"timezone\":\"UTC\"}",
        },
      ],
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5, cost: 0.001 },
      status: "completed",
    },
    {
      model: "test/responses-a",
      output_text: "The UTC time is available.",
      output: [
        {
          type: "message",
          id: "msg_1",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "The UTC time is available.", annotations: [] }],
        },
      ],
      usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, cost: 0.001 },
      status: "completed",
    },
  ]);
  const runner = new AgentRunner({
    client,
    protocol: "responses",
    now: () => new Date("2026-08-13T00:00:00.000Z"),
    maxCost: 0.1,
  });

  const result = await runner.run({ model: "test/responses-a", input: "What time is it?" });
  assert.equal(result.text, "The UTC time is available.");
  assert.equal(result.stopReason, "completed");
  assert.equal(client.responseCalls.length, 2);
  assert.equal(client.responseCalls[0].model, "test/responses-a");
  assert.equal(client.responseCalls[1].model, "test/responses-a");
  assert.equal(
    client.responseCalls[1].input.some((item) => item.type === "function_call_output" && item.call_id === "call_resp_1"),
    true,
  );
});

test("a later model failure exposes confirmed cumulative usage and cost as a billable error", async () => {
  const timeout = Object.assign(new Error("upstream timed out after dispatch"), {
    code: "timeout",
    status: 0,
  });
  const client = {
    chatCalls: [],
    async chat(body) {
      this.chatCalls.push(body);
      if (this.chatCalls.length === 1) {
        return chatToolCall("datetime", { timezone: "UTC" }, { cost: 0.012 });
      }
      throw timeout;
    },
    async responses() {
      throw new Error("Unexpected responses call");
    },
  };
  const runner = new AgentRunner({
    client,
    now: () => new Date("2026-08-13T00:00:00.000Z"),
    maxSteps: 4,
    maxCost: 1,
  });

  await assert.rejects(
    runner.run({ model: "test/billable-failure", prompt: "What time is it?" }),
    (error) => {
      assert.equal(error instanceof AgentRunnerError, true);
      assert.equal(error.code, "timeout");
      assert.equal(error.status, 0);
      assert.deepEqual(error.usage, {
        inputTokens: 10,
        outputTokens: 4,
        totalTokens: 14,
      });
      assert.equal(error.cost, 0.012);
      assert.equal(error.costKnown, true);
      assert.equal(error.steps, 1);
      assert.equal(error.attemptedSteps, 2);
      assert.equal(error.billable, true);
      assert.equal(error.model, "test/billable-failure");
      assert.equal(client.chatCalls.length, 2);
      return true;
    },
  );
});

test("known pricing clamps output tokens before dispatch so the authorized cost is not overshot", async () => {
  const client = fakeClient([chatText("Within budget.", { cost: 0.05 })]);
  const runner = new AgentRunner({
    client,
    maxSteps: 2,
    maxCost: 0.05,
    maxOutputTokens: 100,
  });

  const result = await runner.run({
    model: "test/cost-clamp",
    prompt: "Use the remaining budget.",
    pricing: { prompt: "0", completion: "0.01" },
  });

  assert.equal(client.chatCalls.length, 1);
  assert.equal(client.chatCalls[0].max_tokens, 5);
  assert.equal(result.cost, 0.05);
  assert.equal(result.stopReason, "max_cost");
  const plan = result.events.find((event) => event.type === "budget_plan");
  assert.equal(plan.known, true);
  assert.equal(plan.requestedMaxOutputTokens, 100);
  assert.equal(plan.maxOutputTokens, 5);
  assert.ok(plan.estimatedMaxStepCost <= 0.05 + Number.EPSILON);
});

test("known prompt cost stops before dispatch when the remaining authorization cannot cover the input upper bound", async () => {
  const client = fakeClient([]);
  const runner = new AgentRunner({
    client,
    maxSteps: 2,
    maxCost: 0.0001,
  });

  const result = await runner.run({
    model: "test/input-budget",
    prompt: "This request cannot fit.",
    pricing: { prompt: "0.01", completion: "0" },
  });

  assert.equal(result.stopReason, "max_cost");
  assert.equal(result.steps, 0);
  assert.equal(client.chatCalls.length, 0);
  assert.equal(result.events.at(-2).type, "budget_plan");
  assert.equal(result.events.at(-2).maxOutputTokens, 0);
});
