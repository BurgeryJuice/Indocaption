# IndoCaption: Bilingual STEM Lecture Companion and Active-Recall Studio

**IndoCaption** is a Manifest V3 Chrome Extension designed for Indian undergraduate engineering and STEM students watching English-language technical lectures on YouTube (such as NPTEL, MIT OpenCourseWare, CS50, and GATE preparation courses).

Standard translation utilities frequently degrade technical accuracy by translating domain-specific engineering concepts into literal regional equivalents. **IndoCaption** addresses this challenge by translating conversational lecture narration into natural, native Indian scripts (**Kannada, Hindi, Tamil, Telugu, Marathi, Bengali, Malayalam, and Gujarati**) while preserving technical STEM, mathematical, and programming terminology in English. This approach transforms passive video consumption into a structured, bilingual active-learning environment.

---

## Core Features

### 1. Bilingual Code-Mixed Subtitle Overlay

- **Native Script with Preserved English STEM Terminology:** Renders conversational explanations in native Unicode script (such as Kannada or Devanagari) while highlighting preserved English STEM concepts as interactive elements.
- **Ergonomic Floating Caption Bar:** Isolated within a Shadow DOM (`#indocaption-host`) featuring dynamic font sizing (`S`, `M`, `L`), background opacity adjustment, top/bottom viewport snapping, and viewport-clamped drag positioning.

### 2. Docked Right-Side Study Studio
Selecting any study module opens a full-height **370px Right-Side Study Studio** (`#indocaption-side-host`), ensuring that notes, quizzes, and analytics never obscure lecture slides or board work:

- **Click-a-Term Micro-Explainer:** Selecting any highlighted STEM term automatically pauses video playback and generates a two-sentence conceptual intuition, lecture-specific context, and relevant formula or syntax card in the target language (cached locally to eliminate redundant API requests).
- **Live STEM Glossary (`STEM` Tab):** Automatically extracts and indexes unique technical concepts across the lecture along with occurrence counts and timestamps (click to view explanation; `Shift + Click` to seek directly to the timestamp).
- **Timestamped Bilingual Notepad and Exam Cheat Sheet (`Notes` Tab):** Enables pinning translated subtitle lines or recording custom notes bound to exact video timestamps (`chrome.storage.local`), generating a five-bullet exam revision summary, and exporting notes as a formatted Markdown (`.md`) document.
- **Checkpoint Active-Recall Quizzer (`Quiz` Tab):** Generates three conceptual engineering multiple-choice questions in the target language (preserving English STEM terms) based on either the watched portion of the lecture or recorded rewind hotspots, complete with instant grading, explanations, and timestamp jump links.
- **Visual Learning Analytics Dashboard (`Analytics` Tab):**
  - **Key Performance Indicators:** Displays lecture completion percentage, total unique STEM terms extracted, and translated cue readiness.
  - **SVG Donut Chart:** Illustrates the **Bilingual Code-Mixing Ratio** (Native Script Intuition vs. Preserved English STEM Jargon).
  - **Interactive STEM Concept Frequency Bar Graph:** Ranks the most frequently referenced concepts in the lecture; clicking any bar seeks the video to its initial occurrence.
  - **Difficulty and Rewind Heatmap Timeline:** Tracks seek-backs exceeding 2.5 seconds as hotspot markers on an interactive timeline, paired with targeted weak-spot quiz generation and a one-click Markdown analytics report export.

---

## Technical Architecture and Rate-Limit Engineering

- **Dual-World Manifest V3 Pipeline:**
  - `page_hook.js` (`MAIN` world) intercepts YouTube's internal timedtext caption payloads and transmits timestamped cues (`VIDEO_CHANGED`, `TRANSCRIPT_READY`) via origin-verified `window.postMessage` events.
  - `content.js` (`ISOLATED` world) manages Shadow DOM rendering, playback synchronization, batch translation, and local storage persistence.
  - `popup.html` and `popup.js` handle target language selection, local API key configuration (`chrome.storage.local`), STEM preservation toggles, and overlay state controls.
- **Quota-Safe Serialized API Pipeline (`gemini-3.5-flash-lite`):**
  - Implements **Indexed JSON Key Mapping** (`{"0": "...", "1": "..."}`) to guarantee strict 1-to-1 line alignment and prevent array-length mismatches.
  - Routes all API requests through a single-flight serialized queue enforcing a **4.2-second minimum interval (`<= 14 RPM`)**, cross-tab cooldown synchronization, YouTube advertisement detection (`.ad-showing` gate), `AbortController` request cancellation upon navigation or reload, and progressive per-batch disk caching.
- **Zero-Quota Offline Fallback:** Automatically switches to Chrome's built-in on-device `Translator` API (masking STEM terms prior to translation and restoring highlights afterward) when operating offline or without an API key.

---

## Installation and Local Execution Guide

### Step 1: Clone or Download the Repository

Alternatively, select **Code -> Download ZIP** on GitHub and extract the archive. The unpacked extension files are in the `extension/` folder; the Python backend is separate in `kannada_nlp_backend/`.

### Step 2: Load the Unpacked Extension in Chrome

1. Open Google Chrome (or a Chromium-based browser such as Brave or Microsoft Edge) and navigate to `chrome://extensions/`.
2. Enable **Developer mode** using the toggle in the upper-right corner.
3. Click **Load unpacked** in the upper-left corner and select the `extension/` directory.
4. Confirm that **IndoCaption** appears in the installed extensions list without errors.

### Step 3: Obtain a Gemini API Key

1. Navigate to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Select **Create API key** and copy the generated key (`AIza...`).
   > **Security Notice:** Your API key is stored exclusively within your local browser via `chrome.storage.local` and is never hardcoded in the repository.

### Step 4: Configure Extension Settings

1. Click the **Extensions** icon in the Chrome toolbar and pin **IndoCaption**.
2. Open the **IndoCaption** popup interface:
   - Select a **Target Language** from the 22 scheduled languages.
   - Paste your **Gemini API Key** into the designated field.
   - Confirm that **Preserve English STEM Terms** and **Enable Captions** are active, then click **Save / Apply**.
   - The local ONNX backend supports English-to-Indic translation for Assamese, Bengali, Gujarati, Hindi, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, and Telugu. The extension currently uses the local backend for Kannada; other target languages use Gemini or Chrome's on-device Translator.

### Step 5: Run on a YouTube Lecture

1. Open an English-language engineering, mathematics, or computer science lecture on YouTube with English subtitles/CC enabled.
2. Refresh the YouTube page (`F5`) once after loading the extension.
3. The floating bilingual subtitle overlay will initialize over the video player. Click any highlighted **STEM term** to view a native conceptual explanation, or select **`STEM`**, **`Notes`**, **`Quiz`**, or **`Stats`** in the toolbar to open the docked **Study Studio**.

### Optional: Run the Local Indic ONNX Backend

The backend uses the lightweight `sulabhkatiyar/indic-translate-mini` int8 ONNX model on CPU. Model files are downloaded locally and ignored by Git; they are not committed to the repository. From the repository root, run:

```powershell
cd kannada_nlp_backend
py -m venv venv
Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process
$env:PYTHONIOENCODING = "utf-8"
.\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
git clone https://huggingface.co/sulabhkatiyar/indic-translate-mini
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

The int8 model bundle is about 60 MB, plus the shared tokenizer. The optional `fp32/` model bundle is not used by this backend; remove it only if you want to reclaim its additional disk space. Check `http://127.0.0.1:8000/` for service information, `/health` for status, and `/docs` for the API. Keep the server bound to `127.0.0.1`; the extension falls back to Gemini or Chrome's on-device Translator when the local backend is unavailable.

---

## Updating After Pulling Repository Changes

Whenever new commits are pulled from GitHub:

1. Navigate to `chrome://extensions/`.
2. Click the **Reload** icon on the **IndoCaption** extension card.
3. Refresh any active YouTube lecture tabs (`F5`).

---

## Technology Stack

- **Extension Platform:** Chrome Extensions Manifest V3 (JavaScript ES2022, HTML5, CSS3)
- **UI Encapsulation:** Native Web Components and Dual Shadow DOM
- **Translation and AI:** Google Gemini API (`gemini-3.5-flash-lite`) and Chrome Built-in On-Device `Translator` API
- **Visualization and Persistence:** Custom SVG Data Visualizations, Markdown Export Engine, and `chrome.storage.local` LRU Caching
