"""The promise «no endless conflicts» as six rules, checked after every random step over an in-memory model of two
sides: an own record on this computer and its cloud record on a server (the check, scenarios: «The promise as six
testable rules»).

1. One cloud text is asked about at most once: after an answer, the text it saw never asks again.

The model starts from an import (the own record carries origin_revision_hash, and its edits keep it), and its steps
reach accepted proposals followed by more edits, repeated lines and equal additions beside a replaced line.
2. After any answer the state is SAME or OWN_GOES_ON.
3. A place is in conflict only if both sides changed it after the seen text.
4. Merging the same three texts gives the same version key, whoever merges.
5. An exchange never writes an own revision and never an answer, except the silent SAME.
6. No version state makes a review item: only an explicit proposal does.

The model uses only the pure functions; storage and actions (parts 2 and 3) must keep the same rules.
"""
import collections
import copy
import dataclasses
import random

import pytest

from amemo import canon
from amemo.migrate import writer
from amemo.versions import content, merge
from amemo.versions.state import Answer, Facts, Kind, base_of, newest, state

WORDS = ["ветер", "снег #лёд", "стекло", "рама #окно", "- [ ] пункт", "- [ ] пункт", "- [x] готово", "", "конец #лёд"]
OWN_FIELDS = ("key", "provenance", "confidence")


def start_body(rng) -> dict:
    return {"kind": "note", "label": {"ru": "Запись"}, "tags": ["лёд", "окно"],
            "body": {"ru": "\n".join(rng.choice(WORDS) for _ in range(rng.randint(1, 8)))}}


def edited(rng, body: dict) -> dict:
    b = copy.deepcopy(body)
    lines = b.get("body", {}).get("ru", "").split("\n")
    step = rng.randrange(5)
    if step == 0 and lines:
        lines[rng.randrange(len(lines))] = rng.choice(WORDS) + rng.choice(["", " ещё"])
    elif step == 1:
        lines.insert(rng.randint(0, len(lines)), rng.choice(WORDS))
    elif step == 2 and lines:
        del lines[rng.randrange(len(lines))]
    elif step == 3:
        b["tags"] = sorted(set(b.get("tags", [])) ^ {rng.choice(["a", "b", "лёд"])})
    else:
        b["label"] = {"ru": rng.choice(["Запись", "Заметка", "Итог"])}
    b["body"] = {"ru": "\n".join(lines)}
    return b


def key(body: dict) -> str:
    return content.version_key(body)


class Model:
    """One pair. own: own revisions; server: cloud revisions; view: the cloud revision this computer has pulled."""

    def __init__(self, rng):
        self.rng = rng
        first = start_body(rng)
        self.server = [first]
        self.server_renames: list[tuple[int, tuple[str, str]]] = []
        # the record came home from a bundle of the server: the import carries the hash, and every own edit keeps it
        self.own = [{**first, "key": "mine.note", "confidence": 0.5,
                     "provenance": {"import_source": "obsidian", "origin_revision_hash": canon.content_hash(first)}}]
        self.own_renames: list[tuple[int, tuple[str, str]]] = []
        self.view = 0
        self.present = True
        self.answers: list[Answer] = []
        self.seen: list[int] = []                 # server revision each answer saw
        self.wrote: list[tuple[int, int] | None] = []   # (own revision before, after) written by each answer
        self.review: list[str] = []
        self.own_reset = 0                        # own renames before an update are gone from the own text
        self.revisions: dict[tuple[str, int], tuple[dict, content.Revision]] = {}

    # facts
    def cloud(self) -> dict | None:
        return self.server[self.view] if self.present else None

    def newest_index(self) -> int | None:
        for i in range(len(self.answers) - 1, -1, -1):
            if not self.answers[i].undone:
                return i
        return None

    def common(self) -> content.Common | None:
        """The proven common revision of what this computer has: own revisions and the pulled cloud ones."""
        def rev(name: str, i: int, b: dict) -> content.Revision:
            cached = self.revisions.get((name, i))
            if cached is None or cached[0] is not b:
                cached = self.revisions[(name, i)] = (b, content.revision(f"{name}{i}", b))
            return cached[1]
        own = [rev("o", i, b) for i, b in enumerate(self.own)]
        cloud = [rev("c", j, b) for j, b in enumerate(self.server[:self.view + 1])]
        return content.common_revision(own, cloud)

    def base_body(self) -> dict | None:
        i = self.newest_index()
        if i is not None:
            return self.server[self.seen[i]]
        found = self.common()
        return None if found is None else self.own[int(found.own.id[1:])]

    def base_index(self) -> int:
        i = self.newest_index()
        if i is not None:
            return self.seen[i]
        found = self.common()
        return 0 if found is None else int(found.cloud.id[1:])

    def merged(self, choices=None, shuffle=False) -> merge.Merge:
        base, own, cloud = self.base_body(), self.own[-1], self.cloud()
        if shuffle:
            base, own, cloud = (None if x is None else dict(reversed(list(x.items()))) for x in (base, own, cloud))
        return merge.merge3(base, own, cloud, choices=choices,
                            renames_own=[p for i, p in self.own_renames if i > self.own_reset],
                            renames_cloud=[p for i, p in self.server_renames if i > self.base_index()])

    def facts(self) -> Facts:
        cloud = self.cloud()
        a = newest(self.answers)
        f = Facts(own_key=key(self.own[-1]), cloud_key=None if cloud is None else key(cloud),
                  base_key=base_of(self.answers, None if self.common() is None else self.common().own.key),
                  last_answer=a.answer if a else None)
        if state(f).kind == Kind.BOTH_CHANGED:
            f = dataclasses.replace(f, places=len(self.merged().places))
        return f

    def state(self):
        return state(self.facts())

    # answers
    def answer(self, name: str, body: dict | None):
        before = len(self.own) - 1
        if body is not None and key(body) != key(self.own[-1]):
            self.own.append(body)
            self.wrote.append((before, len(self.own) - 1))
        else:
            self.wrote.append(None)
        self.answers.append(Answer(name, key(self.cloud())))
        self.seen.append(self.view)

    def with_own_fields(self, body: dict) -> dict:
        mine = self.own[-1]
        return {**{k: v for k, v in body.items() if k not in OWN_FIELDS},
                **{k: mine[k] for k in OWN_FIELDS if k in mine}}

    def update(self):
        self.answer("update", self.with_own_fields(self.cloud()))
        self.own_reset = len(self.own) - 1

    def merge_(self):
        first = self.merged()
        picks = {p.path: self.rng.choice(["own", "cloud", "both"] if p.text else ["own", "cloud"])
                 for p in first.places}
        done = self.merged(picks)
        assert done.done
        self.answer("merge", done.body)

    def keep(self):
        self.answer("keep", None)

    def undo(self):
        for i in range(len(self.answers) - 1, -1, -1):
            if self.answers[i].undone:
                continue
            if self.answers[i].answer == "same":
                return
            wrote = self.wrote[i]
            if wrote is not None:
                if wrote[1] != len(self.own) - 1:
                    return                             # edited later: undo skips it, as records.revert does
                self.own.append(self.own[wrote[0]])
            self.answers[i] = Answer(self.answers[i].answer, self.answers[i].seen_key, undone=True)
            return


def answered_keys(m: Model) -> set[str]:
    return {a.seen_key for a in m.answers if not a.undone}


def returned_keys(m: Model) -> set[str]:
    keys = [key(b) for b in m.server]
    return {k for i, k in enumerate(keys) if k in keys[:i]}


def check_rules(m: Model, s) -> None:
    # 1: a text that was answered never asks again (unless the cloud left it and came back to it)
    cloud = m.cloud()
    if s.asks:
        k = key(cloud)
        assert k not in answered_keys(m) or k in returned_keys(m), "a cloud text asked about twice"
    # 3 and 4
    if s.kind == Kind.BOTH_CHANGED:
        plain, other = m.merged(), m.merged(shuffle=True)
        # a line both wrote (not in the base, once in own and once in cloud) stands once; twice only when a unit
        # that is in the base, in own and in cloud stands between the two copies (the same line added in two
        # separate places); never more, and never lost unless it is in a shown place
        def idents(b):
            return [merge._ident(u) for u in merge.units((b or {}).get("body", {}).get("ru", "")) if u.strip()]

        def lines(b):
            return collections.Counter(idents(b))
        # counted as the merge sees the texts: with the tag renames of both sides replayed
        seen = merge._replay(dict(m.base_body()), dict(m.own[-1]), dict(cloud),
                             [p for i, p in m.own_renames if i > m.own_reset],
                             [p for i, p in m.server_renames if i > m.base_index()], True)
        base_lines, own_lines, cloud_lines = (lines(x) for x in seen)
        merged = idents(plain.body)
        out_lines = collections.Counter(merged)
        shown = " ".join(f"{p.own}\n{p.cloud}" for p in plain.places if isinstance(p.own, str) or
                         isinstance(p.cloud, str))
        for k in set(own_lines) & set(cloud_lines):
            if k in base_lines or own_lines[k] != 1 or cloud_lines[k] != 1:
                continue
            n = out_lines[k]
            if n == 0:
                assert k in shown, (k, plain.body)
                continue
            assert n <= 2, (k, plain.body)
            if n == 2:
                first, second = (i for i, x in enumerate(merged) if x == k)
                assert any(base_lines[x] and own_lines[x] and cloud_lines[x] for x in merged[first + 1:second]), \
                    (k, plain.body)
        for p in plain.places:
            assert not merge._same(p.base, p.own) and not merge._same(p.base, p.cloud), p
        picks = {p.path: "cloud" for p in plain.places}
        assert key(m.merged(picks).body) == key(m.merged(picks, shuffle=True).body)
        assert [p.path for p in plain.places] == [p.path for p in other.places]


STEPS = ("own_edit", "own_rename", "cloud_edit", "cloud_rename", "exchange", "disconnect", "reconnect",
         "update", "merge", "keep", "undo", "propose", "accept", "repeat_line", "same_addition")


@pytest.mark.parametrize("seed", range(12))
def test_six_rules_hold_after_every_random_step(seed):
    rng = random.Random(seed)
    m = Model(rng)
    for _ in range(250):
        step = rng.choice(STEPS)
        before = m.state()
        own_before, answers_before, review_before = len(m.own), len(m.answers), len(m.review)
        answered = False
        if step == "own_edit":
            m.own.append(edited(rng, m.own[-1]))
        elif step == "own_rename":
            source = rng.choice(["лёд", "окно"])
            target = rng.choice(["лёд", "окно", "иней"])
            if source != target:
                m.own.append(writer.renamed(m.own[-1], [(source, target)]))
                m.own_renames.append((len(m.own) - 1, (source, target)))
        elif step == "cloud_edit":
            m.server.append(edited(rng, m.server[-1]))
        elif step == "cloud_rename":
            source, target = rng.choice([("лёд", "иней"), ("иней", "лёд"), ("окно", "рама")])
            m.server.append(writer.renamed(m.server[-1], [(source, target)]))
            m.server_renames.append((len(m.server) - 1, (source, target)))
        elif step == "exchange":
            if m.present:
                m.view = len(m.server) - 1
                after = m.state()
                if after.move_base:                         # the only write an exchange may make
                    m.answer("same", None)
                # 5
                assert len(m.own) == own_before
                assert len(m.answers) - answers_before == (1 if after.move_base else 0)
                assert all(a.answer == "same" for a in m.answers[answers_before:])
        elif step == "disconnect":
            m.present = False
        elif step == "reconnect":
            m.present = True
        elif step == "update" and before.kind in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED):
            m.update()
            answered = True
        elif step == "merge" and before.kind in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED):
            m.merge_()
            answered = True
        elif step == "keep" and before.kind in (Kind.CLOUD_NEWER, Kind.BOTH_CHANGED):
            m.keep()
            answered = True
        elif step == "undo":
            m.undo()
        elif step == "propose" and m.present:
            m.review.append(key(m.own[-1]))
            m.answer("send", None)                          # the sent text waits; the base is the cloud text seen
        elif step == "accept" and m.review:
            # a member accepts the proposal on the server (whole, with the server's own fields); edits go on
            m.server.append(merge.take_whole(m.server[-1], m.own[-1]))
            m.review.clear()
        elif step == "repeat_line":
            side = m.own if rng.random() < 0.5 else m.server
            b = copy.deepcopy(side[-1])
            lines = b["body"]["ru"].split("\n")
            lines.insert(rng.randint(0, len(lines)), rng.choice(lines))
            side.append({**b, "body": {"ru": "\n".join(lines)}})
        elif step == "same_addition":
            # both write the same new line at the end; then one of them replaces the line beside it
            line = rng.choice(WORDS) + " вместе"
            for side in (m.own, m.server):
                b = copy.deepcopy(side[-1])
                side.append({**b, "body": {"ru": b["body"]["ru"] + "\n" + line}})
            side = m.own if rng.random() < 0.5 else m.server
            b = copy.deepcopy(side[-1])
            lines = b["body"]["ru"].split("\n")
            if len(lines) > 1:
                lines[-2] = lines[-2] + " иначе"
                side.append({**b, "body": {"ru": "\n".join(lines)}})
        s = m.state()
        # 2
        if answered:
            assert s.kind in (Kind.SAME, Kind.OWN_GOES_ON), (step, s)
        # 6
        if step != "propose":
            assert len(m.review) <= review_before
        check_rules(m, s)
