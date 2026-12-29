(() => {
  // Clean up any previous Shadow DOM hosts if re-injected on reload
  const oldBottom = document.getElementById("indocaption-host");
  if (oldBottom) oldBottom.remove();
  const oldSide = document.getElementById("indocaption-side-host");
  if (oldSide) oldSide.remove();

  let prefs = {
    targetLang: "kn",
    captionColor: "#193448",
    apiKey: "",
    preserveStem: true,
    enabled: true,
    useLocalNlp: true,
    nlpEndpoint: "http://127.0.0.1:8000",
    nlpMasker: "spacy_hybrid"
  };
  let prefsLoaded = false;
  let pendingCues = null;

  let activeCues = [];
  let currentVideoId = "";
  let translatedVideoSignature = "";
  let translationJobId = 0;
  let activeAbortController = null;
  let summaryAbortController = null;
  let transcriptTimeoutId = null;
  let lastRenderedIndex = -1;
  let activeEngineLabel = "KN NLP"; // "KN NLP" | "Gemini" | "Chrome AI"

  // Global Cross-Tab & Priority-Aware Rate Limiter (respects free-tier RPM/TPM/RPD)
  const BASE_GAP_MS = 4500;
  let dynamicGapMs = BASE_GAP_MS;
  const MAX_GAP_MS = 20000;
  let lastGeminiCallTime = 0;
  let highPriorityPendingCount = 0;
  let isApiLoopRunning = false;
  const priorityApiQueue = [];
  const backgroundApiQueue = [];

  // UI & Study Studio State
  let uiPrefs = { fontSize: 18, opacity: 0.96, snapTop: false };
  let rewindHotspots = []; // { time, label, count }
  let lastKnownTime = 0;
  let activeDrawer = null; // null | "glossary" | "notes" | "quiz" | "stats"
  let pausedByOverlay = false;

  // Notes, Quiz & Export State
  let videoNotes = []; // { id, time, eng, trans, comment }
  let quizQuestions = []; // { question, options, answerIndex, explanation, timestamp }
  let quizAnswers = {};
  let quizLoading = false;
  let quizFocusMode = "watched"; // "watched" | "full" | "hotspots"
  let quizTargetCount = 3; // 3 | 10
  let cheatSheetLoading = false;
  let summaryLoading = false;

  const translationCache = new Map();
  const termExplainCache = new Map();
  const summaryCache = new Map();
  let builtInTranslator = null;
  let currentTranslatorLang = "";

  // Map colors saved under the old dark theme to high-contrast light-mode inks
  const LEGACY_DARK_COLOR_MAP = {
    "#ffffff": "#193448",
    "#171717": "#193448",
    "#7dd3fc": "#286784",
    "#86efac": "#2e6b56",
    "#fde047": "#92552b",
    "#f9a8d4": "#70518a"
  };

  // Minimal 12px utilitarian SVG icons (replaces decorative emojis)
  const ICONS = {
    grip: `<svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="2.5" r="1"/><circle cx="7.5" cy="2.5" r="1"/><circle cx="2.5" cy="6" r="1"/><circle cx="7.5" cy="6" r="1"/><circle cx="2.5" cy="9.5" r="1"/><circle cx="7.5" cy="9.5" r="1"/></svg>`,
    download: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5m0 0L5 7m3 3 3-3M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5"/></svg>`,
    fileText: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5L9.5 2z"/><path d="M9 2v4h4M5.5 9h5M5.5 11.5h3.5"/></svg>`,
    check: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8"/></svg>`,
    refresh: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.3-3.4L13 6m0-3v3h-3"/></svg>`,
    upload: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10V2.5m0 0L5 5.5m3-3 3 3M2.5 11.5v1.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1.5"/></svg>`,
    close: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8m0-8-8 8"/></svg>`,
    play: `<svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M3 2l7 4-7 4V2z"/></svg>`,
    logo: `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M2.5 5h11M2.5 9h7M2.5 13h9"/></svg>`
  };

  function setButtonIconLabel(btn, iconKey, label) {
    btn.innerHTML = `${ICONS[iconKey] || ""}<span>${label}</span>`;
  }

  // All 22 Official Languages of India (Eighth Schedule)
  const LANG_SCRIPTS = {
    as: "Assamese in native Assamese script (অসমীয়া)",
    bn: "Bengali in native Bengali script (বাংলা)",
    brx: "Bodo in native Devanagari script (बड़ो)",
    doi: "Dogri in native Devanagari script (डोगरी)",
    gu: "Gujarati in native Gujarati script (ગુજરાતી)",
    hi: "Hindi in native Devanagari script (हिन्दी)",
    kn: "Kannada in native Kannada script (ಕನ್ನಡ ಲಿಪಿ)",
    ks: "Kashmiri in native Perso-Arabic script (کٲشُر)",
    kok: "Konkani in native Devanagari script (कोंकणी)",
    mai: "Maithili in native Devanagari script (मैथिली)",
    ml: "Malayalam in native Malayalam script (മലയാളം)",
    mni: "Manipuri (Meitei) in native Meitei Mayek script (ꯃꯩꯇꯩꯂꯣꯟ)",
    mr: "Marathi in native Devanagari script (मराठी)",
    ne: "Nepali in native Devanagari script (नेपाली)",
    or: "Odia in native Odia script (ଓଡ଼ିଆ)",
    pa: "Punjabi in native Gurmukhi script (ਪੰਜਾਬੀ)",
    sa: "Sanskrit in native Devanagari script (संस्कृतम्)",
    sat: "Santali in native Ol Chiki script (ᱥᱟᱱᱛᱟᱲᱤ)",
    sd: "Sindhi in native Devanagari or Perso-Arabic script (सिन्धी / سنڌي)",
    ta: "Tamil in native Tamil script (தமிழ்)",
    te: "Telugu in native Telugu script (తెలుగు)",
    ur: "Urdu in native Perso-Arabic Nastaliq script (اردو)"
  };

  const LANG_LABELS = {
    as: "Assamese (অসমীয়া)",
    bn: "Bengali (বাংলা)",
    brx: "Bodo (बड़ो)",
    doi: "Dogri (डोगरी)",
    gu: "Gujarati (ગુજરાતી)",
    hi: "Hindi (हिन्दी)",
    kn: "Kannada (ಕನ್ನಡ)",
    ks: "Kashmiri (کٲشُر)",
    kok: "Konkani (कोंकणी)",
    mai: "Maithili (मैथिली)",
    ml: "Malayalam (മലയാളം)",
    mni: "Manipuri (ꯃꯩꯇꯩꯂꯣꯟ)",
    mr: "Marathi (मराठी)",
    ne: "Nepali (नेपाली)",
    or: "Odia (ଓଡ଼ିଆ)",
    pa: "Punjabi (ਪੰਜਾਬੀ)",
    sa: "Sanskrit (संस्कृतम्)",
    sat: "Santali (ᱥᱟᱱᱛᱟᱲᱤ)",
    sd: "Sindhi (सिन्धी / سنڌي)",
    ta: "Tamil (தமிழ்)",
    te: "Telugu (తెలుగు)",
    ur: "Urdu (اردو)"
  };

  const FALLBACK_STEM_REGEX = /\b(algorithm|algorithms|array|asymptotic|bandwidth|binary|capacitor|calculus|compiler|complexity|current|derivative|differential|diode|eigenvalue|eigenvalues|eigenvector|electron|entropy|equation|equations|frequency|function|gradient|graph|impedance|inductor|integral|integration|interface|kernel|kinetic|laplace|linear|logarithm|matrix|matrices|momentum|node|nodes|oscillation|parameter|pointer|polynomial|potential|probability|quantum|recursion|resistance|resistor|scalar|semiconductor|theorem|thermodynamics|torque|transistor|variable|vector|vectors|velocity|voltage|wavelength)\b/gi;

  // =========================================================================
  // 1. BOTTOM FLOATING CAPTION BAR (Light Theme — Geist / Linear inspired)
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
      :host {
        --bg-surface: #f7fbfd;
        --bg-subtle: #eaf2f8;
        --bg-muted: #dce9f2;
        --bg-hover: #d1e2ed;
        --ink-primary: #193448;
        --ink-secondary: #40596c;
        --ink-muted: #566f82;
        --border-subtle: #d6e3ec;
        --border-strong: #bfd1df;
        --brand-blue: #347596;
        --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
      }

      *, *::before, *::after { box-sizing: border-box; }

      .box {
        --stem-color: #285d78;
        --stem-bg: #e3f0f7;
        --stem-border: #6d9bb4;
        --stem-outline: rgba(52, 117, 150, 0.22);
        width: min(940px, 95vw);
        min-height: 68px;
        background: rgba(245, 250, 253, 0.97);
        color: var(--ink-primary);
        padding: 7px 14px 12px;
        border-radius: 10px;
        border: 1px solid rgba(73, 111, 137, 0.22);
        font-family: var(--sans);
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 10px 28px rgba(0, 0, 0, 0.12);
        backdrop-filter: blur(12px) saturate(1.2);
        transition: background 0.15s ease;
        -webkit-font-smoothing: antialiased;
      }

      .toolbar {
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 6px;
        margin-bottom: 7px;
        border-bottom: 1px solid var(--border-subtle);
        font-size: 11px;
        color: var(--ink-secondary);
        flex-wrap: wrap;
      }

      .toolbar-left {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      .drag-handle {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: grab;
        font-weight: 600;
        font-size: 11.5px;
        letter-spacing: -0.01em;
        color: var(--ink-primary);
        padding: 2px 5px 2px 2px;
        border-radius: 4px;
        white-space: nowrap;
      }
      .drag-handle svg { color: var(--ink-muted); }
      .drag-handle:hover { background: var(--bg-muted); }
      .drag-handle:active { cursor: grabbing; }

      .controls {
        display: flex;
        align-items: center;
        gap: 3px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }

      .divider {
        width: 1px;
        height: 14px;
        background: var(--border-subtle);
        margin: 0 3px;
        flex-shrink: 0;
      }

      .pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 23px;
        background: var(--bg-surface);
        color: var(--ink-secondary);
        border: 1px solid var(--border-subtle);
        border-radius: 5px;
        padding: 0 7px;
        font-family: var(--sans);
        font-size: 11px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
      }

      .pill-btn:hover:not(:disabled) {
        background: var(--bg-muted);
        color: var(--ink-primary);
        border-color: var(--border-strong);
      }

      .pill-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .pill-btn.active {
        background: var(--brand-blue);
        border-color: var(--brand-blue);
        color: #ffffff;
      }

      .pill-btn.engine-pill {
        background: var(--bg-subtle);
        border-color: var(--border-strong);
        color: var(--ink-primary);
        font-family: var(--mono);
        font-size: 10px;
        letter-spacing: 0.01em;
      }

      .engine-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--brand-blue);
        flex-shrink: 0;
      }

      .pill-btn.engine-pill.nlp-on .engine-dot {
        background: #2e6b56;
      }

      .seg-group {
        display: inline-flex;
        align-items: center;
        background: var(--bg-muted);
        border: 1px solid var(--border-subtle);
        border-radius: 5px;
        padding: 1px;
        gap: 1px;
      }

      .seg-group .pill-btn {
        height: 19px;
        border: none;
        background: transparent;
        padding: 0 6px;
        border-radius: 3.5px;
        font-size: 10.5px;
      }

      .seg-group .pill-btn:hover:not(:disabled) {
        background: rgba(255, 255, 255, 0.7);
      }

      .seg-group .pill-btn.active {
        background: var(--bg-surface);
        color: var(--ink-primary);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }

      .color-control {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 23px;
        background: var(--bg-surface);
        border: 1px solid var(--border-subtle);
        border-radius: 5px;
        padding: 0 5px;
      }

      .color-picker {
        width: 15px;
        height: 15px;
        padding: 0;
        border: 1px solid rgba(0, 0, 0, 0.14);
        border-radius: 3px;
        background: transparent;
        cursor: pointer;
      }
      .color-picker::-webkit-color-swatch-wrapper { padding: 1px; }
      .color-picker::-webkit-color-swatch { border: none; border-radius: 1.5px; }

      .color-dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
        border: 1px solid rgba(0, 0, 0, 0.18);
        padding: 0;
        cursor: pointer;
        transition: transform 0.1s ease;
      }
      .color-dot:hover { transform: scale(1.15); }

      .opacity-slider {
        width: 42px;
        height: 3px;
        accent-color: var(--brand-blue);
        cursor: pointer;
        margin: 0 2px;
      }

      .status-dialog {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        padding: 4px 0 6px;
      }

      .status-label {
        font-size: 12px;
        color: var(--ink-secondary);
        font-weight: 500;
        font-variant-numeric: tabular-nums;
      }

      .status-actions {
        display: flex;
        gap: 6px;
        margin-top: 2px;
      }

      .progress-track {
        width: 58%;
        height: 3px;
        background: var(--bg-muted);
        border-radius: 9999px;
        overflow: hidden;
      }

      .progress-fill {
        height: 100%;
        width: 0%;
        background: var(--brand-blue);
        transition: width 0.25s ease;
      }

      .eng-sync {
        font-size: 12px;
        color: var(--ink-muted);
        margin-bottom: 3px;
        max-width: 100%;
        line-height: 1.4;
        font-weight: 400;
      }

      .translated {
        font-size: 18px;
        font-weight: 500;
        line-height: 1.58;
        color: var(--ink-primary);
        min-height: 28px;
        max-width: 100%;
        letter-spacing: -0.005em;
      }

      .term {
        color: var(--stem-color);
        background: var(--stem-bg);
        font-weight: 600;
        font-style: normal;
        cursor: pointer;
        padding: 0 5px;
        margin: 0 1px;
        border-radius: 4px;
        border: 1px solid var(--stem-outline);
        border-bottom: 1.5px solid var(--stem-border);
        transition: filter 0.12s ease, border-color 0.12s ease;
      }

      .term:hover {
        filter: brightness(0.96);
        border-color: var(--stem-border);
      }
    </style>

    <div class="box" id="captionBox" style="display:none;">
      <div class="toolbar">
        <div class="toolbar-left">
          <span class="drag-handle" id="dragHandle" title="Drag caption bar">${ICONS.grip}IndoCaption</span>
          <button class="pill-btn engine-pill nlp-on" id="engineToggleBtn" title="Toggle Local Kannada NLP vs Gemini API">
            <span class="engine-dot"></span><span id="engineLabelText">KN NLP</span>
          </button>
        </div>

        <div class="controls">
          <button class="pill-btn" id="glossaryBtn" title="Open STEM glossary sidebar">STEM (0)</button>
          <button class="pill-btn" id="notesBtn" title="Open study notes sidebar">Notes (0)</button>
          <button class="pill-btn" id="quizBtn" title="Open active-recall quiz sidebar">Quiz</button>
          <button class="pill-btn" id="statsBtn" title="Open analytics sidebar">Stats</button>

          <span class="divider" aria-hidden="true"></span>

          <button class="pill-btn" id="downloadTranscriptBtn" title="Download full bilingual transcript (.md) — 0 API calls">${ICONS.download}<span>Transcript</span></button>
          <button class="pill-btn" id="downloadSummaryBtn" title="Download AI summary in target language (.md) — cached after 1st run">${ICONS.fileText}<span>Summary</span></button>

          <span class="divider" aria-hidden="true"></span>

          <span class="seg-group" role="group" aria-label="Text size">
            <button class="pill-btn" id="fontSmallBtn" title="Small text">S</button>
            <button class="pill-btn active" id="fontMedBtn" title="Medium text">M</button>
            <button class="pill-btn" id="fontLargeBtn" title="Large text">L</button>
          </span>

          <span class="color-control" title="Caption text ink color">
            <input type="color" class="color-picker" id="captionColorPicker" value="#193448" />
            <button type="button" class="color-dot" data-color="#193448" style="background:#193448;" title="Slate"></button>
            <button type="button" class="color-dot" data-color="#286784" style="background:#286784;" title="Ocean"></button>
            <button type="button" class="color-dot" data-color="#2e6b56" style="background:#2e6b56;" title="Forest"></button>
          </span>

          <input type="range" class="opacity-slider" id="opacitySlider" min="0.55" max="0.98" step="0.05" value="0.96" title="Background opacity" />
          <button class="pill-btn" id="snapBtn" title="Snap top or bottom">Top</button>
          <button class="pill-btn" id="resetBtn" title="Reset position">Reset</button>
        </div>
      </div>

      <div class="status-dialog" id="statusDialog" style="display:none;">
        <div class="status-label" id="statusLabel">Initializing IndoCaption...</div>
        <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
        <div class="status-actions" id="statusActions" style="display:none;">
          <button class="pill-btn active" id="retryTranscriptBtn">${ICONS.refresh}<span>Retry fetch</span></button>
          <button class="pill-btn" id="uploadSrtBtn">${ICONS.upload}<span>Load .SRT / .VTT</span></button>
          <input type="file" id="srtFileInput" accept=".srt,.vtt,.txt" style="display:none;" />
        </div>
      </div>

      <div class="eng-sync" id="engText"></div>
      <div class="translated" id="captionText"></div>
    </div>
  `;

  // =========================================================================
  // 2. RIGHT-SIDE DOCKED STUDY STUDIO (Light Theme — Underline Tabs & Paper UI)
  // =========================================================================
  const sideHost = document.createElement("div");
  sideHost.id = "indocaption-side-host";
  Object.assign(sideHost.style, {
    position: "fixed",
    top: "64px",
    right: "14px",
    width: "min(372px, 92vw)",
    maxHeight: "calc(100vh - 84px)",
    zIndex: "2147483647",
    display: "none",
    flexDirection: "column"
  });
  document.body.appendChild(sideHost);

  const sideShadow = sideHost.attachShadow({ mode: "open" });
  sideShadow.innerHTML = `
    <style>
      :host {
        --bg-page: #f7fbfd;
        --bg-subtle: #eaf2f8;
        --bg-muted: #dce9f2;
        --ink-primary: #193448;
        --ink-secondary: #40596c;
        --ink-muted: #566f82;
        --border-subtle: #d6e3ec;
        --border-strong: #bfd1df;
        --brand-blue: #347596;
        --amber-ink: #81512b;
        --amber-bg: #fbf2e7;
        --amber-accent: #c28a50;
        --success-ink: #2e6b56;
        --success-bg: #e8f4ee;
        --success-border: #a9cdb9;
        --danger-ink: #a4474a;
        --danger-bg: #faeded;
        --danger-border: #e1b5b6;
        --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
      }

      *, *::before, *::after { box-sizing: border-box; }

      .studio {
        width: 100%;
        max-height: calc(100vh - 84px);
        background: var(--bg-page);
        color: var(--ink-primary);
        border-radius: 10px;
        border: 1px solid var(--border-subtle);
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05), 0 12px 32px rgba(0, 0, 0, 0.12);
        font-family: var(--sans);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        -webkit-font-smoothing: antialiased;
      }

      .studio-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 11px 14px;
        background: var(--bg-page);
        border-bottom: 1px solid var(--border-subtle);
      }

      .studio-brand {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 13px;
        font-weight: 600;
        color: var(--ink-primary);
        letter-spacing: -0.015em;
      }

      .brand-mark {
        width: 19px;
        height: 19px;
        border-radius: 4px;
        background: var(--ink-primary);
        color: #ffffff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      .studio-close {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        background: transparent;
        color: var(--ink-muted);
        border: 1px solid transparent;
        border-radius: 5px;
        padding: 0;
        cursor: pointer;
        transition: background 0.12s ease, color 0.12s ease;
      }
      .studio-close:hover {
        background: var(--bg-muted);
        color: var(--ink-primary);
      }

      .tab-strip {
        display: flex;
        align-items: stretch;
        gap: 2px;
        padding: 0 14px;
        background: var(--bg-page);
        border-bottom: 1px solid var(--border-subtle);
      }

      .tab-btn {
        flex: 1;
        background: transparent;
        color: var(--ink-muted);
        border: none;
        border-bottom: 2px solid transparent;
        padding: 9px 4px 8px;
        margin-bottom: -1px;
        font-family: var(--sans);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        text-align: center;
        transition: color 0.12s ease, border-color 0.12s ease;
      }
      .tab-btn:hover { color: var(--ink-primary); }
      .tab-btn.active {
        color: var(--ink-primary);
        border-bottom-color: var(--ink-primary);
      }

      .studio-body {
        padding: 13px 14px;
        overflow-y: auto;
        flex: 1;
        font-size: 12.5px;
        line-height: 1.5;
        background: var(--bg-subtle);
      }

      .studio-body::-webkit-scrollbar { width: 6px; }
      .studio-body::-webkit-scrollbar-track { background: transparent; }
      .studio-body::-webkit-scrollbar-thumb {
        background: var(--border-strong);
        border-radius: 99px;
      }

      .section-hint {
        font-size: 11.5px;
        font-weight: 500;
        color: var(--ink-secondary);
        margin-bottom: 8px;
      }

      .empty-state {
        padding: 14px 12px;
        border: 1px dashed var(--border-strong);
        border-radius: 7px;
        background: var(--bg-page);
        color: var(--ink-muted);
        font-size: 12px;
        line-height: 1.5;
      }

      .status-info {
        padding: 10px 12px;
        border: 1px solid var(--border-subtle);
        border-radius: 7px;
        background: var(--bg-page);
        color: var(--brand-blue);
        font-size: 12px;
        font-weight: 500;
      }

      .status-error {
        padding: 10px 12px;
        border: 1px solid var(--danger-border);
        border-radius: 7px;
        background: var(--danger-bg);
        color: var(--danger-ink);
        font-size: 12px;
      }

      .explainer-card {
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-left: 3px solid var(--amber-accent);
        border-radius: 6px;
        padding: 11px 12px;
        margin-bottom: 12px;
      }

      .explainer-eyebrow {
        font-family: var(--mono);
        font-size: 9.5px;
        font-weight: 500;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--amber-ink);
        margin-bottom: 2px;
      }

      .explainer-head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 8px;
        margin-bottom: 6px;
      }

      .explainer-title {
        color: var(--ink-primary);
        font-weight: 600;
        font-size: 13.5px;
        letter-spacing: -0.01em;
      }

      .explainer-close {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: var(--brand-blue);
        color: #ffffff;
        border: none;
        border-radius: 5px;
        padding: 4px 8px;
        font-family: var(--sans);
        font-size: 10.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
      }
      .explainer-close:hover { background: #286784; }

      .explainer-body {
        color: var(--ink-primary);
        font-size: 12.5px;
        line-height: 1.55;
      }

      .explainer-context {
        margin-top: 7px;
        padding-top: 7px;
        border-top: 1px solid var(--border-subtle);
        font-size: 11.5px;
        color: var(--ink-secondary);
      }

      .explainer-formula {
        margin-top: 7px;
        background: var(--bg-muted);
        border: 1px solid var(--border-subtle);
        padding: 6px 9px;
        border-radius: 5px;
        font-family: var(--mono);
        font-size: 11px;
        color: var(--ink-primary);
      }

      .action-row {
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
        align-items: center;
      }

      .action-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: var(--bg-page);
        color: var(--ink-primary);
        border: 1px solid var(--border-strong);
        border-radius: 5px;
        padding: 4px 9px;
        font-family: var(--sans);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }
      .action-btn:hover:not(:disabled) {
        background: var(--bg-muted);
        border-color: var(--border-strong);
      }
      .action-btn.primary {
        background: var(--brand-blue);
        border-color: var(--brand-blue);
        color: #ffffff;
      }
      .action-btn.primary:hover:not(:disabled) { background: #286784; }
      .action-btn.active-mode {
        background: var(--bg-muted);
        border-color: var(--ink-primary);
        color: var(--ink-primary);
      }
      .action-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .chip-wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }

      .stem-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        color: var(--ink-primary);
        border-radius: 5px;
        padding: 4px 8px;
        font-family: var(--sans);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: border-color 0.12s ease, background 0.12s ease;
      }
      .stem-chip:hover {
        background: var(--amber-bg);
        border-color: var(--amber-accent);
      }
      .stem-chip-meta {
        font-family: var(--mono);
        font-size: 10px;
        color: var(--ink-muted);
        font-variant-numeric: tabular-nums;
      }

      .note-input-row {
        display: flex;
        gap: 6px;
        margin: 10px 0 11px;
      }

      .note-input {
        flex: 1;
        height: 30px;
        background: var(--bg-page);
        border: 1px solid var(--border-strong);
        border-radius: 5px;
        color: var(--ink-primary);
        padding: 0 9px;
        font-family: var(--sans);
        font-size: 11.5px;
        outline: none;
      }
      .note-input::placeholder { color: var(--ink-muted); }
      .note-input:focus {
        border-color: var(--brand-blue);
        box-shadow: 0 0 0 2px rgba(52, 117, 150, 0.16);
      }

      .note-item {
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-radius: 7px;
        padding: 9px 10px;
        margin-bottom: 7px;
      }

      .note-meta {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 5px;
      }

      .note-native {
        color: var(--ink-primary);
        font-size: 12.5px;
        line-height: 1.5;
        margin-bottom: 3px;
      }

      .note-eng {
        color: var(--ink-muted);
        font-size: 11px;
        line-height: 1.4;
      }

      .time-link {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--brand-blue);
        font-family: var(--mono);
        font-weight: 500;
        cursor: pointer;
        background: none;
        border: none;
        padding: 0;
        font-size: 10.5px;
        font-variant-numeric: tabular-nums;
      }
      .time-link:hover { text-decoration: underline; }

      .del-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--ink-muted);
        background: none;
        border: none;
        border-radius: 4px;
        width: 20px;
        height: 20px;
        cursor: pointer;
        padding: 0;
      }
      .del-btn:hover {
        background: var(--danger-bg);
        color: var(--danger-ink);
      }

      .quiz-score-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-radius: 6px;
        padding: 7px 10px;
        margin-bottom: 9px;
        font-size: 11px;
        color: var(--ink-secondary);
        font-variant-numeric: tabular-nums;
      }
      .quiz-score-title {
        font-weight: 600;
        color: var(--ink-primary);
      }
      .quiz-score-val {
        color: var(--success-ink);
        font-weight: 600;
      }

      .quiz-card {
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-radius: 7px;
        padding: 10px 11px;
        margin-bottom: 9px;
      }

      .quiz-q {
        font-weight: 500;
        color: var(--ink-primary);
        margin-bottom: 8px;
        font-size: 12.5px;
        line-height: 1.48;
      }

      .quiz-opt {
        display: block;
        width: 100%;
        text-align: left;
        background: var(--bg-subtle);
        color: var(--ink-primary);
        border: 1px solid var(--border-subtle);
        border-radius: 5px;
        padding: 6px 9px;
        margin-bottom: 5px;
        font-family: var(--sans);
        font-size: 11.5px;
        line-height: 1.4;
        cursor: pointer;
        transition: border-color 0.12s ease, background 0.12s ease;
      }
      .quiz-opt:hover {
        background: var(--bg-muted);
        border-color: var(--border-strong);
      }
      .quiz-opt.correct {
        background: var(--success-bg);
        border-color: var(--success-border);
        color: var(--success-ink);
        font-weight: 500;
      }
      .quiz-opt.wrong {
        background: var(--danger-bg);
        border-color: var(--danger-border);
        color: var(--danger-ink);
      }

      .quiz-exp {
        margin-top: 7px;
        padding-top: 7px;
        border-top: 1px solid var(--border-subtle);
        color: var(--ink-secondary);
        font-size: 11.5px;
        line-height: 1.45;
      }

      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 7px;
        margin-bottom: 10px;
      }

      .kpi-card {
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-radius: 7px;
        padding: 9px 8px;
        text-align: left;
      }

      .kpi-val {
        font-size: 17px;
        font-weight: 600;
        color: var(--ink-primary);
        letter-spacing: -0.02em;
        font-variant-numeric: tabular-nums;
        line-height: 1.2;
      }

      .kpi-lbl {
        font-family: var(--mono);
        font-size: 9.5px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--ink-muted);
        margin-top: 3px;
      }

      .chart-card {
        background: var(--bg-page);
        border: 1px solid var(--border-subtle);
        border-radius: 7px;
        padding: 11px 12px;
        margin-bottom: 9px;
      }

      .chart-title {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--ink-primary);
        margin-bottom: 9px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      .chart-meta {
        font-family: var(--mono);
        font-size: 10px;
        font-weight: 400;
        color: var(--ink-muted);
        font-variant-numeric: tabular-nums;
      }

      .donut-row {
        display: flex;
        align-items: center;
        gap: 14px;
      }

      .legend-item {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 11.5px;
        color: var(--ink-secondary);
        margin-bottom: 5px;
        font-variant-numeric: tabular-nums;
      }

      .legend-sub {
        font-family: var(--mono);
        font-size: 10px;
        color: var(--ink-muted);
        margin-top: 2px;
      }

      .dot {
        width: 8px;
        height: 8px;
        border-radius: 2px;
        display: inline-block;
        flex-shrink: 0;
      }

      .bar-row {
        margin-bottom: 8px;
        cursor: pointer;
      }
      .bar-row:last-child { margin-bottom: 0; }
      .bar-row:hover .bar-label { color: var(--brand-blue); }
      .bar-row:hover .bar-fill { background: var(--brand-blue); }

      .bar-meta {
        display: flex;
        justify-content: space-between;
        font-size: 11.5px;
        color: var(--ink-secondary);
        margin-bottom: 3px;
        font-variant-numeric: tabular-nums;
      }

      .bar-label {
        font-weight: 500;
        color: var(--ink-primary);
      }

      .bar-count {
        font-family: var(--mono);
        font-size: 10.5px;
        color: var(--ink-muted);
      }

      .bar-track {
        width: 100%;
        height: 5px;
        background: var(--bg-muted);
        border-radius: 99px;
        overflow: hidden;
      }

      .bar-fill {
        height: 100%;
        background: var(--brand-blue);
        border-radius: 99px;
        transition: background 0.12s ease;
      }

      .timeline-track {
        position: relative;
        width: 100%;
        height: 10px;
        background: var(--bg-muted);
        border: 1px solid var(--border-subtle);
        border-radius: 99px;
        margin: 6px 0 4px;
        overflow: hidden;
        cursor: pointer;
      }

      .timeline-progress {
        height: 100%;
        background: rgba(52, 117, 150, 0.28);
      }

      .hotspot-pin {
        position: absolute;
        top: 0;
        width: 2.5px;
        height: 100%;
        background: #a4474a;
      }
    </style>

    <div class="studio">
      <div class="studio-header">
        <span class="studio-brand">
          <span class="brand-mark" aria-hidden="true">${ICONS.logo}</span>
          <span>Study Studio</span>
        </span>
        <button class="studio-close" id="sideCloseBtn" title="Close Study Studio" aria-label="Close Study Studio">${ICONS.close}</button>
      </div>

      <div class="tab-strip" role="tablist">
        <button class="tab-btn" id="tabGlossary" role="tab">STEM</button>
        <button class="tab-btn" id="tabNotes" role="tab">Notes</button>
        <button class="tab-btn" id="tabQuiz" role="tab">Quiz</button>
        <button class="tab-btn" id="tabStats" role="tab">Analytics</button>
      </div>

      <div class="studio-body" id="studioBody">
        <div class="explainer-card" id="explainerCard" style="display:none;">
          <div class="explainer-head">
            <div>
              <div class="explainer-eyebrow">Concept Note</div>
              <div class="explainer-title" id="explainerTitle">STEM Term</div>
            </div>
            <button class="explainer-close" id="explainerCloseBtn">Resume</button>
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
  const engineToggleBtn = shadow.getElementById("engineToggleBtn");
  const engineLabelText = shadow.getElementById("engineLabelText");
  const glossaryBtn = shadow.getElementById("glossaryBtn");
  const notesBtn = shadow.getElementById("notesBtn");
  const quizBtn = shadow.getElementById("quizBtn");
  const statsBtn = shadow.getElementById("statsBtn");
  const downloadTranscriptBtn = shadow.getElementById("downloadTranscriptBtn");
  const downloadSummaryBtn = shadow.getElementById("downloadSummaryBtn");
  const captionColorPicker = shadow.getElementById("captionColorPicker");
  const opacitySlider = shadow.getElementById("opacitySlider");
  const snapBtn = shadow.getElementById("snapBtn");
  const statusDialog = shadow.getElementById("statusDialog");
  const statusLabel = shadow.getElementById("statusLabel");
  const statusActions = shadow.getElementById("statusActions");
  const retryTranscriptBtn = shadow.getElementById("retryTranscriptBtn");
  const uploadSrtBtn = shadow.getElementById("uploadSrtBtn");
  const srtFileInput = shadow.getElementById("srtFileInput");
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

  const extApi = globalThis.browser || globalThis.chrome;
  const usesBrowserPromises = Boolean(globalThis.browser?.storage?.local);

  function safeStorageGet(keys) {
    return new Promise((resolve) => {
      try {
        if (!extApi?.runtime?.id || !extApi?.storage?.local) return resolve({});
        if (usesBrowserPromises) {
          extApi.storage.local.get(keys).then(
            (res) => resolve(res || {}),
            () => resolve({})
          );
        } else {
          extApi.storage.local.get(keys, (res) => resolve(res || {}));
        }
      } catch (_) {
        resolve({});
      }
    });
  }

  function safeStorageSet(obj) {
    try {
      if (extApi?.runtime?.id && extApi?.storage?.local) {
        const res = extApi.storage.local.set(obj);
        if (res && typeof res.catch === "function") res.catch(() => {});
      }
    } catch (_) {}
  }

  function safeStorageRemove(keys) {
    try {
      if (extApi?.runtime?.id && extApi?.storage?.local) {
        const res = extApi.storage.local.remove(keys);
        if (res && typeof res.catch === "function") res.catch(() => {});
      }
    } catch (_) {}
  }

  function getNormalizedMasker() {
    return prefs.nlpMasker === "gliner" ? "gliner" : "spacy_hybrid";
  }

  function getLocalEngineLabel(masker = getNormalizedMasker()) {
    return masker === "gliner" ? "KN · GLiNER" : "KN · spaCy";
  }

  function updateEngineToggleUI() {
    const isKannadaNlp = prefs.targetLang === "kn" && prefs.useLocalNlp;
    const activeMasker = getNormalizedMasker();
    const localLabel = getLocalEngineLabel(activeMasker);
    engineToggleBtn.classList.toggle("nlp-on", isKannadaNlp);
    if (prefs.targetLang === "kn") {
      engineLabelText.textContent = prefs.useLocalNlp ? localLabel : "Gemini";
      if (!prefs.useLocalNlp) {
        engineToggleBtn.title = `Using Gemini API. Click to switch to KN · spaCy.`;
      } else if (activeMasker === "spacy_hybrid") {
        engineToggleBtn.title = `Using Local Kannada NLP (KN · spaCy, ${prefs.nlpEndpoint}). Click to switch to KN · GLiNER.`;
      } else {
        engineToggleBtn.title = `Using Local Kannada NLP (KN · GLiNER, ${prefs.nlpEndpoint}). Click to switch to Gemini API.`;
      }
    } else {
      engineLabelText.textContent = "Gemini";
      engineToggleBtn.title = "Local NLP is tuned for Kannada (kn). Click to switch to KN · spaCy.";
    }
  }

  engineToggleBtn.addEventListener("click", () => {
    // Cycle: KN · spaCy -> KN · GLiNER -> Gemini -> KN · spaCy
    if (prefs.targetLang !== "kn") {
      prefs.targetLang = "kn";
      prefs.useLocalNlp = true;
      prefs.nlpMasker = "spacy_hybrid";
      safeStorageSet({ targetLang: "kn", useLocalNlp: true, nlpMasker: "spacy_hybrid" });
    } else if (prefs.useLocalNlp && getNormalizedMasker() === "spacy_hybrid") {
      prefs.nlpMasker = "gliner";
      safeStorageSet({ useLocalNlp: true, nlpMasker: "gliner" });
    } else if (prefs.useLocalNlp && getNormalizedMasker() === "gliner") {
      prefs.useLocalNlp = false;
      safeStorageSet({ useLocalNlp: false });
    } else {
      prefs.useLocalNlp = true;
      prefs.nlpMasker = "spacy_hybrid";
      safeStorageSet({ useLocalNlp: true, nlpMasker: "spacy_hybrid" });
    }
    updateEngineToggleUI();
    if (activeCues.length > 0) {
      translatedVideoSignature = "";
      processTranscript(activeCues);
    }
  });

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
        return Math.min(Math.ceil(parsedSec * 1000) + 1200, 65000);
      }
    }
    return fallbackMs;
  }

  function isDailyQuotaExhausted(errBodyText) {
    return /PerDay|generate_content_free_tier_requests|limit:\s*0|daily/i.test(
      errBodyText || ""
    );
  }

  async function executeGeminiRequest(
    prompt,
    { temperature = 0.2, maxOutputTokens = 2048, signal = null, onWaitStatus = null } = {}
  ) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (!prefs.apiKey) throw new Error("NO_API_KEY");

    let fallbackBackoff = 6500;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      await waitUntilAdEnds(signal);

      const store = await safeStorageGet([
        "ic_global_cooldown_until",
        "ic_last_gemini_call"
      ]);
      const now = Date.now();
      const cooldownUntil = Number(store.ic_global_cooldown_until) || 0;
      if (cooldownUntil > now && cooldownUntil - now <= 65000) {
        const waitMs = cooldownUntil - now;
        if (onWaitStatus) onWaitStatus(Math.ceil(waitMs / 1000));
        await sleep(waitMs);
      }

      const sharedLastCall = Math.max(
        lastGeminiCallTime,
        Number(store.ic_last_gemini_call) || 0
      );
      const elapsed = Date.now() - sharedLastCall;
      if (elapsed < dynamicGapMs) {
        const gapWait = dynamicGapMs - elapsed;
        if (gapWait > 1500 && onWaitStatus) {
          onWaitStatus(Math.ceil(gapWait / 1000));
        }
        await sleep(gapWait);
      }
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

      const callTimestamp = Date.now();
      lastGeminiCallTime = callTimestamp;
      safeStorageSet({ ic_last_gemini_call: callTimestamp });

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
              maxOutputTokens,
              thinkingConfig: { thinkingLevel: "LOW" }
            }
          })
        }
      );

      if (res.status === 429 || res.status === 503) {
        const errText = await res.text().catch(() => "");
        if (res.status === 429 && isDailyQuotaExhausted(errText)) {
          throw new Error("DAILY_QUOTA_EXCEEDED");
        }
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
  }

  async function drainApiQueue() {
    if (isApiLoopRunning) return;
    isApiLoopRunning = true;
    try {
      while (priorityApiQueue.length > 0 || backgroundApiQueue.length > 0) {
        const job =
          priorityApiQueue.length > 0
            ? priorityApiQueue.shift()
            : backgroundApiQueue.shift();

        try {
          const result = await executeGeminiRequest(job.prompt, job.options);
          job.resolve(result);
        } catch (err) {
          job.reject(err);
        } finally {
          if (job.priority) {
            highPriorityPendingCount = Math.max(0, highPriorityPendingCount - 1);
          }
        }
      }
    } finally {
      isApiLoopRunning = false;
    }
  }

  function callGeminiSerialized(
    prompt,
    {
      temperature = 0.2,
      maxOutputTokens = 2048,
      signal = null,
      onWaitStatus = null,
      priority = false
    } = {}
  ) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      if (priority) {
        highPriorityPendingCount += 1;
        priorityApiQueue.push({
          prompt,
          options: { temperature, maxOutputTokens, signal, onWaitStatus },
          priority: true,
          resolve,
          reject
        });
      } else {
        backgroundApiQueue.push({
          prompt,
          options: { temperature, maxOutputTokens, signal, onWaitStatus },
          priority: false,
          resolve,
          reject
        });
      }
      drainApiQueue();
    });
  }

  // =========================================================================
  // LOCAL KANNADA NLP BACKEND (FastAPI + STEM Masker + Indic-Translate-Mini)
  // =========================================================================
  function requestLocalTranslateViaBackground(baseUrl, body) {
    if (!extApi?.runtime?.sendMessage) return Promise.resolve(null);
    const msg = { type: "INDOCAPTION_LOCAL_TRANSLATE", baseUrl, body };
    return new Promise((resolve) => {
      try {
        if (globalThis.browser?.runtime?.sendMessage) {
          extApi.runtime.sendMessage(msg).then(
            (resp) => resolve(resp || null),
            () => resolve(null)
          );
        } else {
          extApi.runtime.sendMessage(msg, (resp) => {
            if (extApi.runtime?.lastError) return resolve(null);
            resolve(resp || null);
          });
        }
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function translateWithLocalKannadaNLP(lines, preserveStem, signal) {
    const baseUrl = (prefs.nlpEndpoint || "http://127.0.0.1:8000").replace(/\/+$/, "");
    const indexedInput = {};
    lines.forEach((line, idx) => {
      indexedInput[String(idx)] = line;
    });

    const reqBody = {
      lines: indexedInput,
      preserve_stem: Boolean(preserveStem),
      source_lang: "en",
      target_lang: "kn",
      masker: getNormalizedMasker()
    };

    // Route through extension background worker first (bypasses Brave Shields,
    // HTTPS -> HTTP mixed-content blocking, and Private Network Access restrictions).
    let parsed = null;
    const bgResp = await requestLocalTranslateViaBackground(baseUrl, reqBody);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (bgResp) {
      if (!bgResp.ok) {
        throw new Error(`LOCAL_NLP_HTTP_${bgResp.status || 0}`);
      }
      parsed = bgResp.data;
    } else {
      const res = await fetch(`${baseUrl}/translate_batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify(reqBody)
      });

      if (!res.ok) {
        throw new Error(`LOCAL_NLP_HTTP_${res.status}`);
      }

      parsed = await res.json();
    }
    const mapObj =
      parsed && typeof parsed.translations === "object" ? parsed.translations : parsed;

    if (mapObj && typeof mapObj === "object") {
      const mapped = lines.map((_, idx) => {
        const val = Array.isArray(mapObj) ? mapObj[idx] : mapObj[String(idx)];
        return typeof val === "string" && val.trim() ? val : null;
      });
      if (mapped.filter(Boolean).length >= Math.ceil(lines.length * 0.5)) {
        return mapped.map((val, idx) => val || lines[idx]);
      }
    }
    throw new Error("LOCAL_NLP_INVALID_RESPONSE");
  }

  function formatTimestamp(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  function stripBrackets(text) {
    return (text || "").replace(/\[\[(.+?)\]\]/g, "$1");
  }

  function triggerMarkdownDownload(filename, content) {
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function updateExportButtonsState() {
    const hasTranscript = activeCues.length > 0;
    downloadTranscriptBtn.disabled = !hasTranscript;
    downloadSummaryBtn.disabled = !hasTranscript || summaryLoading;
  }

  function parseSubtitleFile(rawText) {
    const cleaned = rawText.replace(/\r/g, "").replace(/^WEBVTT[^\n]*\n+/, "");
    const blocks = cleaned.split(/\n{2,}/);
    const cues = [];

    const toSec = (ts) => {
      const parts = ts.trim().replace(",", ".").split(":").map(Number);
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      return 0;
    };

    for (const block of blocks) {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
      if (timeLineIdx === -1) continue;
      const [startStr, endStr] = lines[timeLineIdx].split("-->");
      const text = lines
        .slice(timeLineIdx + 1)
        .join(" ")
        .replace(/<[^>]*>/g, "")
        .trim();
      if (text) {
        cues.push({ start: toSec(startStr), end: toSec(endStr), text });
      }
    }
    return cues;
  }

  retryTranscriptBtn.addEventListener("click", () => {
    statusActions.style.display = "none";
    showStatus("Retrying transcript fetch...", 20);
    startTranscriptWatchdog();
    window.postMessage(
      { source: "INDOCAPTION_CONTENT", type: "RETRY_FETCH" },
      window.location.origin
    );
  });

  uploadSrtBtn.addEventListener("click", () => srtFileInput.click());
  srtFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const cues = parseSubtitleFile(String(reader.result || ""));
      if (cues.length > 0) {
        clearTranscriptWatchdog();
        statusActions.style.display = "none";
        translatedVideoSignature = `${currentVideoId}:manual:${cues.length}`;
        showStatus(`Loaded ${cues.length} lines. Translating...`, 35);
        processTranscript(cues);
      } else {
        showStatus("Could not parse subtitles from that file.", 100, true);
      }
    };
    reader.readAsText(file);
    srtFileInput.value = "";
  });

  function downloadFullTranscript() {
    if (activeCues.length === 0) {
      setButtonIconLabel(downloadTranscriptBtn, "download", "No transcript");
      setTimeout(() => {
        setButtonIconLabel(downloadTranscriptBtn, "download", "Transcript");
      }, 2000);
      return;
    }

    const title = document.title.replace(" - YouTube", "").trim() || "Lecture Transcript";
    const langLabel = LANG_LABELS[prefs.targetLang] || prefs.targetLang.toUpperCase();
    const translatedCount = activeCues.filter((c) => Boolean(c.translated)).length;

    const lines = [
      `# ${title} — Full Transcript`,
      `**Source URL:** ${window.location.href}`,
      `**Target Language:** ${langLabel}`,
      `**Translation Engine:** ${activeEngineLabel}`,
      `**Lines Translated:** ${translatedCount}/${activeCues.length}`,
      `**Exported:** ${new Date().toLocaleString()}`,
      "",
      "---",
      ""
    ];

    for (const cue of activeCues) {
      const ts = formatTimestamp(cue.start);
      const nativeLine = cue.translated ? stripBrackets(cue.translated).trim() : "";
      lines.push(`### [${ts}]`);
      if (nativeLine) {
        lines.push(`- **${langLabel}:** ${nativeLine}`);
      }
      lines.push(`- **English:** ${cue.text}`);
      lines.push("");
    }

    const safeId = (currentVideoId || "lecture").replace(/[^a-zA-Z0-9_-]/g, "_");
    triggerMarkdownDownload(
      `IndoCaption_Transcript_${safeId}_${prefs.targetLang}.md`,
      lines.join("\n")
    );

    setButtonIconLabel(downloadTranscriptBtn, "check", "Saved");
    setTimeout(() => {
      setButtonIconLabel(downloadTranscriptBtn, "download", "Transcript");
    }, 2200);
  }

  function getSummaryDiskKey(videoId, targetLang, preserveStem) {
    return `ic_summary_${videoId}_${targetLang}_${preserveStem ? 1 : 0}`;
  }

  async function loadCachedSummary(videoId, targetLang, preserveStem) {
    const memKey = `${videoId}:${targetLang}:${preserveStem}`;
    if (summaryCache.has(memKey)) return summaryCache.get(memKey);
    if (!videoId) return null;

    const diskKey = getSummaryDiskKey(videoId, targetLang, preserveStem);
    const res = await safeStorageGet(diskKey);
    if (res[diskKey]) {
      summaryCache.set(memKey, res[diskKey]);
      return res[diskKey];
    }
    return null;
  }

  async function saveCachedSummary(videoId, targetLang, preserveStem, markdownText) {
    const memKey = `${videoId}:${targetLang}:${preserveStem}`;
    summaryCache.set(memKey, markdownText);
    if (!videoId) return;

    const diskKey = getSummaryDiskKey(videoId, targetLang, preserveStem);
    const res = await safeStorageGet("ic_summary_index");
    const index = Array.isArray(res.ic_summary_index) ? res.ic_summary_index : [];
    const nextIndex = [diskKey, ...index.filter((k) => k !== diskKey)];
    const toRemove = nextIndex.slice(10);
    const trimmedIndex = nextIndex.slice(0, 10);

    if (toRemove.length > 0) safeStorageRemove(toRemove);
    safeStorageSet({ [diskKey]: markdownText, ic_summary_index: trimmedIndex });
  }

  function buildCompactTranscriptForSummary(cues, maxChars = 12000) {
    const maxSegments = 200;
    const step = cues.length > maxSegments ? cues.length / maxSegments : 1;
    const selected = [];
    let totalChars = 0;

    for (let i = 0; i < cues.length && selected.length < maxSegments; i += step) {
      const c = cues[Math.floor(i)];
      const line = `[${formatTimestamp(c.start)}] ${c.text}`;
      if (totalChars + line.length + 1 > maxChars) break;
      selected.push(line);
      totalChars += line.length + 1;
    }
    return selected.join("\n");
  }

  async function downloadSummaryFile() {
    if (summaryLoading) return;

    if (activeCues.length === 0) {
      setButtonIconLabel(downloadSummaryBtn, "fileText", "No transcript");
      setTimeout(() => {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Summary");
      }, 2000);
      return;
    }

    const safeId = (currentVideoId || "lecture").replace(/[^a-zA-Z0-9_-]/g, "_");
    const outFilename = `IndoCaption_Summary_${safeId}_${prefs.targetLang}.md`;

    const cachedMd = await loadCachedSummary(
      currentVideoId,
      prefs.targetLang,
      prefs.preserveStem
    );
    if (cachedMd) {
      triggerMarkdownDownload(outFilename, cachedMd);
      setButtonIconLabel(downloadSummaryBtn, "check", "Saved (cached)");
      setTimeout(() => {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Summary");
      }, 2200);
      return;
    }

    if (!prefs.apiKey) {
      setButtonIconLabel(downloadSummaryBtn, "fileText", "Key required");
      showStatus("Add your Gemini API key in the IndoCaption popup to generate summaries.", 100);
      setTimeout(() => {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Summary");
        hideStatus();
      }, 3500);
      return;
    }

    if (summaryAbortController) summaryAbortController.abort();
    summaryAbortController = new AbortController();
    const { signal } = summaryAbortController;

    summaryLoading = true;
    updateExportButtonsState();
    setButtonIconLabel(downloadSummaryBtn, "fileText", "Summarizing...");
    if (activeDrawer === "notes") renderSideStudio();

    try {
      const compactTranscript = buildCompactTranscriptForSummary(activeCues, 12000);
      const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
      const langLabel = LANG_LABELS[prefs.targetLang] || prefs.targetLang.toUpperCase();
      const stemInstruction = prefs.preserveStem
        ? `Write all conversational explanations strictly in native ${targetDesc} Unicode script (no Romanized transliteration), while keeping technical STEM, science, math, and programming terms in English.`
        : `Write the entire summary strictly in native ${targetDesc} Unicode script (no Romanized transliteration).`;

      const prompt = `Summarize this lecture transcript into a clear, well-structured study summary in ${targetDesc}.
Rules:
1. ${stemInstruction}
2. Cover the entire lecture from start to finish concisely.
3. Return ONLY a valid JSON object with these exact keys:
   - "title": string (translated lecture title/topic in ${targetDesc})
   - "overview": string (3 to 4 sentences summarizing the main theme and conclusion)
   - "keyTopics": array of 4 to 6 objects [{"timestamp": "MM:SS", "heading": "topic title", "summary": "2 sentences summarizing this section"}]
   - "takeaways": array of 5 to 6 strings (key takeaways, definitions, or formulas)

Transcript:
${compactTranscript}`;

      const raw = await callGeminiSerialized(prompt, {
        temperature: 0.25,
        maxOutputTokens: 1200,
        signal,
        priority: true,
        onWaitStatus: (sec) => {
          setButtonIconLabel(downloadSummaryBtn, "fileText", `Waiting (${sec}s)`);
        }
      });

      if (signal.aborted) return;

      const parsed = JSON.parse(raw || "{}");
      const rawTitle = document.title.replace(" - YouTube", "").trim() || "Lecture Summary";

      const mdLines = [
        `# ${parsed.title || rawTitle} — Lecture Summary`,
        `**Original Video:** ${rawTitle}`,
        `**Source URL:** ${window.location.href}`,
        `**Summary Language:** ${langLabel}`,
        `**Exported:** ${new Date().toLocaleString()}`,
        "",
        "---",
        "",
        "## Overview",
        parsed.overview || "Summary generated from lecture transcript.",
        ""
      ];

      if (Array.isArray(parsed.keyTopics) && parsed.keyTopics.length > 0) {
        mdLines.push("## Section-by-Section Breakdown", "");
        for (const topic of parsed.keyTopics) {
          const ts = topic.timestamp ? `[${topic.timestamp}] ` : "";
          mdLines.push(`### ${ts}${topic.heading || "Topic"}`);
          mdLines.push(topic.summary || "");
          mdLines.push("");
        }
      }

      if (Array.isArray(parsed.takeaways) && parsed.takeaways.length > 0) {
        mdLines.push("## Key Takeaways", "");
        for (const item of parsed.takeaways) {
          mdLines.push(`- ${item}`);
        }
        mdLines.push("");
      }

      const finalMarkdown = mdLines.join("\n");
      await saveCachedSummary(
        currentVideoId,
        prefs.targetLang,
        prefs.preserveStem,
        finalMarkdown
      );

      triggerMarkdownDownload(outFilename, finalMarkdown);
      setButtonIconLabel(downloadSummaryBtn, "check", "Saved");
      setTimeout(() => {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Summary");
      }, 2500);
    } catch (err) {
      if (err?.name === "AbortError") return;
      if (err?.message === "DAILY_QUOTA_EXCEEDED") {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Quota reached");
        showStatus("Daily Gemini API quota reached (resets midnight PT).", 100);
        setTimeout(hideStatus, 4500);
      } else {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Retry summary");
      }
      setTimeout(() => {
        setButtonIconLabel(downloadSummaryBtn, "fileText", "Summary");
      }, 2800);
    } finally {
      summaryLoading = false;
      updateExportButtonsState();
      if (activeDrawer === "notes") renderSideStudio();
    }
  }

  downloadTranscriptBtn.addEventListener("click", downloadFullTranscript);
  downloadSummaryBtn.addEventListener("click", downloadSummaryFile);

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

  function isWarmInkColor(hex) {
    if (!hex || !hex.startsWith("#") || hex.length < 7) return false;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return r > 110 && r - b > 65 && g < 160;
  }

  function applyCaptionColor(colorHex) {
    const chosen = normalizeColorForLightTheme(colorHex);
    prefs.captionColor = chosen;
    captionText.style.color = chosen;
    captionColorPicker.value = chosen;

    if (isWarmInkColor(chosen)) {
      captionBox.style.setProperty("--stem-color", "#285d78");
      captionBox.style.setProperty("--stem-bg", "#e3f0f7");
      captionBox.style.setProperty("--stem-border", "#6d9bb4");
      captionBox.style.setProperty("--stem-outline", "rgba(52, 117, 150, 0.22)");
    } else {
      captionBox.style.setProperty("--stem-color", "#81512b");
      captionBox.style.setProperty("--stem-bg", "#fbf2e7");
      captionBox.style.setProperty("--stem-border", "#c28a50");
      captionBox.style.setProperty("--stem-outline", "rgba(194, 138, 80, 0.24)");
    }
  }

  captionColorPicker.addEventListener("input", (e) => {
    applyCaptionColor(e.target.value);
    safeStorageSet({ captionColor: prefs.captionColor });
  });

  shadow.querySelectorAll(".color-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      const c = dot.dataset.color;
      applyCaptionColor(c);
      safeStorageSet({ captionColor: c });
    });
  });

  function applyErgonomics() {
    captionText.style.fontSize = `${uiPrefs.fontSize}px`;
    engText.style.fontSize = `${Math.max(11, uiPrefs.fontSize - 6)}px`;
    captionBox.style.background = `rgba(245, 250, 253, ${uiPrefs.opacity})`;
    opacitySlider.value = uiPrefs.opacity;
    applyCaptionColor(prefs.captionColor);
    updateEngineToggleUI();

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
    if (quizQuestions.length === 0) generateCheckpointQuiz("watched", 3);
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
    explainerTitle.textContent = term;
    explainerBody.textContent = "Loading explanation...";
    explainerContext.textContent = "";
    explainerFormula.style.display = "none";

    const cacheKey = `${prefs.targetLang}:${term.toLowerCase()}:${contextSentence.slice(0, 60)}`;
    if (termExplainCache.has(cacheKey)) {
      renderExplanation(termExplainCache.get(cacheKey));
      return;
    }

    if (!prefs.apiKey) {
      explainerBody.textContent =
        "Add your Gemini API key in the IndoCaption popup to enable instant STEM explanations.";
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
        maxOutputTokens: 450,
        priority: true,
        onWaitStatus: (sec) => {
          explainerBody.textContent = `Waiting ${sec}s for API rate slot...`;
        }
      });
      const parsed = JSON.parse(raw || "{}");
      termExplainCache.set(cacheKey, parsed);
      renderExplanation(parsed);
    } catch (err) {
      explainerBody.textContent =
        err?.message === "DAILY_QUOTA_EXCEEDED"
          ? "Daily Gemini API quota reached (resets midnight PT)."
          : "Could not fetch explanation right now. Click Resume to continue.";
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
      `Language: ${LANG_LABELS[prefs.targetLang] || prefs.targetLang.toUpperCase()}`,
      `Engine: ${activeEngineLabel}`,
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

    triggerMarkdownDownload(
      `IndoCaption_Notes_${currentVideoId || "lecture"}.md`,
      lines.join("\n")
    );
  }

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
      `**Target Language:** ${LANG_LABELS[prefs.targetLang] || prefs.targetLang.toUpperCase()} (STEM Terms Preserved in English)`,
      `**Translation Engine:** ${activeEngineLabel}`,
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

    triggerMarkdownDownload(
      `IndoCaption_Analytics_${currentVideoId || "report"}.md`,
      lines.join("\n")
    );
  }

  async function generateExamCheatSheet() {
    if (!prefs.apiKey || activeCues.length === 0 || cheatSheetLoading) return;
    cheatSheetLoading = true;
    renderSideStudio();

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;
    const sampleTranscript = buildCompactTranscriptForSummary(activeCues, 9000);

    const prompt = `Create a crisp 5-bullet Exam Revision Cheat Sheet from this lecture transcript for an Indian engineering student.
Rules:
1. Write explanations strictly in native ${targetDesc} Unicode script, keeping all technical STEM terms, formulas, and code keywords in English.
2. Return ONLY a JSON array of 5 objects: [{"timeSec": number, "bullet": "concise takeaway + formula if any"}].

Transcript:
${sampleTranscript}`;

    try {
      const raw = await callGeminiSerialized(prompt, {
        temperature: 0.25,
        maxOutputTokens: 800,
        priority: true
      });
      const bullets = JSON.parse(raw || "[]");

      if (Array.isArray(bullets)) {
        bullets.forEach((b, i) => {
          videoNotes.push({
            id: Date.now() + i,
            time: Math.max(0, Math.floor(Number(b.timeSec) || 0)),
            eng: "Exam Cheat Sheet",
            trans: b.bullet || "",
            comment: "Revision Point"
          });
        });
        videoNotes.sort((a, b) => a.time - b.time);
        saveNotesForVideo();
      }
    } catch (_) {
    } finally {
      cheatSheetLoading = false;
      if (activeDrawer === "notes") renderSideStudio();
    }
  }

  async function generateCheckpointQuiz(mode = "watched", count = 3) {
    if (!prefs.apiKey || activeCues.length === 0 || quizLoading) return;
    const video = document.querySelector("video");
    if (video && !video.paused) {
      video.pause();
      pausedByOverlay = true;
    }

    quizFocusMode = mode;
    quizTargetCount = count;
    quizLoading = true;
    quizQuestions = [];
    quizAnswers = {};
    renderSideStudio();

    let transcriptBlock = "";
    let focusNote = "";

    if (mode === "full") {
      transcriptBlock = activeCues
        .map((c) => `[${Math.floor(c.start)}s] ${c.text}`)
        .reduce(
          (acc, line, idx, arr) => {
            const step = arr.length > 220 ? Math.ceil(arr.length / 220) : 1;
            if (idx % step === 0 && acc.length + line.length < 13500) {
              return acc ? `${acc}\n${line}` : line;
            }
            return acc;
          },
          ""
        );
      focusNote =
        "Cover the ENTIRE lecture chronologically from beginning to end, testing all major concepts, definitions, and applications taught across the whole video.";
    } else {
      let sourceSlice = [];
      if (mode === "hotspots" && rewindHotspots.length > 0) {
        const windows = rewindHotspots.slice(0, 3).map((h) => h.time);
        sourceSlice = activeCues.filter((c) =>
          windows.some((w) => c.start >= w - 15 && c.start <= w + 45)
        );
      }

      if (sourceSlice.length < 5) {
        const currentSec = video && video.currentTime > 15 ? video.currentTime : 99999;
        const watchedCues = activeCues.filter((c) => c.start <= currentSec).slice(-80);
        sourceSlice = watchedCues.length >= 5 ? watchedCues : activeCues.slice(0, 80);
      }

      transcriptBlock = sourceSlice
        .slice(0, 80)
        .map((c) => `[${Math.floor(c.start)}s] ${c.text}`)
        .join("\n")
        .slice(0, 7500);

      focusNote =
        mode === "hotspots"
          ? "Focus specifically on the tricky concepts where the student rewound the video."
          : "Focus on the core engineering concepts taught in this watched slice.";
    }

    const targetDesc = LANG_SCRIPTS[prefs.targetLang] || prefs.targetLang;

    const prompt = `Generate exactly ${count} conceptual engineering MCQs based ONLY on the lecture transcript below. ${focusNote}
Rules:
1. Write questions, options, and explanations strictly in native ${targetDesc} Unicode script, keeping technical STEM terms, symbols, and code in English.
2. Make all ${count} questions distinct and non-repetitive.
3. Return ONLY a JSON array of ${count} objects with exact keys:
   "question" (string),
   "options" (array of 4 strings),
   "answerIndex" (0-3 integer),
   "explanation" (1 crisp sentence),
   "timestamp" (integer seconds from the transcript where this concept was taught).

Lecture Transcript:
${transcriptBlock}`;

    try {
      const raw = await callGeminiSerialized(prompt, {
        temperature: 0.3,
        maxOutputTokens: count >= 10 ? 3200 : 1000,
        priority: true
      });
      const parsed = JSON.parse(raw || "[]");
      if (Array.isArray(parsed)) {
        quizQuestions = parsed.slice(0, count);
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

    // TAB 1: STEM GLOSSARY
    if (activeDrawer === "glossary") {
      const terms = getExtractedStemTerms();
      const intro = document.createElement("div");
      intro.className = "section-hint";
      intro.textContent = terms.length
        ? `${terms.length} terms extracted. Click to explain, Shift+Click to jump.`
        : "Translating transcript to extract technical STEM terms...";
      tabContent.appendChild(intro);

      if (terms.length === 0) return;

      const wrap = document.createElement("div");
      wrap.className = "chip-wrap";
      for (const item of terms) {
        const chip = document.createElement("button");
        chip.className = "stem-chip";
        chip.title = "Click for explanation • Shift+Click to jump video";

        const termSpan = document.createElement("span");
        termSpan.textContent = item.term;

        const metaSpan = document.createElement("span");
        metaSpan.className = "stem-chip-meta";
        metaSpan.textContent = `${item.count}x · ${formatTimestamp(item.time)}`;

        chip.appendChild(termSpan);
        chip.appendChild(metaSpan);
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

    // TAB 2: BILINGUAL NOTEPAD, TRANSCRIPT & SUMMARY EXPORTS
    if (activeDrawer === "notes") {
      const btnRow = document.createElement("div");
      btnRow.className = "action-row";

      const pinBtn = document.createElement("button");
      pinBtn.className = "action-btn";
      pinBtn.textContent = "+ Pin line";
      pinBtn.addEventListener("click", () => pinCurrentCue(""));
      btnRow.appendChild(pinBtn);

      const cheatBtn = document.createElement("button");
      cheatBtn.className = "action-btn";
      cheatBtn.textContent = cheatSheetLoading ? "Generating..." : "5-bullet sheet";
      cheatBtn.disabled = cheatSheetLoading || !prefs.apiKey;
      cheatBtn.addEventListener("click", generateExamCheatSheet);
      btnRow.appendChild(cheatBtn);

      const dlTranscriptSideBtn = document.createElement("button");
      dlTranscriptSideBtn.className = "action-btn";
      dlTranscriptSideBtn.innerHTML = `${ICONS.download}<span>Transcript</span>`;
      dlTranscriptSideBtn.disabled = activeCues.length === 0;
      dlTranscriptSideBtn.addEventListener("click", downloadFullTranscript);
      btnRow.appendChild(dlTranscriptSideBtn);

      const dlSummarySideBtn = document.createElement("button");
      dlSummarySideBtn.className = "action-btn";
      dlSummarySideBtn.innerHTML = `${ICONS.fileText}<span>${summaryLoading ? "Summarizing..." : "Summary"}</span>`;
      dlSummarySideBtn.disabled = summaryLoading || activeCues.length === 0;
      dlSummarySideBtn.addEventListener("click", downloadSummaryFile);
      btnRow.appendChild(dlSummarySideBtn);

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
      input.placeholder = "Add note at current timestamp...";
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
        empty.className = "empty-state";
        empty.textContent =
          "No notes saved yet. Pin the current subtitle line, generate a 5-bullet revision sheet, or export the full transcript and summary above.";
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
        tBtn.innerHTML = `${ICONS.play}<span>${formatTimestamp(note.time)}</span>`;
        const lbl = document.createElement("span");
        lbl.style.color = "#40596c";
        lbl.style.fontFamily = "var(--sans)";
        lbl.textContent = `· ${note.comment || "Pinned line"}`;
        tBtn.appendChild(lbl);
        tBtn.addEventListener("click", () => {
          const video = document.querySelector("video");
          if (video) video.currentTime = note.time;
        });

        const delBtn = document.createElement("button");
        delBtn.className = "del-btn";
        delBtn.innerHTML = ICONS.close;
        delBtn.title = "Delete note";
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
          tr.className = "note-native";
          tr.textContent = note.trans;
          card.appendChild(tr);
        }

        const en = document.createElement("div");
        en.className = "note-eng";
        en.textContent = note.eng;
        card.appendChild(en);

        tabContent.appendChild(card);
      }
      return;
    }

    // TAB 3: CHECKPOINT & FULL-VIDEO ACTIVE-RECALL QUIZZER (3 or 10 MCQs)
    if (activeDrawer === "quiz") {
      const topControls = document.createElement("div");
      topControls.className = "action-row";
      topControls.style.marginBottom = "10px";

      const quickQuizBtn = document.createElement("button");
      quickQuizBtn.className =
        quizFocusMode === "watched" && quizTargetCount === 3
          ? "action-btn active-mode"
          : "action-btn";
      quickQuizBtn.textContent =
        quizLoading && quizTargetCount === 3 && quizFocusMode === "watched"
          ? "Generating..."
          : "3-MCQ (Watched)";
      quickQuizBtn.disabled = quizLoading || !prefs.apiKey || activeCues.length === 0;
      quickQuizBtn.addEventListener("click", () => generateCheckpointQuiz("watched", 3));
      topControls.appendChild(quickQuizBtn);

      const fullQuizBtn = document.createElement("button");
      fullQuizBtn.className =
        quizFocusMode === "full" && quizTargetCount === 10
          ? "action-btn active-mode"
          : "action-btn";
      fullQuizBtn.textContent =
        quizLoading && quizTargetCount === 10
          ? "Building 10 Qs..."
          : "10-MCQ (Full video)";
      fullQuizBtn.disabled = quizLoading || !prefs.apiKey || activeCues.length === 0;
      fullQuizBtn.addEventListener("click", () => generateCheckpointQuiz("full", 10));
      topControls.appendChild(fullQuizBtn);

      const resumeBtn = document.createElement("button");
      resumeBtn.className = "action-btn primary";
      resumeBtn.innerHTML = `${ICONS.play}<span>Resume</span>`;
      resumeBtn.style.marginLeft = "auto";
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
        msg.className = "status-error";
        msg.textContent = "Add your Gemini API key in the popup to generate quizzes.";
        tabContent.appendChild(msg);
        return;
      }

      if (quizLoading) {
        const msg = document.createElement("div");
        msg.className = "status-info";
        if (quizFocusMode === "full") {
          msg.textContent =
            "Generating a 10-question quiz across the entire lecture...";
        } else if (quizFocusMode === "hotspots") {
          msg.textContent = "Generating MCQs from your rewind weak spots...";
        } else {
          msg.textContent = "Generating 3 questions from what you watched...";
        }
        tabContent.appendChild(msg);
        return;
      }

      if (quizQuestions.length === 0) {
        const msg = document.createElement("div");
        msg.className = "empty-state";
        msg.textContent =
          "Select 3-MCQ (Watched) for a quick checkpoint or 10-MCQ (Full video) to review the full lecture.";
        tabContent.appendChild(msg);
        return;
      }

      const answeredCount = Object.keys(quizAnswers).length;
      const correctCount = quizQuestions.filter(
        (q, i) => quizAnswers[i] === q.answerIndex
      ).length;
      const modeTitle =
        quizFocusMode === "full"
          ? "Full video quiz"
          : quizFocusMode === "hotspots"
            ? "Weak-spot drill"
            : "Watched checkpoint";

      const scoreBar = document.createElement("div");
      scoreBar.className = "quiz-score-bar";

      const titleSpan = document.createElement("span");
      titleSpan.className = "quiz-score-title";
      titleSpan.textContent = `${modeTitle} · ${quizQuestions.length} Qs`;

      const scoreSpan = document.createElement("span");
      scoreSpan.textContent = "Score: ";
      const strong = document.createElement("span");
      strong.className = "quiz-score-val";
      strong.textContent = String(correctCount);
      scoreSpan.appendChild(strong);
      scoreSpan.appendChild(document.createTextNode(` / ${answeredCount} answered`));

      scoreBar.appendChild(titleSpan);
      scoreBar.appendChild(scoreSpan);
      tabContent.appendChild(scoreBar);

      quizQuestions.forEach((q, qIdx) => {
        const card = document.createElement("div");
        card.className = "quiz-card";

        const qTitle = document.createElement("div");
        qTitle.className = "quiz-q";
        qTitle.textContent = `${qIdx + 1}. ${q.question}`;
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
            jumpBtn.textContent = `[${formatTimestamp(q.timestamp)}]`;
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

    // TAB 4: VISUAL LEARNING & COMPREHENSION ANALYTICS DASHBOARD
    if (activeDrawer === "stats") {
      const stats = computeLectureAnalytics();
      const topTerms = getExtractedStemTerms()
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      const kpiGrid = document.createElement("div");
      kpiGrid.className = "kpi-grid";
      const kpis = [
        { val: `${stats.progressPct}%`, lbl: "Watched" },
        { val: `${stats.uniqueStemCount}`, lbl: "STEM Terms" },
        { val: `${stats.translatedCount}/${stats.totalCues}`, lbl: activeEngineLabel }
      ];
      for (const k of kpis) {
        const card = document.createElement("div");
        card.className = "kpi-card";
        const v = document.createElement("div");
        v.className = "kpi-val";
        v.textContent = k.val;
        const l = document.createElement("div");
        l.className = "kpi-lbl";
        l.textContent = k.lbl;
        card.appendChild(v);
        card.appendChild(l);
        kpiGrid.appendChild(card);
      }
      tabContent.appendChild(kpiGrid);

      const r = 27;
      const circumference = 2 * Math.PI * r;
      const stemDash = (stats.stemPct / 100) * circumference;
      const nativeDash = circumference - stemDash;

      const donutCard = document.createElement("div");
      donutCard.className = "chart-card";
      donutCard.innerHTML = `
        <div class="chart-title">
          <span>Bilingual code-mixing ratio</span>
          <span class="chart-meta">${prefs.targetLang.toUpperCase()} + EN</span>
        </div>
        <div class="donut-row">
          <svg width="70" height="70" viewBox="0 0 70 70" style="flex-shrink:0;">
            <circle cx="35" cy="35" r="${r}" fill="transparent" stroke="#dce9f2" stroke-width="7" />
            <circle cx="35" cy="35" r="${r}" fill="transparent" stroke="#347596" stroke-width="7"
              stroke-dasharray="${nativeDash} ${circumference}" transform="rotate(-90 35 35)" />
            <circle cx="35" cy="35" r="${r}" fill="transparent" stroke="#c28a50" stroke-width="7"
              stroke-dasharray="${stemDash} ${circumference}" stroke-dashoffset="-${nativeDash}"
              transform="rotate(-90 35 35)" />
            <text x="35" y="39" text-anchor="middle" fill="#193448" font-size="11" font-weight="600" style="font-variant-numeric:tabular-nums;">${stats.stemPct}%</text>
          </svg>
          <div>
            <div class="legend-item"><span class="dot" style="background:#347596;"></span>Native script (${stats.nativePct}%)</div>
            <div class="legend-item"><span class="dot" style="background:#c28a50;"></span>STEM jargon (${stats.stemPct}%)</div>
            <div class="legend-sub">Engine: ${activeEngineLabel}</div>
          </div>
        </div>
      `;
      tabContent.appendChild(donutCard);

      const barCard = document.createElement("div");
      barCard.className = "chart-card";
      const barHeader = document.createElement("div");
      barHeader.className = "chart-title";
      const barTitleSpan = document.createElement("span");
      barTitleSpan.textContent = "Top STEM concepts";
      const barMetaSpan = document.createElement("span");
      barMetaSpan.className = "chart-meta";
      barMetaSpan.textContent = "Click to jump";
      barHeader.appendChild(barTitleSpan);
      barHeader.appendChild(barMetaSpan);
      barCard.appendChild(barHeader);

      if (topTerms.length === 0) {
        const emptyBar = document.createElement("div");
        emptyBar.className = "note-eng";
        emptyBar.textContent = "Translating cues to plot concept frequency...";
        barCard.appendChild(emptyBar);
      } else {
        const maxFreq = Math.max(1, topTerms[0].count);
        for (const item of topTerms) {
          const pct = Math.max(10, Math.round((item.count / maxFreq) * 100));
          const row = document.createElement("div");
          row.className = "bar-row";
          row.title = `Jump to first mention at ${formatTimestamp(item.time)}`;

          const meta = document.createElement("div");
          meta.className = "bar-meta";
          const lbl = document.createElement("span");
          lbl.className = "bar-label";
          lbl.textContent = item.term;
          const cnt = document.createElement("span");
          cnt.className = "bar-count";
          cnt.textContent = `${item.count}x · ${formatTimestamp(item.time)}`;
          meta.appendChild(lbl);
          meta.appendChild(cnt);

          const track = document.createElement("div");
          track.className = "bar-track";
          const fill = document.createElement("div");
          fill.className = "bar-fill";
          fill.style.width = `${pct}%`;
          track.appendChild(fill);

          row.appendChild(meta);
          row.appendChild(track);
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

      const heatCard = document.createElement("div");
      heatCard.className = "chart-card";
      const heatTitle = document.createElement("div");
      heatTitle.className = "chart-title";
      const heatLabel = document.createElement("span");
      heatLabel.textContent = "Rewind heatmap";
      const heatMeta = document.createElement("span");
      heatMeta.className = "chart-meta";
      heatMeta.textContent = `${rewindHotspots.length} hotspot${rewindHotspots.length === 1 ? "" : "s"}`;
      heatTitle.appendChild(heatLabel);
      heatTitle.appendChild(heatMeta);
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
      actionRow.className = "action-row";
      actionRow.style.marginTop = "10px";

      const weakQuizBtn = document.createElement("button");
      weakQuizBtn.className = "action-btn";
      weakQuizBtn.textContent = "Quiz weak spots";
      weakQuizBtn.disabled = !prefs.apiKey || activeCues.length === 0;
      weakQuizBtn.addEventListener("click", () => {
        openSidePanel("quiz");
        generateCheckpointQuiz("hotspots", 3);
      });
      actionRow.appendChild(weakQuizBtn);

      const reportBtn = document.createElement("button");
      reportBtn.className = "action-btn primary";
      reportBtn.innerHTML = `${ICONS.fileText}<span>Export report</span>`;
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
      if (quizQuestions.length === 0) generateCheckpointQuiz("watched", 3);
    }
  });
  statsBtn.addEventListener("click", () => {
    activeDrawer === "stats" ? closeSidePanel() : openSidePanel("stats");
  });

  function showStatus(text, percent, showFallbackButtons = false) {
    if (!prefs.enabled || isYouTubeAdPlaying()) return;
    captionBox.style.display = "flex";
    statusDialog.style.display = "flex";
    statusLabel.textContent = text;
    progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
    statusActions.style.display = showFallbackButtons ? "flex" : "none";
  }

  function hideStatus() {
    statusDialog.style.display = "none";
    statusActions.style.display = "none";
  }

  function clearTranscriptWatchdog() {
    if (transcriptTimeoutId) {
      clearTimeout(transcriptTimeoutId);
      transcriptTimeoutId = null;
    }
  }

  function startTranscriptWatchdog() {
    clearTranscriptWatchdog();
    transcriptTimeoutId = setTimeout(() => {
      if (activeCues.length === 0) {
        showStatus(
          "No captions found on this video (subtitles may be disabled by creator).",
          100,
          true
        );
      }
    }, 12000);
  }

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
        span.title = `Click to pause and explain "${termText}"`;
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

  function getDiskCacheKey(videoId, targetLang, preserveStem, engineTag) {
    return `ic_cache_${videoId}_${targetLang}_${preserveStem ? 1 : 0}_${engineTag}`;
  }

  async function loadVideoCacheFromDisk(videoId, targetLang, preserveStem, engineTag) {
    if (!videoId) return null;
    const key = getDiskCacheKey(videoId, targetLang, preserveStem, engineTag);
    const res = await safeStorageGet(key);
    return res[key] || null;
  }

  async function saveVideoCacheToDisk(videoId, targetLang, preserveStem, engineTag, cues) {
    if (!videoId) return;
    const key = getDiskCacheKey(videoId, targetLang, preserveStem, engineTag);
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
      maxOutputTokens: 2048,
      signal,
      priority: false,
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

    const { targetLang, preserveStem, apiKey, useLocalNlp } = prefs;
    const activeMasker = getNormalizedMasker();
    const localLabel = getLocalEngineLabel(activeMasker);
    const preferKannadaNlp = targetLang === "kn" && Boolean(useLocalNlp);
    const engineTag = preferKannadaNlp ? `kn_nlp_${activeMasker}` : "gemini";
    let localNlpAvailable = preferKannadaNlp;

    const diskMap = await loadVideoCacheFromDisk(
      currentVideoId,
      targetLang,
      preserveStem,
      engineTag
    );
    if (signal.aborted || jobId !== translationJobId) return;

    if (diskMap) {
      for (const [eng, trans] of Object.entries(diskMap)) {
        translationCache.set(`${engineTag}:${targetLang}:${preserveStem}:${eng}`, trans);
      }
    }

    activeCues = cues.map((c) => {
      const cacheKey = `${engineTag}:${targetLang}:${preserveStem}:${c.text}`;
      return {
        ...c,
        cacheKey,
        translated: translationCache.get(cacheKey) || null
      };
    });

    lastRenderedIndex = -1;
    updateExportButtonsState();
    updateGlossaryBadge();
    syncToVideoTime();

    const BATCH_SIZE = preferKannadaNlp ? 25 : apiKey ? 35 : 8;
    const batches = [];
    for (let i = 0; i < activeCues.length; i += BATCH_SIZE) {
      const slice = activeCues.slice(i, i + BATCH_SIZE).filter((c) => !c.translated);
      if (slice.length > 0) batches.push(slice);
    }

    if (batches.length === 0) {
      activeEngineLabel = preferKannadaNlp ? localLabel : "Gemini";
      hideStatus();
      return;
    }

    const totalBatches = batches.length;
    let completedBatches = 0;

    while (batches.length > 0) {
      if (signal.aborted || jobId !== translationJobId) return;

      if (!localNlpAvailable) {
        while (highPriorityPendingCount > 0) {
          if (signal.aborted || jobId !== translationJobId) return;
          await sleep(300);
        }
      }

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

      // 1. Primary Engine for Kannada: Local Custom Kannada NLP (FastAPI)
      if (localNlpAvailable) {
        if (completedBatches === 0) {
          showStatus(
            `${localLabel} translating (${completedBatches + 1}/${totalBatches})...`,
            Math.round(((completedBatches + 1) / totalBatches) * 100)
          );
        }
        try {
          translatedLines = await translateWithLocalKannadaNLP(
            rawLines,
            preserveStem,
            signal
          );
          activeEngineLabel = localLabel;
        } catch (err) {
          if (err.name === "AbortError" || signal.aborted) return;
          localNlpAvailable = false; // Server unreachable; seamlessly fall back to Gemini/Chrome AI
          lastErrMsg = "Local Kannada NLP server offline (start uvicorn on :8000).";
          translatedLines = null;
        }
      }

      if (signal.aborted || jobId !== translationJobId) return;

      // 2. Fallback / Non-Kannada Engine: Gemini API
      if (!translatedLines && apiKey) {
        if (completedBatches === 0) {
          showStatus(
            `Translating lecture via Gemini (${completedBatches + 1}/${totalBatches})...`,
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
                showStatus(`Rate limit reached — resuming in ${waitSec}s...`, 25);
              }
            }
          );
          activeEngineLabel = "Gemini";
        } catch (err) {
          if (err.name === "AbortError" || signal.aborted) return;
          lastErrMsg = err.message || "";
          translatedLines = null;
        }
      }

      if (signal.aborted || jobId !== translationJobId) return;

      // 3. Offline Fallback: Chrome Built-in Translator
      if (!translatedLines) {
        translatedLines = await translateWithChromeAI(
          rawLines,
          targetLang,
          preserveStem
        );
        if (translatedLines) activeEngineLabel = "Chrome AI";
      }

      if (signal.aborted || jobId !== translationJobId) return;

      if (!translatedLines) {
        if (lastErrMsg === "DAILY_QUOTA_EXCEEDED") {
          showStatus(
            "Daily Gemini API quota reached. Start Local Kannada NLP server on :8000 for unlimited translation.",
            100
          );
          return;
        }
        const isAuthError = /API key|PERMISSION_DENIED|403|400/i.test(lastErrMsg);
        if (isAuthError || !apiKey) {
          showStatus(
            preferKannadaNlp
              ? "Start Local Kannada NLP server (uvicorn main:app --port 8000) or add Gemini API key."
              : lastErrMsg
                ? `Key Error: ${lastErrMsg}`
                : "Add your Gemini API key in the popup and click Apply settings.",
            100
          );
          return;
        }
        if (completedBatches === 0) {
          showStatus("API cooling down — resuming in 10s...", 35);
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
      const usedEngineTag = localNlpAvailable
        ? `kn_nlp_${activeMasker}`
        : activeEngineLabel === "Chrome AI"
          ? "chrome_ai"
          : "gemini";
      saveVideoCacheToDisk(
        currentVideoId,
        targetLang,
        preserveStem,
        usedEngineTag,
        activeCues
      );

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
      if (summaryAbortController) summaryAbortController.abort();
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
      updateExportButtonsState();
      updateGlossaryBadge();
      loadNotesForVideo(currentVideoId);
      showStatus("Fetching lecture transcript...", 15);
      startTranscriptWatchdog();
    }

    if (msg.type === "TRANSCRIPT_READY" && Array.isArray(msg.cues)) {
      const sig = `${msg.videoId}:${msg.cues.length}`;
      if (sig === translatedVideoSignature) return;
      clearTranscriptWatchdog();
      translatedVideoSignature = sig;
      currentVideoId = msg.videoId;
      loadNotesForVideo(currentVideoId);
      showStatus(`Loaded ${msg.cues.length} lines. Translating...`, 35);
      processTranscript(msg.cues);
    }
  });

  safeStorageGet(prefs).then((res) => {
    prefs = { ...prefs, ...res };
    prefs.captionColor = normalizeColorForLightTheme(prefs.captionColor);
    prefs.nlpMasker = prefs.nlpMasker === "gliner" ? "gliner" : "spacy_hybrid";
    prefsLoaded = true;
    applyErgonomics();
    updateExportButtonsState();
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

  if (extApi?.storage?.onChanged) {
    extApi.storage.onChanged.addListener((changes) => {
      let retranslate = false;
      if (changes.targetLang && changes.targetLang.newValue !== prefs.targetLang) {
        prefs.targetLang = changes.targetLang.newValue;
        retranslate = true;
      }
      if (changes.useLocalNlp && changes.useLocalNlp.newValue !== prefs.useLocalNlp) {
        prefs.useLocalNlp = changes.useLocalNlp.newValue;
        retranslate = true;
      }
      if (changes.nlpEndpoint && changes.nlpEndpoint.newValue !== prefs.nlpEndpoint) {
        prefs.nlpEndpoint = changes.nlpEndpoint.newValue;
        retranslate = true;
      }
      if (changes.nlpMasker) {
        const nextMasker = changes.nlpMasker.newValue === "gliner" ? "gliner" : "spacy_hybrid";
        if (nextMasker !== prefs.nlpMasker) {
          prefs.nlpMasker = nextMasker;
          retranslate = true;
        }
      }
      if (changes.captionColor) {
        applyCaptionColor(changes.captionColor.newValue);
      }
      if (changes.apiKey && changes.apiKey.newValue !== prefs.apiKey) {
        prefs.apiKey = changes.apiKey.newValue;
        retranslate = true;
      }
      if (changes.preserveStem && changes.preserveStem.newValue !== prefs.preserveStem) {
        prefs.preserveStem = changes.preserveStem.newValue;
        retranslate = true;
      }
      if (changes.enabled) {
        prefs.enabled = changes.enabled.newValue;
        captionBox.style.display = prefs.enabled ? "flex" : "none";
        if (!prefs.enabled) sideHost.style.display = "none";
      }
      updateEngineToggleUI();
      if (retranslate && activeCues.length > 0) {
        translatedVideoSignature = "";
        processTranscript(activeCues);
      }
    });
  }
})();