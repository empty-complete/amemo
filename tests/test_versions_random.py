"""A random sequence on two computers and a server (fix round 3): edits on both sides, exchange, update, merge,
keep, take a dot, send, accept and undo, in an order drawn from a fixed seed. After every step each line a person
wrote is in a current text (mine or the main one on the server), in a place to choose (a proposal or a branch
on the server), or was removed by a person who saw it (a merge choice or taking another text). Lines are only ever
added by edits, so a line that is nowhere was lost silently."""
import random
import uuid

import pytest

from amemo.versions import actions
from amemo.versions.errors import VersionError
from sync_support import upload

pytest_plugins = ["test_team_service", "sync_support"]

SEEDS = [3, 17, 2026]
STEPS = 18
# refusals that are answers, not failures: the text moved, nothing to send, a choice or a connection is needed
FINE = {"version_moved", "send_refused", "not_found", "choice_missing", "nothing_to_merge", "no_own_version",
        "proposal_decided", "same_text", "needs_connection"}


def lines(body) -> set[str]:
    text = ((body or {}).get("body") or {}).get("ru") or ""
    return {x for x in text.split("\n") if x.startswith("w")}


class Play:
    def __init__(self, two, tmp_path, seed: int):
        self.a, self.b, self.server = two["a"], two["b"], two["server"]
        self.admin = two["world"]["admin"]["agent"]
        self.rnd = random.Random(seed)
        self.seed, self.k = seed, 0
        made = self.b.write({"kind": "document", "label": {"ru": f"Журнал {seed}"}, "body": {"ru": "w0"}},
                            crystal=None)
        self.p = uuid.UUID(str(made["records"][0]["record_id"]))
        upload(self.b, self.server, self.admin, tmp_path, [self.p])
        self.b.exchange()
        self.a.exchange()
        self.written = {"w0"}
        self.removed: set[str] = set()       # removed by a person who saw it
        self.log: list[str] = []

    # --- the texts ---

    def mine(self):
        return self.b.conn.execute("SELECT id, n, payload FROM atom_current WHERE atom_id = %s",
                                   (self.p,)).fetchone()

    def cloud_local(self, member):
        return member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                                   (member.crystal, self.p)).fetchone()[0]

    def everywhere(self) -> set[str]:
        seen = lines(self.mine()[2])
        for (body,) in self.server.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND "
                                           "review_state IN ('pending', 'declined')", (self.p,)):
            seen |= lines(body)
        seen |= lines(self.server.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                          (self.p,)).fetchone()[0])
        return seen

    def check(self):
        lost = self.written - self.removed - self.everywhere()
        assert not lost, f"seed {self.seed}: lost {sorted(lost)} after {self.log}"

    def new_line(self) -> str:
        self.k += 1
        line = f"w{self.seed}-{self.k}"
        self.written.add(line)
        return line

    @staticmethod
    def insert(text: str, line: str, rnd: random.Random) -> str:
        units = text.split("\n") if text else []
        units.insert(rnd.randint(0, len(units)), line)
        return "\n".join(units)

    # --- the steps ---

    def edit_mine(self):
        _, n, payload = self.mine()
        body = {**payload, "body": {"ru": self.insert(payload["body"]["ru"], self.new_line(), self.rnd)}}
        self.b.write(records=[(self.p, n, body)], crystal=None)

    def edit_cloud(self):
        self.a.exchange()
        local = self.cloud_local(self.a)
        _, n, payload = self.a.conn.execute("SELECT id, n, payload FROM atom_current WHERE atom_id = %s",
                                            (local,)).fetchone()
        body = {**payload, "body": {"ru": self.insert(payload["body"]["ru"], self.new_line(), self.rnd)}}
        self.a.write(records=[(local, n, body)])
        self.a.exchange()

    def exchange(self):
        self.b.exchange()

    def dots(self):
        local = self.cloud_local(self.b)
        return [r[0] for r in self.b.conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s ORDER BY n",
                                                  (local,))]

    def take(self, newest: bool = True):
        dots = self.dots()
        rev = dots[-1] if newest else self.rnd.choice(dots)
        before = lines(self.mine()[2])
        actions.take(self.b.conn, f"atm:{self.p}", {"revision": str(rev), "head": str(self.mine()[0])},
                     agent=self.b.agent)
        self.removed |= before - lines(self.mine()[2])        # the preview showed them going

    def take_dot(self):
        self.take(newest=False)

    def merge(self):
        rev = self.rnd.choice(self.dots())
        preview = actions.merge_preview(self.b.conn, f"atm:{self.p}", {"with": str(rev)}, agent=self.b.agent)
        pick = self.rnd.choice(["mine", "other", "both"])
        choices = [{"id": pl["id"], "take": pick if pick != "both" or pl["both_allowed"] else "mine"}
                   for pl in preview["places"]]
        before = lines(self.mine()[2])
        other = lines(self.b.conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (rev,)).fetchone()[0])
        chosen = actions.merge_preview(self.b.conn, f"atm:{self.p}", {"with": str(rev), "choices": choices,
                                                                      "digest": preview["digest"]},
                                       agent=self.b.agent) if choices else preview
        actions.merge(self.b.conn, f"atm:{self.p}", {"with": str(rev), "heads": preview["heads"],
                                                     "digest": chosen["result"]["digest"], "choices": choices},
                      agent=self.b.agent)
        if preview["places"]:                                  # a choice drops what the person did not pick
            self.removed |= (before | other) - lines(self.mine()[2])

    def keep(self):
        rev = self.dots()[-1]
        actions.keep(self.b.conn, f"atm:{self.p}", {"with": str(rev)}, agent=self.b.agent)

    def send(self):
        preview = actions.send_preview(self.b.conn, f"atm:{self.p}", {"crystal": str(self.b.crystal)},
                                       agent=self.b.agent)
        if preview["blocked"] is not None:
            return
        actions.send(self.b.conn, f"atm:{self.p}", {"crystal": str(self.b.crystal), "digest": preview["digest"],
                                                    "head": str(self.mine()[0])}, agent=self.b.agent)

    def accept(self):
        item = self.server.execute(
            "SELECT i.id FROM review_item i JOIN atom_revision r ON r.id = i.atom_revision_id WHERE r.atom_id = %s "
            "AND r.review_state = 'pending' AND i.details->>'proposal' = 'true' ORDER BY i.created_at DESC LIMIT 1",
            (self.p,)).fetchone()
        if item is None:
            return
        shown = actions.proposal_preview(self.server, f"atm:{self.p}", item[0], agent=self.admin)
        how = self.rnd.choice(["accept", "accept", "branch", "take"])
        main = self.server.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (self.p,)).fetchone()[0]
        proposal = self.server.execute("SELECT r.payload FROM review_item i JOIN atom_revision r ON "
                                       "r.id = i.atom_revision_id WHERE i.id = %s", (item[0],)).fetchone()[0]
        if how == "branch":
            actions.proposal_answer(self.server, f"atm:{self.p}", item[0], {"answer": "branch"}, agent=self.admin)
        else:
            pick = self.rnd.choice(["mine", "other", "both"])
            choices = [{"id": pl["id"], "take": pick if pick != "both" or pl["both_allowed"] else "mine"}
                       for pl in shown["places"]] if how == "accept" else []
            actions.proposal_answer(self.server, f"atm:{self.p}", item[0], {
                "answer": how, "heads": shown["heads"], "digest": shown["digest"], "choices": choices},
                agent=self.admin)
            after = lines(self.server.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                              (self.p,)).fetchone()[0])
            if how == "take" or shown["places"]:     # «Взять целиком» or a choice: the member saw what goes
                self.removed |= (lines(main) | lines(proposal)) - after
        self.a.exchange()

    def undo(self):
        last = self.b.conn.execute("SELECT id FROM version_answer WHERE undone_at IS NULL AND agent = %s "
                                   "ORDER BY at DESC LIMIT 1", (self.b.agent,)).fetchone()
        if last is not None:
            actions.undo(self.b.conn, {"answer": str(last[0])}, agent=self.b.agent)

    STEPS = {"edit_mine": 3, "edit_cloud": 3, "exchange": 3, "take": 1, "merge": 2, "keep": 1, "take_dot": 1,
             "send": 2, "accept": 2, "undo": 1}

    def run(self, steps: int):
        names = [n for n, w in self.STEPS.items() for _ in range(w)]
        for _ in range(steps):
            name = self.rnd.choice(names)
            self.log.append(name)
            try:
                getattr(self, name)()
            except VersionError as e:
                if e.code not in FINE:
                    raise
                self.log.append(f"({e.code})")
            self.check()


@pytest.mark.parametrize("seed", SEEDS)
def test_a_random_sequence_never_loses_a_line(two, tmp_path, seed):
    Play(two, tmp_path, seed).run(STEPS)
