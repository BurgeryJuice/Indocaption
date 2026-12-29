import re
from typing import List, Tuple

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


def mask_stem_terms(text: str) -> Tuple[str, List[str]]:
    tokens: List[str] = []

    def _replace(match: re.Match) -> str:
        idx = len(tokens)
        tokens.append(match.group(0))
        return f"STEMTERM{idx}END"

    masked = STEM_PATTERN.sub(_replace, text)
    return masked, tokens


def unmask_stem_terms(translated_text: str, tokens: List[str]) -> str:
    result = translated_text
    for idx, original_term in enumerate(tokens):
        pattern = re.compile(rf"STEM\s*TERM\s*{idx}\s*END", re.IGNORECASE)
        result = pattern.sub(f"[[{original_term}]]", result)
    return result