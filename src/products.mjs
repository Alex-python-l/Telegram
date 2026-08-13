export const TOPUP_PACKS = Object.freeze([
  { id: "starter", label: "入门包", stars: 50, creditsMicros: 5_000_000 },
  { id: "standard", label: "标准包", stars: 100, creditsMicros: 12_000_000 },
  { id: "power", label: "畅用包", stars: 300, creditsMicros: 40_000_000 },
]);

export function defaultProducts(config) {
  return [
    {
      id: "deepseek-v4-flash",
      provider: "deepseek",
      model: config.providers.deepseek.model,
      name: "DeepSeek V4 Flash",
      shortName: "DeepSeek",
      icon: "DS",
      description: "中文快速问答，响应快、费用低",
      enabled: true,
      inputCnyPerMillion: 2,
      outputCnyPerMillion: 8,
      minimumChargeMicros: 1_000,
      sortOrder: 10,
    },
    {
      id: "claude-sonnet",
      provider: "anthropic",
      model: config.providers.anthropic.model,
      name: "Claude Sonnet",
      shortName: "Claude",
      icon: "CL",
      description: "长文本、分析与自然写作",
      enabled: true,
      inputCnyPerMillion: 25,
      outputCnyPerMillion: 125,
      minimumChargeMicros: 5_000,
      sortOrder: 20,
    },
    {
      id: "openai-fast",
      provider: "openai",
      model: config.providers.openai.model,
      name: "OpenAI Fast",
      shortName: "OpenAI",
      icon: "OA",
      description: "通用推理、知识问答与代码",
      enabled: true,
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
    available: Boolean(product.enabled && configured),
  };
}

export function formatCny(micros) {
  return (Number(micros || 0) / 1_000_000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}
