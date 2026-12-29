import re
from typing import Dict, List

BRACKET_CHARS_RE = re.compile(r"\[\[|\]\]")
WORD_RE = re.compile(r"[A-Za-z0-9_]+")


def split_technical_words(gold_terms: List[str]) -> List[str]:
    """Flatten gold technical terms into individual lowercase English words."""
    words: List[str] = []
    for term in gold_terms:
        words.extend(w.lower() for w in WORD_RE.findall(term))
    return words


def count_retained_words(gold_terms: List[str], translated_text: str) -> Dict[str, int]:
    """Count English technical words that remain in English after translation."""
    clean_text = BRACKET_CHARS_RE.sub(" ", translated_text).lower()
    total_words = split_technical_words(gold_terms)
    retained = 0
    for word in total_words:
        if re.search(rf"(?<![A-Za-z0-9_]){re.escape(word)}(?![A-Za-z0-9_])", clean_text):
            retained += 1
    return {"retained": retained, "total": len(total_words)}


def compute_trr(rows: List[Dict[str, int]]) -> Dict[str, object]:
    """TRR = retained English technical words / total English technical words."""
    retained = sum(r["retained"] for r in rows)
    total = sum(r["total"] for r in rows)
    trr = (retained / total) if total > 0 else 0.0
    return {
        "retained": retained,
        "total": total,
        "trr": round(trr, 4),
        "trr_pct": round(trr * 100.0, 2),
    }
