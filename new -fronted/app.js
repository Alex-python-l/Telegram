(() => {
  "use strict";

  const STORAGE = Object.freeze({
    model: "tele-preview-model",
    appearance: "tele-preview-appearance",
  });

  const models = [
    {
      id: "deepseek-v4-flash",
      name: "DeepSeek V4 Flash",
      provider: "DeepSeek",
      mark: "D",
      summary: "Fast reasoning for everyday conversations and structured work.",
      categories: ["chat", "reasoning"],
      tags: ["Fast", "Reasoning", "Text"],
      meta: "DeepSeek · Fast reasoning",
      selectable: true,
    },
    {
      id: "gpt-5-4",
      name: "GPT-5.4",
      provider: "OpenAI",
      mark: "G",
      summary: "High-capability reasoning, analysis, and tool-oriented workflows.",
      categories: ["chat", "reasoning"],
      tags: ["Reasoning", "Tools", "Text"],
      meta: "OpenAI · Advanced reasoning",
      selectable: true,
    },
    {
      id: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      provider: "Anthropic",
      mark: "C",
      summary: "Balanced writing and analysis with image understanding and text output.",
      categories: ["chat", "reasoning"],
      tags: ["Image input", "Text output", "Long context"],
      meta: "Anthropic · Image input, text output",
      selectable: true,
    },
    {
      id: "gemini-3-5-flash",
      name: "Gemini 3.5 Flash",
      provider: "Google",
      mark: "G",
      summary: "Responsive multimodal understanding for compact, frequent requests.",
      categories: ["chat"],
      tags: ["Fast", "Multimodal input", "Text output"],
      meta: "Google · Fast multimodal input",
      selectable: true,
    },
    {
      id: "qwen3-coder",
      name: "Qwen3 Coder",
      provider: "Qwen",
      mark: "Q",
      summary: "Code generation, repository reasoning, and technical explanations.",
      categories: ["chat", "reasoning"],
      tags: ["Coding", "Tools", "Text"],
      meta: "Qwen · Code and technical work",
      selectable: true,
    },
    {
      id: "seedance-2-0",
      name: "Seedance 2.0",
      provider: "ByteDance",
      mark: "S",
      summary: "Video generation exposed through the API workflow only.",
      categories: ["media"],
      tags: ["Video output", "Async"],
      meta: "ByteDance · Video generation",
      selectable: false,
    },
    {
      id: "wan-2-7",
      name: "Wan 2.7",
      provider: "Alibaba",
      mark: "W",
      summary: "Video generation for API clients with asynchronous job delivery.",
      categories: ["media"],
      tags: ["Video output", "API"],
      meta: "Alibaba · Video generation",
      selectable: false,
    },
  ];

  const pages = new Set(["overview", "models", "account"]);
  const modelList = document.querySelector("#modelList");
  const modelSearch = document.querySelector("#modelSearch");
  const modelCount = document.querySelector("#modelCount");
  const modelFilters = document.querySelector("#modelFilters");
  const dialog = document.querySelector("#actionSheet");
  const sheetContent = document.querySelector("#sheetContent");
  const toast = document.querySelector("#toast");
  const appearanceValue = document.querySelector("#appearanceValue");
  const themeColor = document.querySelector('meta[name="theme-color"]');

  let activeFilter = "all";
  let toastTimer = 0;
  let selectedModel = getSelectedModel();
  let appearance = getStoredAppearance();

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // The static preview still works if storage is unavailable.
    }
  }

  function getSelectedModel() {
    const saved = safeStorageGet(STORAGE.model);
    return models.find((model) => model.id === saved && model.selectable) || models[0];
  }

  function getStoredAppearance() {
    const saved = safeStorageGet(STORAGE.appearance);
    return ["system", "light", "dark"].includes(saved) ? saved : "system";
  }

  function resolvedTheme() {
    if (appearance !== "system") return appearance;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyAppearance() {
    const resolved = resolvedTheme();
    document.documentElement.dataset.theme = resolved;
    appearanceValue.textContent = appearance[0].toUpperCase() + appearance.slice(1);
    themeColor.setAttribute("content", resolved === "dark" ? "#000000" : "#f5f5f7");
  }

  function updateGreeting() {
    const now = new Date();
    const hour = now.getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const dateLabel = new Intl.DateTimeFormat("en", {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(now);
    document.querySelector("#greeting").textContent = greeting;
    document.querySelector("#todayLabel").textContent = dateLabel;
  }

  function updateCurrentModel() {
    document.querySelector("#currentModelMark").textContent = selectedModel.mark;
    document.querySelector("#currentModelName").textContent = selectedModel.name;
    document.querySelector("#currentModelMeta").textContent = selectedModel.meta;
  }

  function filteredModels() {
    const query = modelSearch.value.trim().toLocaleLowerCase();
    return models.filter((model) => {
      const inFilter = activeFilter === "all" || model.categories.includes(activeFilter);
      const haystack = `${model.name} ${model.provider} ${model.summary} ${model.tags.join(" ")}`.toLocaleLowerCase();
      return inFilter && (!query || haystack.includes(query));
    });
  }

  function renderModels() {
    const visible = filteredModels();
    modelCount.textContent = `${visible.length} ${visible.length === 1 ? "model" : "models"}`;

    if (!visible.length) {
      modelList.innerHTML = '<div class="empty-state">No models match this search.</div>';
      return;
    }

    modelList.innerHTML = visible
      .map((model) => {
        const isSelected = model.id === selectedModel.id;
        const tags = model.tags.map((tag) => `<span>${tag}</span>`).join("");
        const status = isSelected
          ? '<svg aria-label="Selected"><use href="#icon-check"></use></svg>'
          : '<svg aria-hidden="true" class="chevron"><use href="#icon-chevron"></use></svg>';
        const apiLabel = model.selectable ? "" : '<span class="api-label">API only</span>';
        return `
          <button class="catalog-model${isSelected ? " is-selected" : ""}" type="button" data-model="${model.id}">
            <span class="model-monogram">${model.mark}</span>
            <span class="catalog-model-copy">
              <span class="catalog-model-title"><strong>${model.name}</strong>${apiLabel}</span>
              <small>${model.provider} · ${model.summary}</small>
              <span class="model-tags">${tags}</span>
            </span>
            <span class="model-status">${status}</span>
          </button>`;
      })
      .join("");
  }

  function routeTo(route, updateHistory = true) {
    const nextRoute = pages.has(route) ? route : "overview";
    document.querySelectorAll("[data-page]").forEach((page) => {
      page.classList.toggle("is-active", page.dataset.page === nextRoute);
    });
    document.querySelectorAll("[data-route]").forEach((button) => {
      const isActive = button.dataset.route === nextRoute;
      button.classList.toggle("is-active", isActive);
      if (button.matches(".side-nav-item, .bottom-nav-item")) {
        button.setAttribute("aria-current", isActive ? "page" : "false");
      }
    });

    if (updateHistory) {
      const url = new URL(window.location.href);
      if (nextRoute === "overview") url.searchParams.delete("page");
      else url.searchParams.set("page", nextRoute);
      window.history.replaceState({ page: nextRoute }, "", url);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function showToast(message) {
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add("is-visible");
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2200);
  }

  function sheetMarkup(kind, model) {
    const templates = {
      topup: `
        <div class="sheet-content">
          <span class="sheet-icon">+</span>
          <h2 id="sheetTitle">Top up Service credits</h2>
          <p>This is a visual prototype. No payment request will be created.</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>Starter</strong><span>50 credits</span></div>
            <div class="sheet-list-row"><strong>Standard</strong><span>120 credits</span></div>
            <div class="sheet-list-row"><strong>Flexible</strong><span>400 credits</span></div>
          </div>
          <button class="sheet-button" type="button" data-demo-action="topup">Preview top up</button>
        </div>`,
      activity: `
        <div class="sheet-content">
          <span class="sheet-icon">A</span>
          <h2 id="sheetTitle">Recent activity</h2>
          <p>Illustrative usage records for the standalone interface.</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>DeepSeek V4 Flash</strong><span>0.18 credits</span></div>
            <div class="sheet-list-row"><strong>GPT-5.4</strong><span>0.74 credits</span></div>
            <div class="sheet-list-row"><strong>Claude Sonnet 4.6</strong><span>0.42 credits</span></div>
            <div class="sheet-list-row"><strong>Gemini 3.5 Flash</strong><span>0.11 credits</span></div>
          </div>
        </div>`,
      key: `
        <div class="sheet-content">
          <span class="sheet-icon">K</span>
          <h2 id="sheetTitle">API keys</h2>
          <p>The value below is a fictional sample. This preview cannot create, revoke, or transmit keys.</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>Personal key</strong><span>relay_demo_••••4F2A</span></div>
          </div>
          <button class="sheet-button secondary" type="button" data-demo-action="copy">Copy sample label</button>
        </div>`,
      docs: `
        <div class="sheet-content">
          <span class="sheet-icon">D</span>
          <h2 id="sheetTitle">Developer documentation</h2>
          <p>Production documentation is intentionally disconnected from this frontend-only concept.</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>Chat completions</strong><span>POST /v1/chat/completions</span></div>
            <div class="sheet-list-row"><strong>Video jobs</strong><span>POST /v1/videos</span></div>
            <div class="sheet-list-row"><strong>Authentication</strong><span>Bearer API key</span></div>
          </div>
        </div>`,
      language: `
        <div class="sheet-content">
          <span class="sheet-icon">L</span>
          <h2 id="sheetTitle">Language</h2>
          <p>The concept is English-first. Translation switching is not connected in this static version.</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>English</strong><span>Selected</span></div>
            <div class="sheet-list-row"><strong>简体中文</strong><span>Available in production</span></div>
            <div class="sheet-list-row"><strong>日本語</strong><span>Available in production</span></div>
            <div class="sheet-list-row"><strong>Русский</strong><span>Available in production</span></div>
          </div>
        </div>`,
    };

    if (kind === "model" && model) {
      return `
        <div class="sheet-content">
          <span class="sheet-icon">${model.mark}</span>
          <h2 id="sheetTitle">${model.name}</h2>
          <p>${model.summary}</p>
          <div class="sheet-list">
            <div class="sheet-list-row"><strong>Provider</strong><span>${model.provider}</span></div>
            <div class="sheet-list-row"><strong>Interface</strong><span>${model.selectable ? "Bot and API" : "API only"}</span></div>
            <div class="sheet-list-row"><strong>Output</strong><span>${model.categories.includes("media") ? "Video" : "Text"}</span></div>
          </div>
          ${model.selectable ? '<button class="sheet-button" type="button" data-select-from-sheet="' + model.id + '">Use this model</button>' : '<p class="sheet-message">Media models are not selectable as the Bot conversation model.</p>'}
        </div>`;
    }
    return templates[kind] || templates.activity;
  }

  function openSheet(kind, model = null) {
    sheetContent.innerHTML = sheetMarkup(kind, model);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function closeSheet() {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  function selectModel(model) {
    if (!model.selectable) {
      openSheet("model", model);
      return;
    }
    selectedModel = model;
    safeStorageSet(STORAGE.model, model.id);
    updateCurrentModel();
    renderModels();
    closeSheet();
    showToast(`${model.name} selected`);
  }

  document.addEventListener("click", (event) => {
    const routeButton = event.target.closest("[data-route]");
    if (routeButton) {
      routeTo(routeButton.dataset.route);
      return;
    }

    const sheetButton = event.target.closest("[data-sheet]");
    if (sheetButton) {
      openSheet(sheetButton.dataset.sheet);
      return;
    }

    const modelButton = event.target.closest("[data-model]");
    if (modelButton) {
      const model = models.find((item) => item.id === modelButton.dataset.model);
      if (model) selectModel(model);
      return;
    }

    const filterButton = event.target.closest("[data-filter]");
    if (filterButton) {
      activeFilter = filterButton.dataset.filter;
      modelFilters.querySelectorAll("button").forEach((button) => {
        button.classList.toggle("is-active", button === filterButton);
      });
      renderModels();
      return;
    }

    const sheetSelect = event.target.closest("[data-select-from-sheet]");
    if (sheetSelect) {
      const model = models.find((item) => item.id === sheetSelect.dataset.selectFromSheet);
      if (model) selectModel(model);
      return;
    }

    if (event.target.closest("[data-close-sheet]")) {
      closeSheet();
      return;
    }

    const demoAction = event.target.closest("[data-demo-action]");
    if (demoAction) {
      closeSheet();
      showToast(demoAction.dataset.demoAction === "copy" ? "Sample label copied in the preview" : "No payment was created");
    }
  });

  modelSearch.addEventListener("input", renderModels);

  document.querySelector("#appearanceToggle").addEventListener("click", () => {
    const order = ["system", "light", "dark"];
    appearance = order[(order.indexOf(appearance) + 1) % order.length];
    safeStorageSet(STORAGE.appearance, appearance);
    applyAppearance();
    showToast(`Appearance: ${appearance}`);
  });

  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (appearance === "system") applyAppearance();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
      event.preventDefault();
      routeTo("models");
      window.setTimeout(() => modelSearch.focus(), 80);
    }
    if (event.key === "Escape" && dialog.open) closeSheet();
  });

  dialog.addEventListener("click", (event) => {
    const bounds = dialog.getBoundingClientRect();
    const outside =
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom;
    if (outside) closeSheet();
  });

  const initialRoute = new URLSearchParams(window.location.search).get("page") || "overview";
  applyAppearance();
  updateGreeting();
  updateCurrentModel();
  renderModels();
  routeTo(initialRoute, false);
})();
