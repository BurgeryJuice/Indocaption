# IndoCaption TRR Benchmark Results

- **Target Language:** `kn`
- **Cues:** 60
- **Formula:** `TRR = English technical words remaining in English after translation / Total English technical words`

| Strategy | Retained Words | Total Words | TRR |
|---|---:|---:|---:|
| `baseline` | 7 | 294 | **2.38%** (0.0238) |
| `regex` | 80 | 294 | **27.21%** (0.2721) |
| `spacy_hybrid` | 280 | 294 | **95.24%** (0.9524) |
| `gliner` | 130 | 294 | **44.22%** (0.4422) |
