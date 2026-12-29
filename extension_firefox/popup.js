document.addEventListener("DOMContentLoaded", () => {
  const langSelect = document.getElementById("lang");
  const useLocalNlp = document.getElementById("useLocalNlp");
  const nlpEndpoint = document.getElementById("nlpEndpoint");
  const endpointField = document.getElementById("endpointField");
  const nlpMasker = document.getElementById("nlpMasker");
  const maskerField = document.getElementById("maskerField");
  const captionColorInput = document.getElementById("captionColor");
  const colorHexLabel = document.getElementById("colorHexLabel");
  const apiKeyInput = document.getElementById("apiKey");
  const preserveStem = document.getElementById("preserveStem");
  const enabled = document.getElementById("enabled");
  const status = document.getElementById("status");
  const offlineBtn = document.getElementById("offlineBtn");
  const offlineHint = document.getElementById("offlineHint");
  const swatchBtns = document.querySelectorAll(".swatch-btn");
  const extApi = globalThis.browser || globalThis.chrome;
  const usesBrowserPromises = Boolean(globalThis.browser?.storage?.local);

  function storageGet(defaults) {
    if (usesBrowserPromises) {
      return extApi.storage.local.get(defaults);
    }
    return new Promise((resolve) => extApi.storage.local.get(defaults, resolve));
  }

  function storageSet(values) {
    if (usesBrowserPromises) {
      return extApi.storage.local.set(values);
    }
    return new Promise((resolve) => extApi.storage.local.set(values, resolve));
  }

  const LEGACY_DARK_COLOR_MAP = {
    "#ffffff": "#193448",
    "#171717": "#193448",
    "#7dd3fc": "#286784",
    "#86efac": "#2e6b56",
    "#fde047": "#92552b",
    "#f9a8d4": "#70518a"
  };

  function normalizeColorForLightTheme(hex) {
    const clean = (hex || "#193448").toLowerCase();
    if (LEGACY_DARK_COLOR_MAP[clean]) return LEGACY_DARK_COLOR_MAP[clean];
    if (/^#[0-9a-f]{6}$/.test(clean)) {
      const r = parseInt(clean.slice(1, 3), 16) / 255;
      const g = parseInt(clean.slice(3, 5), 16) / 255;
      const b = parseInt(clean.slice(5, 7), 16) / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (lum > 0.65) return "#193448";
    }
    return clean;
  }

  function syncColorUI(hex) {
    const normalized = (hex || "#193448").toLowerCase();
    captionColorInput.value = normalized;
    colorHexLabel.textContent = normalized.toUpperCase();
    swatchBtns.forEach((btn) => {
      btn.classList.toggle("selected", btn.dataset.color.toLowerCase() === normalized);
    });
  }

  function syncEndpointState() {
    const isActive = useLocalNlp.checked;
    nlpEndpoint.disabled = !isActive;
    endpointField.style.opacity = isActive ? "1" : "0.6";
    nlpMasker.disabled = !isActive;
    maskerField.style.opacity = isActive ? "1" : "0.6";
  }

  function setStatus(message, tone = "success", clearAfterMs = 0) {
    const colors = {
      success: "#2e6b56",
      error: "#a4474a",
      info: "#347596"
    };
    status.style.color = colors[tone] || colors.success;
    status.textContent = message;
    if (clearAfterMs > 0) {
      setTimeout(() => {
        if (status.textContent === message) status.textContent = "";
      }, clearAfterMs);
    }
  }

  storageGet({
    targetLang: "kn",
    useLocalNlp: true,
    nlpEndpoint: "http://127.0.0.1:8000",
    nlpMasker: "spacy_hybrid",
    captionColor: "#193448",
    apiKey: "",
    preserveStem: true,
    enabled: true
  }).then((prefs) => {
    langSelect.value = prefs.targetLang;
    useLocalNlp.checked = prefs.useLocalNlp;
    nlpEndpoint.value = prefs.nlpEndpoint || "http://127.0.0.1:8000";
    nlpMasker.value = prefs.nlpMasker === "gliner" ? "gliner" : "spacy_hybrid";
    syncColorUI(normalizeColorForLightTheme(prefs.captionColor));
    apiKeyInput.value = prefs.apiKey;
    preserveStem.checked = prefs.preserveStem;
    enabled.checked = prefs.enabled;
    syncEndpointState();
  });

  useLocalNlp.addEventListener("change", syncEndpointState);

  captionColorInput.addEventListener("input", () => {
    syncColorUI(captionColorInput.value);
  });

  swatchBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      syncColorUI(btn.dataset.color);
    });
  });

  document.getElementById("saveBtn").addEventListener("click", () => {
    storageSet({
      targetLang: langSelect.value,
      useLocalNlp: useLocalNlp.checked,
      nlpEndpoint: nlpEndpoint.value.trim() || "http://127.0.0.1:8000",
      nlpMasker: nlpMasker.value === "gliner" ? "gliner" : "spacy_hybrid",
      captionColor: captionColorInput.value,
      apiKey: apiKeyInput.value.trim(),
      preserveStem: preserveStem.checked,
      enabled: enabled.checked
    }).then(() => {
      setStatus("Saved. Active tab updated.", "success", 2400);
    });
  });

  if (!("Translator" in self)) {
    offlineBtn.style.display = "none";
    offlineHint.style.display = "block";
    offlineHint.textContent =
      "Firefox uses the local Indic ONNX server or Gemini API (built-in Translator API is Chromium-only).";
  }

  offlineBtn.addEventListener("click", async () => {
    const lang = langSelect.value;
    if (!("Translator" in self)) {
      setStatus("Offline AI is not supported in this browser.", "error");
      return;
    }
    try {
      const avail = await self.Translator.availability({
        sourceLanguage: "en",
        targetLanguage: lang
      });
      if (avail === "unavailable") {
        setStatus("Offline pack unavailable for this language.", "error");
        return;
      }
      setStatus("Starting offline pack download...", "info");
      await self.Translator.create({
        sourceLanguage: "en",
        targetLanguage: lang,
        monitor(m) {
          m.addEventListener("downloadprogress", (e) => {
            setStatus(`Downloading pack: ${Math.round(e.loaded * 100)}%`, "info");
          });
        }
      });
      setStatus("Offline language pack ready.", "success");
    } catch (_) {
      setStatus("Download failed. Check Chrome version.", "error");
    }
  });
});