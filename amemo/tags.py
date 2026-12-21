"""Tags across records: the name rule, rewriting one tag in a record, and renaming or merging a tag in every record
of the personal crystals (spec 2026-12-21-amemo-tag-management-design).

A tag is the exact NFC string in payload.tags of a record's current revision; there is no tag table. Two spellings
are two tags. «The same name» ignores case and Unicode form: fold(). A new name must be what the editor reads as
#tag (letters, digits, _ and -, at least one letter, at most NAME_MAX characters); an existing tag may break that
rule (tags imported from Obsidian hold / and spaces) and still be a merge target.

rewrite() changes one record body: the tag in tags, #tag in the texts (outside code, [[…]], Markdown links and
addresses) and a title built mechanically from the text. It never touches codes, aliases or anything else."""
from __future__ import annotations

import copy
import re
import unicodedata

from . import titles
from .migrate import obsidian

NAME_MAX = 80
TEXTS = ("body", "summary_plain", "description")
_NAME = re.compile(r"(?=[\d_-]*[^\W\d_])[\w-]+")        # as web/src/features/write/tokens.ts and drafts._TAG
_SEGMENT = re.compile(r"[\w/-]")


class TagError(ValueError):
    """code: not_found, exists (target — {tag, count} of the tag that already has the name) or invalid."""

    def __init__(self, message: str, *, code: str, target: dict | None = None):
        super().__init__(message)
        self.code = code
        self.target = target


def clean(name) -> str:
    """A typed name: # at the start and spaces at the edges removed, NFC."""
    if not isinstance(name, str):
        raise TagError("a tag name must be a string", code="invalid")
    return unicodedata.normalize("NFC", name.strip().lstrip("#").strip())


def fold(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def valid(name: str) -> bool:
    return len(name) <= NAME_MAX and _NAME.fullmatch(name) is not None


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def _hashtags(text: str):
    """(start, end) of every #segment in text outside code, links and addresses: # at the start or after a space,
    then letters, digits, _, -, / and the combining marks after them (text typed in NFD stays whole)."""
    hidden = obsidian.blanked(text)
    i = 0
    while True:
        i = hidden.find("#", i)
        if i < 0:
            return
        if i == 0 or text[i - 1].isspace():
            j = i + 1
            while j < len(text) and hidden[j] == text[j] and (
                    _SEGMENT.match(text[j]) or (j > i + 1 and unicodedata.combining(text[j]))):
                j += 1
            if j > i + 1:
                yield i + 1, j
            i = j
        else:
            i += 1


def _rewrite_text(text: str, source: str, target: str, own: set[str]) -> str:
    wanted = fold(source)
    places = []
    for start, end in _hashtags(text):
        segment = text[start:end]
        if fold(segment) == wanted:
            places.append((start, end))
        elif "/" in segment:
            head = segment.split("/", 1)[0]
            if fold(head) == wanted and fold(segment) not in own:
                places.append((start, start + len(head)))
    for start, end in reversed(places):
        text = text[:start] + target + text[end:]
    return text


def _map_text(value, change):
    if isinstance(value, str):
        return change(value)
    if isinstance(value, dict):
        return {lang: change(v) if isinstance(v, str) else v for lang, v in value.items()}
    return value


def rewrite(payload: dict, source: str, target: str) -> dict:
    """The record body with the tag source renamed to target (see the module text); the input is not changed."""
    out = copy.deepcopy(payload)
    source = _nfc(source)
    before = payload.get("tags")
    if isinstance(before, list):
        tags = []
        for t in before:
            value = target if isinstance(t, str) and _nfc(t) == source else t
            if value == target and target in tags:
                continue
            tags.append(value)
        out["tags"] = tags
    own = {fold(t) for t in before or [] if isinstance(t, str)}

    def change(text):
        return _rewrite_text(text, source, target, own)

    old_label = payload.get("label") if isinstance(payload.get("label"), dict) else {}
    new_label = dict(old_label)
    old_body, new_body = payload.get("body"), None
    for field in TEXTS:
        if field in out:
            out[field] = _map_text(out[field], change)
    new_body = out.get("body")
    if isinstance(old_body, dict) and isinstance(new_body, dict):
        for lang, text in old_body.items():
            if isinstance(text, str) and isinstance(old_label.get(lang), str) \
                    and old_label[lang] == titles.title_of(text) and new_body.get(lang) != text:
                new_label[lang] = titles.title_of(new_body[lang])
    if new_label != old_label:
        out["label"] = new_label
        summary = payload.get("summary_plain")
        if isinstance(summary, dict):
            out["summary_plain"] = {
                lang: new_label[lang] if lang in new_label and v == old_label.get(lang) else out["summary_plain"][lang]
                for lang, v in summary.items()}
    return out
