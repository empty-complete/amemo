"""The versions of one record on the stand: the routes of the app a person clicks, and what every scenario checks.

Specification docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md; the twelve scenarios and the number
of questions each may ask: the section «scenarios» of 2026-12-23-amemo-record-versions-check.md.

A scenario is a part(): its people come from Watch.member() (a fresh own amemo each, its traffic recorded, a private
marker written into its personal crystal), and after the part three things are checked whatever happened inside:
  1. no own row changed without a click: Member.own_rows() before and after, less the records the person clicked on
     (Watch.clicked; every action helper here registers its record);
  2. no private marker crossed the wire (Wire.contains, both directions) and none is in the server's database;
  3. the questions each person was asked (Watch.look() after every step the person would see) against the number
     the check expects; the table goes into the job summary.
A failing part is written down and the next one runs: the run fails at the end when any part failed.
"""
from __future__ import annotations

import json
import time
import traceback

from live import HTTPError, Failure, Member, check, check_own_rows_kept, log, rows_changed, step, unique, wait

STRIP = {"newer", "apart_clean", "apart_same", "unknown", "suggested_other", "retired"}
SUMMARY_ROWS = ("newer", "sets_only", "look", "equal")


# --- reading what the person sees ---

def other(m: Member, ref: str) -> dict | None:
    """The other version of a record as its strip shows it (RecordView.versions.other)."""
    return (m.record(ref).get("versions") or {}).get("other")


def strip(m: Member, ref: str) -> dict:
    return m.record(ref).get("versions") or {}


def graph(m: Member, ref: str, **params) -> dict:
    return m.get(f"/api/v1/records/{ref}/versions", **params)


def summary(m: Member, crystal: str | None = None) -> dict:
    return m.get(f"/api/v1/crystals/{crystal or m.team_id}/versions")


def listed(m: Member, row: str, crystal: str | None = None, *, cap: int = 6000) -> list[str]:
    """My records in one row of the summary (GET /records?versions=row), every page."""
    refs, cursor = [], None
    while len(refs) < cap:
        params = {"versions": row, "limit": 200, "crystal": crystal or m.team_id}
        if cursor:
            params["cursor"] = cursor
        page = m.get("/api/v1/records", **params)
        refs += [i["ref"] for i in page.get("items", [])]
        cursor = page.get("next_cursor")
        if not cursor:
            break
    return refs


def text(lines: list[str]) -> dict:
    return {"ru": "\n".join(lines)}


def body_lines(m: Member, ref: str) -> list[str]:
    return ((m.record(ref)["payload"].get("body") or {}).get("ru") or "").split("\n")


def pair_of(m: Member, own_ref: str) -> str | None:
    """The cloud record paired with my record (version_pair.cloud), from the member's database."""
    row = m.sql(f"SELECT cloud FROM version_pair WHERE mine = '{own_ref.removeprefix('atm:')}' "
                "ORDER BY created_at DESC LIMIT 1").strip()
    return f"atm:{row}" if row else None


def mine_of(m: Member, cloud_ref: str) -> str | None:
    row = m.sql(f"SELECT mine FROM version_pair WHERE cloud = '{cloud_ref.removeprefix('atm:')}' "
                "ORDER BY created_at DESC LIMIT 1").strip()
    return f"atm:{row}" if row else None


def cloud_ref_on(m: Member, server_ref: str) -> str:
    """The local row of a server record in the member's copy (its id, or a local id with origin = the server's)."""
    rid = server_ref.removeprefix("atm:")
    row = m.sql(f"SELECT id FROM atom WHERE crystal = '{m.team_id}' AND coalesce(origin, id) = '{rid}'").strip()
    check(row, f"{m.name} has no copy of the server record {server_ref}")
    return f"atm:{row}"


def wire_id(m: Member, ref: str) -> str:
    rid = ref.removeprefix("atm:")
    return "atm:" + (m.sql(f"SELECT coalesce(origin, id) FROM atom WHERE id = '{rid}'").strip() or rid)


def find(m: Member, label: str, crystal: str | None = None) -> str:
    """The record of a crystal (the cloud one by default) whose current text carries this label."""
    crystal = crystal or m.team_id
    q = label.replace("'", "''")
    row = m.sql(f"SELECT a.id FROM atom a JOIN atom_revision r ON r.atom_id = a.id AND r.n = (SELECT max(n) FROM "
                f"atom_revision x WHERE x.atom_id = a.id) "
                f"WHERE a.crystal = '{crystal}' AND r.payload->'label'->>'ru' = '{q}' LIMIT 1").strip()
    check(row, f"{m.name} has no record «{label}» in the crystal {crystal}")
    return f"atm:{row}"


def find_own(m: Member, label: str) -> str:
    """My own record (in a crystal that is not a cloud copy) whose current text carries this label."""
    q = label.replace("'", "''")
    row = m.sql("SELECT a.id FROM atom a JOIN atom_revision r ON r.atom_id = a.id AND r.n = (SELECT max(n) FROM "
                "atom_revision x WHERE x.atom_id = a.id) WHERE a.crystal NOT IN (SELECT crystal FROM remote WHERE "
                f"crystal IS NOT NULL) AND r.payload->'label'->>'ru' = '{q}' LIMIT 1").strip()
    check(row, f"{m.name} has no own record «{label}»")
    return f"atm:{row}"


def bundle_to_server(world, m: Member, refs: list[str], name: str) -> None:
    """The person exports own records as a bundle and the operator imports it into the server (amemo import)."""
    from live import WORK
    path = WORK / f"{name}.zip"
    path.unlink(missing_ok=True)
    args = ["export", str(path)]
    for ref in refs:
        args += ["--ref", ref]
    m.cli(*args)
    world.server.run("cp", str(path), f"amemo:/var/lib/amemo/state/{name}.zip")
    world.server.amemo("import", f"/var/lib/amemo/state/{name}.zip", "--apply")


def count_in(m: Member, label: str, where: str) -> int:
    """How many times a person sees a record with this label: in the list of all records, in search, on the map."""
    if where == "list":
        n, cursor = 0, None
        while True:
            page = m.get("/api/v1/records", **({"limit": 200} | ({"cursor": cursor} if cursor else {})))
            n += sum(1 for i in page.get("items", []) if label_of_item(i) == label)
            cursor = page.get("next_cursor")
            if not cursor:
                return n
    if where == "search":
        hits = m.get("/api/v1/search", q=label, limit=50).get("items", [])
        return sum(1 for h in hits if h.get("label") == label)
    if where == "map":
        nodes = m.get("/api/v1/graph", limit=500).get("nodes", [])
        return sum(1 for nd in nodes if label_of_item(nd) == label)
    raise ValueError(where)


def label_of_item(item: dict) -> str | None:
    label = item.get("label")
    return label.get("ru") if isinstance(label, dict) else label


# --- the questions ---

def _concerns(m: Member, record: str) -> bool:
    """The person has a version of this record (a pair with it) or wrote it."""
    rid = str(record).removeprefix("atm:")
    try:
        return m.sql(f"SELECT (EXISTS (SELECT 1 FROM version_pair WHERE cloud = '{rid}' OR mine = '{rid}') OR EXISTS "
                     "(SELECT 1 FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = "
                     f"'{rid}' AND c.person = '{m.uid}'))").strip() == "t"
    except Exception:                                        # noqa: BLE001 — unknown here: counted
        return True


def dialog(m: Member, crystal: str) -> None:
    """The last step of the connect dialog: the summary of the crystal as the first exchange left it. The app opens
    it there only (CrystalSummary place="connect"; in Settings it is one closed line): it asks when records were
    already here (or same ones written apart) and a row has something to answer; «Потом» closes it for good. The
    records of its rows «новее» and «только теги» are answered there with one click: their strips are not asked."""
    try:
        s = summary(m, crystal)
    except HTTPError:                                        # an older amemo: no summary at all
        return
    c = s["counts"]
    asks = bool(s.get("shared") or c.get("equal")) and not s.get("later") and any(c.get(k) for k in SUMMARY_ROWS)
    covered = set()
    if asks:
        for row in ("newer", "sets_only"):
            for ref in listed(m, row, crystal, cap=6000):
                o = other(m, ref)
                if o:
                    covered.add(f"strip:{ref}:{o['head']}")
    m.dialogs = {**getattr(m, "dialogs", {}), crystal: {"asks": asks, "covered": covered}}


def asked_now(m: Member) -> set[str]:
    """What asks this person for an answer right now, one id per question:
    summary:<crystal> — the summary in the connect dialog asked (dialog());
    strip:<ref>:<cloud head> — a strip on a record (one cloud text is one question), unless the summary of the
      connect dialog answered that very text;
    review:<item> — an open review item (a proposal waiting for a decision, a divergence)."""
    found: set[str] = set()
    for state in ("queued", "claimed"):
        for item in m.get("/api/v1/review/items", state=state, limit=500) or []:
            what = item.get("kind") or item.get("reason") or item.get("type") or ""
            record = item.get("record") or item.get("ref") or ""
            if record and not _concerns(m, record):
                continue                                     # a record of someone else's scenario
            found.add(f"review:{item['id']}:{what}:{record}")
    for c in m.crystals()["crystals"]:
        if not c.get("remote"):
            continue
        shown = getattr(m, "dialogs", {}).get(c["id"]) or {"asks": False, "covered": set()}
        if shown["asks"]:
            found.add(f"summary:{c['id']}")
        try:
            summary(m, c["id"])
        except HTTPError:
            continue
        for row in ("newer", "look"):
            for ref in listed(m, row, c["id"], cap=400):
                o = other(m, ref)
                if o and o["state"] in STRIP and not o.get("kept") and f"strip:{ref}:{o['head']}" not in shown["covered"]:
                    found.add(f"strip:{ref}:{o['head']}")
    return found


# --- the actions a person clicks (each registers its record with the watch) ---

class Clicks:
    def __init__(self):
        self.refs: set[str] = set()

    def add(self, *refs: str | None) -> None:
        self.refs |= {r.removeprefix("atm:") for r in refs if r}


CLICKS: dict[str, Clicks] = {}


def clicked(m: Member, *refs) -> None:
    CLICKS.setdefault(m.key, Clicks()).add(*refs)


def take(m: Member, ref: str, revision: str | None = None) -> dict:
    o = other(m, ref)
    check(revision or o, f"{m.name}: the record {ref} has no other version to take", strip(m, ref))
    done = m.post(f"/api/v1/records/{ref}/versions/take",
                  {"revision": revision or o["head"], "head": m.record(ref)["revision_id"]})
    clicked(m, ref)
    return done


def keep(m: Member, ref: str) -> dict:
    o = other(m, ref)
    check(o, f"{m.name}: the record {ref} has no other version to keep against", strip(m, ref))
    done = m.post(f"/api/v1/records/{ref}/versions/keep", {"with": o["head"]})
    clicked(m, ref)
    return done


def merge_preview(m: Member, ref: str, with_: str | None = None) -> dict:
    o = other(m, ref)
    return m.post(f"/api/v1/records/{ref}/versions/merge/preview", {"with": with_ or o["head"]})


def merge(m: Member, ref: str, choose=lambda place: "mine", with_: str | None = None) -> tuple[dict, dict]:
    preview = merge_preview(m, ref, with_)
    choices = [{"id": p["id"], "take": choose(p)} for p in preview["places"]]
    body = {"with": with_ or preview["heads"]["other"], "heads": preview["heads"], "choices": choices,
            "digest": preview["digest"]}
    done = m.post(f"/api/v1/records/{ref}/versions/merge", body)
    clicked(m, ref, done.get("ref"))
    return preview, done


def own(m: Member, cloud_ref: str, from_: str | None = None) -> str:
    """«Вести свою версию»: my own record paired with the cloud one."""
    body = {"from": from_} if from_ else {}
    done = m.post(f"/api/v1/records/{cloud_ref}/versions/own", body)
    clicked(m, done["ref"])
    return done["ref"]


def send_preview(m: Member, ref: str) -> dict:
    return m.post(f"/api/v1/records/{ref}/versions/send/preview", {"crystal": m.team_id})


def send(m: Member, ref: str) -> dict:
    preview = send_preview(m, ref)
    check(not preview.get("blocked"), f"{m.name}: sending {ref} is blocked", preview)
    done = m.post(f"/api/v1/records/{ref}/versions/send",
                  {"crystal": m.team_id, "digest": preview["digest"], "head": m.record(ref)["revision_id"]})
    clicked(m, ref)
    return done


def answer_proposal(m: Member, ref: str, item: str, answer: str, choose=lambda place: "mine") -> dict:
    body: dict = {"answer": answer}
    if answer == "accept":
        preview = m.post(f"/api/v1/records/{ref}/versions/proposals/{item}/preview")
        body |= {"heads": preview["heads"], "digest": preview["digest"],
                 "choices": [{"id": p["id"], "take": choose(p)} for p in preview["places"]]}
    done = m.post(f"/api/v1/records/{ref}/versions/proposals/{item}", body)
    clicked(m, ref)
    return done


def different(m: Member, ref: str) -> dict:
    done = m.post(f"/api/v1/records/{ref}/versions/different", {"crystal": m.team_id})
    clicked(m, ref)
    return done


def undo(m: Member, refs=(), **what) -> dict:
    done = m.post("/api/v1/versions/undo", what)
    clicked(m, *refs)
    return done


def bulk(m: Member, action: str, *, crystal: str | None = None) -> dict:
    """One click for a whole crystal (POST /crystals/{id}/versions), waiting while it runs. The records of the row
    it answers are registered as clicked."""
    crystal = crystal or m.team_id
    row = {"update": "newer", "merge_sets": "sets_only", "pair_equal": "equal"}.get(action)
    if row:
        clicked(m, *listed(m, row, crystal))
    s = summary(m, crystal)
    body = {"action": action} if action in ("later", "stop") else {"action": action, "stamp": s["stamp"]}
    run = m.request("POST", f"/api/v1/crystals/{crystal}/versions", body, ok=(200, 202))
    wait(f"the bulk {action} of {m.name} finishes", lambda: summary(m, crystal).get("running") is None,
         timeout=600, every=2)
    now = summary(m, crystal)
    # the run answers at once (it goes on in the background): its changesets are in the summary's «last» when done
    last = now.get("last") or {} if run.get("state") == "running" else {}
    return {**run, **last, "summary": now}


def write_note(m: Member, label: str, lines: list[str], *, crystal: str | None = None, tags=(), private=False,
               **extra) -> str:
    """A person writes a note (the capture of the app): label, a body of lines, tags."""
    payload = {"kind": "note", "label": {"ru": label}, "summary_plain": {"ru": label}, "body": text(lines),
               "basis": "author", **extra}
    if tags:
        payload["tags"] = list(tags)
    if private:
        payload["scope"] = {"visibility": "private"}
    made = m.post("/api/v1/submit", {"proposals": [{"target": "atom", "payload": payload}], "links": [],
                                     "crystal": crystal or m.team_id})
    ref = f"atm:{made['records'][0]['record_id']}"
    clicked(m, ref)
    return ref


def edit_note(m: Member, ref: str, *, lines: list[str] | None = None, label: str | None = None, tags=None) -> dict:
    """A person edits a note at its current revision."""
    view = m.record(ref)
    payload = dict(view["payload"])
    if lines is not None:
        payload["body"] = text(lines)
    if label is not None:
        payload["label"] = {"ru": label}
    if tags is not None:
        payload["tags"] = list(tags)
    done = m.post("/api/v1/submit", {"proposals": [{"target": "atom", "record_id": ref.removeprefix("atm:"),
                                                     "base_revision": view["revision"], "payload": payload}]})
    clicked(m, ref)
    return done


# --- one scenario ---

class Watch:
    """The people of one scenario and what is checked after it (module doc)."""

    def __init__(self, world, number: str, title: str, expected: dict):
        self.world, self.number, self.title, self.expected = world, number, title, expected
        self.people: list[Member] = []
        self.before: dict[str, dict] = {}
        self.asked: dict[str, set[str]] = {}
        self.secrets: dict[str, list[str]] = {}
        self.earlier: set[str] = _open_items(world)   # review items open before the scenario: not counted
        self.soft: list[str] = []                     # what differs from the check, written down, the scenario goes on

    def expect(self, ok, message: str, detail=None) -> bool:
        """An assertion of the check that does not stop the scenario: written down as a problem, the steps go on."""
        if not ok:
            text = f"{message}: {json.dumps(detail, ensure_ascii=False, default=str)[:600]}" if detail is not None \
                else message
            log(f"::warning title=check::{text[:300]}")
            self.soft.append(text)
        return bool(ok)

    def member(self, key: str, name: str, *, role: str | None = "member", link: str | None = None,
               venv: str = "branch") -> Member:
        """A fresh person: own amemo, a private marker in the personal crystal, connected with an invitation of
        role (None — not connected)."""
        m = self.world.member(key, name, venv=venv, wire=True)
        secret = unique(f"СЕКРЕТ-{key}")
        write_note(m, f"Личное {secret}", [f"Только моё: {secret}"], crystal=m.personal, private=True)
        plain = unique(f"НЕОТПРАВЛЕННОЕ-{key}")
        write_note(m, f"Своё {plain}", [f"Никуда не публиковалось: {plain}"], crystal=m.personal)
        self.secrets[m.key] = [secret, plain]
        self.adopt(m)
        if role or link:
            m.connect(link or self.world.server.invite(role=role))
            self.before[m.key] = m.own_rows()
        return m

    def adopt(self, m: Member) -> None:
        """Start watching a member (also one made by another scenario)."""
        if not getattr(m, "dialog_watched", False):
            plain = m.connect

            def connect(link: str, label: str | None = None) -> dict:
                out = plain(link, label)
                dialog(m, m.team_id)
                return out
            m.connect, m.dialog_watched = connect, True
        if m not in self.people:
            m.dialogs = {}                           # a connect dialog of an earlier scenario is not shown again
            self.people.append(m)
            CLICKS[m.key] = Clicks()
            self.before[m.key] = m.own_rows()
            self.asked[m.key] = set()


    def look(self, *people: Member) -> None:
        """The person looks at the screens: every question shown now is counted once."""
        for m in people or self.people:
            try:
                self.asked[m.key] |= {q for q in asked_now(m) if not q.startswith("review:")
                                      or q.split(":")[1] not in self.earlier}
            except (HTTPError, Failure, OSError) as e:
                log(f"(the questions of {m.name} could not be read: {e})")

    def finish(self) -> list[str]:
        problems = list(self.soft)
        for m in self.people:
            after = m.own_rows()
            allowed = CLICKS.get(m.key, Clicks()).refs
            diff = _unclicked(rows_changed(self.before[m.key], after), self.before[m.key], after, allowed)
            if diff:
                problems.append(f"{m.name}: own rows changed without a click: {json.dumps(diff)[:600]}")
            for secret in self.secrets.get(m.key, []):
                if m.wire and m.wire.contains(secret, direction="both"):
                    problems.append(f"{m.name}: the private marker {secret} crossed the wire")
        dump = self.world.server.dump_text()
        for m in self.people:
            for secret in self.secrets.get(m.key, []):
                if secret in dump:
                    problems.append(f"{m.name}: the private marker {secret} is in the server's database")
        self.look()
        for m in self.people:
            seen = self.asked[m.key]
            got = {k: sum(1 for q in seen if q.startswith(k + ":")) for k in ("summary", "strip", "review")}
            want = self.expected.get(m.key, self.expected.get("*", {}))
            got["asked"] = got["summary"] + got["strip"]        # review items are counted on their own
            over = {k: (got[k], want[k]) for k in want if got[k] > want[k]}
            row = (self.number, m.name, got, want, "ok" if not over else "MORE")
            self.world.notes.setdefault("questions", []).append(row)
            if over:
                problems.append(f"{m.name} was asked more than the check allows: {over}; {sorted(seen)}")
        return problems


def _unclicked(diff: dict, before: dict, after: dict, allowed: set[str]) -> dict:
    """The part of rows_changed that concerns records the person did not click on."""
    def atom_of(table: str, key: str) -> set[str]:
        row = json.loads((after.get(table, {}).get(key)) or (before.get(table, {}).get(key)) or "{}")
        if table == "atom":
            return {key}
        if table == "atom_revision":
            return {row.get("atom_id")}
        if table == "link":
            return {row.get("src_atom"), row.get("dst_atom")}
        if table == "source":
            rev = json.loads(after.get("atom_revision", {}).get(str(row.get("atom_revision_id"))) or
                             before.get("atom_revision", {}).get(str(row.get("atom_revision_id"))) or "{}")
            return {rev.get("atom_id")}
        return set()
    out = {}
    for table, d in diff.items():
        b, a = before.get(table, {}), after.get(table, {})
        added = sorted(set(a) - set(b))
        bad = {k: [x for x in xs if not (atom_of(table, x) & allowed)]
               for k, xs in (("lost", d["lost"]), ("changed", d["changed"]), ("added", added))}
        if table == "object_version":
            bad["added"] = []                       # a file version is added by a click on a record (registered)
        bad = {k: v for k, v in bad.items() if v}
        if bad:
            out[table] = bad
    return out


def _open_items(world) -> set[str]:
    """The open review items of the server now (ids)."""
    try:
        return set(world.server.sql("SELECT id FROM review_item WHERE state IN ('queued', 'claimed')").split())
    except Exception:                                        # noqa: BLE001 — no server yet: nothing to leave out
        return set()


def part(world, number: str, title: str, expected: dict, fn) -> None:
    """Run one scenario of the check; record its failure and the problems of the three checks; go on."""
    watch = Watch(world, number, title, expected)
    started = time.monotonic()
    failure = None
    log(f"--- scenario {number}: {title}")
    try:
        fn(watch)
    except Exception as e:                                   # noqa: BLE001 — written down, the next part runs
        failure = f"{type(e).__name__}: {e}"
        log(traceback.format_exc())
    try:
        problems = watch.finish()
    except Exception as e:                                   # noqa: BLE001
        problems = [f"the checks after the scenario failed: {type(e).__name__}: {e}"]
    seconds = round(time.monotonic() - started)
    outcome = "ok" if not failure and not problems else "FAILED"
    world.notes.setdefault("versions", []).append((number, title, outcome, failure, problems, seconds))
    for p in problems:
        log(f"::error title=scenario {number}::{p[:300]}")
    if failure:
        log(f"::error title=scenario {number}::{failure.splitlines()[0][:300]}")
    for m in watch.people:
        m.stop() if m.key not in world.notes.get("keep_running", ()) else None


def report(world) -> int:
    """The table of scenarios and of questions for the job summary; the number of scenarios that failed."""
    rows = world.notes.get("versions", [])
    if not rows:
        return 0
    world.report.append("\n### Versions of one record: scenarios\n\n| № | scenario | outcome | seconds | first problem |"
                        "\n|---|---|---|---|---|")
    for number, title, outcome, failure, problems, seconds in rows:
        first = (failure or (problems[0] if problems else "")).splitlines()[0][:200].replace("|", "/") if (
            failure or problems) else ""
        world.report.append(f"| {number} | {title} | {outcome} | {seconds} | {first} |")
    q = world.notes.get("questions", [])
    if q:
        world.report.append("\n| № | person | summaries | strips | review items | asked | the check allows | |"
                            "\n|---|---|---|---|---|---|---|---|")
        for number, name, got, want, ok in q:
            allow = ", ".join(f"{k} ≤ {v}" for k, v in want.items())
            world.report.append(f"| {number} | {name} | {got['summary']} | {got['strip']} | {got['review']} | "
                                f"{got.get('asked', '')} | {allow} | {ok} |")
    for line in world.notes.get("timings", []):
        world.report.append(line)
    failed = [r for r in rows if r[2] != "ok"]
    if failed:
        log(f"::error title=versions::{len(failed)} of {len(rows)} version scenarios failed: "
            + ", ".join(r[0] for r in failed))
    return len(failed)


__all__ = ["STRIP", "Watch", "answer_proposal", "body_lines", "bulk", "check", "check_own_rows_kept", "cloud_ref_on",
           "different", "edit_note", "graph", "keep", "listed", "merge", "merge_preview", "mine_of", "other", "own",
           "pair_of", "part", "report", "send", "send_preview", "step", "strip", "summary", "take", "undo", "unique",
           "wait", "wire_id", "write_note"]
