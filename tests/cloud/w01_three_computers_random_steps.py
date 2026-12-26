"""Three people on three computers and one server take about 200 random steps from a fixed seed.

Steps: edit own, edit in the cloud, update, merge with a choice, keep mine, send, publish, exchange, break the
connection in the middle of an exchange, no connection, undo, restore the server from a backup. The steps are drawn
before the walk from the seed alone (the log prints it), so the same seed or list replays the same walk; a step that
does not apply to the state it meets does nothing.

After every step:
  1. no text a person wrote is gone: every line is in a revision of their own amemo (the current text, an older
     revision or a version they can open in «Версии»);
  2. nothing left the computer without its step: a line written into an own record crosses the wire only after
     «Отправить» or «Опубликовать» of that record;
  3. nothing is asked twice: a cloud text answered with update, merge or keep is not asked about again; at the
     middle and at the end, two exchanges after the last edit, two more exchanges ask nothing new;
  4. the strip of every own record is in one of the known states.
A failed walk is cut to the shortest list of steps that still fails the same rule (within CLOUD_WALK_SHRINK_SECONDS)
and prints it as CLOUD_WALK_REPLAY for a rerun. CLOUD_WALK_SEEDS (default 1), CLOUD_WALK_STEPS (default 200).
"""
from __future__ import annotations

import os
import random
import time
from dataclasses import dataclass

from live import HTTPError, Failure, log, unique
from versions import (STRIP, Watch, asked_now, body_lines, cloud_ref_on, edit_note, keep, merge, own, part,
                      strip, take, undo, wire_id, write_note)
import versions

# every name the strip may give (amemo/versions/view.py IMPORTANCE) and «no other version»
KNOWN = {"suggested_other", "suggested_mine", "apart_same", "apart_clean", "newer", "retired", "mine_newer", "unknown",
         "gone", "own_retired", "same", None}
WEIGHTS = {"edit_own": 6, "edit_cloud": 5, "exchange": 6, "update": 2, "merge": 3, "keep": 2, "send": 2, "publish": 1,
           "cut": 2, "offline": 1, "undo": 2, "restore": 1}
MAX_RESTORES = 2


@dataclass(frozen=True)
class Step:
    kind: str
    who: int                                    # 0, 1, 2: the person
    fam: int                                    # the record (modulo the families of the moment)
    pick: int                                   # the seed of the choices inside the step

    def __str__(self) -> str:
        return f"{self.kind}:{self.who}:{self.fam}:{self.pick}"


def draw(seed: int, n: int) -> list[Step]:
    rng = random.Random(seed)
    kinds, weights = list(WEIGHTS), list(WEIGHTS.values())
    return [Step(rng.choices(kinds, weights)[0], rng.randrange(3), rng.randrange(8), rng.randrange(10**6))
            for _ in range(n)]


def parse(text: str) -> list[Step]:
    out = []
    for item in text.split(","):
        kind, who, fam, pick = item.strip().split(":")
        out.append(Step(kind, int(who), int(fam), int(pick)))
    return out


class Broken(Failure):
    """A rule of the walk does not hold: rule is its name, the same failure when the walk is cut shorter."""

    def __init__(self, rule: str, message: str):
        super().__init__(message)
        self.rule = rule


class Walk:
    def __init__(self, watch: Watch, seed: int, tag: str):
        self.w, self.world, self.seed, self.tag = watch, watch.world, seed, tag
        self.mark = f"ход{tag}"                  # in every line the walk writes: its lines are found by it
        self.people = [watch.member(f"w{tag}{c}", f"Ходок {tag}{n}") for c, n in zip("abc", "АБВ")]
        self.families: list[dict] = []          # {"label", "server": wire id, "own": {key: own ref}}
        self.drafts: dict[str, str] = {}        # an own record of each person that was never published
        self.written: dict[str, set[str]] = {m.key: set() for m in self.people}
        self.private: dict[str, dict[str, set[str]]] = {m.key: {} for m in self.people}   # own ref -> lines
        self.released: dict[str, set[str]] = {m.key: set() for m in self.people}
        self.answered: dict[str, dict[str, str]] = {m.key: {} for m in self.people}       # own ref -> cloud head
        self.last: dict[str, dict] = {}         # the last undoable action of each person
        self.wire_at: dict[str, int] = {}
        self.cloud: dict[tuple[str, str], str] = {}
        self.snapshot: str | None = None
        self.restores = 0
        self.counts: dict[str, int] = {}
        self.states: dict[str, int] = {}
        self.n = 0

    # --- setup ---

    def setup(self, families: int = 3) -> None:
        a = self.people[0]
        for i in range(families):
            label = unique(f"Запись {self.mark}.{i}")
            first = f"{label}: начало {self.mark}"
            ref = write_note(a, label, [first], tags=["ход"])
            self.written[a.key].add(first)
            self.families.append({"label": label, "server": wire_id(a, ref), "own": {}})
        for m in self.people:
            m.exchange()
        for m in self.people:
            for fam in self.families:
                fam["own"][m.key] = own(m, self.local(m, fam))
            self.new_draft(m)
            self.wire_at[m.key] = m.wire.mark()
        self.snapshot = self.world.server.snapshot()

    def new_draft(self, m) -> None:
        label = unique(f"Черновик {self.mark} {m.key}")
        line = self.line(m, "черновик")
        ref = write_note(m, label, [line], crystal=m.personal)
        self.drafts[m.key] = ref
        self.private[m.key][ref] = {line}

    def local(self, m, fam) -> str:
        key = (m.key, fam["server"])
        if key not in self.cloud:
            self.cloud[key] = cloud_ref_on(m, fam["server"])
        return self.cloud[key]

    def line(self, m, what: str) -> str:
        return f"{m.name} {what} {self.mark} {self.n}.{random.Random(self.n).randrange(10**6)}"

    # --- the steps ---

    def run_step(self, s: Step) -> None:
        self.n += 1
        m = self.people[s.who]
        fam = self.families[s.fam % len(self.families)]
        rng = random.Random(s.pick)
        self.counts[s.kind] = self.counts.get(s.kind, 0) + 1
        try:
            getattr(self, "do_" + s.kind)(m, fam, rng)
        except HTTPError as e:
            if e.status >= 500 and e.status != 503:
                raise Broken("error", f"step {self.n} «{s}» of {m.name}: the service answered {e.status}: "
                                      f"{str(e.body)[:400]}") from None
            log(f"walk {self.tag}: «{s}» of {m.name} refused: {e.status} {str(e.body)[:500]}")
        except Failure as e:
            if isinstance(e, Broken):
                raise
            log(f"walk {self.tag}: «{s}» of {m.name} did not apply: {str(e).splitlines()[0][:160]}")

    def edit(self, m, ref: str, rng: random.Random, *, private: bool) -> None:
        lines = body_lines(m, ref)
        if len(lines) > 2 and rng.random() < 0.3:
            lines.pop(rng.randrange(1, len(lines)))          # the person removes a line they see
        new = self.line(m, "правит свою" if private else "правит облако")
        lines.insert(rng.randrange(len(lines) + 1), new)
        edit_note(m, ref, lines=lines)                       # refused: raises, the line was never written
        self.written[m.key].add(new)
        if private:
            self.private[m.key].setdefault(ref, set()).add(new)

    def do_edit_own(self, m, fam, rng) -> None:
        ref = self.drafts[m.key] if rng.random() < 0.2 else fam["own"][m.key]
        self.edit(m, ref, rng, private=True)

    def do_edit_cloud(self, m, fam, rng) -> None:
        self.edit(m, self.local(m, fam), rng, private=False)

    def do_exchange(self, m, fam, rng) -> None:
        m.exchange(ok=(200, 401, 403, 409, 503))

    def do_cut(self, m, fam, rng) -> None:
        """The connection breaks in the middle: the server does it, its answer never arrives."""
        m.wire.drop()
        m.request("POST", f"/api/v1/crystals/{m.team_id}/sync", {"action": "now"}, ok=(200, 401, 403, 409, 503))
        time.sleep(1)
        m.wire.undrop()

    def do_offline(self, m, fam, rng) -> None:
        m.wire.offline = not m.wire.offline

    def answer(self, m, fam, rng, action: str) -> None:
        mine = fam["own"][m.key]
        s = strip(m, mine)
        o, can = s.get("other") or {}, s.get("can") or {}
        if not can.get(action):
            return
        if action == "update":
            done = take(m, mine)
        elif action == "keep":
            done = keep(m, mine)
        else:
            pick = rng.choice(("mine", "other", "both"))
            _, done = merge(m, mine, choose=lambda p: pick if pick != "both" or p.get("both_allowed") else "mine")
        self.answered[m.key][mine] = o.get("head")
        self.last[m.key] = {**done, "own": mine}

    def do_update(self, m, fam, rng) -> None:
        self.answer(m, fam, rng, "update")

    def do_merge(self, m, fam, rng) -> None:
        self.answer(m, fam, rng, "merge")

    def do_keep(self, m, fam, rng) -> None:
        self.answer(m, fam, rng, "keep")

    def do_send(self, m, fam, rng) -> None:
        mine = fam["own"][m.key]
        if not (strip(m, mine).get("can") or {}).get("send"):
            return
        preview = versions.send_preview(m, mine)
        if preview.get("blocked"):
            return                                           # nothing to click: nothing leaves
        shown = set(body_lines(m, mine))
        try:
            self.send(m, mine, preview, shown)
        except HTTPError as e:
            if e.code != "base_lost":
                raise                                        # refused: nothing left, the walk goes on
            # after a restore the server lacks the base: «Сначала отправьте то, что есть только у вас» and its button
            log(f"walk {self.tag}: step {self.n}: «Отправить» of {m.name} asks to send what only they have first")
            m.request("POST", f"/api/v1/crystals/{m.team_id}/sync", {"action": "resend_lost"})
            preview = versions.send_preview(m, mine)
            if preview.get("blocked"):
                raise Broken("send", f"step {self.n}: after «resend_lost» of {m.name} «Отправить» has nothing to "
                                     f"click: {str(preview)[:300]}") from None
            try:
                self.send(m, mine, preview, set(body_lines(m, mine)))
            except HTTPError as again:
                if again.code == "base_lost":
                    raise Broken("send", f"step {self.n}: after «resend_lost» of {m.name} the server still lacks "
                                         f"the base: {str(again.body)[:300]}") from None
                raise
        versions.clicked(m, mine)

    def send(self, m, mine: str, preview: dict, shown: set[str]) -> None:
        """One click on «Отправить». What it showed has left when the server took it, or when its answer was lost
        after the request may have arrived (send_unknown); a refused click sends nothing."""
        try:
            m.post(f"/api/v1/records/{mine}/versions/send",
                   {"crystal": m.team_id, "digest": preview["digest"], "head": m.record(mine)["revision_id"]})
        except HTTPError as e:
            if e.code == "send_unknown":
                self.released[m.key] |= shown
            raise
        self.released[m.key] |= shown

    def do_publish(self, m, fam, rng) -> None:
        ref = self.drafts[m.key]
        shown = body_lines(m, ref)
        preview = m.post(f"/api/v1/crystals/{m.team_id}/publish/preview", {"refs": [ref]})
        self.released[m.key] |= set(shown)                   # from the click on, even when it is refused
        versions.clicked(m, ref)
        m.post(f"/api/v1/crystals/{m.team_id}/publish", {"refs": [ref], "digest": preview["digest"]})
        self.private[m.key].pop(ref, None)
        self.new_draft(m)

    def do_undo(self, m, fam, rng) -> None:
        done = self.last.pop(m.key, None)
        if not done:
            return
        what = {"changeset": done["changeset_id"]} if done.get("changeset_id") else {"answer": done.get("answer")}
        if any(what.values()):
            undo(m, (done.get("own"),), **what)
            self.answered[m.key].pop(done.get("own"), None)  # the question may be asked again: it was taken back

    def do_restore(self, m, fam, rng) -> None:
        """The operator restores the server from the copy made after the setup; every person connects again, as
        the check says («Backup: reconnect»)."""
        if self.restores >= MAX_RESTORES or not self.snapshot:
            return
        self.restores += 1
        self.world.server.restore(self.snapshot)
        for p in self.people:
            p.wire.offline = False
            p.wire.undrop()
            p.request("DELETE", f"/api/v1/crystals/{p.team_id}/remote", ok=(200, 204, 401, 403, 409, 503))
            link = self.world.server.invite(member=p.uid)
            try:
                p.connect(link)
            except HTTPError as e:
                if e.status != 503:
                    raise
                p.connect(link)                              # the answer was lost: the same code again
        self.cloud.clear()

    # --- the rules ---

    def check_rules(self, s: Step) -> None:
        where = f"step {self.n} «{s}»"
        for m in self.people:
            ever = set()
            rows = m.sql("SELECT replace(payload->'body'->>'ru', E'\\n', chr(31)) FROM atom_revision WHERE "
                         f"payload->'body'->>'ru' LIKE '%{self.mark}%'")
            for row in rows.splitlines():
                ever |= set(row.split(chr(31)))
            lost = sorted(self.written[m.key] - ever)
            if lost:
                raise Broken("lost", f"{where}: lines {m.name} wrote are in no revision of their amemo: {lost[:4]}")
            at, self.wire_at[m.key] = self.wire_at[m.key], m.wire.mark()
            unsent = {x for lines in self.private[m.key].values() for x in lines} - self.released[m.key]
            # from a few tunnels before the mark: a tunnel opened earlier may still carry requests
            gone = sorted(x for x in unsent if m.wire.contains(x, since=max(0, at - 8), direction="sent"))
            if gone:
                raise Broken("leak", f"{where}: own lines of {m.name} left the computer without «Отправить» or "
                                     f"«Опубликовать»: {gone[:4]}")
        m = self.people[s.who]
        for mine in [f["own"][m.key] for f in self.families]:
            o = (strip(m, mine).get("other")) or {}
            state = o.get("state")
            self.states[str(state)] = self.states.get(str(state), 0) + 1
            if state not in KNOWN:
                raise Broken("state", f"{where}: the strip of {m.name} gives an unknown state {state!r}")
            if state in STRIP and not o.get("kept") and o.get("head") and \
                    versions.question(mine, o) in self.heads(m):
                raise Broken("asked", f"{where}: {m.name} is asked again about a cloud text they answered: {o}")

    def heads(self, m) -> set[str]:
        """The questions this person answered (versions.question of the strip they answered)."""
        return {f"strip:{ref}:{head}" for ref, head in self.answered[m.key].items()}

    def settle(self, where: str) -> None:
        """Everyone back online; two exchanges each after the last edit, then two more ask nothing new."""
        for m in self.people:
            m.wire.offline = False
            m.wire.undrop()
        for _ in range(2):
            for m in self.people:
                m.exchange(ok=(200, 409, 503))
        first = {m.key: {q for q in asked_now(m) if q.startswith("strip:")} for m in self.people}
        for _ in range(2):
            for m in self.people:
                m.exchange(ok=(200, 409, 503))
        for m in self.people:
            again = {q for q in asked_now(m) if q.startswith("strip:")}
            new = sorted(again - first[m.key])
            if new:
                raise Broken("asked", f"{where}: two more exchanges without an edit asked {m.name} again: {new[:4]}")
            heads = self.heads(m)
            if again & heads:
                raise Broken("asked", f"{where}: {m.name} is asked again about answered texts: "
                                      f"{sorted(again & heads)[:4]}")

    def stop(self) -> None:
        for m in self.people:
            m.stop()


def play(world, watch: Watch, seed: int, tag: str, steps: list[Step]) -> tuple[Walk, Broken | None, float]:
    """One walk over these steps; the first broken rule, or None."""
    wk = Walk(watch, seed, tag)
    started = time.monotonic()
    try:
        wk.setup()
        middle = len(steps) // 2
        for i, s in enumerate(steps):
            wk.run_step(s)
            wk.check_rules(s)
            if i + 1 == middle and len(steps) >= 20:
                wk.settle(f"in the middle, after step {i + 1}")
        wk.settle("at the end")
        return wk, None, time.monotonic() - started
    except Broken as e:
        return wk, e, time.monotonic() - started


def shrink(world, seed: int, steps: list[Step], rule: str, budget: float) -> list[Step]:
    """The shortest list of steps found within budget seconds that still breaks the same rule (delta debugging:
    drop chunks, halving them, on fresh people every try)."""
    deadline, tries, best, n = time.monotonic() + budget, 0, steps, 2
    while len(best) > 1 and time.monotonic() < deadline:
        size = max(1, len(best) // n)
        cut = False
        for start in range(0, len(best), size):
            if time.monotonic() >= deadline:
                break
            trial = best[:start] + best[start + size:]
            tries += 1
            wk, broke, _ = play(world, Watch(world, "walk", "shrink", {}), seed, f"{seed}s{tries}", trial)
            wk.stop()
            if broke is not None and broke.rule == rule:
                log(f"walk {seed}: still «{rule}» with {len(trial)} steps")
                best, n, cut = trial, max(n - 1, 2), True
                break
        if not cut:
            if size == 1:
                break
            n = min(len(best), n * 2)
    log(f"walk {seed}: cut to {len(best)} steps in {tries} tries")
    return best


def walk(world, seed: int, steps: list[Step]) -> None:
    def run(w):
        log(f"walk {seed}: CLOUD_WALK_REPLAY={','.join(map(str, steps))}")
        wk, broke, seconds = play(world, w, seed, str(seed), steps)
        world.notes.setdefault("timings", []).append(
            f"- random walk, seed {seed}: {wk.n} of {len(steps)} steps in {round(seconds)} s; restores {wk.restores}; "
            f"steps {dict(sorted(wk.counts.items()))}; states seen {dict(sorted(wk.states.items()))}"
            + (f"; broke «{broke.rule}» at step {wk.n}" if broke else ""))
        if broke is None:
            return
        log(f"::error title=walk {seed}::{str(broke).splitlines()[0][:300]}")
        budget = float(os.environ.get("CLOUD_WALK_SHRINK_SECONDS", "900"))
        short = shrink(world, seed, steps[:wk.n], broke.rule, budget)
        world.notes["timings"].append(f"- random walk, seed {seed}, «{broke.rule}» with {len(short)} steps: "
                                      f"CLOUD_WALK_REPLAY={','.join(map(str, short))}")
        log(f"walk {seed}: the shortest list found: CLOUD_WALK_SEEDS={seed} CLOUD_WALK_REPLAY="
            f"{','.join(map(str, short))}")
        raise broke
    part(world, f"walk {seed}", f"random walk of three computers, seed {seed}", {}, run)


def run(world):
    seeds = [int(s) for s in os.environ.get("CLOUD_WALK_SEEDS", "1").split(",") if s]
    count = int(os.environ.get("CLOUD_WALK_STEPS", "200"))
    replay = os.environ.get("CLOUD_WALK_REPLAY")
    for seed in seeds:
        steps = parse(replay) if replay else draw(seed, count)
        log(f"walk: seed {seed}, {len(steps)} steps")
        walk(world, seed, steps)
