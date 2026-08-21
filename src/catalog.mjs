import { LEGACY_OFOX_MODELS } from "./products.mjs";

export const CURATED_MODEL_IDS = Object.freeze([
  "deepseek/deepseek-v4-flash",
  "deepseek/deepseek-v4-pro",
  "anthropic/claude-sonnet-4.6",
  "anthropic/claude-haiku-4.5",
  "anthropic/claude-opus-4.6",
  "openai/gpt-5.4",
  "openai/gpt-5.4-mini",
  "google/gemini-3.5-flash",
  "moonshotai/kimi-k2.6",
  "z-ai/glm-5-turbo",
  "minimax/minimax-m2.5-lightning",
  "bytedance/seedance-2.0-mini",
  "bytedance/seedance-2.0-fast",
  "bytedance/seedance-2.0",
  "bytedance/seedance-2.5",
  "alibaba/wan-2.7",
]);

const CURATED_SET = new Set(CURATED_MODEL_IDS);
const LEGACY_BY_MODEL = new Map(
  Object.entries(LEGACY_OFOX_MODELS).map(([productId, entry]) => [entry.ofoxModel, productId]),
);

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundPrice(value) {
  return Math.round(number(value) * 1_000_000) / 1_000_000;
}

function ceilMicros(value) {
  const numeric = number(value);
  const floatingPointNoise = Math.max(1, Math.abs(numeric)) * Number.EPSILON * 8;
  return Math.ceil(numeric - floatingPointNoise);
}

function shortName(model) {
  return String(model?.name || model?.id || "Model").slice(0, 32);
}

function iconFor(model) {
  const vendor = String(model?.id || "AI").split("/")[0];
  return vendor.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "AI";
}

function classify(model) {
  const output = model?.architecture?.output_modalities || [];
  const text = `${model?.id || ""} ${model?.name || ""} ${model?.description || ""}`.toLowerCase();
  if (output.includes("video")) return "video";
  if (output.includes("image")) return "image";
  if (/code|coder|program/.test(text)) return "coding";
  if (/reason|thinking|math/.test(text)) return "reasoning";
  return "general";
}

export function normalizeCatalogResponse(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.data) ? payload.data : [];
}

export function mapOfoxModel(model, pricing = {}) {
  const id = String(model?.id || "").trim();
  if (!id) return null;
  const inputModalities = Array.isArray(model?.architecture?.input_modalities)
    ? model.architecture.input_modalities
    : [];
  const outputModalities = Array.isArray(model?.architecture?.output_modalities)
    ? model.architecture.output_modalities
    : [];
  const isVideo = outputModalities.includes("video");
  const isImage = outputModalities.includes("image");
  const modality = isVideo
    ? "video"
    : isImage
      ? "image"
      : outputModalities.includes("audio")
        ? "audio"
        : inputModalities.some((item) => item !== "text") || outputModalities.length > 1
          ? "multimodal"
          : "text";
  const markup = isVideo || isImage ? number(pricing.mediaMarkup || 1.3) : number(pricing.textMarkup || 1.25);
  const usdCny = number(pricing.usdCny || 7.2);
  const promptUsd = number(model?.pricing?.prompt);
  const completionUsd = number(model?.pricing?.completion);
  const productId = LEGACY_BY_MODEL.get(id) || id;
  const featured = CURATED_SET.has(id);

  return {
    id: productId,
    provider: LEGACY_OFOX_MODELS[productId]?.directProvider || "ofox",
    upstreamProvider: id.split("/")[0] || "ofox",
    model: id,
    name: String(model?.name || id).slice(0, 120),
    shortName: shortName(model),
    icon: iconFor(model),
    description: String(model?.description || "").slice(0, 1000),
    enabled: featured && model?.is_deprecated !== true,
    category: classify(model),
    modality,
    inputModalities,
    outputModalities,
    supportedParameters: Array.isArray(model?.supported_parameters)
      ? model.supported_parameters
      : [],
    apiOnly: isVideo || isImage,
    featured,
    catalogSource: "ofox",
    inputCnyPerMillion: roundPrice(promptUsd * 1_000_000 * usdCny * markup),
    outputCnyPerMillion: roundPrice(completionUsd * 1_000_000 * usdCny * markup),
    minimumChargeMicros: isVideo || isImage ? 0 : 1_000,
    sortOrder: featured ? CURATED_MODEL_IDS.indexOf(id) * 10 + 10 : 10_000,
    upstreamPricing: model?.pricing || {},
    inputSchema: {
      contextLength: number(model?.context_length),
      maxCompletionTokens: number(model?.top_provider?.max_completion_tokens),
      videoAttributes: model?.video_attributes || null,
    },
    catalogUpdatedAt: new Date().toISOString(),
  };
}

export function buildCatalogProducts(payload, pricing = {}) {
  return normalizeCatalogResponse(payload)
    .map((model) => mapOfoxModel(model, pricing))
    .filter(Boolean)
    .filter((product) => product.featured);
}

export function videoPriceUsdPerSecond(product) {
  return number(product?.upstreamPricing?.output_video_per_second);
}

export function estimateVideoReserveMicros(product, durationSeconds, pricing = {}) {
  const baseUsd = videoPriceUsdPerSecond(product) * Math.max(1, number(durationSeconds));
  return Math.max(
    1,
    ceilMicros(
      baseUsd *
        number(pricing.usdCny || 7.2) *
        number(pricing.mediaMarkup || 1.3) *
        number(pricing.videoReserveMultiplier || 1.2) *
        1_000_000,
    ),
  );
}

export function actualVideoCostMicros(video, pricing = {}) {
  const upstreamUsd = number(video?.usage?.video_cost ?? video?.video_cost);
  return Math.max(
    0,
    ceilMicros(
      upstreamUsd *
        number(pricing.usdCny || 7.2) *
        number(pricing.mediaMarkup || 1.3) *
        1_000_000,
    ),
  );
}
