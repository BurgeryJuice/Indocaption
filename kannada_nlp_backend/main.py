import sys
from pathlib import Path
from typing import Dict

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from stem_masker import (
    DEFAULT_STRATEGY,
    get_masker_status,
    mask_stem_terms,
    unmask_stem_terms,
)

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR / "indic-translate-mini"
CODE_DIR = MODEL_DIR / "code"
TOKENIZER_DIR = MODEL_DIR / "tokenizer"

if not CODE_DIR.is_dir():
    raise FileNotFoundError(
        f"Indic Translate Mini code directory not found: {CODE_DIR}. "
        "Clone sulabhkatiyar/indic-translate-mini into the backend directory."
    )
if not MODEL_DIR.is_dir() or not TOKENIZER_DIR.is_dir():
    raise FileNotFoundError(
        f"Indic Translate Mini model or tokenizer directory not found under {MODEL_DIR}."
    )

if str(CODE_DIR) not in sys.path:
    sys.path.insert(0, str(CODE_DIR))

from itm.infer import Translator

app = FastAPI(title="IndoCaption Local Indic Translation Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_private_network_header(request, call_next):
    # Support Chromium/Brave Private Network Access preflights for https:// -> http://127.0.0.1.
    response = await call_next(request)
    if request.headers.get("access-control-request-private-network") == "true":
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response

MODEL_NAME = "sulabhkatiyar/indic-translate-mini (onnx-int8)"
DEVICE = "cpu"
SUPPORTED_TARGET_LANGS = ("as", "bn", "gu", "hi", "kn", "ml", "mr", "or", "pa", "ta", "te")
TARGET_LANGS = frozenset(SUPPORTED_TARGET_LANGS)

print(f"Loading {MODEL_NAME} from {MODEL_DIR} on {DEVICE}...")
translator = Translator.load(MODEL_DIR, TOKENIZER_DIR, backend="onnx", threads=1)
print("Indic translation model ready!")


SUPPORTED_MASKERS = frozenset(("spacy_hybrid", "regex", "gliner"))


class BatchRequest(BaseModel):
    lines: Dict[str, str]
    preserve_stem: bool = True
    source_lang: str = "en"
    target_lang: str = "kn"
    masker: str = DEFAULT_STRATEGY


@app.get("/")
def root():
    return {
        "status": "ok",
        "service": "IndoCaption Local Indic Translation Backend",
        "model": MODEL_NAME,
        "docs": "/docs",
    }


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "device": DEVICE,
        "masker": get_masker_status(),
    }


@app.post("/translate_batch")
def translate_batch(req: BatchRequest):
    if req.target_lang not in TARGET_LANGS:
        supported = ", ".join(SUPPORTED_TARGET_LANGS)
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported target_lang '{req.target_lang}'. Supported codes: {supported}.",
        )
    if req.source_lang != "en":
        raise HTTPException(
            status_code=400,
            detail="source_lang must be 'en' for English-to-Indic translation.",
        )
    masker_strategy = req.masker.strip().lower()
    if masker_strategy not in SUPPORTED_MASKERS:
        supported_maskers = ", ".join(sorted(SUPPORTED_MASKERS))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported masker '{req.masker}'. Supported strategies: {supported_maskers}.",
        )

    keys = list(req.lines)
    if not keys:
        return {"translations": {}}
    raw_texts = [req.lines[key] for key in keys]

    masked_texts = []
    token_lists = []
    for text in raw_texts:
        if req.preserve_stem:
            masked_text, tokens = mask_stem_terms(text, strategy=masker_strategy)
            masked_texts.append(masked_text)
            token_lists.append(tokens)
        else:
            masked_texts.append(text)
            token_lists.append([])

    translated_texts = translator.translate(
        masked_texts,
        src=req.source_lang,
        tgt=req.target_lang,
    )
    if len(translated_texts) != len(keys):
        raise RuntimeError(
            f"Translator returned {len(translated_texts)} lines for {len(keys)} inputs."
        )

    translations: Dict[str, str] = {}
    for key, translated_text, tokens in zip(keys, translated_texts, token_lists):
        translations[key] = (
            unmask_stem_terms(translated_text, tokens)
            if req.preserve_stem
            else translated_text
        )

    return {"translations": translations}
