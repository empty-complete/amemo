"""What the person adds to a kind out of the box: a starting text of their own and further text properties.

The name and the lines such a kind came with stay as they are. The additions lie in `meta` under one key, by the code of
the kind, and are laid over the shipped template where it is read (forms.views):

    {"decision": {"start": {"ru": "## Решили"},
                  "properties": [{"property": "srochnost", "label": {"ru": "Срочность"}}]}}

No pack and no schema of a crystal changes, so an update keeps them, and an exchange never carries them: they are in
the backups of this computer and nowhere else. A starting text that is there but empty means «no text, on purpose».
An own kind has no entry here: everything of it lies in its template (amemo/mine.py).
"""
from __future__ import annotations

from collections.abc import Callable

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, db, forms, mine, team_kinds, visibility
from .ontology import artifact, own

KEY = "kind_pages"
BODY_KEYS = frozenset({"start", "added", "stamp"})


def shipped(conn: psycopg.Connection) -> Callable[[dict, str], bool]:
    """A test for a definition of a crystal and its origin: does it come from amemo or from an installed pack?"""
    packed = dict(conn.execute("SELECT code, origin FROM concept WHERE scheme = 'kind' "
                               "AND origin NOT IN ('mine', 'agent', '@snapshot')").fetchall())
    return lambda concept, origin: artifact.shipped_kind(concept) or packed.get(concept["code"]) == origin


def over(conn: psycopg.Connection, crystal) -> dict[str, dict]:
    """The additions that act in this crystal, by the code of the kind. In a copy of a cloud and on a team server the
    kind of the server acts alone. A call that may not read the main crystal gets the shipped kinds: this text is the
    person's own."""
    seen = visibility.current()
    if crystals.as_id(crystal) not in own.homes(conn) or (seen is not None and crystals.main_id(conn) not in seen):
        return {}
    return _pages(conn)


def _pages(conn: psycopg.Connection) -> dict[str, dict]:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (KEY,)).fetchone()
    return row[0] if row else {}


def put(conn: psycopg.Connection, code: str, body, *, agent: str) -> dict:
    """TemplateView of the library after the change. body: start (absent — as it is, null — none), added (the whole
    list, absent — as it is), stamp — the one of the view the change was made from."""
    db.require_autocommit(conn)
    mine._person(agent, "changes")
    if not isinstance(body, dict) or set(body) - BODY_KEYS or not isinstance(body.get("stamp"), str):
        raise mine.MineError("start, added and the stamp of the view are expected", code="invalid")
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
        view, plain = (_view(conn, code, pages=pages) for pages in (True, False))
        if view["stamp"] != body["stamp"]:
            raise mine.MineError(f"the kind {code} was changed after it was read: read it again", code="changed")
        issues: list[dict] = []
        entry = dict(_pages(conn).get(code, {}))
        if "start" in body:
            entry["start"] = mine.start_text(body["start"], issues, code)
            if entry["start"] and (code == team_kinds.DEVIATION or view["body"] == "none"):
                issues.append(mine._issue(code, "start", "a record of this kind has no text field"))
        if "added" in body:
            entry["properties"] = _properties(code, plain, body["added"], issues)
        if issues:
            raise mine.MineError(f"kind {code}: the change did not pass the check ({len(issues)})", code="invalid",
                                 issues=issues)
        if entry.get("start") == plain.get("start", {}):
            del entry["start"]
        if not entry.get("properties"):
            entry.pop("properties", None)
        if entry:
            conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) "
                         "DO UPDATE SET value = meta.value || excluded.value", (KEY, Jsonb({code: entry})))
        else:
            conn.execute("UPDATE meta SET value = value - %s::text WHERE key = %s", (code, KEY))
        return _view(conn, code)


def _view(conn: psycopg.Connection, code: str, *, pages: bool = True) -> dict:
    found = forms.views(conn, code=code, library=True, pages=pages)
    if not found:
        raise mine.MineError(f"no kind {code}", code="not_found")
    if "added" not in found[0]:
        raise mine.MineError(f"the kind {code} is not out of the box: its own template holds its text and lines",
                             code="exists")
    return found[0]


def _properties(code: str, plain: dict, added, issues: list[dict]) -> list[dict]:
    """The added lines, each with a code no line of the kind has."""
    if not isinstance(added, list):
        issues.append(mine._issue(code, "added", "a list of properties is expected"))
        return []
    out: list[dict] = []
    for i, line in enumerate(added):
        at = f"added[{i}]"
        if not isinstance(line, dict) or set(line) != {"property", "label"}:
            issues.append(mine._issue(code, at, "{property, label} is expected"))
            continue
        name = line["property"]
        if not isinstance(name, str) or not mine.CODE.fullmatch(name):
            issues.append(mine._issue(code, f"{at}.property", "Latin letters, digits and _, starting with a letter, "
                                                              "2–64 characters"))
        elif forms.has_property(plain["form"], name) or any(p["property"] == name for p in out):
            issues.append(mine._issue(code, f"{at}.property", f"the kind has the property {name} already"))
        else:
            out.append({"property": name, "label": mine.name_text(line["label"], f"{at}.label", issues, code)})
    return out
