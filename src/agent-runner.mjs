const DEFAULT_MAX_STEPS = 8;
const DEFAULT_MAX_COST = 0.25;
const DEFAULT_MAX_OUTPUT_TOKENS = 1_400;
const MAX_TOOL_OUTPUT_CHARS = 16_000;

const RUN_FIELDS = new Set([
  "model",
  "prompt",
  "messages",
  "input",
  "instructions",
  "protocol",
  "maxSteps",
  "maxCost",
  "maxOutputTokens",
  "temperature",
  "pricing",
  "onEvent",
  "signal",
]);

const FORBIDDEN_TOOL_PATTERN = /(?:file|filesystem|read|write|edit|shell|bash|exec|command|video|image|spawn|agent|repl)/i;

export const SAFE_AGENT_TOOL_NAMES = Object.freeze(["datetime", "web_search"]);

export class AgentRunnerError extends Error {
  constructor(
    message,
    {
      code = "agent_error",
      stopReason = "error",
      status = 0,
      usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      cost = 0,
      costKnown = true,
      steps = 0,
      attemptedSteps = steps,
      billable = false,
      model = "",
      partialText = "",
      cause,
    } = {},
  ) {
    super(message);
    this.name = "AgentRunnerError";
    this.code = code;
    this.stopReason = stopReason;
    this.status = Number(status) || 0;
    this.usage = {
      inputTokens: Number(usage?.inputTokens || 0),
      outputTokens: Number(usage?.outputTokens || 0),
      totalTokens: Number(usage?.totalTokens || 0),
    };
    this.cost = Number(cost) || 0;
    this.costKnown = costKnown !== false;
    // `steps` counts model responses received and included in usage/cost.
    // `attemptedSteps` also includes the request that raised this error.
    this.steps = Number(steps) || 0;
    this.attemptedSteps = Number(attemptedSteps) || 0;
    this.billable = billable === true;
    this.model = String(model || "");
    this.partialText = String(partialText || "");
    if (cause !== undefined) this.cause = cause;
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateRunFields(options) {
  if (!isPlainObject(options)) throw new AgentRunnerError("Agent run options must be an object", { code: "invalid_input" });
  const unknown = Object.keys(options).filter((key) => !RUN_FIELDS.has(key));
  if (unknown.length) {
    throw new AgentRunnerError(`Unsupported agent option: ${unknown[0]}`, { code: "invalid_input" });
  }
}

function normalizeProtocol(value) {
  const protocol = String(value || "chat").toLowerCase();
  if (!["chat", "responses"].includes(protocol)) {
    throw new AgentRunnerError("protocol must be chat or responses", { code: "invalid_input" });
  }
  return protocol;
}

function normalizeModel(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new AgentRunnerError("A model must be selected", { code: "invalid_model" });
  }
  const model = value.trim();
  if (model.length > 240 || /\s|[\x00-\x1f\x7f]/.test(model)) {
    throw new AgentRunnerError("The selected model id is invalid", { code: "invalid_model" });
  }
  return model;
}

function integerLimit(value, fallback, label, maximum) {
  const selected = value ?? fallback;
  if (!Number.isInteger(selected) || selected < 1 || selected > maximum) {
    throw new AgentRunnerError(`${label} must be an integer between 1 and ${maximum}`, { code: "invalid_limit" });
  }
  return selected;
}

function costLimit(value, fallback = DEFAULT_MAX_COST) {
  const selected = value ?? fallback;
  if (typeof selected !== "number" || !Number.isFinite(selected) || selected < 0) {
    throw new AgentRunnerError("maxCost must be a non-negative finite number", { code: "invalid_limit" });
  }
  return selected;
}

function normalizeTemperature(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 2) {
    throw new AgentRunnerError("temperature must be between 0 and 2", { code: "invalid_input" });
  }
  return value;
}

function safeErrorMessage(error) {
  return String(error?.message || "Agent execution failed")
    .replace(/\b(?:sk-(?:of|or)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{8,}|relay_[A-Za-z0-9_-]{8,})\b/gi, "[REDACTED]")
    .slice(0, 500);
}

function eventTime(now) {
  try {
    const value = typeof now === "function" ? now() : new Date();
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  } catch {
    // Event timestamps should never make the agent fail.
  }
  return new Date().toISOString();
}

function makeEmitter({ now, callbacks, events }) {
  return (event) => {
    const structured = Object.freeze({ ...event, at: eventTime(now) });
    events.push(structured);
    for (const callback of callbacks) {
      if (typeof callback !== "function") continue;
      try {
        const returned = callback(structured);
        returned?.catch?.(() => undefined);
      } catch {
        // Observability must not change the result of a run.
      }
    }
  };
}

function chatToolDefinitions(hasWebSearch) {
  const tools = [
    {
      type: "function",
      function: {
        name: "datetime",
        description: "Get the current date and time in an IANA timezone.",
        parameters: {
          type: "object",
          properties: {
            timezone: {
              type: "string",
              description: "IANA timezone such as UTC or Asia/Shanghai. Defaults to UTC.",
            },
          },
          additionalProperties: false,
        },
      },
    },
  ];
  if (hasWebSearch) {
    tools.push({
      type: "function",
      function: {
        name: "web_search",
        description: "Search the public web for current information.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "A focused search query." },
            max_results: { type: "integer", minimum: 1, maximum: 10, default: 5 },
          },
          required: ["query"],
          additionalProperties: false,
        },
      },
    });
  }
  return tools;
}

function responsesToolDefinitions(hasWebSearch) {
  return chatToolDefinitions(hasWebSearch).map((tool) => ({
    type: "function",
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
}

export function getSafeAgentTools({ protocol = "chat", webSearch = false } = {}) {
  return normalizeProtocol(protocol) === "responses"
    ? responsesToolDefinitions(Boolean(webSearch))
    : chatToolDefinitions(Boolean(webSearch));
}

function cloneMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 256) {
    throw new AgentRunnerError("messages must be a non-empty array", { code: "invalid_input" });
  }
  return messages.map((message, index) => {
    if (!isPlainObject(message) || !["system", "user", "assistant", "tool"].includes(message.role)) {
      throw new AgentRunnerError(`messages[${index}] is invalid`, { code: "invalid_input" });
    }
    const allowed = new Set(["role", "content", "name", "tool_calls", "tool_call_id"]);
    const unknown = Object.keys(message).find((key) => !allowed.has(key));
    if (unknown) throw new AgentRunnerError(`messages[${index}] contains unsupported field: ${unknown}`, { code: "invalid_input" });
    if (message.content !== null && typeof message.content !== "string" && !Array.isArray(message.content)) {
      throw new AgentRunnerError(`messages[${index}].content is invalid`, { code: "invalid_input" });
    }
    return JSON.parse(JSON.stringify(message));
  });
}

function initialChatMessages(options) {
  if (options.input !== undefined) {
    throw new AgentRunnerError("input is only supported with the responses protocol", { code: "invalid_input" });
  }
  if (options.messages !== undefined && options.prompt !== undefined) {
    throw new AgentRunnerError("Use either messages or prompt, not both", { code: "invalid_input" });
  }
  let messages;
  if (options.messages !== undefined) messages = cloneMessages(options.messages);
  else {
    if (typeof options.prompt !== "string" || !options.prompt.trim()) {
      throw new AgentRunnerError("prompt must be a non-empty string", { code: "invalid_input" });
    }
    messages = [{ role: "user", content: options.prompt }];
  }
  if (options.instructions !== undefined) {
    if (typeof options.instructions !== "string" || !options.instructions.trim()) {
      throw new AgentRunnerError("instructions must be a non-empty string", { code: "invalid_input" });
    }
    if (!messages.some((message) => message.role === "system")) {
      messages.unshift({ role: "system", content: options.instructions });
    }
  }
  return messages;
}

function cloneInput(value) {
  if (typeof value === "string") {
    if (!value.trim()) throw new AgentRunnerError("input must be non-empty", { code: "invalid_input" });
    return value;
  }
  if (!Array.isArray(value) || !value.length) {
    throw new AgentRunnerError("input must be a non-empty string or array", { code: "invalid_input" });
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    throw new AgentRunnerError("input must contain only JSON values", { code: "invalid_input" });
  }
}

function initialResponsesInput(options) {
  if (options.input !== undefined && (options.prompt !== undefined || options.messages !== undefined)) {
    throw new AgentRunnerError("Use input, prompt, or messages; do not combine them", { code: "invalid_input" });
  }
  if (options.prompt !== undefined && options.messages !== undefined) {
    throw new AgentRunnerError("Use either messages or prompt, not both", { code: "invalid_input" });
  }
  if (options.input !== undefined) return { input: cloneInput(options.input), instructions: options.instructions };
  if (options.prompt !== undefined) return { input: cloneInput(options.prompt), instructions: options.instructions };
  if (options.messages !== undefined) {
    const messages = cloneMessages(options.messages);
    const system = messages
      .filter((message) => message.role === "system" && typeof message.content === "string")
      .map((message) => message.content)
      .join("\n\n");
    const input = messages
      .filter((message) => message.role !== "system")
      .map((message) => ({ role: message.role, content: message.content }));
    if (!input.length) throw new AgentRunnerError("messages must include user input", { code: "invalid_input" });
    return {
      input,
      instructions: options.instructions || system || undefined,
    };
  }
  throw new AgentRunnerError("Agent input is required", { code: "invalid_input" });
}

function normalizeUsage(raw = {}) {
  const inputTokens = Number(raw.input_tokens ?? raw.prompt_tokens ?? raw.inputTokens ?? 0);
  const outputTokens = Number(raw.output_tokens ?? raw.completion_tokens ?? raw.outputTokens ?? 0);
  const totalTokens = Number(raw.total_tokens ?? raw.totalTokens ?? inputTokens + outputTokens);
  return {
    inputTokens: Number.isFinite(inputTokens) && inputTokens >= 0 ? inputTokens : 0,
    outputTokens: Number.isFinite(outputTokens) && outputTokens >= 0 ? outputTokens : 0,
    totalTokens: Number.isFinite(totalTokens) && totalTokens >= 0 ? totalTokens : 0,
  };
}

function addUsage(total, usage) {
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.totalTokens += usage.totalTokens;
}

function finiteCost(value) {
  const number = typeof value === "string" ? Number(value.replace(/^\$/, "")) : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function pricingRate(pricing, directKeys, millionKeys) {
  if (!isPlainObject(pricing)) return undefined;
  for (const key of directKeys) {
    const found = finiteCost(pricing[key]);
    if (found !== undefined) return found;
  }
  for (const key of millionKeys) {
    const found = finiteCost(pricing[key]);
    if (found !== undefined) return found / 1_000_000;
  }
  return undefined;
}

function planStepBudget({ pricing, remainingCost, requestedMaxOutputTokens, request }) {
  const inputRate = pricingRate(
    pricing,
    ["prompt", "input", "input_token"],
    ["prompt_per_million", "input_per_million"],
  );
  const outputRate = pricingRate(
    pricing,
    ["completion", "output", "output_token"],
    ["completion_per_million", "output_per_million"],
  );
  if (inputRate === undefined || outputRate === undefined) {
    return {
      known: false,
      allowed: true,
      maxOutputTokens: requestedMaxOutputTokens,
    };
  }

  // A model token cannot contain more information than the UTF-8 byte stream
  // sent to the API. Counting the whole non-streaming JSON request (including
  // tool schemas and message framing) is therefore a conservative prompt-token
  // upper bound, not a tokenizer-specific average estimate.
  const inputTokensUpperBound = Buffer.byteLength(JSON.stringify(request), "utf8");
  const inputCostUpperBound = inputTokensUpperBound * inputRate;
  const epsilon = Math.max(1, Math.abs(remainingCost)) * Number.EPSILON * 16;
  const outputBudget = remainingCost - inputCostUpperBound;
  let plannedMaxOutputTokens = requestedMaxOutputTokens;

  if (outputRate > 0) {
    plannedMaxOutputTokens = Math.min(
      requestedMaxOutputTokens,
      Math.floor((outputBudget + epsilon) / outputRate),
    );
  } else if (outputBudget < -epsilon) {
    plannedMaxOutputTokens = 0;
  }

  const allowed =
    inputCostUpperBound <= remainingCost + epsilon && plannedMaxOutputTokens >= 1;
  return {
    known: true,
    allowed,
    inputTokensUpperBound,
    inputCostUpperBound,
    outputRate,
    maxOutputTokens: allowed ? plannedMaxOutputTokens : 0,
    estimatedMaxStepCost: allowed
      ? inputCostUpperBound + plannedMaxOutputTokens * outputRate
      : inputCostUpperBound,
  };
}

function defaultCostCalculator(response, { usage, pricing }) {
  for (const candidate of [
    response?.usage?.cost,
    response?.usage?.cost_usd,
    response?.usage?.total_cost,
    response?.cost,
    response?.cost_usd,
  ]) {
    const cost = finiteCost(candidate);
    if (cost !== undefined) return { cost, known: true };
  }
  const inputRate = pricingRate(pricing, ["prompt", "input", "input_token"], ["prompt_per_million", "input_per_million"]);
  const outputRate = pricingRate(pricing, ["completion", "output", "output_token"], ["completion_per_million", "output_per_million"]);
  if (inputRate !== undefined || outputRate !== undefined) {
    return {
      cost: usage.inputTokens * (inputRate || 0) + usage.outputTokens * (outputRate || 0),
      known: true,
    };
  }
  return { cost: 0, known: false };
}

function calculateStepCost(calculator, response, context) {
  let calculated;
  try {
    calculated = calculator(response, context);
  } catch (error) {
    throw new AgentRunnerError(`Unable to calculate model cost: ${safeErrorMessage(error)}`, { code: "cost_calculation_failed" });
  }
  if (isPlainObject(calculated)) {
    const cost = finiteCost(calculated.cost);
    if (cost === undefined) throw new AgentRunnerError("Cost calculator returned an invalid cost", { code: "cost_calculation_failed" });
    return { cost, known: calculated.known !== false };
  }
  const cost = finiteCost(calculated);
  if (cost === undefined) throw new AgentRunnerError("Cost calculator returned an invalid cost", { code: "cost_calculation_failed" });
  return { cost, known: true };
}

function parseToolArguments(raw) {
  if (typeof raw !== "string" || raw.length > 64_000) return { ok: false, error: "invalid_arguments" };
  let parsed;
  try {
    parsed = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: "arguments_must_be_an_object" };
  for (const key of Object.keys(parsed)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) return { ok: false, error: "unsafe_arguments" };
  }
  return { ok: true, value: parsed };
}

function normalizeToolCall(call, protocol, index) {
  if (protocol === "chat") {
    return {
      id: String(call?.id || `call_${index}`),
      name: String(call?.function?.name || ""),
      arguments: call?.function?.arguments ?? "{}",
      raw: call,
    };
  }
  return {
    id: String(call?.call_id || call?.id || `call_${index}`),
    name: String(call?.name || ""),
    arguments: call?.arguments ?? "{}",
    raw: call,
  };
}

function extractChat(response) {
  const choice = response?.choices?.[0] || {};
  const message = isPlainObject(choice.message) ? choice.message : { role: "assistant", content: "" };
  const calls = Array.isArray(message.tool_calls)
    ? message.tool_calls.map((call, index) => normalizeToolCall(call, "chat", index))
    : [];
  return {
    text: typeof message.content === "string" ? message.content : "",
    calls,
    assistant: {
      role: "assistant",
      content: typeof message.content === "string" ? message.content : null,
      ...(calls.length ? { tool_calls: calls.map((call) => call.raw) } : {}),
    },
    finishReason: choice.finish_reason || null,
  };
}

function extractResponses(response) {
  const output = Array.isArray(response?.output) ? response.output : [];
  const calls = output
    .filter((item) => item?.type === "function_call")
    .map((call, index) => normalizeToolCall(call, "responses", index));
  let text = typeof response?.output_text === "string" ? response.output_text : "";
  if (!text) {
    text = output
      .filter((item) => item?.type === "message")
      .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
      .filter((item) => item?.type === "output_text" && typeof item.text === "string")
      .map((item) => item.text)
      .join("\n");
  }
  return { text, calls, output, finishReason: response?.status || null };
}

function toolOutput(value) {
  let output;
  if (typeof value === "string") output = value;
  else {
    try {
      output = JSON.stringify(value);
    } catch {
      output = JSON.stringify({ error: "tool_result_not_serializable" });
    }
  }
  if (output.length <= MAX_TOOL_OUTPUT_CHARS) return output;
  return `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}…`;
}

function safeNow(now) {
  const value = typeof now === "function" ? now() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Clock returned an invalid date");
  return date;
}

function datetimeTool(args, now) {
  const unknown = Object.keys(args).find((key) => key !== "timezone");
  if (unknown) return { error: "invalid_arguments", message: `Unsupported datetime argument: ${unknown}` };
  const timezone = args.timezone === undefined ? "UTC" : String(args.timezone);
  if (!timezone || timezone.length > 100) return { error: "invalid_timezone" };
  const date = safeNow(now);
  try {
    const local = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "long",
      hourCycle: "h23",
    }).format(date);
    return { iso: date.toISOString(), timezone, local };
  } catch {
    return { error: "invalid_timezone", message: "Use a valid IANA timezone such as UTC or Asia/Shanghai." };
  }
}

async function webSearchTool(args, webSearch, signal) {
  if (typeof webSearch !== "function") return { error: "tool_not_available" };
  const unknown = Object.keys(args).find((key) => !["query", "max_results"].includes(key));
  if (unknown) return { error: "invalid_arguments", message: `Unsupported web_search argument: ${unknown}` };
  if (typeof args.query !== "string" || !args.query.trim() || args.query.length > 2_048) {
    return { error: "invalid_arguments", message: "query must be a non-empty string" };
  }
  const maxResults = args.max_results === undefined ? 5 : args.max_results;
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 10) {
    return { error: "invalid_arguments", message: "max_results must be between 1 and 10" };
  }
  try {
    return await webSearch({ query: args.query.trim(), maxResults }, { signal });
  } catch {
    return { error: "web_search_failed", message: "Web search is temporarily unavailable." };
  }
}

async function executeSafeTool(call, { webSearch, now, signal }) {
  if (!SAFE_AGENT_TOOL_NAMES.includes(call.name) || FORBIDDEN_TOOL_PATTERN.test(call.name)) {
    return { error: "tool_not_allowed", message: `Tool ${call.name || "unknown"} is not allowed.` };
  }
  const parsed = parseToolArguments(call.arguments);
  if (!parsed.ok) return { error: parsed.error, message: "Tool arguments are invalid." };
  if (call.name === "datetime") return datetimeTool(parsed.value, now);
  if (call.name === "web_search") return webSearchTool(parsed.value, webSearch, signal);
  return { error: "tool_not_allowed" };
}

function appendResponseHistory(current, output, toolResults) {
  const history = typeof current === "string" ? [{ role: "user", content: current }] : [...current];
  return [...history, ...output, ...toolResults];
}

function resultObject({ text, model, transcript, usage, cost, costKnown, steps, stopReason, events }) {
  return {
    text,
    model,
    messages: transcript,
    usage: { ...usage },
    cost,
    costKnown,
    steps,
    stopReason,
    events: [...events],
  };
}

export class AgentRunner {
  constructor({
    client,
    webSearch,
    now = () => new Date(),
    maxSteps = DEFAULT_MAX_STEPS,
    maxCost = DEFAULT_MAX_COST,
    maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
    costCalculator = defaultCostCalculator,
    onEvent,
    protocol = "chat",
  } = {}) {
    if (!client || typeof client.chat !== "function" || typeof client.responses !== "function") {
      throw new TypeError("client must provide chat() and responses() methods");
    }
    if (webSearch !== undefined && typeof webSearch !== "function") throw new TypeError("webSearch must be a function");
    if (typeof now !== "function") throw new TypeError("now must be a function");
    if (typeof costCalculator !== "function") throw new TypeError("costCalculator must be a function");
    if (onEvent !== undefined && typeof onEvent !== "function") throw new TypeError("onEvent must be a function");
    this.client = client;
    this.webSearch = webSearch;
    this.now = now;
    this.maxSteps = integerLimit(maxSteps, DEFAULT_MAX_STEPS, "maxSteps", 50);
    this.maxCost = costLimit(maxCost);
    this.maxOutputTokens = integerLimit(maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, "maxOutputTokens", 1_000_000);
    this.costCalculator = costCalculator;
    this.onEvent = onEvent;
    this.protocol = normalizeProtocol(protocol);
  }

  async run(options = {}) {
    validateRunFields(options);
    const model = normalizeModel(options.model);
    const protocol = normalizeProtocol(options.protocol || this.protocol);
    const maxSteps = integerLimit(options.maxSteps, this.maxSteps, "maxSteps", 50);
    const maxCost = costLimit(options.maxCost, this.maxCost);
    const maxOutputTokens = integerLimit(
      options.maxOutputTokens,
      this.maxOutputTokens,
      "maxOutputTokens",
      1_000_000,
    );
    const temperature = normalizeTemperature(options.temperature);
    if (options.onEvent !== undefined && typeof options.onEvent !== "function") {
      throw new AgentRunnerError("onEvent must be a function", { code: "invalid_input" });
    }
    if (options.signal?.aborted) throw new AgentRunnerError("Agent run was aborted", { code: "aborted", stopReason: "aborted" });

    const events = [];
    const emit = makeEmitter({
      now: this.now,
      callbacks: [this.onEvent, options.onEvent],
      events,
    });
    const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    let totalCost = 0;
    let costKnown = true;
    let text = "";
    let steps = 0;
    let attemptedSteps = 0;
    let transcript;
    let instructions;
    if (protocol === "chat") transcript = initialChatMessages(options);
    else {
      const initial = initialResponsesInput(options);
      transcript = initial.input;
      instructions = initial.instructions;
    }
    const tools = getSafeAgentTools({ protocol, webSearch: Boolean(this.webSearch) });
    emit({ type: "run_start", model, protocol, maxSteps, maxCost, tools: tools.map((tool) => tool.name || tool.function?.name) });

    const stop = (stopReason) => {
      emit({ type: "stop", reason: stopReason, steps, cost: totalCost, costKnown });
      return resultObject({
        text,
        model,
        transcript,
        usage,
        cost: totalCost,
        costKnown,
        steps,
        stopReason,
        events,
      });
    };

    try {
      if (maxCost === 0) return stop("max_cost");
      for (let step = 1; step <= maxSteps; step += 1) {
        if (options.signal?.aborted) throw new AgentRunnerError("Agent run was aborted", { code: "aborted", stopReason: "aborted" });
        if (totalCost >= maxCost) return stop("max_cost");
        attemptedSteps = step;
        emit({ type: "step_start", step, model, cost: totalCost });

        const request = {
          model,
          ...(temperature === undefined ? {} : { temperature }),
          tools,
          tool_choice: "auto",
          stream: false,
        };
        const requestForBudget =
          protocol === "chat"
            ? {
                ...request,
                messages: transcript,
                max_tokens: maxOutputTokens,
              }
            : {
                ...request,
                input: transcript,
                ...(instructions ? { instructions } : {}),
                max_output_tokens: maxOutputTokens,
                store: false,
              };
        const budgetPlan = planStepBudget({
          pricing: options.pricing,
          remainingCost: maxCost - totalCost,
          requestedMaxOutputTokens: maxOutputTokens,
          request: requestForBudget,
        });
        emit({
          type: "budget_plan",
          step,
          known: budgetPlan.known,
          remainingCost: maxCost - totalCost,
          requestedMaxOutputTokens: maxOutputTokens,
          maxOutputTokens: budgetPlan.maxOutputTokens,
          ...(budgetPlan.known
            ? {
                inputTokensUpperBound: budgetPlan.inputTokensUpperBound,
                inputCostUpperBound: budgetPlan.inputCostUpperBound,
                estimatedMaxStepCost: budgetPlan.estimatedMaxStepCost,
              }
            : {}),
        });
        if (!budgetPlan.allowed) return stop("max_cost");
        const stepMaxOutputTokens = budgetPlan.maxOutputTokens;
        let response;
        if (protocol === "chat") {
          response = await this.client.chat(
            {
              ...request,
              // Do not let later tool-loop mutations change a request retained by
              // an adapter, logger, or test double.
              messages: JSON.parse(JSON.stringify(transcript)),
              max_tokens: stepMaxOutputTokens,
            },
            { signal: options.signal },
          );
        } else {
          response = await this.client.responses(
            {
              ...request,
              input: transcript,
              ...(instructions ? { instructions } : {}),
              max_output_tokens: stepMaxOutputTokens,
              store: false,
            },
            { signal: options.signal },
          );
        }

        // Once a response exists, this step may already have incurred an
        // upstream charge even if local parsing, costing, or a tool later fails.
        steps = step;
        const stepUsage = normalizeUsage(response?.usage);
        addUsage(usage, stepUsage);
        let calculated;
        try {
          calculated = calculateStepCost(this.costCalculator, response, {
            model,
            protocol,
            step,
            usage: stepUsage,
            pricing: options.pricing,
          });
        } catch (error) {
          costKnown = false;
          throw error;
        }
        totalCost += calculated.cost;
        costKnown = costKnown && calculated.known;
        const extracted = protocol === "chat" ? extractChat(response) : extractResponses(response);
        if (extracted.text) text = extracted.text;
        emit({
          type: "model_response",
          step,
          model: response?.model || model,
          usage: stepUsage,
          stepCost: calculated.cost,
          totalCost,
          costKnown: calculated.known,
          toolCallCount: extracted.calls.length,
          finishReason: extracted.finishReason,
        });

        if (protocol === "chat") transcript.push(extracted.assistant);
        if (totalCost >= maxCost) return stop("max_cost");
        if (!extracted.calls.length) {
          if (protocol === "responses") transcript = appendResponseHistory(transcript, extracted.output, []);
          return stop("completed");
        }
        if (step >= maxSteps) return stop("max_steps");

        const responseToolResults = [];
        for (const call of extracted.calls) {
          if (options.signal?.aborted) throw new AgentRunnerError("Agent run was aborted", { code: "aborted", stopReason: "aborted" });
          const parsed = parseToolArguments(call.arguments);
          const argsForEvent = parsed.ok ? parsed.value : {};
          emit({ type: "tool_call", step, name: call.name || "unknown", callId: call.id, args: argsForEvent });
          const rawResult = await executeSafeTool(call, {
            webSearch: this.webSearch,
            now: this.now,
            signal: options.signal,
          });
          const output = toolOutput(rawResult);
          emit({ type: "tool_result", step, name: call.name || "unknown", callId: call.id, output });
          if (protocol === "chat") {
            transcript.push({ role: "tool", tool_call_id: call.id, name: call.name || "unknown", content: output });
          } else {
            responseToolResults.push({ type: "function_call_output", call_id: call.id, output });
          }
        }
        if (protocol === "responses") {
          transcript = appendResponseHistory(transcript, extracted.output, responseToolResults);
        }
      }
      return stop("max_steps");
    } catch (error) {
      const normalized =
        error instanceof AgentRunnerError
          ? error
          : new AgentRunnerError(safeErrorMessage(error), {
              code: error?.code || "model_request_failed",
              stopReason: error?.stopReason || "error",
              status: error?.status || error?.statusCode || 0,
              cause: error,
            });
      const accumulatedUsage = { ...usage };
      const billable =
        steps > 0 ||
        totalCost > 0 ||
        accumulatedUsage.inputTokens > 0 ||
        accumulatedUsage.outputTokens > 0 ||
        accumulatedUsage.totalTokens > 0;
      normalized.usage = accumulatedUsage;
      normalized.cost = totalCost;
      normalized.costKnown = costKnown;
      normalized.steps = steps;
      normalized.attemptedSteps = attemptedSteps;
      normalized.billable = billable;
      normalized.model = model;
      normalized.partialText = text;
      emit({
        type: "error",
        code: normalized.code,
        message: safeErrorMessage(normalized),
        step: attemptedSteps,
        completedSteps: steps,
        usage: accumulatedUsage,
        cost: totalCost,
        costKnown,
        billable,
      });
      throw normalized;
    }
  }
}

export {
  DEFAULT_MAX_COST as AGENT_DEFAULT_MAX_COST,
  DEFAULT_MAX_STEPS as AGENT_DEFAULT_MAX_STEPS,
};
