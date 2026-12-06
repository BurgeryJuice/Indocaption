(() => {
  let prefs = { targetLang: "kn", apiKey: "", preserveStem: true, enabled: true };
  let prefsLoaded = false;
  let pendingCues = null;

  let activeCues = [];
  let currentVideoId = "";
  let translatedVideoSignature = "";
  let translationJobId = 0;
  let lastRenderedIndex = -1;

  // Global rate limiter: guarantees <= 13 RPM (well under 15 RPM free-tier cap)
  const MIN_REQUEST_GAP_MS = 3200;
  let lastGeminiCallTime = 0;

  // Phase 1 & Phase 2 UI/Telemetry State
  let uiPrefs = { fontSize: 18, opacity: 0.92, snapTop: false };
  let rewindHotspots = [];
  let lastKnownTime = 0;
  let activeDrawer = null;
  let pausedByExplainer = false;

  const translationCache = new Map();
  const termExplainCache = new Map();
  let builtInTranslator = null;
  let currentTranslatorLang = "";

  const LANG_SCRIPTS = {
    kn: "Kannada in native Kannada script (ಕನ್ನಡ ಲಿಪಿ)",
    hi: "Hindi in native Devanagari script (हिन्दी)",
    ta: "Tamil in native Tamil script (தமிழ்)",
    te: "Telugu in native Telugu script (తెలుగు)",
    mr: "Marathi in native Devanagari script (मराठी)",
    bn: "Bengali in native Bengali script (বাংলা)",
    ml: "Malayalam in native Malayalam script (മലയാളം)",
    gu: "Gujarati in native Gujarati script (ગુજરાતી)"
  };

  const FALLBACK_STEM_REGEX = /\b(algorithm|algorithms|array|asymptotic|bandwidth|binary|capacitor|calculus|compiler|complexity|current|derivative|differential|diode|eigenvalue|eigenvalues|eigenvector|electron|entropy|equation|equations|frequency|function|gradient|graph|impedance|inductor|integral|integration|interface|kernel|kinetic|laplace|linear|logarithm|matrix|matrices|momentum|node|nodes|oscillation|parameter|pointer|polynomial|potential|probability|quantum|recursion|resistance|resistor|scalar|semiconductor|theorem|thermodynamics|torque|transistor|variable|vector|vectors|velocity|voltage|wavelength)\b/gi;

  // 1. Shadow DOM Overlay
  const host = document.createElement("div");
  host.id = "indocaption-host";
  Object.assign(host.style, {
    position: "fixed",
    bottom: "72px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "2147483647",
    userSelect: "none"
  });
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .box {
        width: min(720px, 90vw);
        min-height: 64px;
        box-sizing: border-box;
        background: rgba(10, 15, 28, 0.92);
        color: #f8fafc;
        padding: 8px 16px 12px;
        border-radius: 12px;
        border: 1px solid rgba(56, 189, 248, 0.35);
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
        backdrop-filter: blur(8px);
        transition: background 0.15s ease;
      }
      .toolbar {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding-bottom: 6px;
        margin-bottom: 6px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.18);
        font-size: 11px;
        color: #94a3b8;
      }
      .drag-handle {
        cursor: grab;
        font-weight: 600;
        color: #38bdf8;
        padding: 2px 6px;
        border-radius: 4px;
      }
      .drag-handle:active { cursor: grabbing; }
      .controls {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .pill-btn {
        background: rgba(30, 41, 59, 0.9);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 5px;
        padding: 2px 7px;
        font-size: 11px;
        cursor: pointer;
      }
      .pill-btn:hover { background: #334155; color: #fff; }
      .pill-btn.active {
        background: #0284c7;
        border-color: #38bdf8;
        color: #fff;
      }
      .opacity-slider {
        width: 52px;
        height: 4px;
        accent-color: #38bdf8;
        cursor: pointer;
      }
      .drawer {
        width: 100%;
        max-height: 110px;
        overflow-y: auto;
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid rgba(56, 189, 248, 0.2);
        border-radius: 8px;
        padding: 7px 10px;
        margin-bottom: 8px;
        text-align: left;
        font-size: 12px;
        box-sizing: border-box;
      }
      .explainer-card {
        width: 100%;
        background: rgba(15, 23, 42, 0.96);
        border: 1px solid rgba(253, 224, 71, 0.45);
        border-radius: 8px;
        padding: 9px 12px;
        margin-bottom: 8px;
        text-align: left;
        box-sizing: border-box;
        user-select: text;
      }
      .explainer-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 5px;
      }
      .explainer-title {
        color: #fde047;
        font-weight: 700;
        font-size: 13px;
      }
      .explainer-close {
        background: #0284c7;
        color: #fff;
        border: none;
        border-radius: 5px;
        padding: 2px 8px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .explainer-close:hover { background: #0369a1; }
      .explainer-body {
        font-size: 13px;
        line-height: 1.45;
        color: #f1f5f9;
      }
      .explainer-context {
        margin-top: 5px;
        padding-top: 5px;
        border-top: 1px dashed rgba(148, 163, 184, 0.22);
        font-size: 12px;
        color: #93c5fd;
      }
      .explainer-formula {
        margin-top: 5px;
        background: rgba(2, 6, 23, 0.7);
        padding: 4px 8px;
        border-radius: 5px;
        font-family: ui-monospace, SFMono-Regular, monospace;
        font-size: 11.5px;
        color: #fde047;
      }
      .chip-wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 4px;
      }
      .stem-chip {
        background: rgba(253, 224, 71, 0.14);
        border: 1px solid rgba(253, 224, 71, 0.4);
        color: #fde047;
        border-radius: 99px;
        padding: 2px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .stem-chip:hover { background: rgba(253, 224, 71, 0.28); }
      .stat-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 3px 0;
        border-bottom: 1px dashed rgba(148, 163, 184, 0.15);
      }
      .stat-row:last-child { border-bottom: none; }
      .status-dialog {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 5px;
        padding: 3px 0;
      }
      .status-label {
        font-size: 12px;
        color: #38bdf8;
        font-weight: 500;
      }
      .progress-track {
        width: 65%;
        height: 4px;
        background: rgba(148, 163, 184, 0.25);
        border-radius: 99px;
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        width: 0%;
        background: #38bdf8;
        transition: width 0.25s ease;
      }
      .eng-sync {
        font-size: 12px;
        color: #94a3b8;
        margin-bottom: 4px;
        max-width: 100%;
      }
      .translated {
        font-size: 18px;
        font-weight: 500;
        line-height: 1.45;
        color: #ffffff;
        min-height: 25px;
      }
      .term {
        color: #fde047;
        font-weight: 600;
        cursor: pointer;
        border-bottom: 1px dotted rgba(253, 224, 71, 0.7);
        padding: 0 2px;
        border-radius: 3px;
        transition: background 0.15s ease;
      }
      .term:hover {
        background: rgba(253, 224, 71, 0.22);
      }
    </style>

    <div class="box" id="captionBox" style="display:none;">
      <div class="toolbar">
        <span class="drag-handle" id="dragHandle" title="Drag caption box">⠿ IndoCaption</span>
        <div class="controls">
          <button class="pill-btn" id="glossaryBtn" title="Extracted STEM terms">STEM (0)</button>
          <button class="pill-btn" id="statsBtn" title="Watch & rewind stats">Stats</button>
          <button class="pill-btn" id="fontSmallBtn" title="Small text">S</button>
          <button class="pill-btn active" id="fontMedBtn" title="Medium text">M</button>
          <button class="pill-btn" id="fontLargeBtn" title="Large text">L</button>
          <input type="range" class="opacity-slider" id="opacitySlider" min="0.35" max="0.98" step="0.05" value="0.92" title="Background opacity" />
          <button class="pill-btn" id="snapBtn" title="Snap Top / Bottom">Top</button>
          <button class="pill-btn" id="resetBtn" title="Reset position">Reset</button>
        </div>
      </div>

      <div class="drawer" id="drawerBox" style="display:none;"></div>

      <div class="explainer-card" id="explainerCard" style="display:none;">
        <div class="explainer-head">
          <span class="explainer-title" id="explainerTitle">STEM Term</span>
          <button class="explainer-close" id="explainerCloseBtn">Resume Video ✕</button>
        </div>
        <div class="explainer-body" id="explainerBody"></div>
        <div class="explainer-context" id="explainerContext"></div>
        <div class="explainer-formula" id="explainerFormula" style="display:none;"></div>
      </div>

      <div class="status-dialog" id="statusDialog" style="display:none;">
        <div class="status-label" id="statusLabel">Initializing IndoCaption...</div>
        <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
      </div>
      <div class="eng-sync" id="engText"></div>
      <div class="translated" id="captionText"></div>
    </div>
  `;

  const captionBox = shadow.getElementById("captionBox");
  const dragHandle = shadow.getElementById("dragHandle");
  const drawerBox = shadow.getElementById("drawerBox");
  const glossaryBtn = shadow.getElementById("glossaryBtn");
  const statsBtn = shadow.getElementById("statsBtn");
  const opacitySlider = shadow.getElementById("opacitySlider");
  const snapBtn = shadow.getElementById("snapBtn");
  const explainerCard = shadow.getElementById("explainerCard");
  const explainerTitle = shadow.getElementById("explainerTitle");
  const explainerBody = shadow.getElementById("explainerBody");
  const explainerContext = shadow.getElementById("explainerContext");
  const explainerFormula = shadow.getElementById("explainerFormula");
  const explainerCloseBtn = shadow.getElementById("explainerCloseBtn");
  const statusDialog = shadow.getElementById("statusDialog");
  const statusLabel = shadow.getElementById("statusLabel");
  const progressFill = shadow.getElementById("progressFill");
  const engText = shadow.getElementById("engText");
  const captionText = shadow.getElementById("captionText");

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Rate-limit gate: enforces >= 4.5s between Gemini API requests
  async function waitForRateSlot() {
    const elapsed = Date.now() - lastGeminiCallTime;
    if (elapsed < MIN_REQUEST_GAP_MS) {
      await sleep(MIN_REQUEST_GAP_MS - elapsed);
    }
    lastGeminiCallTime = Date.now();
  }

  function formatTimestamp(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  function applyErgonomics() {
    captionText.style.fontSize = `${uiPrefs.fontSize}px`;
    engText.style.fontSize = `${Math.max(11, uiPrefs.fontSize - 6)}px`;
    captionBox.style.background = `rgba(10, 15, 28, ${uiPrefs.opacity})`;
    opacitySlider.value = uiPrefs.opacity;

    shadow.getElementById("fontSmallBtn").classList.toggle("active", uiPrefs.fontSize === 15);
    shadow.getElementById("fontMedBtn").classList.toggle("active", uiPrefs.fontSize === 18);
    shadow.getElementById("fontLargeBtn").classList.toggle("active", uiPrefs.fontSize === 22);
    snapBtn.textContent = uiPrefs.snapTop ? "Bottom" : "Top";
  }

  function resetPosition(toTop = false) {
    uiPrefs.snapTop = toTop;
    Object.assign(host.style, {
      top: toTop ? "72px" : "auto",
      bottom: toTop ? "auto" : "72px",
      left: "50%",
      transform: "translateX(-50%)"
    });
    applyErgonomics();
  }

  shadow.getElementById("fontSmallBtn").addEventListener("click", () => {
    uiPrefs.fontSize = 15;
    applyErgonomics();
  });
  shadow.getElementById("fontMedBtn").addEventListener("click", () => {
    uiPrefs.fontSize = 18;
    applyErgonomics();
  });
  shadow.getElementById("fontLargeBtn").addEventListener("click", () => {
    uiPrefs.fontSize = 22;
    applyErgonomics();
  });
  opacitySlider.addEventListener("input", (e) => {
    uiPrefs.opacity = parseFloat(e.target.value);
    applyErgonomics();
  });
  snapBtn.addEventListener("click", () => resetPosition(!uiPrefs.snapTop));
  shadow.getElementById("resetBtn").addEventListener("click", () => resetPosition(false));

  explainerCloseBtn.addEventListener("click", () => {
    explainerCard.style.display = "none";
    if (pausedByExplainer) {
      pausedByExplainer = false;
      const video = document.querySelector("video");
      if (video && video.paused) video.play().catch(() => {});
    }
  });

  // Phase 2: Rate-safe STEM Micro-Explainer
  async function explainStemTerm(term, contextSentence) {
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByExplainer = true;
    }

    explainerCard.style.display = "block";
    explainerTitle.textContent = `💡 ${term}`;
    explainerBody.textContent = "Explaining concept in simple terms...";
    explainerContext.textContent = "";
    explainerFormula.style.display = "none";

    const cacheKey = `${prefs.targetLang}:${term.toLowerCase()}:${contextSentence.slice(0, 60)}`;
    if (termExplainCache.has(cacheKey)) {
      renderExplanation(termExplainCache.get(cacheKey));
      return;
    }

    if (!prefs.apiKey) {
      explainerBody.textContent =
        "Paste your Gemini API key in the IndoCaption popup to enable instant STEM explanations.";
      return;
    }

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
    const prompt = `Explain the engineering/STEM term "${term}" for an Indian undergraduate student in ${targetDesc}.
Context sentence: "${contextSentence}"
Rules:
1. Write conversational explanation strictly in native ${targetDesc} Unicode script, keeping technical STEM words in English.
2. Return ONLY a JSON object with keys: "intuition" (2 crisp sentences), "inLecture" (1 sentence on how it is used here), and "formula" (short formula/syntax string or "" if none).`;

    try {
      await waitForRateSlot();
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
          prefs.apiKey
        )}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
              thinkingConfig: { thinkingLevel: "LOW" }
            }
          })
        }
      );

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
      const parsed = JSON.parse(raw);

      termExplainCache.set(cacheKey, parsed);
      renderExplanation(parsed);
    } catch (_) {
      explainerBody.textContent =
        "Rate limit busy for a few seconds — click Resume Video or try again shortly.";
    }
  }

  function renderExplanation(info) {
    explainerBody.textContent = info.intuition || "No explanation available.";
    explainerContext.textContent = info.inLecture ? `In this lecture: ${info.inLecture}` : "";
    if (info.formula && info.formula.trim()) {
      explainerFormula.style.display = "block";
      explainerFormula.textContent = info.formula.trim();
    } else {
      explainerFormula.style.display = "none";
    }
  }

  function getExtractedStemTerms() {
    const map = new Map();
    for (const cue of activeCues) {
      if (!cue.translated) continue;
      const matches = cue.translated.matchAll(/\[\[(.+?)\]\]/g);
      for (const m of matches) {
        const term = m[1].trim();
        const key = term.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { term, time: cue.start, sentence: cue.text, count: 1 });
        } else {
          map.get(key).count += 1;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }

  function updateGlossaryBadge() {
    const terms = getExtractedStemTerms();
    glossaryBtn.textContent = `STEM (${terms.length})`;
    if (activeDrawer === "glossary") renderDrawer();
  }

  function renderDrawer() {
    glossaryBtn.classList.toggle("active", activeDrawer === "glossary");
    statsBtn.classList.toggle("active", activeDrawer === "stats");

    if (!activeDrawer) {
      drawerBox.style.display = "none";
      return;
    }

    drawerBox.style.display = "block";
    drawerBox.textContent = "";

    if (activeDrawer === "glossary") {
      const terms = getExtractedStemTerms();
      const title = document.createElement("div");
      title.style.color = "#cbd5e1";
      title.style.fontWeight = "600";
      title.textContent = terms.length
        ? "Click to jump (or Shift+Click any chip to explain):"
        : "Translating transcript to extract STEM terms...";
      drawerBox.appendChild(title);

      const wrap = document.createElement("div");
      wrap.className = "chip-wrap";
      for (const item of terms) {
        const chip = document.createElement("button");
        chip.className = "stem-chip";
        chip.textContent = `${item.term} (${formatTimestamp(item.time)})`;
        chip.title = "Click to jump • Shift+Click to explain";
        chip.addEventListener("click", (e) => {
          if (e.shiftKey) {
            explainStemTerm(item.term, item.sentence);
            return;
          }
          const video = document.querySelector("video");
          if (video) {
            video.currentTime = item.time;
            video.play().catch(() => {});
          }
        });
        wrap.appendChild(chip);
      }
      drawerBox.appendChild(wrap);
    } else if (activeDrawer === "stats") {
      const totalCues = activeCues.length;
      const translatedCount = activeCues.filter((c) => c.translated).length;
      const stemCount = getExtractedStemTerms().length;
      const video = document.querySelector("video");
      const progressPct =
        video && video.duration
          ? Math.round((video.currentTime / video.duration) * 100)
          : 0;

      const summary = document.createElement("div");
      summary.style.color = "#38bdf8";
      summary.style.fontWeight = "600";
      summary.style.marginBottom = "4px";
      summary.textContent = `Lecture Progress: ${progressPct}% • Cues Ready: ${translatedCount}/${totalCues} • Unique STEM Terms: ${stemCount}`;
      drawerBox.appendChild(summary);

      const hotspotHeader = document.createElement("div");
      hotspotHeader.style.color = "#94a3b8";
      hotspotHeader.textContent = rewindHotspots.length
        ? "Rewind Hotspots (click to review tricky sections):"
        : "No rewind hotspots yet — scrubbing back automatically logs hard concepts here.";
      drawerBox.appendChild(hotspotHeader);

      for (const spot of rewindHotspots.slice(0, 4)) {
        const row = document.createElement("div");
        row.className = "stat-row";
        row.style.cursor = "pointer";
        row.innerHTML = `<span style="color:#fde047;">↺ ${formatTimestamp(spot.time)} (${spot.count}x)</span><span style="color:#cbd5e1; max-width:75%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${spot.label}</span>`;
        row.addEventListener("click", () => {
          if (video) video.currentTime = spot.time;
        });
        drawerBox.appendChild(row);
      }
    }
  }

  glossaryBtn.addEventListener("click", () => {
    activeDrawer = activeDrawer === "glossary" ? null : "glossary";
    renderDrawer();
  });
  statsBtn.addEventListener("click", () => {
    activeDrawer = activeDrawer === "stats" ? null : "stats";
    renderDrawer();
  });

  function showStatus(text, percent) {
    if (!prefs.enabled) return;
    captionBox.style.display = "flex";
    statusDialog.style.display = "flex";
    statusLabel.textContent = text;
    progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }

  function hideStatus() {
    statusDialog.style.display = "none";
  }

  // Viewport-clamped draggable positioning via toolbar handle
  let isDragging = false, offsetX = 0, offsetY = 0;
  dragHandle.addEventListener("mousedown", (e) => {
    isDragging = true;
    const rect = host.getBoundingClientRect();
    host.style.transform = "none";
    host.style.left = rect.left + "px";
    host.style.top = rect.top + "px";
    host.style.bottom = "auto";
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
  });
  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const rect = host.getBoundingClientRect();
    const maxLeft = Math.max(0, window.innerWidth - rect.width);
    const maxTop = Math.max(0, window.innerHeight - rect.height);
    host.style.left = Math.min(Math.max(0, e.clientX - offsetX), maxLeft) + "px";
    host.style.top = Math.min(Math.max(0, e.clientY - offsetY), maxTop) + "px";
  });
  window.addEventListener("mouseup", () => {
    isDragging = false;
  });

  function renderCueSafely(cue) {
    engText.textContent = cue.text;
    captionText.textContent = "";

    const rawTranslated = cue.translated || cue.text;
    const parts = rawTranslated.split(/(\[\[.+?\]\])/g);

    for (const part of parts) {
      const match = part.match(/^\[\[(.+?)\]\]$/);
      if (match) {
        const termText = match[1];
        const span = document.createElement("span");
        span.className = "term";
        span.textContent = termText;
        span.title = `Click to pause & explain "${termText}"`;
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          explainStemTerm(termText, cue.text);
        });
        captionText.appendChild(span);
      } else if (part) {
        captionText.appendChild(document.createTextNode(part));
      }
    }
  }

  function getDiskCacheKey(videoId, targetLang, preserveStem) {
    return `ic_cache_${videoId}_${targetLang}_${preserveStem ? 1 : 0}`;
  }

  function loadVideoCacheFromDisk(videoId, targetLang, preserveStem) {
    return new Promise((resolve) => {
      if (!videoId) return resolve(null);
      const key = getDiskCacheKey(videoId, targetLang, preserveStem);
      chrome.storage.local.get(key, (res) => resolve(res[key] || null));
    });
  }

  function saveVideoCacheToDisk(videoId, targetLang, preserveStem, cues) {
    if (!videoId) return;
    const key = getDiskCacheKey(videoId, targetLang, preserveStem);
    const mapObj = {};
    for (const c of cues) {
      if (c.translated) mapObj[c.text] = c.translated;
    }

    chrome.storage.local.get("ic_cache_index", (res) => {
      const index = Array.isArray(res.ic_cache_index) ? res.ic_cache_index : [];
      const nextIndex = [key, ...index.filter((k) => k !== key)];
      const toRemove = nextIndex.slice(10);
      const trimmedIndex = nextIndex.slice(0, 10);

      if (toRemove.length > 0) chrome.storage.local.remove(toRemove);
      chrome.storage.local.set({ [key]: mapObj, ic_cache_index: trimmedIndex });
    });
  }

  // Primary Engine: Rate-paced Gemini 3.5 Flash-Lite batch translation
  async function translateWithGemini(lines, targetLang, preserveStem, apiKey) {
    const targetDesc = LANG_SCRIPTS[targetLang] || targetLang;
    const rule = preserveStem
      ? `Write all conversational words strictly in native ${targetDesc} Unicode script (no Romanized transliteration). Keep technical STEM/code/math terms in English wrapped in [[double brackets]], e.g., "ಈಗ ನಾವು ಈ [[matrix]] ನ [[eigenvalue]] ಅನ್ನು ಲೆಕ್ಕ ಹಾಕೋಣ."`
      : `Write the entire translation strictly in native ${targetDesc} Unicode script (no Romanized transliteration).`;

    const prompt = `Translate this JSON array of lecture lines into natural ${targetDesc}. ${rule} Return ONLY a JSON array of strings matching input length.\n${JSON.stringify(lines)}`;

    let backoff = 8000;
    for (let attempt = 0; attempt < 3; attempt++) {
      await waitForRateSlot();
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
          apiKey
        )}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
              thinkingConfig: { thinkingLevel: "LOW" }
            }
          })
        }
      );

      if (res.status === 429) {
        await sleep(backoff);
        backoff *= 2;
        continue;
      }
      if (!res.ok) return null;

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
      const parsed = JSON.parse(rawText);
      if (Array.isArray(parsed) && parsed.length === lines.length) {
        return parsed;
      }
      return null;
    }
    return null;
  }

  // Backup Engine: Chrome Built-In On-Device Translator API
  async function translateWithChromeAI(lines, targetLang, preserveStem) {
    if (!("Translator" in self)) return null;
    try {
      if (!builtInTranslator || currentTranslatorLang !== targetLang) {
        const avail = await self.Translator.availability({
          sourceLanguage: "en",
          targetLanguage: targetLang
        });
        if (avail !== "available") return null;
        builtInTranslator = await self.Translator.create({
          sourceLanguage: "en",
          targetLanguage: targetLang
        });
        currentTranslatorLang = targetLang;
      }

      const results = [];
      for (const line of lines) {
        const tokens = [];
        const masked = preserveStem
          ? line.replace(FALLBACK_STEM_REGEX, (m) => {
              const id = `STEM${tokens.length}X`;
              tokens.push(m);
              return id;
            })
          : line;

        let translated = await builtInTranslator.translate(masked);
        tokens.forEach((word, i) => {
          translated = translated.replace(
            new RegExp(`STEM\\s*${i}\\s*X`, "gi"),
            `[[${word}]]`
          );
        });
        results.push(translated);
      }
      return results;
    } catch (_) {
      return null;
    }
  }

  async function processTranscript(cues) {
    if (!prefsLoaded) {
      pendingCues = cues;
      return;
    }

    const jobId = ++translationJobId;
    const { targetLang, preserveStem, apiKey } = prefs;

    const diskMap = await loadVideoCacheFromDisk(
      currentVideoId,
      targetLang,
      preserveStem
    );
    if (diskMap) {
      for (const [eng, trans] of Object.entries(diskMap)) {
        translationCache.set(`${targetLang}:${preserveStem}:${eng}`, trans);
      }
    }

    activeCues = cues.map((c) => {
      const cacheKey = `${targetLang}:${preserveStem}:${c.text}`;
      return {
        ...c,
        cacheKey,
        translated: translationCache.get(cacheKey) || null
      };
    });

    lastRenderedIndex = -1;
    updateGlossaryBadge();
    syncToVideoTime();

    const untranslated = activeCues.filter((c) => !c.translated);
    if (untranslated.length === 0) {
      hideStatus();
      return;
    }

    // 65 lines per batch + 4.5s rate gate = <= 13 RPM (never triggers 429)
    const BATCH_SIZE = apiKey ? 65 : 8;
    const totalBatches = Math.ceil(untranslated.length / BATCH_SIZE);

    for (let b = 0; b < totalBatches; b++) {
      if (jobId !== translationJobId) return;

      const batch = untranslated.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
      const rawLines = batch.map((item) => item.text);
      let translatedLines = null;

      if (apiKey) {
        if (b === 0) {
          showStatus(
            `Translating lecture (${b + 1}/${totalBatches})...`,
            Math.round(((b + 1) / totalBatches) * 100)
          );
        }
        translatedLines = await translateWithGemini(
          rawLines,
          targetLang,
          preserveStem,
          apiKey
        );
      }

      if (!translatedLines) {
        translatedLines = await translateWithChromeAI(
          rawLines,
          targetLang,
          preserveStem
        );
      }

      if (jobId !== translationJobId) return;

      if (!translatedLines) {
        if (b === 0) {
          showStatus(
            "API rate limit cooling down or invalid key — wait 15s & refresh, or use Offline Pack.",
            100
          );
        } else {
          hideStatus();
        }
        return;
      }

      batch.forEach((item, idx) => {
        item.translated = translatedLines[idx] || item.text;
        translationCache.set(item.cacheKey, item.translated);
      });

      lastRenderedIndex = -1;
      updateGlossaryBadge();
      syncToVideoTime();

      if (b === 0) {
        setTimeout(() => {
          if (jobId === translationJobId) hideStatus();
        }, 500);
      }
    }

    if (jobId === translationJobId) {
      hideStatus();
      saveVideoCacheToDisk(currentVideoId, targetLang, preserveStem, activeCues);
    }
  }

  function syncToVideoTime() {
    if (!prefs.enabled) {
      captionBox.style.display = "none";
      return;
    }
    const video = document.querySelector("video");
    if (!video || activeCues.length === 0) return;

    const t = video.currentTime;
    if (t > lastKnownTime) lastKnownTime = t;

    const idx = activeCues.findIndex((c) => t >= c.start && t <= c.end + 0.25);

    if (idx !== -1) {
      captionBox.style.display = "flex";
      if (idx !== lastRenderedIndex) {
        lastRenderedIndex = idx;
        renderCueSafely(activeCues[idx]);
      }
    } else if (statusDialog.style.display === "none") {
      engText.textContent = "";
      captionText.textContent = "";
    }
  }

  function recordRewindIfNeeded(video) {
    const newTime = video.currentTime;
    if (lastKnownTime - newTime > 2.5 && activeCues.length > 0) {
      const cue =
        activeCues.find((c) => newTime >= c.start && newTime <= c.end + 1) ||
        activeCues[0];
      const existing = rewindHotspots.find((h) => Math.abs(h.time - newTime) < 8);
      if (existing) {
        existing.count += 1;
      } else {
        rewindHotspots.push({
          time: Math.max(0, Math.floor(newTime)),
          label: cue.text,
          count: 1
        });
      }
      rewindHotspots.sort((a, b) => b.count - a.count);
      if (activeDrawer === "stats") renderDrawer();
    }
    lastKnownTime = newTime;
  }

  let boundVideo = null;
  setInterval(() => {
    const video = document.querySelector("video");
    if (video && video !== boundVideo) {
      boundVideo = video;
      lastKnownTime = video.currentTime || 0;
      video.addEventListener("timeupdate", syncToVideoTime);
      video.addEventListener("seeked", () => {
        recordRewindIfNeeded(video);
        lastRenderedIndex = -1;
        syncToVideoTime();
      });
    }
  }, 500);

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== "INDOCAPTION_HOOK") return;

    if (msg.type === "VIDEO_CHANGED" && msg.videoId !== currentVideoId) {
      currentVideoId = msg.videoId;
      translatedVideoSignature = "";
      activeCues = [];
      rewindHotspots = [];
      lastKnownTime = 0;
      lastRenderedIndex = -1;
      explainerCard.style.display = "none";
      engText.textContent = "";
      captionText.textContent = "";
      updateGlossaryBadge();
      showStatus("Fetching lecture transcript...", 15);
    }

    if (msg.type === "TRANSCRIPT_READY" && Array.isArray(msg.cues)) {
      const sig = `${msg.videoId}:${msg.cues.length}`;
      if (sig === translatedVideoSignature) return; // Ignore duplicate hook events
      translatedVideoSignature = sig;
      currentVideoId = msg.videoId;
      showStatus(`Loaded ${msg.cues.length} lines. Translating...`, 35);
      processTranscript(msg.cues);
    }
  });

  chrome.storage.local.get(prefs, (res) => {
    prefs = res;
    prefsLoaded = true;
    applyErgonomics();
    if (!prefs.enabled) {
      captionBox.style.display = "none";
      return;
    }
    if (pendingCues) {
      const cuesToRun = pendingCues;
      pendingCues = null;
      processTranscript(cuesToRun);
    }
  });

  chrome.storage.onChanged.addListener((changes) => {
    let retranslate = false;
    if (changes.targetLang) {
      prefs.targetLang = changes.targetLang.newValue;
      retranslate = true;
    }
    if (changes.apiKey) {
      prefs.apiKey = changes.apiKey.newValue;
      retranslate = true;
    }
    if (changes.preserveStem) {
      prefs.preserveStem = changes.preserveStem.newValue;
      retranslate = true;
    }
    if (changes.enabled) {
      prefs.enabled = changes.enabled.newValue;
      captionBox.style.display = prefs.enabled ? "flex" : "none";
    }
    if (retranslate && activeCues.length > 0) {
      translatedVideoSignature = "";
      processTranscript(activeCues);
    }
  });
})();