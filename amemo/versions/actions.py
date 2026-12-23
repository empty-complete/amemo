"""Actions about versions (plan part 3, (c)): update, merge, keep, own, send, different, undo, bulk."""
from __future__ import annotations

from .errors import not_ready


def _stub(name):
    def action(conn, ref, body, *, agent, store=None):
        raise not_ready(name)
    action.__name__ = name
    return action


merge_preview, merge, take, keep, own = (_stub(n) for n in ("merge_preview", "merge", "take", "keep", "own"))
send_preview, send, different = (_stub(n) for n in ("send_preview", "send", "different"))


def proposal_preview(conn, ref, item, *, agent, principal=None):
    raise not_ready("proposal_preview")


def proposal_answer(conn, ref, item, body, *, agent, principal=None):
    raise not_ready("proposal_answer")


def undo(conn, body, *, agent):
    raise not_ready("undo")


def crystal_apply(conn, crystal, body, *, agent, pool=None):
    raise not_ready("crystal_apply")
