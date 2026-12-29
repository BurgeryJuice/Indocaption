from typing import Dict
import torch
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

from stem_masker import mask_stem_terms, unmask_stem_terms

app = FastAPI(title="IndoCaption Local Kannada NLP Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

MODEL_NAME = "facebook/nllb-200-distilled-600M"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

print(f"Loading {MODEL_NAME} on {DEVICE}...")
tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
model = AutoModelForSeq2SeqLM.from_pretrained(MODEL_NAME).to(DEVICE)
model.eval()
KN_LANG_ID = tokenizer.convert_tokens_to_ids("kan_Knda")
print("Kannada NLP model ready!")


class BatchRequest(BaseModel):
    lines: Dict[str, str]
    preserve_stem: bool = True
    source_lang: str = "en"
    target_lang: str = "kn"


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL_NAME, "device": DEVICE}


@app.post("/translate_batch")
def translate_batch(req: BatchRequest):
    keys = list(req.lines.keys())
    raw_texts = [req.lines[k] for k in keys]

    masked_texts = []
    token_lists = []
    for text in raw_texts:
        if req.preserve_stem:
            m_text, tokens = mask_stem_terms(text)
            masked_texts.append(m_text)
            token_lists.append(tokens)
        else:
            masked_texts.append(text)
            token_lists.append([])

    tokenizer.src_lang = "eng_Latn"
    encoded = tokenizer(
        masked_texts,
        return_tensors="pt",
        padding=True,
        truncation=True,
        max_length=256,
    ).to(DEVICE)

    with torch.no_grad():
        generated = model.generate(
            **encoded,
            forced_bos_token_id=KN_LANG_ID,
            max_new_tokens=256,
            num_beams=2,
        )

    decoded = tokenizer.batch_decode(generated, skip_special_tokens=True)

    translations: Dict[str, str] = {}
    for key, trans_text, tokens in zip(keys, decoded, token_lists):
        translations[key] = (
            unmask_stem_terms(trans_text, tokens) if req.preserve_stem else trans_text
        )

    return {"translations": translations}
