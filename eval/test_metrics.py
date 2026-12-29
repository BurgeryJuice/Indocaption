import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from metrics import compute_trr, count_retained_words


def main() -> None:
    # 2 of 3 words remain in English (brackets ignored)
    r1 = count_retained_words(
        ["neural network", "gradient"],
        "ನಾವು [[neural]] ನೆಟ್ವರ್ಕ್ ಮತ್ತು gradient ಬಳಸುತ್ತೇವೆ.",
    )
    assert r1 == {"retained": 2, "total": 3}, r1

    # 1 of 1 word remains in English
    r2 = count_retained_words(["Python"], "Python ನಲ್ಲಿ ಕೋಡ್ ಬರೆಯಿರಿ.")
    assert r2 == {"retained": 1, "total": 1}, r2

    # 0 of 1 word remains in English (transliterated)
    r3 = count_retained_words(["recursion"], "ಪುನರಾವರ್ತನೆಯಲ್ಲಿ ನೋಡಿ.")
    assert r3 == {"retained": 0, "total": 1}, r3

    agg = compute_trr([r1, r2, r3])
    assert agg == {"retained": 3, "total": 5, "trr": 0.6, "trr_pct": 60.0}, agg
    print("TRR unit tests PASSED!", agg)


if __name__ == "__main__":
    main()
