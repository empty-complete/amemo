"""A random walk over the versions of one record: two members and the server, about 200 steps from a fixed seed.

Steps: edit (own or cloud), exchange, no connection, a lost answer, update, merge, keep, take an older dot, send,
accept, keep as a branch, undo, tag rename, disconnect, connect again. After every step:
  - nothing written is lost: every line a person wrote and no person removed after seeing it is in some text, in a
    current one, in a place to choose or in a kept revision; the count of lines that are only in history is reported;
  - no record doubles: each record is one record in the person's list.
Three seeds (CLOUD_WALK_SEEDS, default 1,2,3) run at the same time against the one server, CLOUD_WALK_STEPS steps.
"""
import os
import random
import threading
import time

from live import HTTPError, Failure, check, log, unique
from versions import (answer_proposal, body_lines, count_in, edit_note, graph, keep, merge, other, own, part, send,
                      strip, take, undo, write_note)


class Walk:
    def __init__(self, w, seed: int):
        self.w, self.rng, self.seed = w, random.Random(seed), seed
        self.a = w.member(f"w{seed}a", f"Ходок {seed}А")
        self.b = w.member(f"w{seed}b", f"Ходок {seed}Б")
        self.people = (self.a, self.b)
        self.families: list[dict] = []           # {"label", "cloud": {key: ref}, "own": {key: ref}}
        self.written: set[str] = set()
        self.removed: set[str] = set()
        self.last: dict[str, dict] = {}         # the last undoable action of each person
        self.tag = {m.key: f"метка-{seed}-{m.key}" for m in self.people}
        self.history_only = 0
        self.steps: dict[str, int] = {}

    def setup(self, n: int = 3) -> None:
        for i in range(n):
            label = unique(f"Запись хода {self.seed}.{i}")
            lines = [f"{label}: начало"]
            ref = write_note(self.a, label, lines, tags=["ход"])
            self.written |= set(lines)
            self.a.exchange()
            self.b.exchange()
            fam = {"label": label, "cloud": {m.key: ref for m in self.people}, "own": {}}
            for m in self.people:
                fam["own"][m.key] = own(m, ref)
                edit_note(m, fam["own"][m.key], tags=["ход", self.tag[m.key]])
            self.families.append(fam)

    def line(self, m) -> str:
        text = f"{m.name} шаг {sum(self.steps.values())} {self.rng.randrange(10**6)}"
        self.written.add(text)
        return text

    # the steps

    def edit(self, m, fam, side: str) -> None:
        ref = fam[side][m.key]
        lines = body_lines(m, ref)
        if len(lines) > 2 and self.rng.random() < 0.3:
            gone = lines.pop(self.rng.randrange(1, len(lines)))
            self.removed.add(gone)                       # the person saw it and removed it
        new = self.line(m)
        lines.insert(self.rng.randrange(len(lines) + 1), new)
        try:
            edit_note(m, ref, lines=lines)
        except HTTPError:                                # refused: nothing was written
            self.written.discard(new)
            raise

    def answered(self, m, fam, action: str) -> None:
        mine = fam["own"][m.key]
        before = set(body_lines(m, mine))
        o = other(m, mine)
        if not o:
            return
        if action == "update" and o["state"] in ("newer", "apart_clean", "apart_same"):
            self.last[m.key] = take(m, mine)
        elif action == "merge" and o["state"] in ("newer", "apart_clean", "apart_same", "unknown"):
            choice = self.rng.choice(("mine", "other", "both"))
            _, done = merge(m, mine, choose=lambda p: choice if p.get("both_allowed") or choice != "both" else "mine")
            self.last[m.key] = done
        elif action == "keep" and o["state"] in ("newer", "apart_clean", "apart_same"):
            self.last[m.key] = keep(m, mine)
        else:
            return
        self.removed |= before - set(body_lines(m, mine))   # what a take or merge dropped, the person was shown

    def take_dot(self, m, fam) -> None:
        mine = fam["own"][m.key]
        g = graph(m, mine)
        own_line = g["versions"][0]["id"]
        dots = [n for n in g["nodes"] if n["line"] == own_line and not n["current"] and n["has_text"]]
        if dots:
            before = set(body_lines(m, mine))
            self.last[m.key] = take(m, mine, revision=self.rng.choice(dots)["id"])
            self.removed |= before - set(body_lines(m, mine))

    def send(self, m, fam) -> None:
        if strip(m, fam["own"][m.key]).get("can", {}).get("send"):
            send(m, fam["own"][m.key])

    def decide(self, m, fam, answer: str) -> None:
        cloud = fam["cloud"][m.key]
        items = [i for i in (m.get("/api/v1/review/items", record=cloud, limit=50) or [])
                 if i["state"] in ("queued", "claimed")]
        if items:
            before = set(body_lines(m, cloud))
            answer_proposal(m, cloud, self.rng.choice(items)["id"], answer,
                            choose=lambda p: self.rng.choice(("mine", "other")))
            self.removed |= before - set(body_lines(m, cloud))

    def undo(self, m) -> None:
        done = self.last.pop(m.key, None)
        if not done:
            return
        what = {"changeset": done["changeset_id"]} if done.get("changeset_id") else {"answer": done.get("answer")}
        if any(what.values()):
            undo(m, (done.get("ref"),), **what)

    def rename(self, m) -> None:
        new = f"{self.tag[m.key]}-{self.rng.randrange(1000)}"
        m.post("/api/v1/tags/rename", {"from": self.tag[m.key], "to": new})
        from versions import clicked
        clicked(m, *[f["own"][m.key] for f in self.families])
        self.tag[m.key] = new

    def disconnect(self, m) -> None:
        if m.team():
            m.request("DELETE", f"/api/v1/crystals/{m.team_id}/remote")
            m.notes_disconnected = True

    def connect(self, m) -> None:
        if getattr(m, "notes_disconnected", False):
            m.wire.offline, m.wire.lose = False, 0
            link = self.w.world.server.invite(member=m.uid)
            try:
                m.connect(link)
            except HTTPError as e:
                if e.status != 503:
                    raise
                m.connect(link)                          # the answer was lost: the same code again (team.join)
            m.notes_disconnected = False

    def step(self) -> str:
        m = self.rng.choice(self.people)
        fam = self.rng.choice(self.families)
        gone = getattr(m, "notes_disconnected", False)
        kinds = (["connect"] if gone else []) + ["edit_own"] * 4 + ["edit_cloud"] * (0 if gone else 3) + \
            ["exchange"] * (0 if gone else 4) + ["offline", "lost", "update", "merge", "merge", "keep", "take_dot",
                                                  "send", "accept", "branch", "undo", "rename"] + \
            ([] if gone else ["disconnect"])
        kind = self.rng.choice(kinds)
        self.steps[kind] = self.steps.get(kind, 0) + 1
        try:
            if kind == "edit_own":
                self.edit(m, fam, "own")
            elif kind == "edit_cloud":
                self.edit(m, fam, "cloud")
            elif kind == "exchange":
                m.exchange(ok=(200, 409, 503))
            elif kind == "offline":
                m.wire.offline = not m.wire.offline
            elif kind == "lost" and not gone:
                m.wire.lose = 1
                m.request("POST", f"/api/v1/crystals/{m.team_id}/sync", {"action": "now"}, ok=(200, 409, 503))
                time.sleep(1)
            elif kind in ("update", "merge", "keep"):
                self.answered(m, fam, kind)
            elif kind == "take_dot":
                self.take_dot(m, fam)
            elif kind == "send":
                self.send(m, fam)
            elif kind in ("accept", "branch"):
                self.decide(m, fam, kind)
            elif kind == "undo":
                self.undo(m)
            elif kind == "rename":
                self.rename(m)
            elif kind == "disconnect":
                self.disconnect(m)
            elif kind == "connect":
                self.connect(m)
        except HTTPError as e:
            if e.status >= 500:
                raise Failure(f"seed {self.seed}, step {kind} of {m.name}: the service answered {e.status}: "
                              f"{e.body}") from None
            log(f"walk {self.seed}: {kind} of {m.name} refused: {e.status} {str(e.body)[:160]}")
        return f"{kind} {m.key}"

    # the rules after every step

    def texts(self) -> tuple[set[str], set[str]]:
        """(lines in a current text anywhere, lines in any revision anywhere) of the walk's records."""
        current, ever = set(), set()
        labels = [f["label"].replace("'", "''") for f in self.families]
        where = " OR ".join(f"r.payload->'label'->>'ru' = '{x}'" for x in labels)
        sources = [m.sql for m in self.people] + [self.w.world.server.sql]
        for sql in sources:
            rows = sql("SELECT replace(r.payload->'body'->>'ru', E'\\n', chr(31)), r.n = (SELECT max(n) FROM "
                       f"atom_revision x WHERE x.atom_id = r.atom_id) FROM atom_revision r WHERE {where}")
            for row in rows.splitlines():
                text, _, last = row.rpartition("|")
                lines = set(text.split(chr(31)))
                ever |= lines
                if last == "t":
                    current |= lines
        return current, ever

    def check_rules(self, what: str) -> None:
        current, ever = self.texts()
        alive = self.written - self.removed
        lost = sorted(alive - ever)
        check(not lost, f"seed {self.seed}, after «{what}»: lines a person wrote are in no text at all", lost[:5])
        self.history_only = len(alive - current)
        for m in self.people:
            if getattr(m, "notes_disconnected", False):
                continue
            for fam in self.families:
                n = count_in(m, fam["label"], "list")
                check(n <= 1, f"seed {self.seed}, after «{what}»: «{fam['label']}» is {n} records for {m.name}", n)


def walk(world, seed: int, steps: int) -> None:
    def run(w):
        wk = Walk(w, seed)
        wk.setup()
        started = time.monotonic()
        for i in range(steps):
            what = wk.step()
            wk.check_rules(f"{i + 1}: {what}")
        for m in wk.people:
            m.wire.offline, m.wire.lose = False, 0
            wk.connect(m)
        world.notes.setdefault("timings", []).append(
            f"- random walk, seed {seed}: {steps} steps in {round(time.monotonic() - started)} s; lines only in "
            f"history at the end {wk.history_only}; steps {dict(sorted(wk.steps.items()))}")
    part(world, f"walk {seed}", f"random walk, seed {seed}", {}, run)


def run(world):
    seeds = [int(s) for s in os.environ.get("CLOUD_WALK_SEEDS", "1,2,3").split(",") if s]
    steps = int(os.environ.get("CLOUD_WALK_STEPS", "200"))
    threads = [threading.Thread(target=walk, args=(world, seed, steps)) for seed in seeds]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
