# IndoCaption TRR Guide & Results

## Metric Definition

Terminology Retention Rate (**TRR**) is the **only** metric used:

```text
TRR = (Number of English technical words that remain in English after translation)
      / (Total number of English technical words)
```

### Calculation Rules (`eval/metrics.py`)
1. Flatten each cue's `gold_terms` into lowercase English words using `[A-Za-z0-9_]+` (e.g., `"neural network"` → `["neural", "network"]`). Across the 60-cue dataset (`eval/dataset.jsonl`), there are **294** English technical words total.
2. Strip `[[` and `]]` bracket characters from the translated output.
3. For each gold English technical word, check if it appears in the translated output using a case-insensitive word-boundary match (`(?<![A-Za-z0-9_])word(?![A-Za-z0-9_])`).
4. Divide total retained words across all cues by total gold words (`294`).

---

## Live Results (`en → kn`, 60 Cues, 294 Technical Words)

Source: [`eval/report.md`](eval/report.md) (raw outputs saved in `eval/results/live_kn_*.jsonl`).

| Strategy | Retained Words | Total Words | TRR |
|---|---:|---:|---:|
| `baseline` *(no masking)* | 7 | 294 | **2.38%** (`0.0238`) |
| `regex` *(77 words)* | 80 | 294 | **27.21%** (`0.2721`) |
| `spacy_hybrid` | 280 | 294 | **95.24%** (`0.9524`) |
| `gliner` *(`threshold=0.38`)* | 130 | 294 | **44.22%** (`0.4422`) |

---

## How to Re-Run

Make sure the backend server is running on `http://127.0.0.1:8000`, then run from the repo root:

```bash
# Unit test for the TRR calculation
python3 eval/test_metrics.py

# Run live TRR benchmark (Kannada)
python3 eval/run_eval.py --endpoint http://127.0.0.1:8000 --target-lang kn

# Run on another supported Indic language (e.g., hi, ta, te, bn, mr, ml)
python3 eval/run_eval.py --endpoint http://127.0.0.1:8000 --target-lang hi
```

Files used:
- [`eval/dataset.jsonl`](eval/dataset.jsonl) — 60 annotated English cues
- [`eval/metrics.py`](eval/metrics.py) — TRR calculation only
- [`eval/test_metrics.py`](eval/test_metrics.py) — unit tests
- [`eval/run_eval.py`](eval/run_eval.py) — live benchmark runner
- [`eval/report.md`](eval/report.md) — generated results table
