#!/usr/bin/env python3
"""Run IndoCaption Terminology Retention Rate (TRR) benchmark.

Formula:
  TRR = (English technical words remaining in English after translation)
        / (Total English technical words)
"""

import argparse
import json
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

from metrics import compute_trr, count_retained_words

ROOT = Path(__file__).resolve().parent.parent


def load_dataset(path: Path) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def post_translate_batch(
    endpoint: str,
    lines: Dict[str, str],
    target_lang: str,
    preserve_stem: bool,
    masker: str,
) -> Dict[str, str]:
    url = f"{endpoint.rstrip('/')}/translate_batch"
    payload = json.dumps(
        {
            "lines": lines,
            "preserve_stem": preserve_stem,
            "source_lang": "en",
            "target_lang": target_lang,
            "masker": masker,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url, data=payload, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read().decode("utf-8"))["translations"]


def render_report(
    target_lang: str, cue_count: int, results: Dict[str, Dict[str, Any]]
) -> str:
    lines = [
        "# IndoCaption TRR Benchmark Results",
        "",
        f"- **Target Language:** `{target_lang}`",
        f"- **Cues:** {cue_count}",
        "- **Formula:** `TRR = English technical words remaining in English after translation / Total English technical words`",
        "",
        "| Strategy | Retained Words | Total Words | TRR |",
        "|---|---:|---:|---:|",
    ]
    for strat, r in results.items():
        lines.append(
            f"| `{strat}` | {r['retained']} | {r['total']} | **{r['trr_pct']}%** ({r['trr']}) |"
        )
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, default=ROOT / "eval" / "dataset.jsonl")
    parser.add_argument("--endpoint", default="http://127.0.0.1:8000")
    parser.add_argument("--target-lang", default="kn")
    parser.add_argument("--batch-size", type=int, default=20)
    parser.add_argument(
        "--strategies",
        default="baseline,regex,spacy_hybrid,gliner",
    )
    parser.add_argument("--report", type=Path, default=ROOT / "eval" / "report.md")
    args = parser.parse_args()

    dataset = load_dataset(args.dataset)
    strategies = [s.strip() for s in args.strategies.split(",") if s.strip()]
    results_dir = ROOT / "eval" / "results"
    results_dir.mkdir(parents=True, exist_ok=True)

    summary: Dict[str, Dict[str, Any]] = {}

    for strat in strategies:
        preserve_stem = strat != "baseline"
        masker = "spacy_hybrid" if strat == "baseline" else strat

        translations: Dict[str, str] = {}
        for i in range(0, len(dataset), args.batch_size):
            chunk = dataset[i : i + args.batch_size]
            line_map = {r["id"]: r["text"] for r in chunk}
            translations.update(
                post_translate_batch(
                    args.endpoint, line_map, args.target_lang, preserve_stem, masker
                )
            )

        counts: List[Dict[str, int]] = []
        records: List[Dict[str, Any]] = []
        for row in dataset:
            pred = translations[row["id"]]
            c = count_retained_words(row.get("gold_terms", []), pred)
            counts.append(c)
            records.append(
                {
                    "id": row["id"],
                    "text": row["text"],
                    "gold_terms": row.get("gold_terms", []),
                    "prediction": pred,
                    "retained": c["retained"],
                    "total": c["total"],
                }
            )

        out_jsonl = results_dir / f"live_{args.target_lang}_{strat}.jsonl"
        with out_jsonl.open("w", encoding="utf-8") as fh:
            for rec in records:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

        res = compute_trr(counts)
        summary[strat] = res
        print(f"[{strat}] {res['retained']}/{res['total']} = {res['trr_pct']}% ({res['trr']})")

    md = render_report(args.target_lang, len(dataset), summary)
    args.report.write_text(md, encoding="utf-8")
    print(f"\nWrote {args.report}")


if __name__ == "__main__":
    main()
