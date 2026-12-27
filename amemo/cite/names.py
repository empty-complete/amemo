"""Имя человека из файла ссылок → имя CSL (литература 8.2, lit-27).

«Фамилия, Имя», «Фамилия, Jr., Имя» и «Имя Фамилия» — как у BibTeX; «van der Berg» — частица перед фамилией. Имя, в
котором все слова после первого — инициалы («Иванов И. И.», «Ivanov I.I.»), имеет первое слово фамилией: так пишут
кириллические имена, и так amemo пишет их в .bib одним целым ({Иванов И. И.}). Имя в фигурных скобках целиком, которое
не такое, — организация: literal.

  person(text, braced=False) — {family, given?, …} или {literal}; None для пустого;
  split_and(text) — части списка «A and B and C» вне фигурных скобок.
"""
from __future__ import annotations

import re

_INITIAL = re.compile(r"^(?:[^\W\d_]{1,2}\.)+$|^[^\W\d_]$|^(?:[^\W\d_]\.-)?[^\W\d_]\.$")
_PARTICLES = {"van", "von", "der", "den", "de", "del", "della", "di", "da", "du", "le", "la", "ter", "ten", "dos",
              "das", "zu", "af", "av"}


def _clean(text: str) -> str:
    return " ".join(str(text or "").split()).strip(" ,")


def _initials(words: list[str]) -> bool:
    return bool(words) and all(_INITIAL.match(w) for w in words)


def _split_initials(rest: str) -> list[str]:
    """«И.И.» → [«И.», «И.»]; слова через пробел остаются словами."""
    out: list[str] = []
    for word in rest.split():
        parts = re.findall(r"[^\W\d_]{1,2}\.(?:-[^\W\d_]\.)?|[^.\s]+", word)
        out.extend(parts if "".join(parts) == word else [word])
    return out


def _with_particle(family: str, given: str = "") -> dict:
    words = family.split()
    lead = []
    while len(words) > 1 and words[0].lower() in _PARTICLES:
        lead.append(words.pop(0))
    out: dict = {"family": " ".join(words)}
    if lead:
        out["non-dropping-particle"] = " ".join(lead)
    if given:
        out["given"] = given
    return out


def person(text: str, braced: bool = False) -> dict | None:
    """Одно имя. braced — имя было в фигурных скобках целиком ({Иванов И. И.}, {World Health Organization})."""
    name = _clean(text)
    if not name:
        return None
    if "," in name and not braced:
        parts = [_clean(p) for p in name.split(",")]
        family = parts[0]
        if len(parts) >= 3:
            out = _with_particle(family, ", ".join(p for p in parts[2:] if p))
            if parts[1]:
                out["suffix"] = parts[1]
            return out
        return _with_particle(family, parts[1]) if family else {"literal": name}
    words = name.split()
    if len(words) >= 2:
        rest = _split_initials(" ".join(words[1:]))
        if _initials(rest):
            return {"family": words[0], "given": " ".join(rest)}
        tail = _split_initials(" ".join(words[:-1]))
        if not braced and _initials(tail) and len(words[-1]) > 2 and not words[-1].endswith("."):
            return {"family": words[-1], "given": " ".join(tail)}
    if braced or len(words) == 1:
        return {"literal": name} if braced or not name.isalpha() else {"family": name}
    # «Имя Фамилия»: частицы со строчной буквы перед фамилией (Ludwig van Beethoven)
    i = len(words) - 1
    while i > 1 and words[i - 1].lower() in _PARTICLES and words[i - 1][0].islower():
        i -= 1
    if i < len(words) - 1:
        return _with_particle(" ".join(words[i:]), " ".join(words[:i]))
    return {"family": " ".join(words[i:]), "given": " ".join(words[:i])}


def split_and(text: str) -> list[tuple[str, bool]]:
    """Список имён BibTeX: «A and {B and C} and D» → [(A, False), (B and C, True), (D, False)]; второе — имя было
    в фигурных скобках целиком."""
    pieces: list[str] = []
    depth, start = 0, 0
    s = str(text or "")
    i = 0
    while i < len(s):
        ch = s[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth = max(0, depth - 1)
        elif depth == 0 and s[i:i + 5].lower() == " and ":
            pieces.append(s[start:i])
            start = i + 5
            i += 5
            continue
        i += 1
    pieces.append(s[start:])
    result = []
    for part in pieces:
        part = part.strip()
        if not part:
            continue
        whole = part.startswith("{") and part.endswith("}") and _balanced_inner(part)
        result.append((part[1:-1] if whole else part, whole))
    return result


def _balanced_inner(text: str) -> bool:
    """Фигурные скобки «{…}» закрывают всё имя, а не «{A} {B}»."""
    depth = 0
    for i, ch in enumerate(text):
        depth += ch == "{"
        depth -= ch == "}"
        if depth == 0 and i < len(text) - 1:
            return False
    return depth == 0
