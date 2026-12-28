"""The words of a request inside a note (amemo/catalyst/requests.py): where they stand, whether they are new and how
they leave the text. Pure functions: no model, no database, no file but the list of request words.

A sentence that is nothing but a request goes whole; a request at the end of a sentence goes with its comma. Anywhere
else the words stay, and so does a note that is only a request: Catalyst empties no note."""
from __future__ import annotations

import difflib
import json
import re
from collections.abc import Iterable
from functools import cache
from pathlib import Path

from ..migrate import obsidian

Span = tuple[int, int]

JOINING = frozenset("и а еще также потом пожалуйста каталист and also then please catalyst".split())
SHORT = frozenset("рис стр ул им mr no".split())      # «рис. 3» goes on; so does a single letter: «т. д.», «А. Белова»
WORD = re.compile(r"\w+")
MARK = re.compile(r"[.!?…]+[»”\"')\]]*(?=\s|$)")
END = re.compile(r"\s*[.!?…]*[»”\"')\]]*[.!?…]*\s*$")
POINT = re.compile(r"\s*(?:#{1,6}\s+|(?:[-*+•]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?")
BREAK = re.compile(r"[,;]|\s+[–—-](?=\s)")
RUN = 3                                               # words in a row that show the rest of a changed piece
QUOTES = re.compile(r"«[^»]*»|“[^”\n]*”|„[^“”\n]*[“”]|\"[^\"\n]*\"|^[ \t]*>[^\n]*$", re.M)
PAIRS = ("«»", "“”", "()", "[]")


def plain(text: str) -> str:
    return " ".join(text.casefold().replace("ё", "е").split())


# --- request words: they decide only when a note is read, never what is done ---

@cache
def _asks() -> re.Pattern:
    words = json.loads(Path(__file__).with_name("request_words.json").read_text("utf-8"))
    return re.compile(r"(?<!\w)(?:" + "|".join(re.escape(w) for group in words.values() for w in group) + ")")


def asks(text: str) -> bool:
    return bool(_asks().search(text.casefold().replace("ё", "е")))


# --- places ---

def quoted(text: str) -> list[Span]:
    """Quotations, lines with «>», code, [[links]] and addresses: what stands there is not said to anybody."""
    out = [m.span() for m in QUOTES.finditer(text)]
    blank = obsidian.blanked(text)
    out += [m.span() for m in re.finditer(r"\S+", text) if any(
        blank[i] != text[i] for i in range(*m.span()))]
    return sorted(out)


def outside(span: Span, places: list[Span], text: str) -> str:
    """The words of the span that lie in none of the places."""
    start, end = span
    out, at = [], start
    for a, b in sorted(places):
        if b <= at or a >= end:
            continue
        out.append(text[at:max(a, at)])
        at = max(at, min(b, end))
    return " ".join([*out, text[at:end]]).strip()


def joined(places: Iterable[Span]) -> list[Span]:
    """The places in order, those that lie over each other as one."""
    out: list[Span] = []
    for start, end in sorted(places):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(end, out[-1][1]))
        else:
            out.append((start, end))
    return out


def still(text: str, pieces: Iterable[str]) -> list[Span]:
    """Where pieces of an earlier text stand in this one: whole, or what is left of a piece that was changed, RUN of
    its words in a row or more."""
    found = list(WORD.finditer(text))
    mine = [m.group().casefold() for m in found]
    out: list[Span] = []
    for piece in pieces:
        if not piece.strip():
            continue
        whole = [m.span() for m in re.finditer(re.escape(piece), text)]
        if not whole:
            theirs = [w.casefold() for w in WORD.findall(piece)]
            runs = {tuple(theirs[i:i + RUN]) for i in range(len(theirs) - RUN + 1)}
            whole = [(found[i].start(), found[i + RUN - 1].end()) for i in range(len(mine) - RUN + 1)
                     if tuple(mine[i:i + RUN]) in runs]
        out += whole
    return joined(out)


def new_places(text: str, olds: Iterable[str]) -> frozenset[Span]:
    """The words of the text that stand in none of the old texts, aligned word by word."""
    found = list(WORD.finditer(text))
    mine = [m.group() for m in found]
    kept: set[int] = set()
    for old in olds:
        theirs = WORD.findall(old)
        limit = min(len(mine), len(theirs))
        head = next((i for i in range(limit) if mine[i] != theirs[i]), limit)
        limit -= head
        tail = next((i for i in range(limit) if mine[-1 - i] != theirs[-1 - i]), limit)
        kept.update(range(head), range(len(mine) - tail, len(mine)))
        # an edit is local: only what lies between the common beginning and the common end is aligned
        for _i, j, size in difflib.SequenceMatcher(None, theirs[head:len(theirs) - tail], mine[head:len(mine) - tail],
                                                   autojunk=False).get_matching_blocks():
            kept.update(range(head + j, head + j + size))
    return frozenset(m.span() for i, m in enumerate(found) if i not in kept)


def is_new(span: Span, text: str, new: frozenset[Span], olds: Iterable[str]) -> bool:
    """The span was written since the old texts: something of it is new («поставь тег» may have stood there for another
    tag), and these very words stood in none of them (a sentence moved to another place is no new request)."""
    start, end = span
    words = [m.span() for m in WORD.finditer(text, start, end)]
    words = [w for w in words if w[1] - w[0] >= 3] or words
    said = re.compile(rf"(?<!\w){re.escape(plain(text[start:end]))}(?!\w)")
    return not new.isdisjoint(words) and not any(said.search(plain(old)) for old in olds)


def sentences(text: str) -> list[Span]:
    """Every sentence with its closing mark, in order; a line break always ends one."""
    out: list[Span] = []
    at = 0
    for line in text.split("\n"):
        out += _in_line(line, at)
        at += len(line) + 1
    return out


def _in_line(line: str, at: int) -> list[Span]:
    start, stop = POINT.match(line).end(), len(line.rstrip())
    out = []
    for m in MARK.finditer(line, start, stop):
        if m.end() < stop and m.group() == "." and _short(line[start:m.start()]):
            continue
        out.append((at + start, at + m.end()))
        start = m.end() + len(line[m.end():stop]) - len(line[m.end():stop].lstrip())
    if start < stop:
        out.append((at + start, at + stop))
    return out


def _short(before: str) -> bool:
    last = re.split(r"[\s.(«“\"]", before)[-1].casefold()
    return last in SHORT or len(last) == 1 and last.isalpha()


# --- cutting ---

def cut(text: str, spans: list[Span]) -> tuple[str, list[Span]]:
    """The text without the requests in spans and the pieces taken out of it, as places of the old text. Whatever is
    left stands letter for letter; no piece — the text stays as it is."""
    spans = sorted((a, b) for a, b in spans if a < b)
    gone: list[Span] = []
    lines: list[Span] = []                               # lines that go whole, without their line break
    at = 0
    for line in text.split("\n"):
        stop = at + len(line)
        if any(a < stop and b > at for a, b in spans) and not line.lstrip().startswith("|"):
            took = _cut_line(text, _in_line(line, at), spans)
            if took is None:
                lines.append((at, stop))
            else:
                gone += took
        at = stop + 1
    gone += _whole_lines(text, lines)
    out, at = [], 0
    for a, b in sorted(gone):
        out.append(text[at:a])
        at = b
    out.append(text[at:])
    left = "".join(out)
    if not gone or not WORD.search(left):
        return text, []
    return left, sorted(gone)


def _cut_line(text: str, found: list[Span], spans: list[Span]) -> list[Span] | None:
    """The pieces to take out of one line; None — nothing of it is left."""
    whole = [_whole(text, s, spans) for s in found]
    if all(whole):
        return None
    out: list[Span] = []
    kept = None                                          # the end of the last sentence that stays
    for i, (start, end) in enumerate(found):
        if whole[i]:
            out.append((kept, end) if kept is not None else (start, found[i + 1][0]))
            kept = end if kept is not None else None
        else:
            if tail := _tail(text, (start, end), spans):
                out.append(tail)
            kept = end
    return out


def _rest(text: str, place: Span, spans: list[Span]) -> list[str]:
    """Words of the place that are neither in a span nor joining words."""
    words = WORD.findall(outside(place, spans, text))
    return [w for w in words if w.casefold().replace("ё", "е") not in JOINING]


def _inside(place: Span, spans: list[Span]) -> list[Span]:
    return [s for s in spans if s[0] < place[1] and s[1] > place[0]]


def _balanced(piece: str) -> bool:
    return all(piece.count(a) == piece.count(b) for a, b in PAIRS) and not any(piece.count(c) % 2 for c in "*_`\"")


def _whole(text: str, sentence: Span, spans: list[Span]) -> bool:
    return bool(_inside(sentence, spans)) and not _rest(text, sentence, spans) and _balanced(text[slice(*sentence)])


def _tail(text: str, sentence: Span, spans: list[Span]) -> Span | None:
    """The end of the sentence from a comma or a dash on, when it is nothing but requests. A question mark belongs to
    the request, so such a sentence stays."""
    start, end = sentence
    last = max((min(b, end) for _a, b in _inside(sentence, spans)), default=start)
    stop = max(start + END.search(text[start:end]).start(), len(text[:last].rstrip(" .!?…")))
    if "?" in text[stop:end]:
        return None
    for m in BREAK.finditer(text, start, stop):
        if any(a <= m.start() < b for a, b in spans):
            continue
        piece = (m.start(), stop)
        if _inside(piece, spans) and not _rest(text, piece, spans) and _balanced(text[slice(*piece)]):
            return piece
    return None


def _whole_lines(text: str, lines: list[Span]) -> list[Span]:
    """Emptied lines leave with their line breaks, and of the two empty lines around them one stays."""
    out: list[Span] = []
    for start, stop in lines:
        if out and out[-1][1] == start:                  # the line right after one that goes
            start = out.pop()[0]
        after = stop + 1
        if start == 0 or text[:start].endswith("\n\n"):
            while text[after:after + 1] == "\n":
                after += 1
        if not text[stop:].strip():                      # nothing after it: the empty lines before it go instead
            start, after = len(text[:start].rstrip("\n")), stop
            while out and out[-1][1] >= start:
                start = len(text[:out.pop()[0]].rstrip("\n"))
        out.append((start, after))
    return out
