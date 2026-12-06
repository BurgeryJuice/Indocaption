(() => {
  // Clean up any previous Shadow DOM hosts if re-injected on reload
  const oldBottom = document.getElementById("indocaption-host");
  if (oldBottom) oldBottom.remove();
  const oldSide = document.getElementById("indocaption-side-host");
  if (oldSide) oldSide.remove();

  let prefs = { targetLang: "kn", apiKey: "", preserveStem: true, enabled: true };
  let prefsLoaded = false;
  let pendingCues = null;

  let activeCues = [];
  let currentVideoId = "";
  let translatedVideoSignature = "";
  let translationJobId = 0;
  let activeAbortController = null;
  let lastRenderedIndex = -1;

  // Global Serialized Rate Limiter (strictly <= 14 RPM across all features & tabs)
  const BASE_GAP_MS = 4200;
  let dynamicGapMs = BASE_GAP_MS;
  const MAX_GAP_MS = 16000;
  let lastGeminiCallTime = 0;
  let apiQueueTail = Promise.resolve();

  // Phase 1, 2 & 3 UI / Study State
  let uiPrefs = { fontSize: 18, opacity: 0.92, snapTop: false };
  let rewindHotspots = []; // { time, label, count }
  let lastKnownTime = 0;
  let activeDrawer = null; // null | "glossary" | "notes" | "quiz" | "stats"
  let pausedByOverlay = false;

  // Phase 3 State
  let videoNotes = []; // { id, time, eng, trans, comment }
  let quizQuestions = []; // { question, options, answerIndex, explanation, timestamp }
  let quizAnswers = {};
  let quizLoading = false;
  let quizFocusMode = "watched"; // "watched" | "hotspots"
  let cheatSheetLoading = false;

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

  // =========================================================================
  // 1. BOTTOM FLOATING CAPTION BAR (Focused purely on subtitles & ergonomics)
  // =========================================================================
  const host = document.createElement("div");
  host.id = "indocaption-host";
  Object.assign(host.style, {
    position: "fixed",
    bottom: "72px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "2147483646",
    userSelect: "none"
  });
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      .box {
        width: min(740px, 90vw);
        min-height: 62px;
        box-sizing: border-box;
        background: rgba(10, 15, 28, 0.92);
        color: #f8fafc;
        padding: 7px 15px 11px;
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
        padding-bottom: 5px;
        margin-bottom: 5px;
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
        white-space: nowrap;
      }
      .drag-handle:active { cursor: grabbing; }
      .controls {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
        justify-content: flex-end;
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
      .pill-btn.accent {
        background: rgba(234, 179, 8, 0.18);
        border-color: rgba(253, 224, 71, 0.45);
        color: #fde047;
      }
      .pill-btn.accent:hover { background: rgba(234, 179, 8, 0.32); }
      .opacity-slider {
        width: 46px;
        height: 4px;
        accent-color: #38bdf8;
        cursor: pointer;
      }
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
          <button class="pill-btn" id="glossaryBtn" title="Open STEM Glossary Sidebar">STEM (0)</button>
          <button class="pill-btn" id="notesBtn" title="Open Study Notepad Sidebar">Notes (0)</button>
          <button class="pill-btn accent" id="quizBtn" title="Open Active-Recall Quiz Sidebar">Quiz</button>
          <button class="pill-btn" id="statsBtn" title="Open Visual Analytics Dashboard">Stats</button>
          <button class="pill-btn" id="fontSmallBtn" title="Small text">S</button>
          <button class="pill-btn active" id="fontMedBtn" title="Medium text">M</button>
          <button class="pill-btn" id="fontLargeBtn" title="Large text">L</button>
          <input type="range" class="opacity-slider" id="opacitySlider" min="0.35" max="0.98" step="0.05" value="0.92" title="Background opacity" />
          <button class="pill-btn" id="snapBtn" title="Snap Top / Bottom">Top</button>
          <button class="pill-btn" id="resetBtn" title="Reset position">Reset</button>
        </div>
      </div>

      <div class="status-dialog" id="statusDialog" style="display:none;">
        <div class="status-label" id="statusLabel">Initializing IndoCaption...</div>
        <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
      </div>
      <div class="eng-sync" id="engText"></div>
      <div class="translated" id="captionText"></div>
    </div>
  `;

  // =========================================================================
  // 2. RIGHT-SIDE DOCKED STUDY STUDIO (STEM, Notes, Quiz, Visual Analytics)
  // =========================================================================
  const sideHost = document.createElement("div");
  sideHost.id = "indocaption-side-host";
  Object.assign(sideHost.style, {
    position: "fixed",
    top: "64px",
    right: "14px",
    width: "min(370px, 92vw)",
    maxHeight: "calc(100vh - 84px)",
    zIndex: "2147483647",
    display: "none",
    flexDirection: "column"
  });
  document.body.appendChild(sideHost);

  const sideShadow = sideHost.attachShadow({ mode: "open" });
  sideShadow.innerHTML = `
    <style>
      .studio {
        width: 100%;
        max-height: calc(100vh - 84px);
        box-sizing: border-box;
        background: rgba(10, 15, 28, 0.96);
        color: #f8fafc;
        border-radius: 14px;
        border: 1px solid rgba(56, 189, 248, 0.38);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(12px);
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .studio-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 13px;
        background: rgba(15, 23, 42, 0.95);
        border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      }
      .studio-brand {
        font-size: 12.5px;
        font-weight: 700;
        color: #38bdf8;
        letter-spacing: 0.2px;
      }
      .studio-close {
        background: rgba(30, 41, 59, 0.9);
        color: #cbd5e1;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 6px;
        padding: 2px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .studio-close:hover { background: #334155; color: #fff; }
      .tab-strip {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 4px;
        padding: 7px 10px;
        background: rgba(15, 23, 42, 0.7);
        border-bottom: 1px solid rgba(148, 163, 184, 0.15);
      }
      .tab-btn {
        background: rgba(30, 41, 59, 0.75);
        color: #94a3b8;
        border: 1px solid transparent;
        border-radius: 6px;
        padding: 5px 4px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        text-align: center;
      }
      .tab-btn:hover { color: #f8fafc; background: rgba(51, 65, 85, 0.8); }
      .tab-btn.active {
        background: rgba(2, 132, 199, 0.28);
        border-color: #38bdf8;
        color: #38bdf8;
      }
      .studio-body {
        padding: 11px 13px;
        overflow-y: auto;
        flex: 1;
        font-size: 12px;
        line-height: 1.45;
      }
      /* Micro-explainer banner docked inside side panel */
      .explainer-card {
        background: rgba(30, 41, 59, 0.85);
        border: 1px solid rgba(253, 224, 71, 0.5);
        border-radius: 9px;
        padding: 10px 11px;
        margin-bottom: 10px;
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
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
      }
      .explainer-body { color: #f1f5f9; font-size: 12.5px; }
      .explainer-context {
        margin-top: 5px;
        padding-top: 5px;
        border-top: 1px dashed rgba(148, 163, 184, 0.22);
        font-size: 11.5px;
        color: #93c5fd;
      }
      .explainer-formula {
        margin-top: 6px;
        background: rgba(2, 6, 23, 0.75);
        padding: 5px 8px;
        border-radius: 5px;
        font-family: ui-monospace, SFMono-Regular, monospace;
        font-size: 11px;
        color: #fde047;
      }
      /* Shared action buttons */
      .action-btn {
        background: rgba(30, 41, 59, 0.95);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.28);
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
      }
      .action-btn:hover { background: #334155; color: #fff; }
      .action-btn.primary {
        background: #0284c7;
        border-color: #38bdf8;
        color: #fff;
      }
      .action-btn.primary:hover { background: #0369a1; }
      .action-btn.gold {
        background: rgba(234, 179, 8, 0.16);
        border-color: rgba(253, 224, 71, 0.45);
        color: #fde047;
      }
      .action-btn.gold:hover { background: rgba(234, 179, 8, 0.28); }
      .action-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      /* Glossary chips */
      .chip-wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .stem-chip {
        background: rgba(253, 224, 71, 0.12);
        border: 1px solid rgba(253, 224, 71, 0.38);
        color: #fde047;
        border-radius: 99px;
        padding: 3px 9px;
        font-size: 11px;
        cursor: pointer;
      }
      .stem-chip:hover { background: rgba(253, 224, 71, 0.25); }
      /* Notes */
      .note-input-row {
        display: flex;
        gap: 5px;
        margin: 8px 0 10px;
      }
      .note-input {
        flex: 1;
        background: rgba(2, 6, 23, 0.8);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 6px;
        color: #f8fafc;
        padding: 5px 8px;
        font-size: 11.5px;
        outline: none;
      }
      .note-input:focus { border-color: #38bdf8; }
      .note-item {
        background: rgba(30, 41, 59, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.18);
        border-radius: 7px;
        padding: 7px 9px;
        margin-bottom: 7px;
      }
      .note-meta {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 3px;
      }
      .time-link {
        color: #38bdf8;
        font-weight: 600;
        cursor: pointer;
        background: none;
        border: none;
        padding: 0;
        font-size: 11px;
      }
      .time-link:hover { text-decoration: underline; }
      .del-btn {
        color: #94a3b8;
        background: none;
        border: none;
        cursor: pointer;
        font-size: 11px;
      }
      .del-btn:hover { color: #f87171; }
      /* Quiz */
      .quiz-card {
        background: rgba(30, 41, 59, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 8px;
        padding: 8px 10px;
        margin-bottom: 9px;
      }
      .quiz-q {
        font-weight: 600;
        color: #f8fafc;
        margin-bottom: 6px;
      }
      .quiz-opt {
        display: block;
        width: 100%;
        text-align: left;
        background: rgba(15, 23, 42, 0.9);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 6px;
        padding: 5px 8px;
        margin-bottom: 5px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .quiz-opt:hover { border-color: #38bdf8; }
      .quiz-opt.correct {
        background: rgba(22, 101, 52, 0.72);
        border-color: #4ade80;
        color: #fff;
      }
      .quiz-opt.wrong {
        background: rgba(153, 27, 27, 0.68);
        border-color: #f87171;
        color: #fff;
      }
      .quiz-exp {
        margin-top: 6px;
        padding-top: 5px;
        border-top: 1px dashed rgba(148, 163, 184, 0.25);
        color: #cbd5e1;
        font-size: 11.5px;
      }
      /* Visual Analytics Cards & Charts */
      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        margin-bottom: 10px;
      }
      .kpi-card {
        background: rgba(30, 41, 59, 0.65);
        border: 1px solid rgba(148, 163, 184, 0.18);
        border-radius: 8px;
        padding: 7px 6px;
        text-align: center;
      }
      .kpi-val {
        font-size: 15px;
        font-weight: 700;
        color: #38bdf8;
      }
      .kpi-lbl {
        font-size: 10px;
        color: #94a3b8;
        margin-top: 1px;
      }
      .chart-card {
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 9px;
        padding: 9px 10px;
        margin-bottom: 9px;
      }
      .chart-title {
        font-size: 11.5px;
        font-weight: 700;
        color: #e2e8f0;
        margin-bottom: 7px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .donut-row {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .legend-item {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        color: #cbd5e1;
        margin-bottom: 4px;
      }
      .dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        display: inline-block;
      }
      .bar-row {
        margin-bottom: 6px;
        cursor: pointer;
      }
      .bar-row:hover .bar-label { color: #fde047; }
      .bar-meta {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: #cbd5e1;
        margin-bottom: 2px;
      }
      .bar-track {
        width: 100%;
        height: 7px;
        background: rgba(30, 41, 59, 0.9);
        border-radius: 99px;
        overflow: hidden;
      }
      .bar-fill {
        height: 100%;
        background: linear-gradient(90deg, #0284c7, #fde047);
        border-radius: 99px;
      }
      .timeline-track {
        position: relative;
        width: 100%;
        height: 12px;
        background: rgba(30, 41, 59, 0.95);
        border-radius: 99px;
        margin: 6px 0;
        overflow: hidden;
        cursor: pointer;
      }
      .timeline-progress {
        height: 100%;
        background: rgba(56, 189, 248, 0.45);
      }
      .hotspot-pin {
        position: absolute;
        top: 0;
        width: 5px;
        height: 100%;
        background: #f43f5e;
        border-radius: 2px;
      }
    </style>

    <div class="studio">
      <div class="studio-header">
        <span class="studio-brand">📊 IndoCaption Study Studio</span>
        <button class="studio-close" id="sideCloseBtn">Hide ✕</button>
      </div>

      <div class="tab-strip">
        <button class="tab-btn" id="tabGlossary">STEM</button>
        <button class="tab-btn" id="tabNotes">Notes</button>
        <button class="tab-btn" id="tabQuiz">Quiz</button>
        <button class="tab-btn" id="tabStats">Analytics</button>
      </div>

      <div class="studio-body" id="studioBody">
        <div class="explainer-card" id="explainerCard" style="display:none;">
          <div class="explainer-head">
            <span class="explainer-title" id="explainerTitle">STEM Term</span>
            <button class="explainer-close" id="explainerCloseBtn">Resume Video ✕</button>
          </div>
          <div class="explainer-body" id="explainerBody"></div>
          <div class="explainer-context" id="explainerContext"></div>
          <div class="explainer-formula" id="explainerFormula" style="display:none;"></div>
        </div>

        <div id="tabContent"></div>
      </div>
    </div>
  `;

  // Bottom bar elements
  const captionBox = shadow.getElementById("captionBox");
  const dragHandle = shadow.getElementById("dragHandle");
  const glossaryBtn = shadow.getElementById("glossaryBtn");
  const notesBtn = shadow.getElementById("notesBtn");
  const quizBtn = shadow.getElementById("quizBtn");
  const statsBtn = shadow.getElementById("statsBtn");
  const opacitySlider = shadow.getElementById("opacitySlider");
  const snapBtn = shadow.getElementById("snapBtn");
  const statusDialog = shadow.getElementById("statusDialog");
  const statusLabel = shadow.getElementById("statusLabel");
  const progressFill = shadow.getElementById("progressFill");
  const engText = shadow.getElementById("engText");
  const captionText = shadow.getElementById("captionText");

  // Side Studio elements
  const sideCloseBtn = sideShadow.getElementById("sideCloseBtn");
  const tabGlossary = sideShadow.getElementById("tabGlossary");
  const tabNotes = sideShadow.getElementById("tabNotes");
  const tabQuiz = sideShadow.getElementById("tabQuiz");
  const tabStats = sideShadow.getElementById("tabStats");
  const explainerCard = sideShadow.getElementById("explainerCard");
  const explainerTitle = sideShadow.getElementById("explainerTitle");
  const explainerBody = sideShadow.getElementById("explainerBody");
  const explainerContext = sideShadow.getElementById("explainerContext");
  const explainerFormula = sideShadow.getElementById("explainerFormula");
  const explainerCloseBtn = sideShadow.getElementById("explainerCloseBtn");
  const tabContent = sideShadow.getElementById("tabContent");

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function safeStorageGet(keys) {
    return new Promise((resolve) => {
      try {
        if (!chrome?.runtime?.id) return resolve({});
        chrome.storage.local.get(keys, (res) => resolve(res || {}));
      } catch (_) {
        resolve({});
      }
    });
  }

  function safeStorageSet(obj) {
    try {
      if (chrome?.runtime?.id) chrome.storage.local.set(obj);
    } catch (_) {}
  }

  function safeStorageRemove(keys) {
    try {
      if (chrome?.runtime?.id) chrome.storage.local.remove(keys);
    } catch (_) {}
  }

  function isYouTubeAdPlaying() {
    const player = document.querySelector(".html5-video-player");
    return Boolean(player && player.classList.contains("ad-showing"));
  }

  async function waitUntilAdEnds(signal) {
    while (isYouTubeAdPlaying()) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      captionBox.style.display = "none";
      await sleep(800);
    }
  }

  function parseGeminiRetryMs(errBodyText, fallbackMs) {
    const match = (errBodyText || "").match(/retry in\s+([\d.]+)s/i);
    if (match) {
      const parsedSec = parseFloat(match[1]);
      if (!Number.isNaN(parsedSec) && parsedSec > 0) {
        return Math.min(Math.ceil(parsedSec * 1000) + 1000, 65000);
      }
    }
    return fallbackMs;
  }

  // Serialized, single-flight Gemini API caller
  function callGeminiSerialized(prompt, { temperature = 0.2, signal = null, onWaitStatus = null } = {}) {
    const task = async () => {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!prefs.apiKey) throw new Error("NO_API_KEY");

      let fallbackBackoff = 6000;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        await waitUntilAdEnds(signal);

        const store = await safeStorageGet("ic_global_cooldown_until");
        const now = Date.now();
        const cooldownUntil = Number(store.ic_global_cooldown_until) || 0;
        if (cooldownUntil > now && cooldownUntil - now <= 65000) {
          const waitMs = cooldownUntil - now;
          if (onWaitStatus) onWaitStatus(Math.ceil(waitMs / 1000));
          await sleep(waitMs);
        }

        const elapsed = Date.now() - lastGeminiCallTime;
        if (elapsed < dynamicGapMs) {
          await sleep(dynamicGapMs - elapsed);
        }
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        lastGeminiCallTime = Date.now();
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
            prefs.apiKey
          )}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal,
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseMimeType: "application/json",
                temperature,
                thinkingConfig: { thinkingLevel: "LOW" }
              }
            })
          }
        );

        if (res.status === 429 || res.status === 503) {
          const errText = await res.text().catch(() => "");
          const waitMs = parseGeminiRetryMs(errText, fallbackBackoff);
          dynamicGapMs = Math.min(dynamicGapMs + 1500, MAX_GAP_MS);
          safeStorageSet({ ic_global_cooldown_until: Date.now() + waitMs });
          if (onWaitStatus) onWaitStatus(Math.ceil(waitMs / 1000));
          await sleep(waitMs);
          fallbackBackoff *= 2;
          continue;
        }

        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          const msg = errJson?.error?.message || `HTTP ${res.status}`;
          throw new Error(msg);
        }

        dynamicGapMs = Math.max(BASE_GAP_MS, dynamicGapMs - 200);
        const data = await res.json();
        return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      }

      throw new Error("RATE_LIMIT_TIMEOUT");
    };

    const next = apiQueueTail.then(task, task);
    apiQueueTail = next.catch(() => {});
    return next;
  }

  function formatTimestamp(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  function stripBrackets(text) {
    return (text || "").replace(/\[\[(.+?)\]\]/g, "$1");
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

  function openSidePanel(tabName) {
    activeDrawer = tabName;
    renderSideStudio();
  }

  function closeSidePanel() {
    activeDrawer = null;
    explainerCard.style.display = "none";
    renderSideStudio();
  }

  sideCloseBtn.addEventListener("click", closeSidePanel);
  tabGlossary.addEventListener("click", () => openSidePanel("glossary"));
  tabNotes.addEventListener("click", () => openSidePanel("notes"));
  tabQuiz.addEventListener("click", () => {
    openSidePanel("quiz");
    if (quizQuestions.length === 0) generateCheckpointQuiz("watched");
  });
  tabStats.addEventListener("click", () => openSidePanel("stats"));

  explainerCloseBtn.addEventListener("click", () => {
    explainerCard.style.display = "none";
    if (pausedByOverlay) {
      pausedByOverlay = false;
      const video = document.querySelector("video");
      if (video && video.paused) video.play().catch(() => {});
    }
  });

  // Phase 2: Click-a-Term Micro-Explainer (opens in right-side studio)
  async function explainStemTerm(term, contextSentence) {
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByOverlay = true;
    }

    if (!activeDrawer) {
      activeDrawer = "glossary";
    }
    renderSideStudio();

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
      const raw = await callGeminiSerialized(prompt, {
        temperature: 0.2,
        onWaitStatus: (sec) => {
          explainerBody.textContent = `Waiting ${sec}s for API rate slot...`;
        }
      });
      const parsed = JSON.parse(raw || "{}");
      termExplainCache.set(cacheKey, parsed);
      renderExplanation(parsed);
    } catch (_) {
      explainerBody.textContent =
        "Could not fetch explanation right now. Click Resume Video to continue.";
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

  // Phase 3: Persistent Notes Helpers
  function getNotesKey(videoId) {
    return `ic_notes_${videoId}`;
  }

  async function loadNotesForVideo(videoId) {
    videoNotes = [];
    updateNotesBadge();
    if (!videoId) return;
    const res = await safeStorageGet(getNotesKey(videoId));
    videoNotes = Array.isArray(res[getNotesKey(videoId)]) ? res[getNotesKey(videoId)] : [];
    updateNotesBadge();
    if (activeDrawer === "notes" || activeDrawer === "stats") renderSideStudio();
  }

  function saveNotesForVideo() {
    updateNotesBadge();
    if (!currentVideoId) return;
    safeStorageSet({ [getNotesKey(currentVideoId)]: videoNotes });
  }

  function updateNotesBadge() {
    notesBtn.textContent = `Notes (${videoNotes.length})`;
  }

  function pinCurrentCue(customComment = "") {
    const video = document.querySelector("video");
    const t = video ? video.currentTime : 0;
    const cue =
      activeCues.find((c) => t >= c.start && t <= c.end + 0.5) ||
      activeCues[lastRenderedIndex] ||
      activeCues[0];

    videoNotes.push({
      id: Date.now(),
      time: Math.max(0, Math.floor(t)),
      eng: cue ? cue.text : "Lecture Note",
      trans: cue ? stripBrackets(cue.translated || "") : "",
      comment: customComment.trim()
    });
    videoNotes.sort((a, b) => a.time - b.time);
    saveNotesForVideo();
    if (activeDrawer === "notes") renderSideStudio();
  }

  function exportNotesMarkdown() {
    const title = document.title.replace(" - YouTube", "").trim() || "Lecture Notes";
    const lines = [
      `# ${title} — IndoCaption Study Notes`,
      `Source: ${window.location.href}`,
      `Language: ${prefs.targetLang.toUpperCase()}`,
      "",
      "---",
      ""
    ];

    for (const n of videoNotes) {
      lines.push(`### [${formatTimestamp(n.time)}]`);
      if (n.comment) lines.push(`- **My Note:** ${n.comment}`);
      if (n.trans) lines.push(`- **Native:** ${n.trans}`);
      lines.push(`- **English:** ${n.eng}`);
      lines.push("");
    }

    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `IndoCaption_Notes_${currentVideoId || "lecture"}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Export Faculty-Ready Visual Analytics Report (.md)
  function exportAnalyticsReport() {
    const title = document.title.replace(" - YouTube", "").trim() || "Lecture Analytics";
    const stats = computeLectureAnalytics();
    const topTerms = getExtractedStemTerms()
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const answeredCount = Object.keys(quizAnswers).length;
    const correctCount = quizQuestions.filter(
      (q, i) => quizAnswers[i] === q.answerIndex
    ).length;

    const lines = [
      `# IndoCaption Learning & Comprehension Report`,
      `**Lecture:** ${title}`,
      `**Video URL:** ${window.location.href}`,
      `**Target Language:** ${prefs.targetLang.toUpperCase()} (STEM Terms Preserved in English)`,
      "",
      "## 1. Comprehension & Vocabulary Metrics",
      `- **Lecture Progress:** ${stats.progressPct}% (${stats.translatedCount}/${stats.totalCues} cues translated)`,
      `- **Native Language vs. English STEM Ratio:** ${stats.nativePct}% Native Script / ${stats.stemPct}% English STEM Terminology`,
      `- **Unique Technical STEM Concepts Extracted:** ${stats.uniqueStemCount}`,
      `- **Self-Assessment Quiz Score:** ${
        answeredCount > 0 ? `${correctCount}/${answeredCount} answered correctly` : "Not attempted yet"
      }`,
      "",
      "## 2. Top Core STEM Concepts Covered",
      ...(topTerms.length
        ? topTerms.map(
            (t) => `- **${t.term}** — mentioned ${t.count}x (first introduced at [${formatTimestamp(t.time)}])`
          )
        : ["- Transcript translation in progress."]),
      "",
      "## 3. Difficult Sections (Rewind Hotspots)",
      ...(rewindHotspots.length
        ? rewindHotspots.map(
            (h) => `- **[${formatTimestamp(h.time)}]** (${h.count} rewinds) — *"${h.label}"*`
          )
        : ["- None logged during this session."]),
      ""
    ];

    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `IndoCaption_Analytics_${currentVideoId || "report"}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Phase 3: 1-Click 5-Bullet Exam Cheat Sheet Generator
  async function generateExamCheatSheet() {
    if (!prefs.apiKey || activeCues.length === 0 || cheatSheetLoading) return;
    cheatSheetLoading = true;
    renderSideStudio();

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
    const sampleTranscript = activeCues
      .slice(0, 140)
      .map((c) => `[${formatTimestamp(c.start)}] ${c.text}`)
      .join("\n");

    const prompt = `Create a crisp 5-bullet Exam Revision Cheat Sheet from this lecture transcript for an Indian engineering student.
Rules:
1. Write explanations strictly in native ${targetDesc} Unicode script, keeping all technical STEM terms, formulas, and code keywords in English.
2. Return ONLY a JSON array of 5 objects: [{"timeSec": number, "bullet": "concise takeaway + formula if any"}].

Transcript:
${sampleTranscript}`;

    try {
      const raw = await callGeminiSerialized(prompt, { temperature: 0.25 });
      const bullets = JSON.parse(raw || "[]");

      if (Array.isArray(bullets)) {
        bullets.forEach((b, i) => {
          videoNotes.push({
            id: Date.now() + i,
            time: Math.max(0, Math.floor(Number(b.timeSec) || 0)),
            eng: "AI Exam Cheat Sheet",
            trans: b.bullet || "",
            comment: "Exam Takeaway"
          });
        });
        videoNotes.sort((a, b) => a.time - b.time);
        saveNotesForVideo();
      }
    } catch (_) {
      // Recover cleanly
    } finally {
      cheatSheetLoading = false;
      if (activeDrawer === "notes") renderSideStudio();
    }
  }

  // Phase 3: Checkpoint Auto-Quizzer (supports "watched" or "hotspots" mode)
  async function generateCheckpointQuiz(mode = "watched") {
    if (!prefs.apiKey || activeCues.length === 0 || quizLoading) return;
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByOverlay = true;
    }

    quizFocusMode = mode;
    quizLoading = true;
    quizQuestions = [];
    quizAnswers = {};
    renderSideStudio();

    let sourceSlice = [];
    if (mode === "hotspots" && rewindHotspots.length > 0) {
      // Collect cues around the user's top rewound timestamps
      const windows = rewindHotspots.slice(0, 3).map((h) => h.time);
      sourceSlice = activeCues.filter((c) =>
        windows.some((w) => c.start >= w - 15 && c.start <= w + 45)
      );
    }

    if (sourceSlice.length < 5) {
      const currentSec = video && video.currentTime > 15 ? video.currentTime : 99999;
      const watchedCues = activeCues.filter((c) => c.start <= currentSec).slice(-90);
      sourceSlice = watchedCues.length >= 5 ? watchedCues : activeCues.slice(0, 90);
    }

    const transcriptBlock = sourceSlice
      .slice(0, 90)
      .map((c) => `[${Math.floor(c.start)}s] ${c.text}`)
      .join("\n");

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
    const focusNote =
      mode === "hotspots"
        ? "Focus specifically on the tricky concepts where the student rewound the video."
        : "Focus on the core engineering concepts taught in this watched slice.";

    const prompt = `Generate 3 conceptual engineering MCQs based ONLY on the lecture slice below. ${focusNote}
Rules:
1. Write questions, options, and explanations strictly in native ${targetDesc} Unicode script, keeping technical STEM terms, symbols, and code in English.
2. Return ONLY a JSON array of 3 objects with exact keys:
   "question" (string),
   "options" (array of 4 strings),
   "answerIndex" (0-3 integer),
   "explanation" (1-2 sentences),
   "timestamp" (integer seconds from the transcript where this concept was taught).

Lecture Slice:
${transcriptBlock}`;

    try {
      const raw = await callGeminiSerialized(prompt, { temperature: 0.3 });
      const parsed = JSON.parse(raw || "[]");
      if (Array.isArray(parsed)) {
        quizQuestions = parsed.slice(0, 3);
      }
    } catch (_) {
      quizQuestions = [];
    } finally {
      quizLoading = false;
      if (activeDrawer === "quiz") renderSideStudio();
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

  function computeLectureAnalytics() {
    const totalCues = activeCues.length;
    const translatedCues = activeCues.filter((c) => c.translated);
    const translatedCount = translatedCues.length;
    const uniqueStemCount = getExtractedStemTerms().length;

    let stemWordCount = 0;
    let nativeWordCount = 0;
    for (const c of translatedCues) {
      const stemMatches = [...c.translated.matchAll(/\[\[(.+?)\]\]/g)];
      for (const m of stemMatches) {
        stemWordCount += m[1].trim().split(/\s+/).length;
      }
      const nativeOnly = c.translated.replace(/\[\[.+?\]\]/g, "").trim();
      if (nativeOnly) {
        nativeWordCount += nativeOnly.split(/\s+/).length;
      }
    }

    const totalWords = Math.max(1, stemWordCount + nativeWordCount);
    const stemPct = Math.min(95, Math.max(5, Math.round((stemWordCount / totalWords) * 100)));
    const nativePct = 100 - stemPct;

    const video = document.querySelector("video");
    const duration = video && video.duration ? video.duration : 0;
    const currentTime = video ? video.currentTime : 0;
    const progressPct = duration > 0 ? Math.round((currentTime / duration) * 100) : 0;

    return {
      totalCues,
      translatedCount,
      uniqueStemCount,
      stemPct,
      nativePct,
      duration,
      currentTime,
      progressPct
    };
  }

  function updateGlossaryBadge() {
    const terms = getExtractedStemTerms();
    glossaryBtn.textContent = `STEM (${terms.length})`;
    if (activeDrawer === "glossary" || activeDrawer === "stats") renderSideStudio();
  }

  function renderSideStudio() {
    glossaryBtn.classList.toggle("active", activeDrawer === "glossary");
    notesBtn.classList.toggle("active", activeDrawer === "notes");
    quizBtn.classList.toggle("active", activeDrawer === "quiz");
    statsBtn.classList.toggle("active", activeDrawer === "stats");

    tabGlossary.classList.toggle("active", activeDrawer === "glossary");
    tabNotes.classList.toggle("active", activeDrawer === "notes");
    tabQuiz.classList.toggle("active", activeDrawer === "quiz");
    tabStats.classList.toggle("active", activeDrawer === "stats");

    if (!activeDrawer) {
      sideHost.style.display = "none";
      return;
    }

    sideHost.style.display = "flex";
    tabContent.textContent = "";

    // =====================================================================
    // TAB 1: STEM GLOSSARY
    // =====================================================================
    if (activeDrawer === "glossary") {
      const terms = getExtractedStemTerms();
      const intro = document.createElement("div");
      intro.style.color = "#cbd5e1";
      intro.style.fontWeight = "600";
      intro.textContent = terms.length
        ? `Extracted ${terms.length} STEM Terms (Click to explain • Shift+Click to jump):`
        : "Translating transcript to extract technical STEM terms...";
      tabContent.appendChild(intro);

      const wrap = document.createElement("div");
      wrap.className = "chip-wrap";
      for (const item of terms) {
        const chip = document.createElement("button");
        chip.className = "stem-chip";
        chip.textContent = `${item.term} • ${item.count}x (${formatTimestamp(item.time)})`;
        chip.title = "Click for native explanation • Shift+Click to jump video";
        chip.addEventListener("click", (e) => {
          if (e.shiftKey) {
            const video = document.querySelector("video");
            if (video) {
              video.currentTime = item.time;
              video.play().catch(() => {});
            }
            return;
          }
          explainStemTerm(item.term, item.sentence);
        });
        wrap.appendChild(chip);
      }
      tabContent.appendChild(wrap);
      return;
    }

    // =====================================================================
    // TAB 2: BILINGUAL NOTEPAD & 5-BULLET EXAM CHEAT SHEET
    // =====================================================================
    if (activeDrawer === "notes") {
      const btnRow = document.createElement("div");
      btnRow.style.display = "flex";
      btnRow.style.gap = "5px";
      btnRow.style.flexWrap = "wrap";

      const pinBtn = document.createElement("button");
      pinBtn.className = "action-btn gold";
      pinBtn.textContent = "+ Pin Current Line";
      pinBtn.addEventListener("click", () => pinCurrentCue(""));
      btnRow.appendChild(pinBtn);

      const cheatBtn = document.createElement("button");
      cheatBtn.className = "action-btn";
      cheatBtn.textContent = cheatSheetLoading ? "Summarizing..." : "✨ 5-Bullet Cheat Sheet";
      cheatBtn.disabled = cheatSheetLoading || !prefs.apiKey;
      cheatBtn.addEventListener("click", generateExamCheatSheet);
      btnRow.appendChild(cheatBtn);

      if (videoNotes.length > 0) {
        const expBtn = document.createElement("button");
        expBtn.className = "action-btn";
        expBtn.textContent = "Export .md";
        expBtn.addEventListener("click", exportNotesMarkdown);
        btnRow.appendChild(expBtn);
      }
      tabContent.appendChild(btnRow);

      const inputRow = document.createElement("div");
      inputRow.className = "note-input-row";
      const input = document.createElement("input");
      input.className = "note-input";
      input.placeholder = "Add note at current timestamp & press Enter...";
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && input.value.trim()) {
          pinCurrentCue(input.value);
          input.value = "";
        }
      });
      input.addEventListener("keyup", (e) => e.stopPropagation());

      const saveNoteBtn = document.createElement("button");
      saveNoteBtn.className = "action-btn primary";
      saveNoteBtn.textContent = "Save";
      saveNoteBtn.addEventListener("click", () => {
        pinCurrentCue(input.value);
        input.value = "";
      });

      inputRow.appendChild(input);
      inputRow.appendChild(saveNoteBtn);
      tabContent.appendChild(inputRow);

      if (videoNotes.length === 0) {
        const empty = document.createElement("div");
        empty.style.color = "#94a3b8";
        empty.textContent =
          "Pin any translated line during the lecture or click '✨ 5-Bullet Cheat Sheet' to auto-generate exam notes.";
        tabContent.appendChild(empty);
        return;
      }

      for (const note of videoNotes) {
        const card = document.createElement("div");
        card.className = "note-item";

        const meta = document.createElement("div");
        meta.className = "note-meta";

        const tBtn = document.createElement("button");
        tBtn.className = "time-link";
        tBtn.textContent = `▶ [${formatTimestamp(note.time)}] ${note.comment || "Pinned Line"}`;
        tBtn.addEventListener("click", () => {
          const video = document.querySelector("video");
          if (video) video.currentTime = note.time;
        });

        const delBtn = document.createElement("button");
        delBtn.className = "del-btn";
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", () => {
          videoNotes = videoNotes.filter((n) => n.id !== note.id);
          saveNotesForVideo();
          renderSideStudio();
        });

        meta.appendChild(tBtn);
        meta.appendChild(delBtn);
        card.appendChild(meta);

        if (note.trans) {
          const tr = document.createElement("div");
          tr.style.color = "#f8fafc";
          tr.style.marginBottom = "3px";
          tr.textContent = note.trans;
          card.appendChild(tr);
        }

        const en = document.createElement("div");
        en.style.color = "#94a3b8";
        en.style.fontSize = "11px";
        en.textContent = note.eng;
        card.appendChild(en);

        tabContent.appendChild(card);
      }
      return;
    }

    // =====================================================================
    // TAB 3: CHECKPOINT ACTIVE-RECALL QUIZZER
    // =====================================================================
    if (activeDrawer === "quiz") {
      const topControls = document.createElement("div");
      topControls.style.display = "flex";
      topControls.style.justifyContent = "space-between";
      topControls.style.alignItems = "center";
      topControls.style.marginBottom = "8px";
      topControls.style.gap = "5px";

      const regenBtn = document.createElement("button");
      regenBtn.className = "action-btn gold";
      regenBtn.textContent = quizLoading ? "Generating..." : "↻ New 3-MCQ Quiz";
      regenBtn.disabled = quizLoading || !prefs.apiKey;
      regenBtn.addEventListener("click", () => generateCheckpointQuiz("watched"));
      topControls.appendChild(regenBtn);

      const resumeBtn = document.createElement("button");
      resumeBtn.className = "action-btn primary";
      resumeBtn.textContent = "▶ Resume Video";
      resumeBtn.addEventListener("click", () => {
        if (pausedByOverlay) {
          pausedByOverlay = false;
          const video = document.querySelector("video");
          if (video && video.paused) video.play().catch(() => {});
        }
      });
      topControls.appendChild(resumeBtn);
      tabContent.appendChild(topControls);

      if (!prefs.apiKey) {
        const msg = document.createElement("div");
        msg.style.color = "#f87171";
        msg.textContent = "Add your Gemini API key in the popup to generate quizzes.";
        tabContent.appendChild(msg);
        return;
      }

      if (quizLoading) {
        const msg = document.createElement("div");
        msg.style.color = "#38bdf8";
        msg.textContent =
          quizFocusMode === "hotspots"
            ? "Generating targeted MCQs from your rewind weak spots..."
            : "Generating 3 conceptual questions from what you watched...";
        tabContent.appendChild(msg);
        return;
      }

      if (quizQuestions.length === 0) {
        const msg = document.createElement("div");
        msg.style.color = "#94a3b8";
        msg.textContent = "Click '↻ New 3-MCQ Quiz' to test your comprehension.";
        tabContent.appendChild(msg);
        return;
      }

      quizQuestions.forEach((q, qIdx) => {
        const card = document.createElement("div");
        card.className = "quiz-card";

        const qTitle = document.createElement("div");
        qTitle.className = "quiz-q";
        qTitle.textContent = `Q${qIdx + 1}. ${q.question}`;
        card.appendChild(qTitle);

        const chosen = quizAnswers[qIdx];
        (q.options || []).forEach((optText, optIdx) => {
          const btn = document.createElement("button");
          btn.className = "quiz-opt";
          btn.textContent = `${String.fromCharCode(65 + optIdx)}. ${optText}`;

          if (chosen !== undefined) {
            if (optIdx === q.answerIndex) btn.classList.add("correct");
            else if (optIdx === chosen) btn.classList.add("wrong");
          }

          btn.addEventListener("click", () => {
            quizAnswers[qIdx] = optIdx;
            renderSideStudio();
          });
          card.appendChild(btn);
        });

        if (chosen !== undefined) {
          const exp = document.createElement("div");
          exp.className = "quiz-exp";
          exp.textContent = `${q.explanation || ""} `;

          if (typeof q.timestamp === "number") {
            const jumpBtn = document.createElement("button");
            jumpBtn.className = "time-link";
            jumpBtn.textContent = `[Jump to ${formatTimestamp(q.timestamp)}]`;
            jumpBtn.addEventListener("click", () => {
              const video = document.querySelector("video");
              if (video) {
                video.currentTime = q.timestamp;
                video.play().catch(() => {});
              }
            });
            exp.appendChild(jumpBtn);
          }
          card.appendChild(exp);
        }

        tabContent.appendChild(card);
      });
      return;
    }

    // =====================================================================
    // TAB 4: VISUAL LEARNING & COMPREHENSION ANALYTICS DASHBOARD
    // =====================================================================
    if (activeDrawer === "stats") {
      const stats = computeLectureAnalytics();
      const topTerms = getExtractedStemTerms()
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      // 1. Top KPI Summary Cards
      const kpiGrid = document.createElement("div");
      kpiGrid.className = "kpi-grid";
      kpiGrid.innerHTML = `
        <div class="kpi-card">
          <div class="kpi-val">${stats.progressPct}%</div>
          <div class="kpi-lbl">Watched</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val" style="color:#fde047;">${stats.uniqueStemCount}</div>
          <div class="kpi-lbl">STEM Terms</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val" style="color:#4ade80;">${stats.translatedCount}/${stats.totalCues}</div>
          <div class="kpi-lbl">Cues Ready</div>
        </div>
      `;
      tabContent.appendChild(kpiGrid);

      // 2. Donut / Pie Chart: Bilingual Scaffold Ratio (Native Script vs. Preserved STEM)
      const r = 26;
      const circumference = 2 * Math.PI * r;
      const stemDash = (stats.stemPct / 100) * circumference;
      const nativeDash = circumference - stemDash;

      const donutCard = document.createElement("div");
      donutCard.className = "chart-card";
      donutCard.innerHTML = `
        <div class="chart-title">
          <span>Bilingual Code-Mixing Ratio</span>
          <span style="color:#38bdf8; font-size:10.5px;">${prefs.targetLang.toUpperCase()} + EN</span>
        </div>
        <div class="donut-row">
          <svg width="72" height="72" viewBox="0 0 72 72" style="flex-shrink:0;">
            <circle cx="36" cy="36" r="${r}" fill="transparent" stroke="#0284c7" stroke-width="10"
              stroke-dasharray="${nativeDash} ${circumference}" transform="rotate(-90 36 36)" />
            <circle cx="36" cy="36" r="${r}" fill="transparent" stroke="#fde047" stroke-width="10"
              stroke-dasharray="${stemDash} ${circumference}" stroke-dashoffset="-${nativeDash}"
              transform="rotate(-90 36 36)" />
            <text x="36" y="40" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">${stats.stemPct}%</text>
          </svg>
          <div>
            <div class="legend-item"><span class="dot" style="background:#0284c7;"></span>Native Script Intuition (${stats.nativePct}%)</div>
            <div class="legend-item"><span class="dot" style="background:#fde047;"></span>Preserved STEM Jargon (${stats.stemPct}%)</div>
            <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">Balances native comprehension with English exam vocabulary.</div>
          </div>
        </div>
      `;
      tabContent.appendChild(donutCard);

      // 3. Interactive Horizontal Bar Graph: Top 5 Core STEM Concepts (Click to jump!)
      const barCard = document.createElement("div");
      barCard.className = "chart-card";
      const barHeader = document.createElement("div");
      barHeader.className = "chart-title";
      barHeader.innerHTML = `<span>Top Core STEM Concepts</span><span style="color:#94a3b8; font-size:10px;">Click bar to jump</span>`;
      barCard.appendChild(barHeader);

      if (topTerms.length === 0) {
        const emptyBar = document.createElement("div");
        emptyBar.style.color = "#94a3b8";
        emptyBar.style.fontSize = "11px";
        emptyBar.textContent = "Translating cues to plot concept frequency...";
        barCard.appendChild(emptyBar);
      } else {
        const maxFreq = Math.max(1, topTerms[0].count);
        for (const item of topTerms) {
          const pct = Math.max(14, Math.round((item.count / maxFreq) * 100));
          const row = document.createElement("div");
          row.className = "bar-row";
          row.title = `Jump to first mention at ${formatTimestamp(item.time)}`;
          row.innerHTML = `
            <div class="bar-meta">
              <span class="bar-label" style="font-weight:600;">${item.term}</span>
              <span style="color:#94a3b8;">${item.count}x • ${formatTimestamp(item.time)}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%;"></div></div>
          `;
          row.addEventListener("click", () => {
            const video = document.querySelector("video");
            if (video) {
              video.currentTime = item.time;
              video.play().catch(() => {});
            }
          });
          barCard.appendChild(row);
        }
      }
      tabContent.appendChild(barCard);

      // 4. Interactive Rewind Heatmap Timeline + Functional Weak-Spot Quiz Action
      const heatCard = document.createElement("div");
      heatCard.className = "chart-card";
      const heatTitle = document.createElement("div");
      heatTitle.className = "chart-title";
      heatTitle.innerHTML = `<span>Difficulty & Rewind Heatmap</span><span style="color:#f43f5e; font-size:10.5px;">${rewindHotspots.length} hotspots</span>`;
      heatCard.appendChild(heatTitle);

      const timeline = document.createElement("div");
      timeline.className = "timeline-track";
      timeline.title = "Click anywhere on bar to seek video";
      const prog = document.createElement("div");
      prog.className = "timeline-progress";
      prog.style.width = `${stats.progressPct}%`;
      timeline.appendChild(prog);

      if (stats.duration > 0) {
        for (const spot of rewindHotspots) {
          const pin = document.createElement("div");
          pin.className = "hotspot-pin";
          pin.style.left = `${Math.min(98, (spot.time / stats.duration) * 100)}%`;
          pin.title = `Rewound ${spot.count}x at ${formatTimestamp(spot.time)}: ${spot.label}`;
          timeline.appendChild(pin);
        }
      }

      timeline.addEventListener("click", (e) => {
        const video = document.querySelector("video");
        if (video && video.duration) {
          const rect = timeline.getBoundingClientRect();
          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          video.currentTime = ratio * video.duration;
        }
      });
      heatCard.appendChild(timeline);

      const actionRow = document.createElement("div");
      actionRow.style.display = "flex";
      actionRow.style.gap = "6px";
      actionRow.style.marginTop = "8px";
      actionRow.style.flexWrap = "wrap";

      const weakQuizBtn = document.createElement("button");
      weakQuizBtn.className = "action-btn gold";
      weakQuizBtn.textContent = "🎯 Quiz My Weak Spots";
      weakQuizBtn.disabled = !prefs.apiKey || activeCues.length === 0;
      weakQuizBtn.addEventListener("click", () => {
        openSidePanel("quiz");
        generateCheckpointQuiz("hotspots");
      });
      actionRow.appendChild(weakQuizBtn);

      const reportBtn = document.createElement("button");
      reportBtn.className = "action-btn primary";
      reportBtn.textContent = "📄 Export Faculty Report";
      reportBtn.addEventListener("click", exportAnalyticsReport);
      actionRow.appendChild(reportBtn);

      heatCard.appendChild(actionRow);
      tabContent.appendChild(heatCard);
    }
  }

  glossaryBtn.addEventListener("click", () => {
    activeDrawer === "glossary" ? closeSidePanel() : openSidePanel("glossary");
  });
  notesBtn.addEventListener("click", () => {
    activeDrawer === "notes" ? closeSidePanel() : openSidePanel("notes");
  });
  quizBtn.addEventListener("click", () => {
    if (activeDrawer === "quiz") {
      closeSidePanel();
    } else {
      openSidePanel("quiz");
      if (quizQuestions.length === 0) generateCheckpointQuiz("watched");
    }
  });
  statsBtn.addEventListener("click", () => {
    activeDrawer === "stats" ? closeSidePanel() : openSidePanel("stats");
  });

  function showStatus(text, percent) {
    if (!prefs.enabled || isYouTubeAdPlaying()) return;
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
        span.title = `Click to pause & explain "${termText}" in side studio`;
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

  async function loadVideoCacheFromDisk(videoId, targetLang, preserveStem) {
    if (!videoId) return null;
    const key = getDiskCacheKey(videoId, targetLang, preserveStem);
    const res = await safeStorageGet(key);
    return res[key] || null;
  }

  async function saveVideoCacheToDisk(videoId, targetLang, preserveStem, cues) {
    if (!videoId) return;
    const key = getDiskCacheKey(videoId, targetLang, preserveStem);
    const mapObj = {};
    for (const c of cues) {
      if (c.translated) mapObj[c.text] = c.translated;
    }

    const res = await safeStorageGet("ic_cache_index");
    const index = Array.isArray(res.ic_cache_index) ? res.ic_cache_index : [];
    const nextIndex = [key, ...index.filter((k) => k !== key)];
    const toRemove = nextIndex.slice(10);
    const trimmedIndex = nextIndex.slice(0, 10);

    if (toRemove.length > 0) safeStorageRemove(toRemove);
    safeStorageSet({ [key]: mapObj, ic_cache_index: trimmedIndex });
  }

  // Primary Engine: Indexed-Key Gemini 3.5 Flash-Lite
  async function translateWithGemini(lines, targetLang, preserveStem, signal, onWaitStatus) {
    const targetDesc = LANG_SCRIPTS[targetLang] || targetLang;
    const rule = preserveStem
      ? `Write all conversational words strictly in native ${targetDesc} Unicode script (no Romanized transliteration). Keep technical STEM/code/math terms in English wrapped in [[double brackets]], e.g., "ಈಗ ನಾವು ಈ [[matrix]] ನ [[eigenvalue]] ಅನ್ನು ಲೆಕ್ಕ ಹಾಕೋಣ."`
      : `Write the entire translation strictly in native ${targetDesc} Unicode script (no Romanized transliteration).`;

    const indexedInput = {};
    lines.forEach((line, idx) => {
      indexedInput[String(idx)] = line;
    });

    const prompt = `Translate every numbered entry in the JSON object below into natural ${targetDesc}. ${rule}
CRITICAL: Return ONLY a valid JSON object with the exact same numeric keys ("0" to "${lines.length - 1}"). Never merge or skip keys.
${JSON.stringify(indexedInput)}`;

    const rawText = await callGeminiSerialized(prompt, {
      temperature: 0.2,
      signal,
      onWaitStatus
    });

    const parsed = JSON.parse(rawText || "{}");
    if (parsed && typeof parsed === "object") {
      const mapped = lines.map((_, idx) => {
        const val = Array.isArray(parsed) ? parsed[idx] : parsed[String(idx)];
        return typeof val === "string" && val.trim() ? val : null;
      });
      if (mapped.filter(Boolean).length >= Math.ceil(lines.length * 0.6)) {
        return mapped.map((val, idx) => val || lines[idx]);
      }
    }
    throw new Error("INCOMPLETE_JSON");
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

    if (activeAbortController) {
      activeAbortController.abort();
    }
    const controller = new AbortController();
    activeAbortController = controller;
    const { signal } = controller;
    const jobId = ++translationJobId;

    const { targetLang, preserveStem, apiKey } = prefs;

    const diskMap = await loadVideoCacheFromDisk(
      currentVideoId,
      targetLang,
      preserveStem
    );
    if (signal.aborted || jobId !== translationJobId) return;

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

    const BATCH_SIZE = apiKey ? 35 : 8;
    const batches = [];
    for (let i = 0; i < activeCues.length; i += BATCH_SIZE) {
      const slice = activeCues.slice(i, i + BATCH_SIZE).filter((c) => !c.translated);
      if (slice.length > 0) batches.push(slice);
    }

    if (batches.length === 0) {
      hideStatus();
      return;
    }

    const totalBatches = batches.length;
    let completedBatches = 0;

    while (batches.length > 0) {
      if (signal.aborted || jobId !== translationJobId) return;

      const video = document.querySelector("video");
      const nowTime = video && !isYouTubeAdPlaying() ? video.currentTime : 0;
      let nextIdx = batches.findIndex(
        (b) => nowTime >= b[0].start && nowTime <= b[b.length - 1].end + 5
      );
      if (nextIdx === -1) nextIdx = 0;

      const batch = batches[nextIdx];
      const rawLines = batch.map((item) => item.text);
      let translatedLines = null;
      let lastErrMsg = "";

      if (apiKey) {
        if (completedBatches === 0) {
          showStatus(
            `Translating lecture (${completedBatches + 1}/${totalBatches})...`,
            Math.round(((completedBatches + 1) / totalBatches) * 100)
          );
        }
        try {
          translatedLines = await translateWithGemini(
            rawLines,
            targetLang,
            preserveStem,
            signal,
            (waitSec) => {
              if (!signal.aborted && jobId === translationJobId && completedBatches === 0) {
                showStatus(`API rate limit — auto-resuming in ${waitSec}s...`, 25);
              }
            }
          );
        } catch (err) {
          if (err.name === "AbortError" || signal.aborted) return;
          lastErrMsg = err.message || "";
          translatedLines = null;
        }
      }

      if (signal.aborted || jobId !== translationJobId) return;

      if (!translatedLines) {
        translatedLines = await translateWithChromeAI(
          rawLines,
          targetLang,
          preserveStem
        );
      }

      if (signal.aborted || jobId !== translationJobId) return;

      if (!translatedLines) {
        const isAuthError = /API key|PERMISSION_DENIED|403|400/i.test(lastErrMsg);
        if (isAuthError || !apiKey) {
          showStatus(
            lastErrMsg
              ? `Key Error: ${lastErrMsg}`
              : "Paste your Gemini API key in the popup and click Apply.",
            100
          );
          return;
        }
        if (completedBatches === 0) {
          showStatus("API cooling down — auto-resuming in 10s...", 35);
        }
        await sleep(10000);
        continue;
      }

      batches.splice(nextIdx, 1);
      batch.forEach((item, idx) => {
        item.translated = translatedLines[idx] || item.text;
        translationCache.set(item.cacheKey, item.translated);
      });

      completedBatches += 1;
      lastRenderedIndex = -1;
      updateGlossaryBadge();
      syncToVideoTime();
      saveVideoCacheToDisk(currentVideoId, targetLang, preserveStem, activeCues);

      if (completedBatches === 1) {
        setTimeout(() => {
          if (!signal.aborted && jobId === translationJobId) hideStatus();
        }, 450);
      }
    }

    if (!signal.aborted && jobId === translationJobId) {
      hideStatus();
    }
  }

  function syncToVideoTime() {
    if (!prefs.enabled || isYouTubeAdPlaying()) {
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
    if (isYouTubeAdPlaying()) return;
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
      if (activeDrawer === "stats") renderSideStudio();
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
      if (activeAbortController) activeAbortController.abort();
      currentVideoId = msg.videoId;
      translatedVideoSignature = "";
      activeCues = [];
      rewindHotspots = [];
      quizQuestions = [];
      quizAnswers = {};
      lastKnownTime = 0;
      lastRenderedIndex = -1;
      explainerCard.style.display = "none";
      engText.textContent = "";
      captionText.textContent = "";
      updateGlossaryBadge();
      loadNotesForVideo(currentVideoId);
      showStatus("Fetching lecture transcript...", 15);
    }

    if (msg.type === "TRANSCRIPT_READY" && Array.isArray(msg.cues)) {
      const sig = `${msg.videoId}:${msg.cues.length}`;
      if (sig === translatedVideoSignature) return;
      translatedVideoSignature = sig;
      currentVideoId = msg.videoId;
      loadNotesForVideo(currentVideoId);
      showStatus(`Loaded ${msg.cues.length} lines. Translating...`, 35);
      processTranscript(msg.cues);
    }
  });

  safeStorageGet(prefs).then((res) => {
    prefs = { ...prefs, ...res };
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

  if (chrome?.storage?.onChanged) {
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
        if (!prefs.enabled) sideHost.style.display = "none";
      }
      if (retranslate && activeCues.length > 0) {
        translatedVideoSignature = "";
        processTranscript(activeCues);
      }
    });
  }
})();