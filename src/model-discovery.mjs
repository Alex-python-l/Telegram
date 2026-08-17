function normalizeModality(value) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[ _-]+/g, "_");
  if (!normalized) return "";
  if (["vision", "images", "image_url", "image_generation"].includes(normalized)) return "image";
  if (["videos", "video_generation"].includes(normalized)) return "video";
  if (["audios", "speech", "voice"].includes(normalized)) return "audio";
  if (["documents", "document", "pdf"].includes(normalized)) return "file";
  return normalized;
}

function normalizeList(value) {
  const values = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(values.map(normalizeModality).filter(Boolean))];
}

function productModalitySource(product) {
  return product?.modality ?? product?.modalities ?? "text";
}

function shorthandSides(source) {
  if (typeof source !== "string" || !source.includes("->")) return null;
  const [input = "", output = ""] = source.split("->", 2);
  return {
    input: normalizeList(input.split("+")),
    output: normalizeList(output.split("+")),
  };
}

export function normalizedProductInputModalities(product = {}) {
  const explicit = product.inputModalities
    ?? product.input_modalities
    ?? product.architecture?.input_modalities;
  const explicitValues = normalizeList(explicit);
  if (explicitValues.length) return explicitValues;

  const source = productModalitySource(product);
  if (source && typeof source === "object" && !Array.isArray(source)) {
    const objectValues = normalizeList(source.input);
    if (objectValues.length) return objectValues;
  }
  const shorthand = shorthandSides(source);
  if (shorthand?.input.length) return shorthand.input;
  if (Array.isArray(source)) return normalizeList(source);
  if (String(source).toLowerCase() === "multimodal") return ["text", "image"];
  return ["text"];
}

export function normalizedProductOutputModalities(product = {}) {
  const explicit = product.outputModalities
    ?? product.output_modalities
    ?? product.architecture?.output_modalities
    ?? product.outputModality
    ?? product.output_modality;
  const explicitValues = normalizeList(explicit);
  if (explicitValues.length) return explicitValues;

  const source = productModalitySource(product);
  if (source && typeof source === "object" && !Array.isArray(source)) {
    const objectValues = normalizeList(source.output);
    if (objectValues.length) return objectValues;
  }
  const shorthand = shorthandSides(source);
  if (shorthand?.output.length) return shorthand.output;

  if (Array.isArray(source)) {
    const legacyValues = normalizeList(source);
    // Legacy arrays represented all accepted modalities, not generated output.
    // If text is present, text is therefore the only safe output assumption.
    if (legacyValues.includes("text")) return ["text"];
    return legacyValues.length === 1 ? legacyValues : ["text"];
  }

  const scalar = normalizeModality(source);
  if (["image", "video", "audio", "text"].includes(scalar)) return [scalar];
  return ["text"];
}

export function normalizedProductModalities(product = {}) {
  return [...new Set([
    ...normalizedProductInputModalities(product),
    ...normalizedProductOutputModalities(product),
  ])];
}

export function normalizedProductCategories(product = {}) {
  const raw = [
    product.category,
    ...(Array.isArray(product.categories) ? product.categories : []),
    ...(Array.isArray(product.tags) ? product.tags : []),
  ]
    .flatMap((value) => String(value || "").toLowerCase().split(/[,+/]/))
    .map((value) => value.trim().replace(/[ _]+/g, "-"))
    .filter(Boolean);
  const capabilities = Array.isArray(product.capabilities)
    ? product.capabilities.map((value) => String(value).toLowerCase().replace(/[ _]+/g, "-"))
    : [];
  const categories = new Set([...raw, ...capabilities]);
  const outputs = normalizedProductOutputModalities(product);
  const producesText = outputs.includes("text");
  const searchText = [product.id, product.name, product.shortName, product.model, product.description]
    .map((value) => String(value || "").toLowerCase())
    .join(" ");

  if (product.featured === true) categories.add("featured");
  if (producesText) {
    if (product.reasoning === true) categories.add("reasoning");
    if (product.fast === true) categories.add("fast");
    if (product.coding === true) categories.add("coding");
    if (product.longContext === true || product.long_context === true) categories.add("long-context");
    if (/\b(reason|reasoning|thinking)\b/.test(searchText)) categories.add("reasoning");
    if (/\b(fast|flash|mini|haiku|lightning|turbo)\b/.test(searchText)) categories.add("fast");
    if (/\b(code|coder|coding|programming)\b/.test(searchText)) categories.add("coding");
    if (/long[ -]?context/.test(searchText) || Number(product.inputSchema?.contextLength || product.contextLength) >= 128_000) {
      categories.add("long-context");
    }
  } else {
    categories.delete("reasoning");
    categories.delete("fast");
    categories.delete("coding");
    categories.delete("long-context");
  }

  // Generation categories describe output. Stale or ambiguous input metadata
  // must never place a vision-understanding model in a generation list.
  if (outputs.includes("image")) categories.add("image");
  else categories.delete("image");
  if (outputs.includes("video")) categories.add("video");
  else categories.delete("video");

  const hasDiscoveryMetadata = product.featured !== undefined
    || product.category
    || product.categories
    || product.tags
    || product.capabilities
    || product.modality
    || product.modalities
    || product.inputModalities
    || product.outputModalities;
  if (!hasDiscoveryMetadata) categories.add("featured");
  return categories;
}

export function isApiOnlyProduct(product = {}) {
  const outputs = normalizedProductOutputModalities(product);
  return Boolean(product.apiOnly || product.api_only || outputs.some((value) => value !== "text"));
}

export function isSelectableProduct(product = {}) {
  return product.available !== false && product.enabled !== false && !isApiOnlyProduct(product);
}
