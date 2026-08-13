const DEFAULT_BASE_URL = "https://api.ofox.ai/v1";
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

const CHAT_FIELDS = new Set([
  "model",
  "messages",
  "temperature",
  "max_tokens",
  "stream",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "tools",
  "tool_choice",
  "response_format",
  "provider",
]);

const RESPONSE_FIELDS = new Set([
  "model",
  "input",
  "instructions",
  "stream",
  "max_output_tokens",
  "temperature",
  "top_p",
  "tools",
  "tool_choice",
  "truncation",
  "text",
  "store",
  "metadata",
  "provider",
]);

const VIDEO_FIELDS = new Set([
  "model",
  "prompt",
  "duration",
  "resolution",
  "aspect_ratio",
  "size",
  "frame_images",
  "input_references",
  "real_person",
  "generate_audio",
  "seed",
  "callback_url",
  "provider",
]);

// The public catalog currently advertises lowercase `4k` and the model-level
// `adaptive` ratio, while the API guide also documents uppercase K values.
const RESOLUTIONS = new Set(["480p", "720p", "1080p", "1K", "2K", "4K", "1k", "2k", "4k"]);
const ASPECT_RATIOS = new Set(["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9", "9:21", "adaptive"]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class OfoxError extends Error {
  constructor(message, { status = 0, code = "ofox_error", operation = "request" } = {}) {
    super(message);
    this.name = "OfoxError";
    this.status = status;
    this.code = code;
    this.operation = operation;
  }
}

export function redactOfoxSecrets(value, secrets = []) {
  let text = String(value ?? "");
  for (const candidate of secrets) {
    const secret = String(candidate || "").replace(/^Bearer\s+/i, "");
    if (secret.length >= 6) text = text.split(secret).join("[REDACTED]");
  }
  return text
    .replace(/\b(?:sk-(?:of|or)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{8,}|relay_[A-Za-z0-9_-]{8,})\b/gi, "[REDACTED]")
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,;]+/gi, "$1[REDACTED]")
    .slice(0, 500);
}

function failValidation(message) {
  throw new OfoxError(message, { code: "invalid_request", operation: "validation" });
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireObject(value, label) {
  if (!isPlainObject(value)) failValidation(`${label} must be an object`);
  return value;
}

function assertAllowedFields(value, allowed, label) {
  requireObject(value, label);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) failValidation(`${label} contains unsupported field: ${unknown[0]}`);
}

function requiredString(value, label, maxLength = 64_000) {
  if (typeof value !== "string" || !value.trim()) failValidation(`${label} must be a non-empty string`);
  if (value.length > maxLength) failValidation(`${label} is too long`);
  if (/\0/.test(value)) failValidation(`${label} contains an invalid character`);
  return value;
}

function optionalNumber(value, label, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) failValidation(`${label} must be a finite number`);
  if (integer && !Number.isInteger(value)) failValidation(`${label} must be an integer`);
  if (value < min || value > max) failValidation(`${label} is outside the allowed range`);
  return value;
}

function optionalBoolean(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") failValidation(`${label} must be a boolean`);
  return value;
}

function cloneJson(value, label, depth = 0) {
  if (depth > 14) failValidation(`${label} is nested too deeply`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) failValidation(`${label} contains a non-finite number`);
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 256) failValidation(`${label} contains too many items`);
    return value.map((item, index) => cloneJson(item, `${label}[${index}]`, depth + 1));
  }
  if (!isPlainObject(value)) failValidation(`${label} must contain only JSON values`);
  const result = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (DANGEROUS_KEYS.has(key)) failValidation(`${label} contains an unsafe key`);
    if (typeof item === "undefined") continue;
    result[key] = cloneJson(item, `${label}.${key}`, depth + 1);
  }
  return result;
}

function modelId(value) {
  const model = requiredString(value, "model", 240).trim();
  if (/\s|[\x00-\x1f\x7f]/.test(model)) failValidation("model contains invalid characters");
  return model;
}

function sanitizeContent(content, label) {
  if (typeof content === "string") {
    if (content.length > 128_000) failValidation(`${label} is too long`);
    return content;
  }
  if (!Array.isArray(content) || content.length > 64) failValidation(`${label} must be text or a content array`);
  return content.map((part, index) => {
    const item = requireObject(part, `${label}[${index}]`);
    if (item.type === "text") {
      assertAllowedFields(item, new Set(["type", "text"]), `${label}[${index}]`);
      return { type: "text", text: requiredString(item.text, `${label}[${index}].text`, 128_000) };
    }
    if (item.type === "image_url") {
      assertAllowedFields(item, new Set(["type", "image_url"]), `${label}[${index}]`);
      const image = requireObject(item.image_url, `${label}[${index}].image_url`);
      assertAllowedFields(image, new Set(["url", "detail"]), `${label}[${index}].image_url`);
      const result = { url: mediaUrl(image.url, `${label}[${index}].image_url.url`, "image") };
      if (image.detail !== undefined) {
        if (!["auto", "low", "high"].includes(image.detail)) failValidation(`${label}[${index}].image_url.detail is invalid`);
        result.detail = image.detail;
      }
      return { type: "image_url", image_url: result };
    }
    failValidation(`${label}[${index}].type is unsupported`);
  });
}

function sanitizeToolCalls(value, label) {
  if (!Array.isArray(value) || value.length > 32) failValidation(`${label} must be an array`);
  return value.map((call, index) => {
    const item = requireObject(call, `${label}[${index}]`);
    assertAllowedFields(item, new Set(["id", "type", "function"]), `${label}[${index}]`);
    if (item.type !== "function") failValidation(`${label}[${index}].type must be function`);
    const fn = requireObject(item.function, `${label}[${index}].function`);
    assertAllowedFields(fn, new Set(["name", "arguments"]), `${label}[${index}].function`);
    return {
      id: requiredString(item.id, `${label}[${index}].id`, 200),
      type: "function",
      function: {
        name: toolName(fn.name, `${label}[${index}].function.name`),
        arguments: requiredString(fn.arguments, `${label}[${index}].function.arguments`, 64_000),
      },
    };
  });
}

function sanitizeMessages(value) {
  if (!Array.isArray(value) || !value.length || value.length > 256) failValidation("messages must be a non-empty array");
  return value.map((message, index) => {
    const label = `messages[${index}]`;
    const item = requireObject(message, label);
    assertAllowedFields(item, new Set(["role", "content", "name", "tool_calls", "tool_call_id"]), label);
    if (!["system", "user", "assistant", "tool"].includes(item.role)) failValidation(`${label}.role is invalid`);
    const result = { role: item.role };
    if (item.content === null && item.role === "assistant" && item.tool_calls !== undefined) result.content = null;
    else result.content = sanitizeContent(item.content, `${label}.content`);
    if (item.name !== undefined) result.name = toolName(item.name, `${label}.name`);
    if (item.tool_calls !== undefined) {
      if (item.role !== "assistant") failValidation(`${label}.tool_calls is only valid for assistant messages`);
      result.tool_calls = sanitizeToolCalls(item.tool_calls, `${label}.tool_calls`);
    }
    if (item.tool_call_id !== undefined) {
      if (item.role !== "tool") failValidation(`${label}.tool_call_id is only valid for tool messages`);
      result.tool_call_id = requiredString(item.tool_call_id, `${label}.tool_call_id`, 200);
    }
    if (item.role === "tool" && !result.tool_call_id) failValidation(`${label}.tool_call_id is required`);
    return result;
  });
}

function toolName(value, label = "tool name") {
  const name = requiredString(value, label, 64);
  if (!/^[A-Za-z0-9_-]+$/.test(name)) failValidation(`${label} contains invalid characters`);
  return name;
}

function sanitizeChatTools(value) {
  if (!Array.isArray(value) || value.length > 64) failValidation("tools must be an array with at most 64 items");
  return value.map((tool, index) => {
    const label = `tools[${index}]`;
    const item = requireObject(tool, label);
    assertAllowedFields(item, new Set(["type", "function"]), label);
    if (item.type !== "function") failValidation(`${label}.type must be function`);
    const fn = requireObject(item.function, `${label}.function`);
    assertAllowedFields(fn, new Set(["name", "description", "parameters", "strict"]), `${label}.function`);
    const result = {
      name: toolName(fn.name, `${label}.function.name`),
      parameters: cloneJson(fn.parameters ?? { type: "object", properties: {} }, `${label}.function.parameters`),
    };
    if (fn.description !== undefined) result.description = requiredString(fn.description, `${label}.function.description`, 2_000);
    if (fn.strict !== undefined) result.strict = optionalBoolean(fn.strict, `${label}.function.strict`);
    return { type: "function", function: result };
  });
}

function sanitizeResponseTools(value) {
  if (!Array.isArray(value) || value.length > 64) failValidation("tools must be an array with at most 64 items");
  return value.map((tool, index) => {
    const label = `tools[${index}]`;
    const item = requireObject(tool, label);
    assertAllowedFields(item, new Set(["type", "name", "description", "parameters", "strict"]), label);
    if (item.type !== "function") failValidation(`${label}.type must be function`);
    const result = {
      type: "function",
      name: toolName(item.name, `${label}.name`),
      parameters: cloneJson(item.parameters ?? { type: "object", properties: {} }, `${label}.parameters`),
    };
    if (item.description !== undefined) result.description = requiredString(item.description, `${label}.description`, 2_000);
    if (item.strict !== undefined) result.strict = optionalBoolean(item.strict, `${label}.strict`);
    return result;
  });
}

function addOptional(target, key, value) {
  if (value !== undefined) target[key] = value;
}

function sanitizeChatRequest(body) {
  assertAllowedFields(body, CHAT_FIELDS, "chat request");
  const result = {
    model: modelId(body.model),
    messages: sanitizeMessages(body.messages),
  };
  addOptional(result, "temperature", optionalNumber(body.temperature, "temperature", { min: 0, max: 2 }));
  addOptional(result, "max_tokens", optionalNumber(body.max_tokens, "max_tokens", { min: 1, max: 1_000_000, integer: true }));
  addOptional(result, "top_p", optionalNumber(body.top_p, "top_p", { min: 0, max: 1 }));
  addOptional(result, "frequency_penalty", optionalNumber(body.frequency_penalty, "frequency_penalty", { min: -2, max: 2 }));
  addOptional(result, "presence_penalty", optionalNumber(body.presence_penalty, "presence_penalty", { min: -2, max: 2 }));
  if (body.stream === true) failValidation("streaming is not supported by this JSON client");
  if (body.stream !== undefined) result.stream = optionalBoolean(body.stream, "stream");
  if (body.tools !== undefined) result.tools = sanitizeChatTools(body.tools);
  if (body.tool_choice !== undefined) result.tool_choice = cloneJson(body.tool_choice, "tool_choice");
  if (body.response_format !== undefined) result.response_format = cloneJson(body.response_format, "response_format");
  if (body.provider !== undefined) result.provider = cloneJson(body.provider, "provider");
  return result;
}

function sanitizeResponsesRequest(body) {
  assertAllowedFields(body, RESPONSE_FIELDS, "responses request");
  const result = { model: modelId(body.model) };
  if (typeof body.input === "string") result.input = requiredString(body.input, "input", 256_000);
  else if (Array.isArray(body.input)) result.input = cloneJson(body.input, "input");
  else failValidation("input must be a non-empty string or an array");
  if (body.instructions !== undefined) result.instructions = requiredString(body.instructions, "instructions", 128_000);
  if (body.stream === true) failValidation("streaming is not supported by this JSON client");
  if (body.stream !== undefined) result.stream = optionalBoolean(body.stream, "stream");
  addOptional(result, "max_output_tokens", optionalNumber(body.max_output_tokens, "max_output_tokens", { min: 1, max: 1_000_000, integer: true }));
  addOptional(result, "temperature", optionalNumber(body.temperature, "temperature", { min: 0, max: 2 }));
  addOptional(result, "top_p", optionalNumber(body.top_p, "top_p", { min: 0, max: 1 }));
  if (body.tools !== undefined) result.tools = sanitizeResponseTools(body.tools);
  if (body.tool_choice !== undefined) result.tool_choice = cloneJson(body.tool_choice, "tool_choice");
  if (body.truncation !== undefined) {
    if (!["auto", "disabled"].includes(body.truncation)) failValidation("truncation must be auto or disabled");
    result.truncation = body.truncation;
  }
  if (body.text !== undefined) result.text = cloneJson(body.text, "text");
  if (body.store !== undefined) result.store = optionalBoolean(body.store, "store");
  if (body.metadata !== undefined) result.metadata = cloneJson(body.metadata, "metadata");
  if (body.provider !== undefined) result.provider = cloneJson(body.provider, "provider");
  return result;
}

function mediaUrl(value, label, expectedType) {
  const raw = requiredString(value, label, 8 * 1024 * 1024);
  if (raw.startsWith(`data:${expectedType}/`)) return raw;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    failValidation(`${label} must be an HTTP(S) URL or a ${expectedType} data URL`);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    failValidation(`${label} must be an HTTP(S) URL without embedded credentials`);
  }
  return parsed.toString();
}

function sanitizeFrameImages(value) {
  if (!Array.isArray(value) || !value.length || value.length > 2) failValidation("frame_images must contain one or two items");
  const seen = new Set();
  const result = value.map((frame, index) => {
    const label = `frame_images[${index}]`;
    const item = requireObject(frame, label);
    assertAllowedFields(item, new Set(["type", "image_url", "frame_type"]), label);
    if (item.type !== "image_url") failValidation(`${label}.type must be image_url`);
    if (!["first_frame", "last_frame"].includes(item.frame_type)) failValidation(`${label}.frame_type is invalid`);
    if (seen.has(item.frame_type)) failValidation(`frame_images contains duplicate ${item.frame_type}`);
    seen.add(item.frame_type);
    const image = requireObject(item.image_url, `${label}.image_url`);
    assertAllowedFields(image, new Set(["url"]), `${label}.image_url`);
    return {
      type: "image_url",
      image_url: { url: mediaUrl(image.url, `${label}.image_url.url`, "image") },
      frame_type: item.frame_type,
    };
  });
  if (!seen.has("first_frame")) failValidation("frame_images requires a first_frame");
  return result;
}

function sanitizeInputReferences(value) {
  // These are the gateway-wide limits documented by oFox. Individual models
  // may accept fewer references and will validate their own narrower schema.
  if (!Array.isArray(value) || !value.length || value.length > 13) failValidation("input_references must contain between 1 and 13 items");
  const counts = { image_url: 0, audio_url: 0, video_url: 0 };
  const limits = { image_url: 9, audio_url: 3, video_url: 1 };
  return value.map((reference, index) => {
    const label = `input_references[${index}]`;
    const item = requireObject(reference, label);
    if (!Object.hasOwn(counts, item.type)) failValidation(`${label}.type is unsupported`);
    const key = item.type;
    assertAllowedFields(item, new Set(["type", key]), label);
    counts[key] += 1;
    if (counts[key] > limits[key]) failValidation(`input_references has too many ${key} items`);
    const media = requireObject(item[key], `${label}.${key}`);
    assertAllowedFields(media, new Set(["url"]), `${label}.${key}`);
    const expectedType = key.slice(0, -4);
    return { type: key, [key]: { url: mediaUrl(media.url, `${label}.${key}.url`, expectedType) } };
  });
}

function sanitizeVideoRequest(body) {
  assertAllowedFields(body, VIDEO_FIELDS, "video request");
  if (body.frame_images !== undefined && body.input_references !== undefined) {
    failValidation("frame_images and input_references are mutually exclusive");
  }
  if (body.size !== undefined && (body.resolution !== undefined || body.aspect_ratio !== undefined)) {
    failValidation("size cannot be combined with resolution or aspect_ratio");
  }
  const result = {
    model: modelId(body.model),
    prompt: requiredString(body.prompt, "prompt", 64_000),
  };
  addOptional(result, "duration", optionalNumber(body.duration, "duration", { min: 1, max: 3_600, integer: true }));
  if (body.resolution !== undefined) {
    if (!RESOLUTIONS.has(body.resolution)) failValidation("resolution is unsupported");
    result.resolution = body.resolution;
  }
  if (body.aspect_ratio !== undefined) {
    if (!ASPECT_RATIOS.has(body.aspect_ratio)) failValidation("aspect_ratio is unsupported");
    result.aspect_ratio = body.aspect_ratio;
  }
  if (body.size !== undefined) {
    const size = requiredString(body.size, "size", 32);
    const match = size.match(/^(\d{2,5})x(\d{2,5})$/);
    if (!match || Number(match[1]) > 16_384 || Number(match[2]) > 16_384) failValidation("size must use WIDTHxHEIGHT pixels");
    result.size = size;
  }
  if (body.frame_images !== undefined) result.frame_images = sanitizeFrameImages(body.frame_images);
  if (body.input_references !== undefined) result.input_references = sanitizeInputReferences(body.input_references);
  addOptional(result, "real_person", optionalBoolean(body.real_person, "real_person"));
  addOptional(result, "generate_audio", optionalBoolean(body.generate_audio, "generate_audio"));
  addOptional(result, "seed", optionalNumber(body.seed, "seed", { min: -2_147_483_648, max: 4_294_967_295, integer: true }));
  if (body.callback_url !== undefined) {
    const callback = requiredString(body.callback_url, "callback_url", 2_048);
    let parsed;
    try {
      parsed = new URL(callback);
    } catch {
      failValidation("callback_url must be a valid HTTPS URL");
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) failValidation("callback_url must be an HTTPS URL without credentials");
    result.callback_url = parsed.toString();
  }
  if (body.provider !== undefined) result.provider = cloneJson(body.provider, "provider");
  return result;
}

function normalizeBaseUrl(value) {
  const raw = String(value || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    failValidation("baseUrl must be a valid HTTP(S) URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    failValidation("baseUrl must be an HTTP(S) URL without credentials");
  }
  if (parsed.search || parsed.hash) failValidation("baseUrl cannot contain a query or fragment");
  return raw;
}

function videoId(value) {
  const id = requiredString(value, "video id", 240).trim();
  if (/[/\\?#\s\x00-\x1f\x7f]/.test(id)) failValidation("video id contains invalid characters");
  return encodeURIComponent(id);
}

function responseMessage(data) {
  if (typeof data?.error?.message === "string") return data.error.message;
  if (typeof data?.message === "string") return data.message;
  if (typeof data?.error === "string") return data.error;
  return "The upstream service returned an error";
}

function responseCode(data, status) {
  const code = data?.error?.code || data?.code;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code)) return code;
  return status ? `http_${status}` : "ofox_error";
}

async function parseJsonResponse(response) {
  if (response.status === 204) return null;
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      throw new OfoxError("oFox returned an invalid JSON response", {
        status: Number(response.status) || 0,
        code: "invalid_response",
        operation: "parse_response",
      });
    }
  }
  if (typeof response.json === "function") return response.json();
  return null;
}

export class OfoxClient {
  constructor({
    apiKey = "",
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
      throw new TypeError("timeoutMs must be an integer between 1 and 600000");
    }
    this.apiKey = String(apiKey || "").trim();
    if (/[\r\n]/.test(this.apiKey)) throw new TypeError("apiKey contains invalid characters");
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async listModels(options = {}) {
    return this.#request("/models", { method: "GET", auth: false, signal: options.signal, operation: "list_models" });
  }

  async chat(body, options = {}) {
    return this.#request("/chat/completions", {
      method: "POST",
      body: sanitizeChatRequest(body),
      signal: options.signal,
      operation: "chat",
    });
  }

  async responses(body, options = {}) {
    return this.#request("/responses", {
      method: "POST",
      body: sanitizeResponsesRequest(body),
      signal: options.signal,
      operation: "responses",
    });
  }

  async createVideo(body, options = {}) {
    return this.#request("/videos", {
      method: "POST",
      body: sanitizeVideoRequest(body),
      signal: options.signal,
      operation: "create_video",
    });
  }

  async getVideo(id, options = {}) {
    return this.#request(`/videos/${videoId(id)}`, {
      method: "GET",
      signal: options.signal,
      operation: "get_video",
    });
  }

  async cancelVideo(id, options = {}) {
    const normalizedId = videoId(id);
    const data = await this.#request(`/videos/${normalizedId}`, {
      method: "DELETE",
      signal: options.signal,
      operation: "cancel_video",
    });
    return data ?? { id: decodeURIComponent(normalizedId), status: "cancelled" };
  }

  async #request(path, { method, body, auth = true, signal, operation }) {
    if (auth && !this.apiKey) {
      throw new OfoxError("oFox API key is not configured", {
        code: "missing_api_key",
        operation,
      });
    }
    if (signal?.aborted) {
      throw new OfoxError("oFox request was aborted", { code: "aborted", operation });
    }

    let serialized;
    if (body !== undefined) {
      serialized = JSON.stringify(body);
      if (Buffer.byteLength(serialized, "utf8") > MAX_REQUEST_BYTES) failValidation("request body is too large");
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const abortFromCaller = () => controller.abort();
    signal?.addEventListener?.("abort", abortFromCaller, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", abortFromCaller);
    };
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        { once: true },
      );
    });
    const transportError = (error) => {
      const code = timedOut ? "timeout" : signal?.aborted ? "aborted" : "network_error";
      const fallback = timedOut
        ? `oFox request timed out after ${this.timeoutMs}ms`
        : signal?.aborted
          ? "oFox request was aborted"
          : `oFox network request failed: ${error?.message || "unknown error"}`;
      return new OfoxError(redactOfoxSecrets(fallback, [this.apiKey]), { code, operation });
    };

    const headers = { Accept: "application/json" };
    if (serialized !== undefined) headers["Content-Type"] = "application/json";
    if (auth) headers.Authorization = `Bearer ${this.apiKey}`;

    let response;
    try {
      const fetchPromise = Promise.resolve().then(() =>
        this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          ...(serialized === undefined ? {} : { body: serialized }),
          signal: controller.signal,
        }),
      );
      response = await Promise.race([fetchPromise, aborted]);
    } catch (error) {
      cleanup();
      throw transportError(error);
    }

    const status = Number(response?.status) || 0;
    let data;
    try {
      data = await Promise.race([parseJsonResponse(response), aborted]);
    } catch (error) {
      if (error?.name === "AbortError") throw transportError(error);
      if (error instanceof OfoxError) throw error;
      throw new OfoxError("Unable to read the oFox response", {
        status,
        code: "invalid_response",
        operation,
      });
    } finally {
      cleanup();
    }
    const ok = typeof response?.ok === "boolean" ? response.ok : status >= 200 && status < 300;
    if (!ok) {
      const remote = redactOfoxSecrets(responseMessage(data), [this.apiKey]);
      throw new OfoxError(`oFox request failed${status ? ` (HTTP ${status})` : ""}: ${remote}`, {
        status,
        code: responseCode(data, status),
        operation,
      });
    }
    return data;
  }
}

export { DEFAULT_BASE_URL as OFOX_DEFAULT_BASE_URL };
