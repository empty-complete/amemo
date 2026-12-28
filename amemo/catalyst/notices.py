"""What Catalyst has to say and the answer of the person (catalyst_notice, 0091): the offers to spend less (offers) and
the one message about the new defaults (0092, 0095). This computer only.

A row says which settings of maintenance_state it changes, from what and to what. The setting itself is the memory: an
answer changes only the values that still stand where the row found them, so what the person changed by hand stays.
Only numbers and settings are kept; the words are of the page.
"""
from __future__ import annotations

from datetime import timedelta

from psycopg.rows import dict_row

from .. import api
from ..maintenance import runs

DEFAULTS = "defaults"                    # the message about the new defaults; every other kind is an offer
PLENTY = "plenty"                        # the offer that takes the others back
# the names of the API and of a notice → the columns; the one place that may turn into SQL
SETTINGS = {"when": "run_when", "week_share": "week_share", "links_weekly": "links_weekly",
            "verify_budget": "verify_budget", "cards_model": "cards_model",
            "catalyst_verifies": "catalyst_verifies", "auto_merge": "auto_merge"}
WORDS = ("seen", "yes", "no", "later", "undo", "back")
SILENT = timedelta(days=30)              # after an answer
LATER = timedelta(days=7)
FOR_GOOD = timedelta(days=36500)         # after the second «Нет»


def holds(st: dict, values: dict) -> list[str]:
    """Which of these settings stand at these values; a setting that is gone from SETTINGS stands at none.
    st — runs.state."""
    return [name for name, value in values.items() if name in SETTINGS and st[SETTINGS[name]] == value]


def _rows(conn, where: str) -> list[dict]:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(f"SELECT * FROM catalyst_notice WHERE {where} ORDER BY created_at, id").fetchall()


def open_offers(conn) -> list[dict]:
    return [n for n in _rows(conn, "answered_at IS NULL") if n["kind"] != DEFAULTS]


def agreed(conn, st: dict) -> list[dict]:
    """The offers the person said «Да» to and that are still in force."""
    return [n for n in _rows(conn, "answer = 'yes'")
            if n["kind"] not in (DEFAULTS, PLENTY) and holds(st, n["new_value"])]


def listing(conn) -> dict:
    """The one open thing to say, or none, and what was agreed on («Договорились»)."""
    st = runs.state(conn)
    # the message waits for the first pass under the new rules: without an agent there is nothing to tell about
    said = [n for n in _rows(conn, "answered_at IS NULL") if n["kind"] == DEFAULTS
            and st["last_success"] and st["last_success"] > n["created_at"]]
    if not said and st["offers"]:
        said = [n for n in open_offers(conn) if holds(st, n["old_value"])]
    return {"open": _view(said[0]) if said else None, "agreed": [_view(n) for n in agreed(conn, st)]}


def _view(n: dict) -> dict:
    return {"id": str(n["id"]), "kind": n["kind"], "seen": n["seen_at"] is not None, "data": n["data"],
            "from": n["old_value"], "to": n["new_value"],
            "answered_at": n["answered_at"].isoformat() if n["answered_at"] else None}


def answer(conn, notice, word: str) -> None:
    """seen — it was on the screen. yes — do it; for the message only «Хорошо», it is read and no setting moves; after
    an undo it does it again. no and later — for an offer. undo — the old values are back: of an agreed offer, of the
    message at once. back — the answer is taken back with what it changed, and the question stands open again. An answer
    that is already there is not repeated."""
    with conn.transaction():
        with conn.cursor(row_factory=dict_row) as cur:
            n = cur.execute("SELECT * FROM catalyst_notice WHERE id = %s FOR UPDATE", (notice,)).fetchone()
        if n is None:
            raise api.Missing("no such notice")
        message = n["kind"] == DEFAULTS
        if message and word in ("no", "later"):
            raise api.BadRequest("this message is answered with yes or undo")
        if word == "seen":
            conn.execute("UPDATE catalyst_notice SET seen_at = coalesce(seen_at, now()) WHERE id = %s", (notice,))
        elif word == "yes" and n["answer"] != "yes":
            if not message or n["answer"]:
                _change(conn, n["old_value"], n["new_value"])
            _close(conn, n, "yes", SILENT)
        elif word == "undo" and (n["answer"] == "yes" or message and n["answer"] is None):
            _change(conn, n["new_value"], n["old_value"])
            if message:
                runs.ask_stop(conn)
            _close(conn, n, "no", _silence(conn, n))
        elif word == "no" and n["answer"] is None:
            _close(conn, n, "no", _silence(conn, n))
        elif word == "later" and n["answer"] is None:
            _close(conn, n, "later", LATER)
        elif word == "back" and n["answer"] is not None:
            _reopen(conn, n)


def _reopen(conn, n: dict) -> None:
    if conn.execute("SELECT 1 FROM catalyst_notice WHERE key = %s AND answered_at IS NULL", (n["key"],)).fetchone():
        raise api.Conflict("this question is asked anew already")
    # «Да» to an offer changed the settings, and so did the undo of the message; «Хорошо» and «Нет» changed nothing
    if n["kind"] == DEFAULTS:
        if n["answer"] == "no":
            _change(conn, n["old_value"], n["new_value"])
    elif n["answer"] == "yes":
        _change(conn, n["new_value"], n["old_value"])
    conn.execute("UPDATE catalyst_notice SET answer = NULL, answered_at = NULL, quiet_until = NULL WHERE id = %s",
                 (n["id"],))


def _silence(conn, n: dict) -> timedelta:
    before = conn.execute("SELECT 1 FROM catalyst_notice WHERE key = %s AND answer = 'no' AND id <> %s LIMIT 1",
                          (n["key"], n["id"])).fetchone()
    return FOR_GOOD if before else SILENT


def _close(conn, n: dict, word: str, quiet: timedelta) -> None:
    conn.execute("UPDATE catalyst_notice SET answer = %s, answered_at = now(), seen_at = coalesce(seen_at, now()), "
                 "quiet_until = now() + %s WHERE id = %s", (word, quiet, n["id"]))


def _change(conn, before: dict, after: dict) -> None:
    for name in holds(runs.state(conn), before):
        conn.execute(f"UPDATE maintenance_state SET {SETTINGS[name]} = %s WHERE id = 1", (after[name],))
