import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

# Legacy static regex preserved for A/B benchmarking and fallback when spaCy is unavailable.
STEM_PATTERN = re.compile(
    r"\b("
    r"algorithm|algorithms|array|arrays|asymptotic|bandwidth|binary|boolean|"
    r"capacitor|calculus|compiler|complexity|current|database|derivative|"
    r"differential|diode|eigenvalue|eigenvalues|eigenvector|electron|entropy|"
    r"equation|equations|frequency|function|functions|gradient|graph|graphs|"
    r"hash|heap|impedance|inductor|integral|integration|interface|kernel|"
    r"kinetic|laplace|linear|logarithm|loop|matrix|matrices|momentum|neural|"
    r"node|nodes|oscillation|parameter|pointer|polynomial|potential|"
    r"probability|python|quantum|queue|recursion|resistance|resistor|scalar|"
    r"semiconductor|stack|tensor|theorem|thermodynamics|torque|transistor|"
    r"tree|variable|variables|vector|vectors|velocity|voltage|wavelength"
    r")\b",
    re.IGNORECASE,
)

# Asymptotic notation, code tokens, and uppercase technical acronyms.
BIG_O_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_])(?:O|Θ|Ω)\(\s*[A-Za-z0-9+\-*/^!.\s]+?\s*\)"
)
SNAKE_CASE_PATTERN = re.compile(r"\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b")
CAMEL_CASE_PATTERN = re.compile(
    r"\b(?:[a-z]+[A-Z][a-zA-Z0-9]*|[A-Z][a-z0-9]+[A-Z][a-zA-Z0-9]*)\b"
)
CODE_CALL_PATTERN = re.compile(
    r"\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\(\)"
)
MEMBER_ACCESS_PATTERN = re.compile(
    r"\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]+\b"
)
ACRONYM_PATTERN = re.compile(r"\b[A-Z]{2,8}(?:/[A-Z]{2,5})?\b")

BASE_DIR = Path(__file__).resolve().parent
LEXICON_PATH = BASE_DIR / "stem_lexicon.json"
_VALID_STRATEGIES = frozenset(("spacy_hybrid", "regex", "gliner"))
_env_strategy = os.getenv("INDOCAPTION_MASKER", "spacy_hybrid").strip().lower()
DEFAULT_STRATEGY = _env_strategy if _env_strategy in _VALID_STRATEGIES else "spacy_hybrid"

GLINER_MODEL_NAME = os.getenv("INDOCAPTION_GLINER_MODEL", "urchade/gliner_small-v2.1")
GLINER_THRESHOLD = float(os.getenv("INDOCAPTION_GLINER_THRESHOLD", "0.38"))
GLINER_LABELS = [
    "programming language",
    "programming concept",
    "algorithm",
    "data structure",
    "software tool or library",
    "mathematical concept",
    "physics or electronics concept",
    "engineering concept",
    "technical acronym",
]

_SPACY_MODEL_NAME = "en_core_web_sm"
_spacy_initialized = False
_nlp: Any = None
_multi_phrases_by_len: Dict[int, set] = {}
_max_phrase_len = 0
_lexicon_cache: Optional[Dict[str, Any]] = None
_load_error: Optional[str] = None

_gliner_initialized = False
_gliner_model: Any = None
_gliner_load_error: Optional[str] = None


def _load_lexicon() -> Dict[str, Any]:
    global _lexicon_cache
    if _lexicon_cache is not None:
        return _lexicon_cache

    with LEXICON_PATH.open("r", encoding="utf-8") as fh:
        data = json.load(fh)

    _lexicon_cache = {
        "multi_word_terms": [t.strip().lower() for t in data.get("multi_word_terms", []) if t.strip()],
        "single_terms": {t.strip().lower() for t in data.get("single_terms", []) if t.strip()},
        "pos_constrained_terms": {
            k.strip().lower(): {p.upper() for p in v}
            for k, v in data.get("pos_constrained_terms", {}).items()
            if k.strip()
        },
        "ner_allowed_labels": {lbl.upper() for lbl in data.get("ner_allowed_labels", ["PERSON", "ORG", "PRODUCT"])},
        "stop_entities": {e.strip().lower() for e in data.get("stop_entities", []) if e.strip()},
        "acronym_stop_list": {a.strip().upper() for a in data.get("acronym_stop_list", []) if a.strip()},
    }
    return _lexicon_cache


def _ensure_spacy_pipeline() -> bool:
    """Lazily initialize spaCy en_core_web_sm and case-insensitive phrase index."""
    global _spacy_initialized, _nlp, _multi_phrases_by_len, _max_phrase_len, _load_error
    if _spacy_initialized:
        return _nlp is not None

    _spacy_initialized = True
    try:
        import spacy

        lexicon = _load_lexicon()
        nlp = spacy.load(_SPACY_MODEL_NAME)

        # Build case-insensitive multi-word lemma and surface tuple indexes.
        # Avoids spaCy PhraseMatcher(attr="LEMMA") case-sensitivity misses (e.g. "Python").
        phrases_by_len: Dict[int, set] = {}
        max_len = 0
        phrase_docs = nlp.pipe(lexicon["multi_word_terms"], disable=["ner", "parser"])
        for term, pdoc in zip(lexicon["multi_word_terms"], phrase_docs):
            lemma_key = tuple(t.lemma_.lower() for t in pdoc if not t.is_space)
            lower_key = tuple(t.text.lower() for t in pdoc if not t.is_space)
            for key in (lemma_key, lower_key):
                if len(key) >= 2:
                    phrases_by_len.setdefault(len(key), set()).add(key)
                    if len(key) > max_len:
                        max_len = len(key)

        _nlp = nlp
        _multi_phrases_by_len = phrases_by_len
        _max_phrase_len = max_len
        _load_error = None
        logger.info("Loaded spaCy hybrid STEM masker (%s).", _SPACY_MODEL_NAME)
        return True
    except Exception as exc:
        _nlp = None
        _multi_phrases_by_len = {}
        _max_phrase_len = 0
        _load_error = f"{type(exc).__name__}: {exc}"
        logger.warning(
            "spaCy hybrid masker unavailable (%s). Falling back to legacy regex masker. "
            "Install with: pip install spacy && python -m spacy download %s",
            _load_error,
            _SPACY_MODEL_NAME,
        )
        return False


def _ensure_gliner_model() -> bool:
    """Lazily initialize GLiNER zero-shot NER model. Returns True if ready."""
    global _gliner_initialized, _gliner_model, _gliner_load_error
    if _gliner_initialized:
        return _gliner_model is not None

    _gliner_initialized = True
    try:
        from gliner import GLiNER

        logger.info("Loading GLiNER model (%s)...", GLINER_MODEL_NAME)
        _gliner_model = GLiNER.from_pretrained(GLINER_MODEL_NAME)
        _gliner_load_error = None
        logger.info("Loaded GLiNER zero-shot STEM masker (%s).", GLINER_MODEL_NAME)
        return True
    except Exception as exc:
        _gliner_model = None
        _gliner_load_error = f"{type(exc).__name__}: {exc}"
        logger.warning(
            "GLiNER masker unavailable (%s). Falling back to spaCy hybrid / regex. "
            "Install with: pip install gliner",
            _gliner_load_error,
        )
        return False


def get_masker_status() -> Dict[str, Any]:
    """Report which masking strategies are available (used by /health)."""
    spacy_ready = _ensure_spacy_pipeline()
    lexicon = _load_lexicon()
    if DEFAULT_STRATEGY == "gliner":
        gliner_ready = _ensure_gliner_model()
        active_default = (
            "gliner" if gliner_ready else ("spacy_hybrid" if spacy_ready else "regex")
        )
    else:
        gliner_ready = _gliner_model is not None
        active_default = (
            DEFAULT_STRATEGY if (DEFAULT_STRATEGY == "regex" or spacy_ready) else "regex"
        )
    return {
        "default_strategy": active_default,
        "spacy_ready": spacy_ready,
        "spacy_model": _SPACY_MODEL_NAME if spacy_ready else None,
        "spacy_fallback_reason": _load_error,
        "gliner_initialized": _gliner_initialized,
        "gliner_ready": gliner_ready,
        "gliner_model": GLINER_MODEL_NAME,
        "gliner_threshold": GLINER_THRESHOLD,
        "gliner_fallback_reason": _gliner_load_error,
        "lexicon_counts": {
            "multi_word_terms": len(lexicon["multi_word_terms"]),
            "single_terms": len(lexicon["single_terms"]),
            "pos_constrained_terms": len(lexicon["pos_constrained_terms"]),
        },
    }


def _resolve_overlaps(spans: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Select non-overlapping spans, preferring longer spans then higher priority."""
    # Higher priority wins ties in span length.
    priority_order = {
        "multi_phrase": 5,
        "big_o": 5,
        "gliner": 4,
        "code_pattern": 4,
        "single_lemma": 3,
        "pos_lemma": 3,
        "acronym": 2,
        "spacy_ner": 1,
        "regex": 1,
    }
    candidates = sorted(
        spans,
        key=lambda s: (
            -(s["end"] - s["start"]),
            -priority_order.get(s["source"], 0),
            s["start"],
        ),
    )

    selected: List[Dict[str, Any]] = []
    for cand in candidates:
        overlaps = any(
            not (cand["end"] <= existing["start"] or cand["start"] >= existing["end"])
            for existing in selected
        )
        if not overlaps:
            selected.append(cand)

    return sorted(selected, key=lambda s: s["start"])


def _extract_regex_spans(text: str) -> List[Dict[str, Any]]:
    return [
        {
            "start": m.start(),
            "end": m.end(),
            "text": m.group(0),
            "source": "regex",
            "label": "STEM",
        }
        for m in STEM_PATTERN.finditer(text)
    ]


def _extract_pattern_spans(text: str, lexicon: Dict[str, Any]) -> List[Dict[str, Any]]:
    spans: List[Dict[str, Any]] = []

    for m in BIG_O_PATTERN.finditer(text):
        spans.append(
            {
                "start": m.start(),
                "end": m.end(),
                "text": m.group(0),
                "source": "big_o",
                "label": "COMPLEXITY",
            }
        )

    for pattern, label in (
        (CODE_CALL_PATTERN, "CODE"),
        (SNAKE_CASE_PATTERN, "CODE"),
        (CAMEL_CASE_PATTERN, "CODE"),
        (MEMBER_ACCESS_PATTERN, "CODE"),
    ):
        for m in pattern.finditer(text):
            token_text = m.group(0)
            # Avoid matching decimal numbers or sentence-ending abbreviations like "e.g".
            if re.fullmatch(r"[A-Za-z]\.[A-Za-z]", token_text):
                continue
            spans.append(
                {
                    "start": m.start(),
                    "end": m.end(),
                    "text": token_text,
                    "source": "code_pattern",
                    "label": label,
                }
            )

    acronym_stop = lexicon["acronym_stop_list"]
    for m in ACRONYM_PATTERN.finditer(text):
        token_text = m.group(0)
        parts = token_text.split("/")
        if token_text in acronym_stop or all(p in acronym_stop for p in parts):
            continue
        spans.append(
            {
                "start": m.start(),
                "end": m.end(),
                "text": token_text,
                "source": "acronym",
                "label": "ACRONYM",
            }
        )

    return spans


def _is_valid_ner_entity(ent: Any, lexicon: Dict[str, Any]) -> bool:
    if ent.label_ not in lexicon["ner_allowed_labels"]:
        return False
    cleaned = ent.text.strip().lower()
    if len(cleaned) < 2 or cleaned in lexicon["stop_entities"]:
        return False
    # Ignore pure numbers/punctuation accidentally labeled as ORG/PRODUCT.
    if not any(ch.isalpha() for ch in cleaned):
        return False
    return True


def _extract_spacy_hybrid_spans(text: str) -> List[Dict[str, Any]]:
    lexicon = _load_lexicon()
    doc = _nlp(text)
    candidates: List[Dict[str, Any]] = []

    tokens = [tok for tok in doc if not tok.is_space]
    lemmas_low = [tok.lemma_.lower() for tok in tokens]
    texts_low = [tok.text.lower() for tok in tokens]
    num_tokens = len(tokens)

    # 1. Multi-word STEM phrases (case-insensitive lemma + surface n-gram match).
    for n in range(min(_max_phrase_len, num_tokens), 1, -1):
        phrase_set = _multi_phrases_by_len.get(n)
        if not phrase_set:
            continue
        for i in range(num_tokens - n + 1):
            if (
                tuple(lemmas_low[i : i + n]) in phrase_set
                or tuple(texts_low[i : i + n]) in phrase_set
            ):
                start_tok = tokens[i]
                end_tok = tokens[i + n - 1]
                start_char = start_tok.idx
                end_char = end_tok.idx + len(end_tok.text)
                candidates.append(
                    {
                        "start": start_char,
                        "end": end_char,
                        "text": text[start_char:end_char],
                        "source": "multi_phrase",
                        "label": "STEM_PHRASE",
                    }
                )

    # 2. Single-word unambiguous STEM lemmas (case-insensitive, catches "Python" etc.).
    # 3. POS-constrained polysemous STEM terms (e.g., "current" NOUN vs ADJ).
    single_terms = lexicon["single_terms"]
    pos_terms = lexicon["pos_constrained_terms"]
    for tok, lemma_low, text_low in zip(tokens, lemmas_low, texts_low):
        if lemma_low in single_terms or text_low in single_terms:
            candidates.append(
                {
                    "start": tok.idx,
                    "end": tok.idx + len(tok.text),
                    "text": tok.text,
                    "source": "single_lemma",
                    "label": "STEM",
                }
            )
            continue

        allowed_pos = pos_terms.get(lemma_low) or pos_terms.get(text_low)
        if allowed_pos and tok.pos_ in allowed_pos:
            candidates.append(
                {
                    "start": tok.idx,
                    "end": tok.idx + len(tok.text),
                    "text": tok.text,
                    "source": "pos_lemma",
                    "label": f"STEM_{tok.pos_}",
                }
            )

    # 4. Filtered spaCy NER (eponymous scientists, tools, languages, frameworks).
    for ent in doc.ents:
        if _is_valid_ner_entity(ent, lexicon):
            candidates.append(
                {
                    "start": ent.start_char,
                    "end": ent.end_char,
                    "text": ent.text,
                    "source": "spacy_ner",
                    "label": ent.label_,
                }
            )

    # 5. Asymptotic notation, code identifiers, and technical acronyms.
    candidates.extend(_extract_pattern_spans(text, lexicon))

    return _resolve_overlaps(candidates)


def _extract_gliner_spans(text: str) -> List[Dict[str, Any]]:
    lexicon = _load_lexicon()
    entities = _gliner_model.predict_entities(
        text, GLINER_LABELS, threshold=GLINER_THRESHOLD
    )
    candidates: List[Dict[str, Any]] = []
    for ent in entities:
        ent_text = (ent.get("text") or "").strip()
        if not ent_text or ent_text.lower() in lexicon["stop_entities"]:
            continue
        start = ent.get("start")
        end = ent.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or end <= start:
            continue
        candidates.append(
            {
                "start": start,
                "end": end,
                "text": text[start:end],
                "source": "gliner",
                "label": ent.get("label", "STEM"),
            }
        )

    # Supplement with deterministic Big-O, code identifier, and acronym rules.
    candidates.extend(_extract_pattern_spans(text, lexicon))
    return _resolve_overlaps(candidates)


def extract_stem_spans(text: str, strategy: str = DEFAULT_STRATEGY) -> List[Dict[str, Any]]:
    """Return sorted, non-overlapping STEM spans detected in `text`."""
    if not text:
        return []

    mode = (strategy or DEFAULT_STRATEGY).strip().lower()
    if mode == "regex":
        return _extract_regex_spans(text)

    if mode == "gliner":
        if _ensure_gliner_model():
            return _extract_gliner_spans(text)
        if _ensure_spacy_pipeline():
            return _extract_spacy_hybrid_spans(text)
        return _extract_regex_spans(text)

    if _ensure_spacy_pipeline():
        return _extract_spacy_hybrid_spans(text)

    return _extract_regex_spans(text)


def mask_stem_terms(
    text: str, strategy: str = DEFAULT_STRATEGY
) -> Tuple[str, List[str]]:
    """Replace detected STEM terms with translation-safe `{idx}` placeholders.

    `indic-translate-mini` uses target-script masking during decoding, which
    transliterates alphabetic sentinels like `STEMTERM0END` into Indic script
    (0% survival), whereas brace-index placeholders `{0}` achieve ~99% survival
    across Dravidian, Devanagari, and Eastern scripts.
    """
    spans = extract_stem_spans(text, strategy=strategy)
    if not spans:
        return text, []

    tokens = [span["text"] for span in spans]
    # Build masked string sequentially using non-overlapping sorted span offsets.
    pieces: List[str] = []
    cursor = 0
    for idx, span in enumerate(spans):
        pieces.append(text[cursor : span["start"]])
        pieces.append(f"{{{idx}}}")
        cursor = span["end"]
    pieces.append(text[cursor:])
    return "".join(pieces), tokens


def unmask_stem_terms(translated_text: str, tokens: List[str]) -> str:
    result = translated_text
    for idx, original_term in enumerate(tokens):
        pattern = re.compile(rf"\{{\s*{idx}\s*\}}")
        # Use a lambda so backslashes or special chars inside original_term are safe.
        result = pattern.sub(lambda _m, t=original_term: f"[[{t}]]", result)
    return result
