"""Правила заметок Каталиста (спецификация 2026-12-15-amemo-catalyst-review-design, раздел 3).

Заметка — о знаниях владельца: вывод из его записей, договорённость с ним, наблюдение о его материале, обычными
словами, одна мысль. Не о собственных ошибках, инструментах, вызовах, идентификаторах, форматах и смещениях: такие
уроки идут в служебную память (agents.lessons). problems() — коды нарушений, служба проверяет их при записи
(agents.memory.write) и при обходе — у заметок, записанных раньше (lessons.flag_existing). RULES — текст правил для
агента, REFUSALS — английский текст отказа по коду; оба дословно проверяют тесты.

placeholder() — причина связи-заглушка (раздел 4): одно слово или только слова вроде probe и test и числа; две
настоящие слова («Уточняет определение») — уже причина.
"""
from __future__ import annotations

import re

LABEL_MAX = 80
PER_PASS = 3
_CHECKS = (
    ("tool_name", re.compile(r"\bamemo_[a-z_]+", re.I)),
    ("record_id", re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
                             r"|\b(?:atm|ent|obj):[0-9a-z]", re.I)),
    ("escape", re.compile(r"\\[ntr]")),
    ("code", re.compile(r"`")),
    ("about_tools", re.compile(r"\boffsets?\b|смещени|\btool calls?\b|вызов\w*\s+инструмент|\bpayload\b|\bschema\b"
                               r"|\bjson\b", re.I)),
)
RULES = ("Notes rules. A note is about the owner's knowledge only: a conclusion from the owner's records, an "
         "agreement with the owner, or an observation about the owner's material. Never about your own mistakes, "
         "tools, calls, ids, formats or offsets. Write in the owner's language, in plain words, one thought per note. "
         "Title: a statement or a topic, at most 80 characters. No tool names, no record ids (link records instead), "
         "no \\n or \\t typed as text, no code or backticks. At most 3 notes per pass; none is a normal result. "
         "Lessons about how tools work go to amemo_keeper_lesson.")
REFUSALS = {
    "tool_name": "the note names a tool (amemo_...)",
    "record_id": "the note contains a record id; link the record instead",
    "escape": "the note contains \\n or \\t typed as text; write plain lines",
    "code": "the note contains code or backticks",
    "about_tools": "the note is about tools, offsets or formats, not about the owner's knowledge",
    "title_long": "the title is longer than 80 characters",
}
TAIL = " Notes are about the owner's knowledge; save lessons about tools with amemo_keeper_lesson."
LIMIT = "Refused: at most 3 notes per pass; none is a normal result."

PLACEHOLDER_WORDS = frozenset({"probe", "test", "testing", "dummy", "placeholder", "tbd", "todo", "foo", "xxx",
                               "проба", "тест", "заглушка", "пробный"})
PLACEHOLDER = ("Refused: the reason is a placeholder. Give one real sentence about what one "
               "thought gives the other; do not make probe or test calls, use dry_run.")


def problems(text: str, title: str | None = None) -> list[str]:
    """Коды нарушений заметки по порядку _CHECKS, затем title_long; пусто — заметка проходит."""
    out = [code for code, rx in _CHECKS if rx.search(text or "") or (title and rx.search(title))]
    if title is not None and len(title.strip()) > LABEL_MAX:
        out.append("title_long")
    return out


def refusal(codes: list[str]) -> str:
    """Английский текст отказа: причины одной строкой и куда девать урок."""
    return "Refused: " + "; ".join(REFUSALS[c] for c in codes) + "." + TAIL


def placeholder(reason: str | None) -> bool:
    """Причина-заглушка: одно слово или только слова-заглушки и числа."""
    words = re.findall(r"[^\W_]+", reason or "")
    return len(words) < 2 or all(w.lower() in PLACEHOLDER_WORDS or w.isdigit() for w in words)


# --- уроки служебной памяти (agents.lessons): техника работы, не текст записей ---

LESSON_MAX = 300
LESSONS_PER_RUN = 3
_QUOTES = re.compile(r"[«»\"“”„]")
LESSON_REFUSALS = {
    "record_id": "the lesson contains a record id",
    "escape": "the lesson contains \\n or \\t typed as text",
    "code": "the lesson contains code or backticks",
    "quote": "the lesson quotes text; lessons never carry words from records or sources",
    "too_long": "the lesson is longer than 300 characters",
}
LESSON_TAIL = " A lesson is one short sentence of your own about how a tool behaves, never text from a record."
LESSON_LIMIT = "Refused: at most 3 lessons per run."


def lesson_problems(text: str) -> list[str]:
    """Коды нарушений урока: то же, что у заметок, кроме имён инструментов (урок о них), плюс кавычки — цитаты из
    записей и источников в урок не попадают — и длина."""
    out = [code for code, rx in _CHECKS if code in ("record_id", "escape", "code") and rx.search(text or "")]
    if _QUOTES.search(text or ""):
        out.append("quote")
    if len((text or "").strip()) > LESSON_MAX:
        out.append("too_long")
    return out


def lesson_refusal(codes: list[str]) -> str:
    return "Refused: " + "; ".join(LESSON_REFUSALS[c] for c in codes) + "." + LESSON_TAIL
