const models = [
  {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    provider: "deepseek",
    icon: "DS",
    use: "中文机器人、快速问答与高频工作流",
    tags: ["fast", "reasoning"],
    tagLabels: ["快速", "推理"],
    price: "输入 2 · 输出 8/M",
    ratio: "0.1×",
    official: "参考 20 / 80",
    saving: "省 90%",
  },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    provider: "anthropic",
    icon: "CL",
    use: "自然写作、长文本分析与高质量创作",
    tags: ["reasoning", "long"],
    tagLabels: ["写作", "长文本"],
    price: "输入 25 · 输出 125/M",
    ratio: "0.2×",
    official: "参考 125 / 625",
    saving: "省 80%",
  },
  {
    id: "gpt-5.4-mini",
    name: "GPT-5.4 Mini",
    provider: "openai",
    icon: "OA",
    use: "通用助手、代码生成与稳定工具调用",
    tags: ["coding", "fast"],
    tagLabels: ["编程", "工具调用"],
    price: "输入 5 · 输出 25/M",
    ratio: "0.15×",
    official: "参考 33 / 167",
    saving: "省 85%",
  },
  {
    id: "google/gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "google",
    icon: "GM",
    use: "超长上下文、多模态理解与复杂推理",
    tags: ["reasoning", "long"],
    tagLabels: ["多模态", "长上下文"],
    price: "输入 9 · 输出 72/M",
    ratio: "0.18×",
    official: "参考 50 / 400",
    saving: "省 82%",
  },
  {
    id: "qwen/qwen3-coder",
    name: "Qwen 3 Coder",
    provider: "alibaba",
    icon: "QW",
    use: "代码库理解、调试与 Agent 开发",
    tags: ["coding", "long", "fast"],
    tagLabels: ["编程", "Agent"],
    price: "输入 4 · 输出 16/M",
    ratio: "0.12×",
    official: "参考 33 / 133",
    saving: "省 88%",
  },
  {
    id: "bytedance/seedance-2.0",
    name: "Seedance 2.0",
    provider: "bytedance",
    icon: "SD",
    use: "文生视频、图生视频与参考图创作",
    tags: ["video"],
    tagLabels: ["视频", "API Only"],
    price: "按生成量计费",
    ratio: "0.2×",
    official: "参考价按任务",
    saving: "省约 80%",
  },
];

const escapeHtml = (value) => String(value)
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#039;");

function modelCard(model, concept) {
  const search = [model.name, model.provider, model.id, model.use, ...model.tagLabels].join(" ");
  const categories = model.tags.join(" ");

  if (concept === "c") {
    return `
      <button class="model-card model-card-c" type="button"
        data-model-id="${escapeHtml(model.id)}" data-search="${escapeHtml(search)}" data-cats="${categories}">
        <span class="model-logo ${model.provider}">${model.icon}</span>
        <span class="model-name">
          <strong>${escapeHtml(model.name)}</strong>
          <span class="model-use">${escapeHtml(model.use)}</span>
        </span>
        <span class="compact-price"><b>${model.ratio}</b><small>${model.saving}</small></span>
      </button>`;
  }

  return `
    <button class="model-card model-card-${concept}" type="button"
      data-model-id="${escapeHtml(model.id)}" data-search="${escapeHtml(search)}" data-cats="${categories}">
      <span class="model-head">
        <span class="model-logo ${model.provider}">${model.icon}</span>
        <span class="model-name"><strong>${escapeHtml(model.name)}</strong><small>${model.provider}</small></span>
        <span class="ratio-badge">${model.ratio}</span>
      </span>
      <span class="model-use">${escapeHtml(model.use)}</span>
      <span class="model-tags">${model.tagLabels.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</span>
      <span class="model-price"><span>${escapeHtml(model.price)}</span><b class="select-model">选择</b></span>
    </button>`;
}

function renderModels(concept) {
  const grid = document.querySelector(`[data-model-grid="${concept}"]`);
  if (!grid) return;
  grid.innerHTML = models.map((model) => modelCard(model, concept)).join("");
}

function filterModels(concept) {
  const grid = document.querySelector(`[data-model-grid="${concept}"]`);
  if (!grid) return;
  const query = document.querySelector(`[data-model-search="${concept}"]`)?.value.trim().toLowerCase() || "";
  const activeCategory = document.querySelector(`[data-category-group="${concept}"] .category-chip.active`)?.dataset.category || "all";
  let visible = 0;

  grid.querySelectorAll(".model-card").forEach((card) => {
    const matchesQuery = !query || card.dataset.search.toLowerCase().includes(query);
    const matchesCategory = activeCategory === "all" || card.dataset.cats.split(" ").includes(activeCategory);
    const show = matchesQuery && matchesCategory;
    card.hidden = !show;
    if (show) visible += 1;
  });

  const empty = document.querySelector(`[data-empty="${concept}"]`);
  if (empty) empty.hidden = visible !== 0;
}

function bindCatalog(concept) {
  document.querySelector(`[data-model-search="${concept}"]`)?.addEventListener("input", () => filterModels(concept));
  const group = document.querySelector(`[data-category-group="${concept}"]`);
  group?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-category]");
    if (!chip) return;
    group.querySelectorAll(".category-chip").forEach((item) => item.classList.toggle("active", item === chip));
    filterModels(concept);
  });

  document.querySelector(`[data-model-grid="${concept}"]`)?.addEventListener("click", (event) => {
    const card = event.target.closest(".model-card");
    if (!card) return;
    const wasSelected = card.classList.contains("selected");
    card.parentElement.querySelectorAll(".model-card").forEach((item) => {
      item.classList.remove("selected");
      const button = item.querySelector(".select-model");
      if (button) button.textContent = "选择";
    });
    if (!wasSelected) {
      card.classList.add("selected");
      const button = card.querySelector(".select-model");
      if (button) button.textContent = "已选择";
    }
  });
}

function renderRecommendations(task) {
  const list = document.querySelector("[data-recommend-list]");
  if (!list) return;
  const normalized = task.toLowerCase();
  let recommended;
  if (normalized.includes("代码") || normalized.includes("编程")) {
    recommended = [models[4], models[2], models[0]];
  } else if (normalized.includes("视频") || normalized.includes("参考图")) {
    recommended = [models[5], models[3], models[1]];
  } else if (normalized.includes("文章") || normalized.includes("写作")) {
    recommended = [models[1], models[3], models[2]];
  } else {
    recommended = [models[2], models[0], models[1]];
  }

  const reasons = ["综合能力与工具调用最适合", "成本更低，适合高频请求", "高质量输出的稳妥备选"];
  const labels = ["首选", "性价比", "高质量"];
  list.innerHTML = recommended.map((model, index) => `
    <button class="recommend-card ${index === 0 ? "top" : ""}" type="button" data-model-id="${escapeHtml(model.id)}">
      <span class="recommend-rank">${labels[index]}</span>
      <span class="model-logo ${model.provider}">${model.icon}</span>
      <span class="model-name">
        <strong>${escapeHtml(model.name)}</strong>
        <span class="recommend-reason">${reasons[index]}</span>
        <span class="score-row"><span>质量 ${5 - index}/5</span><span>速度 ${index === 2 ? 4 : 5}/5</span></span>
      </span>
      <span class="recommend-price"><b>${model.ratio}</b><small>低至官方价</small></span>
    </button>`).join("");
}

function renderPriceList() {
  const target = document.querySelector("[data-price-list]");
  if (!target) return;
  target.innerHTML = models.slice(0, 4).map((model) => `
    <article class="price-row">
      <span class="model-logo ${model.provider}">${model.icon}</span>
      <span class="price-copy"><strong>${escapeHtml(model.name)}</strong><small>${escapeHtml(model.price)}</small></span>
      <span class="price-compare"><b>${model.ratio}</b><small>${escapeHtml(model.official)}</small><span class="save-badge">${model.saving}</span></span>
    </article>`).join("");
}

document.querySelectorAll("[data-jump]").forEach((button) => {
  button.addEventListener("click", () => document.getElementById(button.dataset.jump)?.scrollIntoView({ behavior: "smooth", inline: "center" }));
});

document.querySelectorAll("[data-task]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = document.querySelector("[data-task-input]");
    if (input) input.value = button.dataset.task;
  });
});

document.querySelector("[data-recommend]")?.addEventListener("click", () => {
  const input = document.querySelector("[data-task-input]");
  const task = input?.value.trim() || "创作机器人";
  renderRecommendations(task);
  const status = document.querySelector("[data-match-status]");
  if (status) status.textContent = `已根据任务重新匹配`;
  document.querySelector("[data-recommend-list]")?.scrollIntoView({ behavior: "smooth", block: "center" });
});

document.querySelector("[data-scroll-price]")?.addEventListener("click", () => {
  document.getElementById("price-board")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

["a", "b", "c"].forEach((concept) => {
  renderModels(concept);
  bindCatalog(concept);
});
renderRecommendations("我想做一个 Telegram 创作机器人");
renderPriceList();

