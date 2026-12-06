(() => {
  // Clean up any previous Shadow DOM host if script is re-injected on reload
  const existingHost = document.getElementById("indocaption-host");
  if (existingHost) existingHost.remove();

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
  let rewindHotspots = [];
  let lastKnownTime = 0;
  let activeDrawer = null; // null | "glossary" | "stats" | "notes" | "quiz"
  let pausedByOverlay = false;

  // Phase 3 State
  let videoNotes = []; // { id, time, eng, trans, comment }
  let quizQuestions = []; // { question, options, answerIndex, explanation, timestamp }
  let quizAnswers = {};
  let quizLoading = false;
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
        width: min(760px, 92vw);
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
        width: 48px;
        height: 4px;
        accent-color: #38bdf8;
        cursor: pointer;
      }
      .drawer {
        width: 100%;
        max-height: 210px;
        overflow-y: auto;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(56, 189, 248, 0.25);
        border-radius: 8px;
        padding: 8px 11px;
        margin-bottom: 8px;
        text-align: left;
        font-size: 12px;
        box-sizing: border-box;
        user-select: text;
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
      .drawer-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
        margin-bottom: 7px;
        flex-wrap: wrap;
      }
      .note-input-row {
        display: flex;
        gap: 6px;
        margin-bottom: 8px;
      }
      .note-input {
        flex: 1;
        background: rgba(2, 6, 23, 0.75);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 5px;
        color: #f8fafc;
        padding: 4px 8px;
        font-size: 12px;
        outline: none;
      }
      .note-input:focus { border-color: #38bdf8; }
      .note-item {
        background: rgba(30, 41, 59, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-radius: 6px;
        padding: 6px 8px;
        margin-bottom: 6px;
      }
      .note-meta {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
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
      .quiz-card {
        background: rgba(30, 41, 59, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 7px;
        padding: 7px 9px;
        margin-bottom: 8px;
      }
      .quiz-q {
        font-weight: 600;
        color: #f8fafc;
        margin-bottom: 5px;
        line-height: 1.4;
      }
      .quiz-opt {
        display: block;
        width: 100%;
        text-align: left;
        background: rgba(15, 23, 42, 0.85);
        color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 5px;
        padding: 4px 8px;
        margin-bottom: 4px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .quiz-opt:hover { border-color: #38bdf8; }
      .quiz-opt.correct {
        background: rgba(22, 101, 52, 0.7);
        border-color: #4ade80;
        color: #fff;
      }
      .quiz-opt.wrong {
        background: rgba(153, 27, 27, 0.65);
        border-color: #f87171;
        color: #fff;
      }
      .quiz-exp {
        margin-top: 5px;
        padding-top: 5px;
        border-top: 1px dashed rgba(148, 163, 184, 0.25);
        color: #cbd5e1;
        font-size: 11.5px;
        line-height: 1.4;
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
          <button class="pill-btn" id="notesBtn" title="Bilingual Study Notepad & Cheat Sheet">Notes (0)</button>
          <button class="pill-btn accent" id="quizBtn" title="Test comprehension on watched lecture">Quiz</button>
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
  const notesBtn = shadow.getElementById("notesBtn");
  const quizBtn = shadow.getElementById("quizBtn");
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

  // Serialized, single-flight Gemini API caller: guarantees zero concurrent bursts
  function callGeminiSerialized(prompt, { temperature = 0.2, signal = null, onWaitStatus = null } = {}) {
    const task = async () => {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!prefs.apiKey) throw new Error("NO_API_KEY");

      let fallbackBackoff = 6000;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        await waitUntilAdEnds(signal);

        // 1. Cross-tab cooldown gate (ignore stale cooldowns > 65s in the future)
        const store = await safeStorageGet("ic_global_cooldown_until");
        const now = Date.now();
        const cooldownUntil = Number(store.ic_global_cooldown_until) || 0;
        if (cooldownUntil > now && cooldownUntil - now <= 65000) {
          const waitMs = cooldownUntil - now;
          if (onWaitStatus) onWaitStatus(Math.ceil(waitMs / 1000));
          await sleep(waitMs);
        }

        // 2. Strict per-request spacing (never exceeds ~14 RPM)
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

        // Gradually restore snappy pacing on healthy responses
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

  explainerCloseBtn.addEventListener("click", () => {
    explainerCard.style.display = "none";
    if (pausedByOverlay) {
      pausedByOverlay = false;
      const video = document.querySelector("video");
      if (video && video.paused) video.play().catch(() => {});
    }
  });

  // Phase 2: Serialized, Rate-Safe STEM Micro-Explainer
  async function explainStemTerm(term, contextSentence) {
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByOverlay = true;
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
    if (activeDrawer === "notes") renderDrawer();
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
    if (activeDrawer === "notes") renderDrawer();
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

  // Phase 3: 1-Click 5-Bullet Exam Cheat Sheet Generator
  async function generateExamCheatSheet() {
    if (!prefs.apiKey || activeCues.length === 0 || cheatSheetLoading) return;
    cheatSheetLoading = true;
    renderDrawer();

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
      if (activeDrawer === "notes") renderDrawer();
    }
  }

  // Phase 3: Checkpoint Auto-Quizzer
  async function generateCheckpointQuiz() {
    if (!prefs.apiKey || activeCues.length === 0 || quizLoading) return;
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByOverlay = true;
    }

    quizLoading = true;
    quizQuestions = [];
    quizAnswers = {};
    renderDrawer();

    const currentSec = video && video.currentTime > 15 ? video.currentTime : 99999;
    const watchedCues = activeCues.filter((c) => c.start <= currentSec).slice(-90);
    const sourceSlice = watchedCues.length >= 5 ? watchedCues : activeCues.slice(0, 90);

    const transcriptBlock = sourceSlice
      .map((c) => `[${Math.floor(c.start)}s] ${c.text}`)
      .join("\n");

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
    const prompt = `Generate 3 conceptual engineering MCQs based ONLY on the watched lecture slice below.
Rules:
1. Write questions, options, and explanations strictly in native ${targetDesc} Unicode script, keeping technical STEM terms, symbols, and code in English.
2. Return ONLY a JSON array of 3 objects with exact keys:
   "question" (string),
   "options" (array of 4 strings),
   "answerIndex" (0-3 integer),
   "explanation" (1-2 sentences),
   "timestamp" (integer seconds from the transcript where this concept was taught).

Watched Lecture Slice:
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
      if (activeDrawer === "quiz") renderDrawer();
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
    notesBtn.classList.toggle("active", activeDrawer === "notes");
    quizBtn.classList.toggle("active", activeDrawer === "quiz");
    statsBtn.classList.toggle("active", activeDrawer === "stats");

    if (!activeDrawer) {
      drawerBox.style.display = "none";
      return;
    }

    drawerBox.style.display = "block";
    drawerBox.textContent = "";

    // 1. STEM Glossary Drawer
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
      return;
    }

    // 2. Bilingual Study Notepad & Cheat Sheet Drawer
    if (activeDrawer === "notes") {
      const topBar = document.createElement("div");
      topBar.className = "drawer-bar";

      const heading = document.createElement("span");
      heading.style.color = "#38bdf8";
      heading.style.fontWeight = "600";
      heading.textContent = "Timestamped Study Notepad";
      topBar.appendChild(heading);

      const btnGroup = document.createElement("div");
      btnGroup.style.display = "flex";
      btnGroup.style.gap = "5px";

      const pinBtn = document.createElement("button");
      pinBtn.className = "pill-btn accent";
      pinBtn.textContent = "+ Pin Current Line";
      pinBtn.addEventListener("click", () => pinCurrentCue(""));
      btnGroup.appendChild(pinBtn);

      const cheatBtn = document.createElement("button");
      cheatBtn.className = "pill-btn";
      cheatBtn.textContent = cheatSheetLoading ? "Summarizing..." : "✨ 5-Bullet Cheat Sheet";
      cheatBtn.disabled = cheatSheetLoading || !prefs.apiKey;
      cheatBtn.addEventListener("click", generateExamCheatSheet);
      btnGroup.appendChild(cheatBtn);

      if (videoNotes.length > 0) {
        const expBtn = document.createElement("button");
        expBtn.className = "pill-btn";
        expBtn.textContent = "Export .md";
        expBtn.addEventListener("click", exportNotesMarkdown);
        btnGroup.appendChild(expBtn);
      }

      topBar.appendChild(btnGroup);
      drawerBox.appendChild(topBar);

      const inputRow = document.createElement("div");
      inputRow.className = "note-input-row";
      const input = document.createElement("input");
      input.className = "note-input";
      input.placeholder = "Type a quick note at current timestamp & press Enter...";
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && input.value.trim()) {
          pinCurrentCue(input.value);
          input.value = "";
        }
      });
      input.addEventListener("keyup", (e) => e.stopPropagation());

      const saveNoteBtn = document.createElement("button");
      saveNoteBtn.className = "pill-btn active";
      saveNoteBtn.textContent = "Save";
      saveNoteBtn.addEventListener("click", () => {
        if (input.value.trim()) {
          pinCurrentCue(input.value);
          input.value = "";
        } else {
          pinCurrentCue("");
        }
      });

      inputRow.appendChild(input);
      inputRow.appendChild(saveNoteBtn);
      drawerBox.appendChild(inputRow);

      if (videoNotes.length === 0) {
        const empty = document.createElement("div");
        empty.style.color = "#94a3b8";
        empty.textContent =
          "No notes pinned yet. Click '+ Pin Current Line' or generate an AI Exam Cheat Sheet.";
        drawerBox.appendChild(empty);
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
        delBtn.title = "Delete note";
        delBtn.addEventListener("click", () => {
          videoNotes = videoNotes.filter((n) => n.id !== note.id);
          saveNotesForVideo();
          renderDrawer();
        });

        meta.appendChild(tBtn);
        meta.appendChild(delBtn);
        card.appendChild(meta);

        if (note.trans) {
          const tr = document.createElement("div");
          tr.style.color = "#f8fafc";
          tr.style.marginBottom = "2px";
          tr.textContent = note.trans;
          card.appendChild(tr);
        }

        const en = document.createElement("div");
        en.style.color = "#94a3b8";
        en.style.fontSize = "11px";
        en.textContent = note.eng;
        card.appendChild(en);

        drawerBox.appendChild(card);
      }
      return;
    }

    // 3. Checkpoint Auto-Quizzer Drawer
    if (activeDrawer === "quiz") {
      const topBar = document.createElement("div");
      topBar.className = "drawer-bar";

      const heading = document.createElement("span");
      heading.style.color = "#fde047";
      heading.style.fontWeight = "600";
      heading.textContent = "Checkpoint Active-Recall Quiz";
      topBar.appendChild(heading);

      const btnWrap = document.createElement("div");
      btnWrap.style.display = "flex";
      btnWrap.style.gap = "5px";

      const regenBtn = document.createElement("button");
      regenBtn.className = "pill-btn accent";
      regenBtn.textContent = quizLoading ? "Generating..." : "↻ New 3-MCQ Quiz";
      regenBtn.disabled = quizLoading || !prefs.apiKey;
      regenBtn.addEventListener("click", generateCheckpointQuiz);
      btnWrap.appendChild(regenBtn);

      const closeQuizBtn = document.createElement("button");
      closeQuizBtn.className = "pill-btn";
      closeQuizBtn.textContent = "Resume Video";
      closeQuizBtn.addEventListener("click", () => {
        activeDrawer = null;
        renderDrawer();
        if (pausedByOverlay) {
          pausedByOverlay = false;
          const video = document.querySelector("video");
          if (video && video.paused) video.play().catch(() => {});
        }
      });
      btnWrap.appendChild(closeQuizBtn);

      topBar.appendChild(btnWrap);
      drawerBox.appendChild(topBar);

      if (!prefs.apiKey) {
        const msg = document.createElement("div");
        msg.style.color = "#f87171";
        msg.textContent = "Add your Gemini API key in the popup to generate quizzes.";
        drawerBox.appendChild(msg);
        return;
      }

      if (quizLoading) {
        const msg = document.createElement("div");
        msg.style.color = "#38bdf8";
        msg.textContent = "Creating 3 conceptual questions from what you just watched...";
        drawerBox.appendChild(msg);
        return;
      }

      if (quizQuestions.length === 0) {
        const msg = document.createElement("div");
        msg.style.color = "#94a3b8";
        msg.textContent = "Click 'New 3-MCQ Quiz' to test your understanding so far.";
        drawerBox.appendChild(msg);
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
            renderDrawer();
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

        drawerBox.appendChild(card);
      });
      return;
    }

    // 4. Stats Drawer
    if (activeDrawer === "stats") {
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
      summary.textContent = `Progress: ${progressPct}% • Cues: ${translatedCount}/${totalCues} • STEM: ${stemCount} • Pace: ${(dynamicGapMs / 1000).toFixed(1)}s/req`;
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
  notesBtn.addEventListener("click", () => {
    activeDrawer = activeDrawer === "notes" ? null : "notes";
    renderDrawer();
  });
  quizBtn.addEventListener("click", () => {
    if (activeDrawer === "quiz") {
      activeDrawer = null;
      renderDrawer();
    } else {
      activeDrawer = "quiz";
      if (quizQuestions.length === 0) {
        generateCheckpointQuiz();
      } else {
        renderDrawer();
      }
    }
  });
  statsBtn.addEventListener("click", () => {
    activeDrawer = activeDrawer === "stats" ? null : "stats";
    renderDrawer();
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

  // Primary Engine: Indexed-Key Gemini 3.5 Flash-Lite (1-to-1 line alignment)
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

  // Prioritized batch translation with progressive caching & AbortController cancellation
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

      // Save progress to disk after every batch so page reloads never lose completed lines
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
      }
      if (retranslate && activeCues.length > 0) {
        translatedVideoSignature = "";
        processTranscript(activeCues);
      }
    });
  }
})();