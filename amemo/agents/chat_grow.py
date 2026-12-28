"""An answer that is still being written (a20): the page shows it by whole pieces, a sentence, a point of a list or a
row of a table, never by letters. Only Claude Code tells its words as it writes; the other clients give the whole answer
at once, and it is one piece."""
from __future__ import annotations

import json
import re

from .. import private

# the end of a piece: a line, or a sentence whose last word has more than one letter («т.» goes on)
_END = re.compile(r"\n|(?:(?<=[^\W\d_]{2})|(?<=[)»”\"\d%]))[.!?…]+[»”\")\]]*(?=\s)")
# what is no piece yet: the number of a point («1.») and the first row of a table without the line under it
_BEGUN = re.compile(r"(?:^|\n)[ \t]*(?:\d+[.)]|[-*+])[ \t]*$|(?:^|\n)(?!\|)[^\n]*\n\|[^\n]*$|^\|[^\n]*$")


class Heard:
    """The output of Claude Code as it comes (stream-json with partial messages) → tell(all the text so far)."""

    def __init__(self, tell):
        self.tell, self.rest, self.text = tell, b"", ""

    def __call__(self, block: bytes) -> None:
        *lines, self.rest = (self.rest + block).split(b"\n")
        before = self.text
        for line in lines:
            try:
                event = json.loads(line)
                inner = event["event"] if event["type"] == "stream_event" else {}
                delta = inner["delta"] if inner.get("type") == "content_block_delta" else {}
            except (ValueError, KeyError, TypeError, RecursionError):
                continue
            if isinstance(delta, dict) and delta.get("type") == "text_delta" and isinstance(delta.get("text"), str):
                self.text += delta["text"]
        if self.text != before:
            self.tell(self.text)


def pieces(text: str, sources) -> str:
    """What can be shown of a reply that is not finished: whole pieces without its tail. A JSON object (the reply that
    only chooses the kind of the answer) shows nothing."""
    from . import chat

    if text.lstrip()[:1] in ("", "{", "`"):
        return ""
    text = chat._FOLLOWUP_BLOCK.sub("", chat._THEME_LINE.sub("", text))
    ends = [m.end() for m in _END.finditer(text)]
    while ends and _BEGUN.search(text[:ends[-1]].rstrip("\n")):
        ends.pop()
    text = private.strip(text[:ends[-1]]).strip() if ends else ""
    return "" if chat._broken(text) else chat.linked(text, sources)
