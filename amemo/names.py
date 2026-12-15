"""Названия записей для поиска дубликатов (спецификация 2026-12-15-amemo-duplicates-design, разд. «Что считается
дубликатом»; план 2026-12-15-amemo-duplicates, решение 2): приведение, ключи таблицы record_name и признаки 1–3.

Приведение (norm): NFKC, casefold, «ё» → «е», любой знак, который не буква и не цифра, — пробел, пробелы схлопнуты.
Названия записи — label на всех языках; другие названия — aliases.

Признаки пары тел одного вида (rule), от сильного к слабому:
- same_name — приведённые названия совпали;
- other_name — название одной совпало с другим названием другой (другие названия между собой не сравниваются);
- initials — только у вида naming person: общее слово от 2 знаков (фамилия), остальные слова совместимы по порядку
  (одна первая буква и одно из слов — инициал, или слова равны); пустой остаток совместим. Имена — до NAME_WORDS слов.
Признак 4 (смысл) здесь не считается: его предлагает Каталист (duplicates.propose).
"""
from __future__ import annotations

import unicodedata

NAME_WORDS = 4          # у имени не больше слов: длинная подпись — не имя, признак 3 к ней не применяется
RULES = ("same_name", "other_name", "initials")


def norm(text: str) -> str:
    """Название для сравнения: регистр, «ё», знаки препинания и пробелы не различаются."""
    text = unicodedata.normalize("NFKC", text).casefold().replace("ё", "е")
    # знаки-диакритики (категория M) — часть слова: деванагари, арабское письмо не распадаются на части (L2 рецензии)
    text = "".join(ch if unicodedata.category(ch)[0] in "LNM" else " " for ch in text)
    return " ".join(text.split())


def labels(payload: dict) -> list[str]:
    """Приведённые названия тела на всех языках, без пустых и повторов."""
    label = payload.get("label")
    values = label.values() if isinstance(label, dict) else []
    return [n for n in dict.fromkeys(norm(v) for v in values if isinstance(v, str)) if n]


def aliases(payload: dict) -> list[str]:
    """Приведённые другие названия тела, без пустых и повторов."""
    return [n for n in dict.fromkeys(norm(a) for a in payload.get("aliases") or [] if isinstance(a, str)) if n]


def keys(payload: dict) -> set[str]:
    """Ключи record_name: n:<название целиком> — у названий и других названий; w:<слово> — слова от 2 знаков у имён
    до NAME_WORDS слов: по ним находятся кандидаты признака 3."""
    out: set[str] = set()
    for name in labels(payload) + aliases(payload):
        out.add(f"n:{name}")
        words = name.split()
        if len(words) <= NAME_WORDS:
            out.update(f"w:{w}" for w in words if len(w) >= 2)
    return out


def _compatible(rest_a: list[str], rest_b: list[str]) -> bool:
    for x, y in zip(rest_a, rest_b):
        if x[0] != y[0] or (len(x) > 1 and len(y) > 1 and x != y):
            return False
    return True


def same_person(a: str, b: str) -> bool:
    """Признак 3 для двух приведённых имён: общее слово от 2 знаков (фамилия) и совместимые остальные слова."""
    wa, wb = a.split(), b.split()
    if not wa or not wb or len(wa) > NAME_WORDS or len(wb) > NAME_WORDS:
        return False
    for surname in sorted({w for w in wa if len(w) >= 2} & {w for w in wb if len(w) >= 2}):
        rest_a, rest_b = list(wa), list(wb)
        rest_a.remove(surname)
        rest_b.remove(surname)
        if _compatible(rest_a, rest_b):
            return True
    return False


def rule(a: dict, b: dict, naming: str) -> str | None:
    """Самый сильный признак пары тел одного вида: same_name, other_name, initials или None (не дубликат)."""
    if naming not in ("thing", "person"):
        return None
    la, lb = labels(a), labels(b)
    if set(la) & set(lb):
        return "same_name"
    if set(la) & set(aliases(b)) or set(lb) & set(aliases(a)):
        return "other_name"
    if naming == "person" and any(same_person(x, y) for x in la for y in lb):
        return "initials"
    return None
