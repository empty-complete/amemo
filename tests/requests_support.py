"""Notes with requests for the tests of Catalyst: a note typed in the editor and a model that is a function."""
import json
import uuid
from datetime import timedelta

from amemo import api, records, titles
from amemo.catalyst import requests

OWNER = "person:ann"


class Model:
    """Answers with the acts that acts(note, data) names for each note of DATA; seen keeps every DATA."""

    def __init__(self, acts=lambda note, data: []):
        self.acts, self.seen = acts, []

    def __call__(self, prompt, items):
        data = json.loads(prompt.rsplit("\nDATA\n", 1)[1])
        assert items == len(data["notes"])
        self.seen.append(data)
        return json.dumps({"notes": [{"n": n["n"], "acts": self.acts(n, data)} for n in data["notes"]]})


def say(do, words, cut=True, **more):
    return {"do": do, "say": words, "cut": cut, **more}


def named(data, name, group="records", field="title"):
    return next(one["id"] for one in data[group] if one[field] == name)


def body(text, **more):
    title = {"ru": titles.title_of(text)}
    return {"kind": "note", "label": title, "summary_plain": title, "body": {"ru": text}, "codes": [],
            "basis": "author", **more}


def write(conn, store, text, *, record=None, agent=OWNER, typed=True, crystal=None, pasted=None, **more):
    """A note as the editor saves it, or a new text of it; the id of the record."""
    old = {}
    if record is not None:
        n, old = conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
        more = {**old, **more}
    fresh = body(text)
    words = {field: fresh[field] for field in ("label", "summary_plain", "body")}
    proposal = {"target": "atom", "payload": {**fresh, **more, **words}}
    if record is not None:
        proposal |= {"record_id": str(record), "base_revision": n}
    done = api.submit(conn, store, None, agent=agent, proposals=[proposal], typed=typed, crystal=crystal,
                      pasted=pasted)
    return uuid.UUID(done["records"][0]["record_id"])


def make(conn, kind, name, crystal=None, **more):
    """A record of the vault that asks for nothing: it was there before."""
    done = records.commit(conn, [records.Item("atom", {"kind": kind, "label": {"ru": name}, **more},
                                              status="verified")], agent=OWNER, crystal=crystal)
    return done.revisions[0].record_id


def head(conn, record):
    n, payload = conn.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    return n, payload


def text(conn, record):
    return head(conn, record)[1]["body"]["ru"]


def read(conn, model, **more):
    return requests.work(conn, OWNER, model, **more)


def package(conn, record):
    """His last package at the record and what it says about it."""
    changeset, report = conn.execute("SELECT c.id, c.check_report FROM note_read t JOIN changeset c "
                                     "ON c.id = t.changeset WHERE t.record = %s", (record,)).fetchone()
    return changeset, report["records"][0]


def links(conn, record):
    return {row[0] for row in conn.execute("SELECT dst_atom FROM link WHERE src_atom = %s AND retired_at IS NULL "
                                           "AND rel = 'see_also'", (record,))}


def open_marks(conn, record=None):
    return conn.execute("SELECT kind, word, name, by FROM note_mark WHERE closed_at IS NULL "
                        "AND (%(record)s::uuid IS NULL OR record = %(record)s) ORDER BY id",
                        {"record": record}).fetchall()


def settle_time(monkeypatch):
    """A package without the mark of typing is judged at once, not after ten seconds."""
    monkeypatch.setattr(requests, "SETTLED", timedelta(seconds=-1))
