"""List prices, only to weigh runs against each other and to tell the person what their own key has cost.

US dollars per million tokens, which is also millionths of a dollar per token, checked 2026-12-27 on the public pages
https://platform.claude.com/docs/en/about-claude/pricing and https://developers.openai.com/api/docs/pricing (standard
tier). A model that is not here has no weight: nothing is guessed. The connections a job may use and their
reservations keep their own table (tariffs).
"""
from __future__ import annotations

from datetime import date

from ..maintenance import attest

CHECKED = date(2026, 12, 27)
# model -> input, written to the cache, the same for an hour, read from the cache, output
LIST = {
    "claude-fable-5-2": (8, 10, 16, 0.2, 40),
    "claude-opus-5-6": (4, 5, 8, 0.2, 20), "claude-opus-5-5": (4, 5, 8, 0.2, 20),
    "claude-opus-5": (5, 6.25, 10, 0.5, 25),
    "claude-sonnet-5-6": (2, 2.5, 4, 0.1, 10), "claude-sonnet-5-5": (2, 2.5, 4, 0.1, 10),
    "claude-sonnet-5": (2, 2.5, 4, 0.2, 10),
    "claude-haiku-4-5": (1, 1.25, 2, 0.1, 5),
    "gpt-6.3-astra": (8, 10, 20, 0.4, 40), "gpt-6.2-astra": (8, 10, 20, 0.4, 40),
    "gpt-6-astra": (10, 12.5, 25, 1, 50),
    "gpt-6.2-sol": (2, 2.5, 5, 0.1, 10), "gpt-6.1-sol": (2, 2.5, 5, 0.1, 10), "gpt-6-sol": (2, 2.5, 5, 0.2, 10),
    "gpt-6.1-terra": (1, 1.25, 2.5, 0.05, 5), "gpt-6-luna": (0.1, 0.125, 0.25, 0.01, 0.5),
    "gpt-5.6-sol": (5, 6.25, 12.5, 0.5, 30), "gpt-5.6-terra": (2, 2.5, 5, 0.2, 12),
    "gpt-5.6-luna": (0.2, 0.25, 0.5, 0.02, 1.2),
    # no price of its own for a write: it is input
    "gpt-5.5": (5, 5, 5, 0.5, 30), "gpt-5.4": (2.5, 2.5, 2.5, 0.25, 15), "gpt-5.4-mini": (0.75, 0.75, 0.75, 0.075, 4.5),
    "gpt-5.3-codex": (1.75, 1.75, 1.75, 0.175, 14),
}


def weight(used, model: str | None) -> int | None:
    """Millionths of a dollar at list price for executors.Usage; None without a price or without the counts. Claude
    Code names the list price of its run itself: that number is taken as it is."""
    if used is None:
        return None
    if used.listed is not None:
        return used.listed
    row = LIST.get(attest.family((model or "").rpartition("/")[2]))        # OpenCode writes openai/gpt-5.4
    if row is None or used.input is None or used.output is None:
        return None
    fresh, write, hour, read, out = row
    written = used.cache_write or 0
    kept = min(used.hour or 0, written)
    return round(used.input * fresh + (written - kept) * write + kept * hour + (used.cache_read or 0) * read
                 + used.output * out)
