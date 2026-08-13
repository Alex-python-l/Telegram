export const TOPUP_PACKS = Object.freeze([
  { id: "starter", label: "Starter pack", stars: 50, creditsMicros: 5_000_000 },
  { id: "standard", label: "Standard pack", stars: 100, creditsMicros: 12_000_000 },
  { id: "power", label: "Power pack", stars: 300, creditsMicros: 40_000_000 },
]);

export const LEGACY_OFOX_MODELS = Object.freeze({
  "deepseek-v4-flash": {
    ofoxModel: "deepseek/deepseek-v4-flash",
    directProvider: "deepseek",
  },
  "claude-sonnet": {
    ofoxModel: "anthropic/claude-sonnet-4.6",
    directProvider: "anthropic",
  },
  "openai-fast": {
    ofoxModel: "openai/gpt-5.4-mini",
    directProvider: "openai",
  },
});

export function defaultProducts(config) {
  return [
    {
      id: "deepseek-v4-flash",
      provider: "deepseek",
      upstreamProvider: "deepseek",
      model: LEGACY_OFOX_MODELS["deepseek-v4-flash"].ofoxModel,
      name: "DeepSeek V4 Flash",
      shortName: "DeepSeek",
      icon: "DS",
      description: "中文快速问答，响应快、费用低",
      enabled: true,
      modality: "text",
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportedParameters: ["messages", "max_tokens", "temperature"],
      apiOnly: false,
      featured: true,
      catalogSource: "ofox",
      inputCnyPerMillion: 2,
      outputCnyPerMillion: 8,
      minimumChargeMicros: 1_000,
      sortOrder: 10,
    },
    {
      id: "claude-sonnet",
      provider: "anthropic",
      upstreamProvider: "anthropic",
      model: LEGACY_OFOX_MODELS["claude-sonnet"].ofoxModel,
      name: "Claude Sonnet",
      shortName: "Claude",
      icon: "CL",
      description: "长文本、分析与自然写作",
      enabled: true,
      modality: "text",
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportedParameters: ["messages", "max_tokens", "temperature"],
      apiOnly: false,
      featured: true,
      catalogSource: "ofox",
      inputCnyPerMillion: 25,
      outputCnyPerMillion: 125,
      minimumChargeMicros: 5_000,
      sortOrder: 20,
    },
    {
      id: "openai-fast",
      provider: "openai",
      upstreamProvider: "openai",
      model: LEGACY_OFOX_MODELS["openai-fast"].ofoxModel,
      name: "OpenAI Fast",
      shortName: "OpenAI",
      icon: "OA",
      description: "通用推理、知识问答与代码",
      enabled: true,
      modality: "text",
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportedParameters: ["messages", "max_tokens", "temperature", "tools"],
      apiOnly: false,
      featured: true,
      catalogSource: "ofox",
      inputCnyPerMillion: 5,
      outputCnyPerMillion: 25,
      minimumChargeMicros: 2_000,
      sortOrder: 30,
    },
  ];
}

export function calculateChargeMicros(product, usage) {
  const input = Number(usage?.inputTokens || 0);
  const output = Number(usage?.outputTokens || 0);
  const calculated = Math.ceil(
    input * Number(product.inputCnyPerMillion || 0) +
      output * Number(product.outputCnyPerMillion || 0),
  );
  return Math.max(Number(product.minimumChargeMicros || 0), calculated);
}

export function publicProduct(product, configured = true) {
  return {
    ...product,
    inputCreditsPerMillion: Number(product.inputCnyPerMillion || 0),
    outputCreditsPerMillion: Number(product.outputCnyPerMillion || 0),
    available: Boolean(product.enabled && configured),
  };
}

export function isTextProduct(product) {
  const outputs = Array.isArray(product?.outputModalities) ? product.outputModalities : [];
  return !product?.apiOnly && (outputs.length === 0 || outputs.includes("text"));
}

export function isVideoProduct(product) {
  const outputs = Array.isArray(product?.outputModalities) ? product.outputModalities : [];
  return product?.modality?.includes("video") || outputs.includes("video");
}

export function formatCny(micros) {
  return (Number(micros || 0) / 1_000_000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

// Public-facing balances are platform credits, not fiat. Keep formatCny as a
// compatibility alias for internal callers while new UI code uses this name.
export function formatCredits(micros) {
  return formatCny(micros);
}
