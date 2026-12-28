"""What changed between two versions of a record, in a few words and without a model: the fields, and the pieces of the
text before and after with a little of what stands around them. The pass of Catalyst starts from it (maintenance.scan)
instead of reading the whole record again."""
from __future__ import annotations

from . import link_review

AROUND = 8                  # words on each side of a changed piece
PIECES = 6                  # pieces of a text, no more
LETTERS = 600               # letters of all pieces together, both sides
FIELDS = (("label", "title"), ("tags", "tags"), ("about", "about"), ("kind", "kind"), ("valid_from", "date"),
          ("valid_to", "date"), ("sources", "sources"), ("attachments", "files"), ("content", "content"))
TEXTS = ("body", "summary_plain", "description")


def of(old: dict, new: dict) -> dict:
    """{changed: [fields], was: [pieces], now: [pieces]}: was[i] became now[i], either may be empty. Private texts never
    come here (maintenance.scan leaves them out)."""
    changed = list(dict.fromkeys(
        name for field, name in FIELDS if (old.get(field) or None) != (new.get(field) or None)))
    before, after = _text(old), _text(new)
    if before == after:
        return {"changed": changed, "was": [], "now": []}
    was, now = [], []
    left = LETTERS
    for a, b in _gaps(before, after)[:PIECES]:
        for text, (start, end), out in ((before, a, was), (after, b, now)):
            piece = _around(text, start, end) if start < end else ""
            if len(piece) > left:
                piece = piece[:max(left - 1, 0)].rstrip() + "…" if left > 1 else ""
            left -= len(piece)
            out.append(piece)
        if left <= 1:
            break
    return {"changed": ["text", *changed], "was": was, "now": now}


def _text(payload: dict) -> str:
    """The text of a record as one string: every language of its body, then of its description, a paragraph each."""
    out = []
    title = payload.get("label") if isinstance(payload.get("label"), dict) else {}
    for field in TEXTS:
        value = payload.get(field)
        for lang, text in sorted((value if isinstance(value, dict) else {"": value}).items()):
            # a summary that only repeats the title is not a text of its own
            if isinstance(text, str) and text and not (field == "summary_plain" and text == title.get(lang)) \
                    and text not in out:
                out.append(text)
    return "\n\n".join(out)


def _gaps(before: str, after: str) -> list[tuple[tuple[int, int], tuple[int, int]]]:
    """The places that differ, in order: ((from, to) in before, (from, to) in after), whole words."""
    gaps = []
    at_before = at_after = 0
    for a, b, size in [*link_review._same(before, after), (len(before), len(after), 0)]:
        if a > at_before or b > at_after:
            gaps.append((_words(before, at_before, a), _words(after, at_after, b)))
        at_before, at_after = a + size, b + size
    merged: list = []
    for one, two in gaps:
        if merged and (one[0] <= merged[-1][0][1] or two[0] <= merged[-1][1][1]):
            (s1, e1), (s2, e2) = merged[-1]
            merged[-1] = ((s1, max(e1, one[1])), (s2, max(e2, two[1])))
        else:
            merged.append((one, two))
    return [g for g in merged if before[slice(*g[0])].strip() or after[slice(*g[1])].strip()]


def _words(text: str, start: int, end: int) -> tuple[int, int]:
    """The place widened to whole words; an empty place stays empty."""
    if start == end:
        return start, end
    while start > 0 and not text[start - 1].isspace() and not text[start].isspace():
        start -= 1
    while end < len(text) and not text[end - 1].isspace() and not text[end].isspace():
        end += 1
    return start, end


def _around(text: str, start: int, end: int) -> str:
    """The piece with AROUND words before and after it, in one line."""
    left, right = text[:start].split()[-AROUND:], text[end:].split()[:AROUND]
    return " ".join([*left, *text[start:end].split(), *right])
