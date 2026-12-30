"""Mechanical title of a captured thought — the same rules as web/src/features/write/title.ts (spec
2026-12-08-amemo-ux-overhaul-design, part 1 «Запись», «Заголовок записи»). No AI: the keeper may later propose a
better title (enrichment op clarify with field label), applied only after the owner accepts it.

1. An explicit title: a first line starting with `# `, or a first line followed by a blank line.
2. Otherwise the first sentence of the first line (up to . ! ? … before a space or the end); a question keeps its ?.
3. @[[Name]] / @Name → Name, [[Label|text]] → text, [[Label]] / +[[Label]] → Label, #tag → tag, a URL → its domain,
   Markdown markers removed, whitespace collapsed. Remove / \\ # ^ [ ] | and colons except those between digits.
4. At most TITLE_MAX characters, cut at a word boundary with «…»; no trailing . , ; :
5. Nothing left (only a file or a link) — the file name (fallback) or the link's domain."""
from __future__ import annotations

import re

TITLE_MAX = 80                         # amemo/check/level1.py LABEL_MAX

_URL = re.compile(r"\bhttps?://([^\s/?#]+)\S*?(?=[.,;:!?…)\]»\"']*(?:\s|$))", re.IGNORECASE)
_LINK = r"\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]"
_WORD = r"[^\W_](?:[\w.-]*[^\W_])?"
_STEPS = [
    (re.compile(r"(?<!\S)[@+]" + _LINK), lambda m: (m[2] or "").strip() or m[1].strip()),
    (re.compile(_LINK), lambda m: (m[2] or "").strip() or m[1].strip()),
    (re.compile(r"(?<!\S)@(" + _WORD + ")"), r"\1"),
    (re.compile(r"(?<!\S)#(?=[\d_-]*[^\W\d_])([\w-]+)"), r"\1"),
    (re.compile(r"^\s*#{1,6}\s+"), ""),
    (re.compile(r"^\s*(?:>\s*)+"), ""),
    (re.compile(r"^\s*[-*]\s+"), ""),
    (re.compile(r"\*\*|__"), ""),
    (re.compile(r"(?:(?<=[\s(])|(?<![\s\S]))[*_]+(?=\S)"), ""),
    (re.compile(r"(?<=\S)[*_]+(?=[\s.,;:!?…)]|$)"), ""),
    (re.compile(r"(?<!\d):|:(?!\d)|[/\\#^\[\]|]"), " "),
    (re.compile(r"\s+"), " "),
    (re.compile(r"\s+(?=[.,;!?…])"), ""),
]


def _domain(host: str) -> str:
    return re.sub(r"^www\.", "", host, flags=re.IGNORECASE)


def _clean(line: str) -> str:
    line = _URL.sub(lambda m: _domain(m[1]), line)
    for pattern, repl in _STEPS:
        line = pattern.sub(repl, line)
    return line.strip()


def _first_sentence(line: str) -> str:
    m = re.search(r"[.!?…]+(?=\s|$)", line)
    if not m:
        return line
    return line[:m.start()] + ("?" if "?" in m[0] else "")


def _trim_tail(s: str) -> str:
    return re.sub(r"[\s.,;:]+$", "", s)


def _fit(title: str) -> str:
    if len(title) <= TITLE_MAX:
        return title
    room = title[:TITLE_MAX - 1]
    space = max(room.rfind(" "), room.rfind("\t"), room.rfind("\n"))
    return _trim_tail(room[:space] if space > TITLE_MAX / 2 else room) + "…"


def _title(text: str, fallback: str, *, legacy: bool) -> str:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").strip().split("\n")
    first = lines[0]
    explicit = bool(re.match(r"#{1,6}\s+\S", first)) or (len(lines) > 1 and not lines[1].strip())
    plain = _clean(first)
    if legacy:
        # Only colons between digits survived cleanup. They used to be word breaks when fitting the title.
        plain = plain.replace(":", " ")
    title = _fit(_trim_tail(plain if explicit else _first_sentence(plain)))
    if title:
        return title
    found = _URL.search(text)
    return _fit(_trim_tail(_clean(fallback))) or (_domain(found[1]) if found else "")


def title_of(text: str, fallback: str = "") -> str:
    """The title of a captured thought; the body always keeps the full text."""
    return _title(text, fallback, legacy=False)


def made_from(label: object, text: str) -> bool:
    """Recognise automatic titles written here or by a member still using the old colon rule."""
    return isinstance(label, str) and (
        label == title_of(text) or (":" in text and label == _title(text, "", legacy=True)))
