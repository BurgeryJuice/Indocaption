# IndoCaption Setup & Usage Guide (v2.2 — Chrome & Firefox)

Short guide to install the local Indic ONNX backend (`indic-translate-mini` + **spaCy Hybrid** + optional **GLiNER**) and load both browser versions.

---

## 1. Backend Setup (`kannada_nlp_backend/`)

From the repository root:

```bash
python3 -m venv IndoCaption-venv
source IndoCaption-venv/bin/activate

pip install -r kannada_nlp_backend/requirements.txt
python3 -m spacy download en_core_web_sm
```

### Download the `indic-translate-mini` ONNX INT8 Model (~60 MB)
```bash
cd kannada_nlp_backend
git clone https://huggingface.co/sulabhkatiyar/indic-translate-mini
cd indic-translate-mini
sudo apt update && sudo apt install -y git-lfs
git lfs install
git lfs pull --exclude="fp32/*"
```
*(No `sudo` alternative: `pip install huggingface_hub` and run `snapshot_download("sulabhkatiyar/indic-translate-mini", local_dir="kannada_nlp_backend/indic-translate-mini", ignore_patterns=["fp32/*"])`.)*

### Optional: Enable `GLiNER` Zero-Shot NER
Install CPU-only PyTorch first to avoid downloading ~3 GB of CUDA wheels:
```bash
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install gliner
```
*(The first time you select **GLiNER**, `urchade/gliner_small-v2.1` downloads and caches automatically.)*

---

## 2. Start the Local Server

```bash
cd ~/dev/github/Indocaption
source IndoCaption-venv/bin/activate
cd kannada_nlp_backend
python3 -m uvicorn main:app --host 127.0.0.1 --port 8000
```

Verify it is ready:
```bash
curl http://127.0.0.1:8000/health
```
Keep this terminal open while watching lectures. Both `spacy_hybrid` and `gliner` run on the same server.

---

## 3. Load the Extension

### Chrome / Edge
1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select **`extension/`**.

### Brave
1. Open `brave://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select **`extension_brave/`**.
*(Requests to `http://127.0.0.1:8000` route through the extension's `background.js` worker, so Brave Shields can stay ON.)*

**If Brave still blocks requests to `http://127.0.0.1:8000`:**
1. Reload the extension in `brave://extensions/` and refresh the lecture tab.
2. Confirm `http://127.0.0.1:8000/health` opens directly in a tab (server is running).
3. If needed, lower Brave Shields (lion icon) or allow **Local network access** / **Insecure content** in **Site settings**.

### Firefox (128+)
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select **`extension_firefox/manifest.json`**.

*(Note: Brave and Firefox do not support Chrome's built-in `Translator` API, so they use the local ONNX server or a Gemini API key.)*

---

## 4. Use IndoCaption

1. Open the **IndoCaption** popup:
   - **Target language:** select `Kannada (ಕನ್ನಡ)` for the local server (other languages use Gemini API).
   - **Use local Kannada NLP server:** ON (`http://127.0.0.1:8000`).
   - **STEM term masker:** choose **`spaCy Hybrid`** *(fast, lexicon + POS + NER)* or **`GLiNER Zero-Shot NER`** *(open-vocab, slower)*.
   - **Preserve STEM & code terms in English:** ON.
   - *(Optional)* Paste a **Gemini API key** for Click-to-Explain, Quizzes, AI Summaries, or non-Kannada translation.
   - Click **Apply settings**.
2. Open an English engineering lecture (YouTube, NPTEL, Coursera, SWAYAM, Udemy) with captions enabled.
3. Click the **engine pill** on the floating caption bar to cycle modes live:
   **`KN · spaCy`** → **`KN · GLiNER`** → **`Gemini`** → **`KN · spaCy`**
   Each mode uses its own separate cache.
4. Click any highlighted English **STEM term** to pause and explain, or open **`STEM`**, **`Notes`**, **`Quiz`**, or **`Stats`** in the right-side Study Studio.

---

## 5. Note Before Committing
Do **not** commit `IndoCaption-venv/` or `kannada_nlp_backend/indic-translate-mini/` (gitignored).
