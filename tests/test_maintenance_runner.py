"""One background pass with an injected spawn, executors and link store: lease, pause, checkpoint, roles, sealing."""
import contextlib
import hashlib
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from amemo import db, enrichment, link_review
from amemo.maintenance import progress, runner, runs, scan
from amemo.maintenance.attest import ModelEvidence
from maintenance_support import before_the_rule, cloud
from requests_support import OWNER, Model, say, text, write


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    runs.set_flags(pg, enabled=True)
    return pg


class FakeExecutors:
    """The executors seam (argv, evidence, availability) without any real client."""
    OBSERVABLE = ("claude-code",)

    def __init__(self, missing=()):
        self.missing = set(missing)

    def available(self, client, env=None):
        if client not in ("claude-code", "codex"):
            return "executor_unsupported"
        return "executor_missing" if client in self.missing else None

    def claude_argv(self, claude, *, model, prompt, mcp_config):
        return ["claude", "-p", prompt, "--model", model, "--mcp-config", str(mcp_config)]

    def codex_argv(self, codex, *, model, prompt, amemo):
        return ["codex", "exec", "--json", "-m", model, prompt]

    def evidence(self, client, requested, stdout, *, run_id=None):
        digest = hashlib.sha256(stdout.encode()).hexdigest()
        try:
            models = tuple(json.loads(stdout).get("modelUsage", {})) if client == "claude-code" else ()
        except ValueError:
            models = ()
        ok = models == (requested,)
        return ModelEvidence(client=client, requested=requested, model=requested if ok else None,
                             source="observed" if ok else "unknown", evidence_sha256=digest, run_id=run_id,
                             models=models, reason=None if ok else "no_model")


class FakeStore:
    def __init__(self):
        self.calls = []

    def reconcile(self, conn):
        self.calls.append(("reconcile",))
        return {}

    def reviewable(self, conn):
        return True

    def mark_waiting(self, conn, *, reason):
        self.calls.append(("mark_waiting", reason))
        return 0

    def complete_run(self, conn, evidence):
        self.calls.append(("complete_run", evidence.role, evidence.model, evidence.model_source, evidence.run_id))
        return {}


class Spawner:
    """Records each child: argv, the credential it was given (checked live), and returns a scripted result."""

    def __init__(self, kb, results=None, *, scan_window=True):
        self.kb, self.results, self.seen, self.scan_window = kb, results or {}, [], scan_window
        self.read = []                                       # what the linker was given to read

    def __call__(self, argv, *, env, timeout, cwd=None):
        role = "linker" if "amemo-link skill" in argv[2] or "amemo-link skill" in argv[-1] else "reviewer"
        secret = env.get("AMEMO_RUN_CREDENTIAL")
        p = runs.principal(self.kb, secret)
        self.seen.append({"role": role, "argv": argv, "principal": p, "env": env, "secret": secret})
        if role == "linker" and p is not None and self.scan_window:     # what amemo_link_changes does for an agent
            cursor = None
            while True:
                page = scan.changed(self.kb, p, cursor=cursor, limit=200)
                self.read += [item["ref"] for item in page["items"]]
                if page["complete"]:
                    break
                cursor = page["next"]
        model = argv[argv.index("--model") + 1] if "--model" in argv else argv[argv.index("-m") + 1]
        state, reason, out = self.results.get(role, ("done", None, json.dumps({"modelUsage": {model: {}}})))
        return SimpleNamespace(state=state, reason=reason, stdout=out, detail=None)


@contextlib.contextmanager
def something_new():
    """A window with something to read: most tests write no records at all, or write them a moment ago."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(scan, "waiting", lambda *_: True)
        yield


def go(kb, env=None, *, window=something_new, **kw):
    spawn = kw.pop("spawn", None) or Spawner(kb)
    store = kw.pop("store", None) or FakeStore()
    ex = kw.pop("executors", None) or FakeExecutors()
    env = {"PATH": "/usr/bin", **(env or {})}
    with window():
        out = runner.run_once(kb, env, spawn=spawn, store=store, executors=ex, amemo=["amemo"], **kw)
    return out, spawn, store


SAME_CLI = {"AMEMO_MAINTAIN_REVIEWER": "claude-code:claude-sonnet-5-5"}


@pytest.fixture
def strict(kb):
    runs.set_flags(kb, independent_review=True)


def test_one_keeper_reviews_in_a_second_run_with_its_own_model(kb):
    out, spawn, _ = go(kb)
    assert out["publication"] == {"enabled": True, "reason": None}
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    linker, reviewer = spawn.seen
    assert linker["secret"] != reviewer["secret"]
    assert out["executors"]["reviewer"] == {"client": "claude-code", "model": "claude-opus-5-5", "effort": None,
                                            "source": "keeper",
                                            "available": True, "reason": None}
    assert "model_unattested" not in out["reasons"]


def test_one_keeper_on_an_unobservable_client_still_reviews(kb):
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_LINKER": "codex:gpt-5.5-codex"})
    assert out["publication"]["enabled"] and [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    assert out["result"] == "done" and "model_unattested" not in out["reasons"]


def test_turning_on_checking_by_another_model_uses_the_saved_reviewer_again(kb):
    runs.set_executor(kb, "reviewer", "claude-code:claude-sonnet-5-5")
    out, _, _ = go(kb)
    assert out["executors"]["reviewer"]["model"] == "claude-opus-5-5"
    runs.set_flags(kb, independent_review=True)
    out, _, _ = go(kb)
    assert out["executors"]["reviewer"]["model"] == "claude-sonnet-5-5" and out["publication"]["enabled"]


def test_paused_does_nothing_and_stays_paused(kb):
    runs.set_flags(kb, paused=True)
    out, spawn, store = go(kb)
    assert out["result"] == "paused" and spawn.seen == [] and store.calls == []
    st = runs.state(kb)
    assert st["paused"] and st["last_result"] == "paused"


def test_scheduled_pass_does_nothing_while_disabled(kb, monkeypatch):
    from amemo.catalyst import recovery
    monkeypatch.setattr(recovery, "live", lambda: True)
    runs.set_flags(kb, enabled=False)
    out, spawn, _ = go(kb, scheduled=True)
    assert out["result"] == "skipped" and out["reasons"] == ["disabled"] and spawn.seen == []


def test_manual_one_shot_runs_while_disabled(kb):
    runs.set_flags(kb, enabled=False)
    out, spawn, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and len(spawn.seen) == 2


def test_lease_held_elsewhere_runs_nothing_and_keeps_last_result(kb):
    runs.set_result(kb, "done")
    runs.force_holder(kb, "other", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    out, spawn, _ = go(kb)
    assert out["result"] == "lease_held" and spawn.seen == []
    assert runs.state(kb)["last_result"] == "done"


def test_same_cli_distinct_models_publish_path(kb):
    out, spawn, store = go(kb, SAME_CLI)
    assert out["result"] == "done" and "backfill" in out["flags"]
    assert out["publication"] == {"enabled": True, "reason": None}
    linker, reviewer = spawn.seen
    assert linker["principal"].role == "linker" and reviewer["principal"].role == "reviewer"
    assert linker["secret"] != reviewer["secret"]                       # separate credentials
    assert runs.principal(kb, linker["secret"]) is None                 # revoked after the run
    assert store.calls[0] == ("reconcile",)
    sealed = [c for c in store.calls if c[0] == "complete_run"]
    assert [(c[1], c[2], c[3]) for c in sealed] == [("linker", "claude-opus-5-5", "observed"),
                                                    ("reviewer", "claude-sonnet-5-5", "observed")]
    assert runs.state(kb)["checkpoint"] is not None and runs.state(kb)["last_result"] == "done"


def left_staged(kb, *answers):
    """A pass that stopped between the end of its reviewer and the seal: an accepted link from each of the records to
    one question. The ids of the proposals in this order, and the run of the reviewer."""
    from test_link_review import end, note, staged_accept

    def principal_for(role, model):
        run = runs.start(kb, role=role, client="claude-code", requested=model, interval_end=None)
        principal = runs.principal(kb, runs.issue_credential(kb, run))
        runs.record_evidence(kb, run, FakeExecutors().evidence(
            "claude-code", model, json.dumps({"modelUsage": {model: {}}}), run_id=str(run)))
        return principal

    q = note(kb, "question", "When did it arrive?", kind="question")
    proposer = principal_for("linker", "claude-opus-5-5")
    pids = [link_review.propose(kb, principal=proposer, rel="answers", src=end(kb, a, "at noon"),
                                dst=end(kb, q, "When"), reason="gives the arrival time",
                                rules_version="linking/1")["proposal_id"] for a in answers]
    runs.finish(kb, proposer.run_id, state="done")
    runner._seal(kb, enrichment.STORE, proposer.run_id)
    reviewer = principal_for("reviewer", "claude-sonnet-5-5")
    for pid in pids:
        staged_accept(kb, pid, reviewer)
    runs.finish(kb, reviewer.run_id, state="done")
    assert kb.execute("SELECT DISTINCT outcome FROM link_review").fetchall() == [("staged",)]
    return pids, reviewer.run_id


def ended(kb, pid):
    return kb.execute("SELECT state, pending_reason FROM link_proposal WHERE id = %s", (pid,)).fetchone()


def starts(kb):
    """The records the active links start in."""
    return [f"atm:{row[0]}" for row in kb.execute("SELECT src_atom FROM link WHERE retired_at IS NULL")]


def test_next_pass_finishes_a_review_after_runner_stopped_between_finish_and_seal(kb):
    from test_link_review import note

    a = note(kb, "answer", "It arrived at noon.")
    (pid,), _run = left_staged(kb, a)
    go(kb, SAME_CLI, store=enrichment.STORE)
    assert ended(kb, pid) == ("published", None) and starts(kb) == [a]


def test_a_verdict_stuck_on_a_cloud_record_is_closed_by_the_next_pass(kb):
    """0.1.0a19 left accepted links that the guard of the crystal refuses: every pass began with them and fell. The
    next pass closes such a verdict with its reason, uses the one after it and asks no model about either again."""
    from test_link_review import note

    theirs, own = note(kb, "theirs", "It arrived at noon."), note(kb, "own", "The driver came at noon.")
    cloud(kb, theirs)
    with before_the_rule():
        (stuck, good), reviewer = left_staged(kb, theirs, own)
    out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, window=contextlib.nullcontext)
    assert out["result"] == "done" and spawn.seen == []
    assert ended(kb, stuck) == ("withdrawn", "cloud_record") and ended(kb, good) == ("published", None)
    assert starts(kb) == [own]
    assert runner._handled(kb, reviewer, "reviewer") == 1                    # what was put aside is not work done


def test_a_verdict_that_fails_twice_no_longer_stops_the_pass(kb, monkeypatch):
    from test_link_review import note

    first, second = note(kb, "first", "It arrived at noon."), note(kb, "second", "The driver came at noon.")
    (broken, good), _run = left_staged(kb, first, second)
    publish = link_review._publish

    def fails(conn, p):
        if str(p["id"]) == broken:
            raise KeyError("kind")
        return publish(conn, p)

    monkeypatch.setattr(link_review, "_publish", fails)
    with pytest.raises(KeyError):                                            # a fault is not hidden the first time
        go(kb, SAME_CLI, store=enrichment.STORE, window=contextlib.nullcontext)
    assert ended(kb, broken) == ("pending", None)
    out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, window=contextlib.nullcontext)
    assert out["result"] == "done" and spawn.seen == []
    assert ended(kb, broken) == ("withdrawn", "not_written") and ended(kb, good) == ("published", None)
    assert starts(kb) == [second]


class Working(Spawner):
    """The linker offers one link between an own and a cloud record, and the reviewer accepts what it is given."""

    def __init__(self, kb, own, theirs):
        super().__init__(kb)
        self.own, self.theirs, self.total = own, theirs, None

    def __call__(self, argv, **kw):
        from amemo import link_review_claims as claims
        from test_link_review import end

        done, kb = super().__call__(argv, **kw), self.kb
        principal = self.seen[-1]["principal"]
        if self.seen[-1]["role"] == "linker":
            self.total = progress.progress(kb)["total"]
            link_review.propose(kb, principal=principal, rel="see_also", src=end(kb, self.own, "ten pages"),
                                dst=end(kb, self.theirs, "Ten pages"), reason="the same reading habit",
                                rules_version="linking/1")
        else:
            for item in claims.claim(kb, principal=principal, limit=20):
                claims.resolve(kb, item["proposal_id"], principal=principal, verdict="accept",
                               reason="both notes speak of ten pages")
        return done


def test_a_pass_over_an_own_and_a_cloud_record_goes_to_its_end(kb):
    from test_link_review import note

    theirs, own = note(kb, "theirs", "Ten pages a day is enough."), note(kb, "own", "We read ten pages a day.")
    cloud(kb, theirs)
    out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, spawn=Working(kb, own, theirs))
    assert out["result"] == "done" and [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    assert starts(kb) == [own]                         # the proposal keeps the ends in the order of their ids
    out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, window=contextlib.nullcontext)
    assert out["result"] == "done" and spawn.seen == []


def test_a_link_to_a_cloud_record_that_changed_is_looked_for_again(kb, monkeypatch):
    """The exchange brings a new revision of the cloud record: the link to the old one is hidden, and the own record
    is given to the linker once more, not at every pass."""
    from amemo import records, sync
    from test_link_review import edit, note

    theirs, own = note(kb, "theirs", "Ten pages a day is enough."), note(kb, "own", "We read ten pages a day.")
    crystal = cloud(kb, theirs)
    monkeypatch.setattr(scan, "window_end", lambda conn, *, lag=None: conn.execute(
        "SELECT clock_timestamp()").fetchone()[0])     # other tests' open transactions hold the real one back

    def one_pass():
        out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, spawn=Working(kb, own, theirs),
                           window=contextlib.nullcontext)
        assert out["result"] == "done"
        return spawn.read, spawn.total, [c["role"] for c in spawn.seen]

    assert one_pass() == ([own], 1, ["linker", "reviewer"]) and starts(kb) == [own]
    assert one_pass() == ([], None, [])
    with monkeypatch.context() as patch, sync.applying(kb, crystal):
        patch.setattr(records, "_hide_outdated_links", lambda *_: None)      # the exchange leaves it to the pass
        edit(kb, theirs, "Ten pages a day, or twenty.")
    assert one_pass() == ([own], 1, ["linker", "reviewer"]) and starts(kb) == [own]
    assert kb.execute("SELECT state, count(*) FROM link_proposal GROUP BY 1 ORDER BY 1").fetchall() == [
        ("published", 1), ("stale", 1)]
    assert one_pass() == ([], None, [])


def test_a_refusal_that_belongs_to_no_item_ends_the_pass_with_a_reason(kb):
    import psycopg

    class Refused(FakeStore):
        def reconcile(self, conn):
            raise psycopg.errors.RaiseException("amemo_sync: change its records through the server")

    out, spawn, _ = go(kb, SAME_CLI, store=Refused())
    assert (out["result"], out["reasons"]) == ("failed", ["runner_error"]) and spawn.seen == []
    assert runs.state(kb)["last_result"] == "failed"


def test_models_start_only_for_something_to_read_or_to_judge(kb, strict):
    from test_link_review import end, note

    def real():
        out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE, window=contextlib.nullcontext)
        assert out["result"] == "done"
        return out, [c["role"] for c in spawn.seen]

    q = note(kb, "question", "When did it arrive?", kind="question")
    a = note(kb, "answer", "It arrived at noon.")
    out, started = real()                                              # the notes are younger than the window's end
    assert started == [] and out["reasons"] == [] and out["reviewer"]["reason"] == "nothing_to_review"
    checkpoint = runs.state(kb)["checkpoint"]
    assert checkpoint is not None
    assert [(r["state"], "empty" in r["flags"]) for r in runs.recent(kb)] == [("done", True)]
    assert kb.execute("SELECT count(*) FROM model_run").fetchone() == (0,)

    run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    link_review.propose(kb, principal=runs.principal(kb, runs.issue_credential(kb, run)), rel="answers",
                        src=end(kb, a, "at noon"), dst=end(kb, q, "When"), reason="gives the arrival time",
                        rules_version="linking/1")
    runs.finish(kb, run, state="done")
    out, started = real()
    assert started == ["reviewer"] and "backfill" not in out["flags"]

    now = datetime.now(timezone.utc)
    assert scan.waiting(kb, None, now + timedelta(minutes=1)) and scan.waiting(kb, checkpoint, now)
    assert not scan.waiting(kb, now + timedelta(minutes=1), now + timedelta(minutes=2))


def test_isolated_children_receive_their_packaged_skill(kb):
    from amemo.agents.install import skill_text

    _, spawn, _ = go(kb, SAME_CLI)
    for child in spawn.seen:
        skill = "amemo-link" if child["role"] == "linker" else "amemo-link-review"
        prompt = child["argv"][2]
        assert skill_text(skill).strip() in prompt


def test_clarity_guidance_reaches_both_children_only_when_owner_opts_in(kb):
    _, spawn, _ = go(kb, SAME_CLI)
    # the skill itself names clarify for proposed titles (the owner decides those); the wording-edit guidance is
    # what the owner's permission adds
    assert all("op clarify" not in child["argv"][2] and "compare the pinned original" not in child["argv"][2]
               for child in spawn.seen)
    runs.set_flags(kb, allow_clarity=True)
    _, spawn, _ = go(kb, SAME_CLI)
    prompts = {child["role"]: child["argv"][2] for child in spawn.seen}
    assert "op clarify" in prompts["linker"]
    assert "compare the pinned original" in prompts["reviewer"]


def test_linker_that_exits_zero_without_scanning_keeps_the_interval(kb):
    out, spawn, store = go(kb, SAME_CLI, spawn=Spawner(kb, scan_window=False))
    assert out["result"] == "failed" and "scan_incomplete" in out["reasons"]
    assert out["linker"]["state"] == "failed" and out["linker"]["reason"] == "scan_incomplete"
    assert [c["role"] for c in spawn.seen] == ["linker"] and runs.state(kb)["checkpoint"] is None
    assert [c[1] for c in store.calls if c[0] == "complete_run"] == ["linker"]


class AnyClient(FakeExecutors):
    def available(self, client, env=None):
        return None


class SlowTools(Spawner):
    """A client that goes on without the amemo tools at the given starts (counted from 0)."""

    def __init__(self, kb, idle, then=None):
        super().__init__(kb)
        self.idle, self.then = idle, then

    def __call__(self, argv, *, env, timeout, cwd=None):
        assert cwd.is_dir() and 0 < timeout <= runner.TIMEOUT
        self.scan_window = len(self.seen) not in self.idle
        super().__call__(argv, env=env, timeout=timeout, cwd=cwd)
        events = [{"type": "text", "part": {"text": "ready"}}]
        if self.scan_window:
            events.insert(0, {"type": "tool_use", "part": {"tool": "amemo_amemo_link_changes"}})
        elif self.then:
            self.kb.execute(self.then)
        return SimpleNamespace(state="done", reason=None, stdout="\n".join(map(json.dumps, events)), detail=None)


OPENCODE = {"AMEMO_MAINTAIN_LINKER": "opencode:openai/gpt-5.4"}


def test_opencode_without_the_tools_is_started_once_more_in_the_same_run(kb):
    out, spawn, _ = go(kb, OPENCODE, spawn=SlowTools(kb, {0, 2}), executors=AnyClient())
    assert [c["role"] for c in spawn.seen] == ["linker", "linker", "reviewer", "reviewer"]
    assert out["result"] == "done" and out["linker"]["state"] == out["reviewer"]["state"] == "done"
    assert spawn.seen[0]["secret"] == spawn.seen[1]["secret"] and len(runs.recent(kb)) == 2


def test_opencode_twice_without_the_tools_names_the_reason_for_every_role(kb):
    out, spawn, _ = go(kb, OPENCODE, spawn=SlowTools(kb, {0, 1}), executors=AnyClient())
    assert out["result"] == "failed" and out["linker"]["reason"] == "tools_missing" and len(spawn.seen) == 2
    assert out["verifier"]["reason"] == "tools_missing" and runs.state(kb)["checkpoint"] is None
    out, spawn, store = go(kb, OPENCODE, spawn=SlowTools(kb, {1, 2}), executors=AnyClient())
    assert out["linker"]["state"] == "done" and out["reviewer"]["reason"] == "tools_missing" and len(spawn.seen) == 3
    assert "tools_missing" in out["reasons"] and ("mark_waiting", "reviewer_unavailable") in store.calls


@pytest.mark.parametrize("then, reason", [
    ("UPDATE maintenance_state SET paused = true", "tools_missing"),
    ("UPDATE catalyst_policy_epoch SET epoch = epoch + 1", "policy_changed")])
def test_opencode_is_not_started_again_when_the_owner_stopped_it(kb, then, reason):
    out, spawn, _ = go(kb, OPENCODE, spawn=SlowTools(kb, {0}, then), executors=AnyClient())
    assert len(spawn.seen) == 1 and out["result"] == "failed" and reason in out["reasons"]


def test_another_client_without_the_tools_is_started_once(kb):
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_LINKER": "codex:gpt-5.5-codex"}, spawn=SlowTools(kb, {0}))
    assert len(spawn.seen) == 1 and out["linker"]["reason"] == "scan_incomplete"


def test_credential_only_in_child_environment(kb):
    _, spawn, _ = go(kb, SAME_CLI)
    for child in spawn.seen:
        assert child["secret"] and not any(child["secret"] in a for a in child["argv"])
        assert "AMEMO_AS_MODEL" not in child["env"]


def test_self_reported_model_is_dropped_from_child_env(kb):
    _, spawn, _ = go(kb, {**SAME_CLI, "AMEMO_AS_MODEL": "claude-sonnet-5-5", "AMEMO_RUN_CREDENTIAL": "amr_old"})
    assert all(c["env"]["AMEMO_RUN_CREDENTIAL"] != "amr_old" and "AMEMO_AS_MODEL" not in c["env"]
               for c in spawn.seen)


def test_default_codex_reviewer_cannot_publish_and_says_why(kb, strict):
    out, spawn, store = go(kb)
    assert out["result"] == "done"
    assert out["publication"]["enabled"] is False and out["publication"]["reason"] == "model_unattested"
    assert [c["role"] for c in spawn.seen] == ["linker"]                # no wasted reviewer run
    assert out["reviewer"] == {"state": "skipped", "reason": "model_unattested"}
    assert ("mark_waiting", "reviewer_unavailable") in store.calls
    assert "model_unattested" in runs.state(kb)["last_reasons"]


def test_same_model_is_refused_before_any_spawn(kb, strict):
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_REVIEWER": "claude-code:claude-opus-5-5"})
    assert out["result"] == "refused" and out["reasons"] == ["same_model"] and spawn.seen == []


def test_same_family_is_refused(kb, strict):
    out, _, _ = go(kb, {"AMEMO_MAINTAIN_REVIEWER": "claude-code:claude-opus-5-5-20261101"})
    assert out["reasons"] == ["same_model"]


def test_alias_is_refused_as_unpinned(kb):
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_LINKER": "claude-code:opus"})
    assert out["result"] == "refused" and out["reasons"] == ["model_unpinned"] and spawn.seen == []


def test_unsupported_client_is_refused(kb):
    out, _, _ = go(kb, {"AMEMO_MAINTAIN_LINKER": "cowork:claude-opus-5-5"})
    assert out["result"] == "refused" and out["reasons"] == ["executor_unsupported"]


def test_missing_linker_executable_skips_and_keeps_checkpoint(kb):
    out, spawn, _ = go(kb, SAME_CLI, executors=FakeExecutors(missing={"claude-code"}))
    assert out["result"] == "skipped" and "executor_missing" in out["reasons"] and spawn.seen == []
    assert runs.state(kb)["checkpoint"] is None


def test_missing_reviewer_keeps_proposals_waiting(kb):
    out, spawn, store = go(kb, {"AMEMO_MAINTAIN_REVIEWER": "codex:gpt-5.5-codex"},
                           executors=FakeExecutors(missing={"codex"}))
    assert out["result"] == "done" and out["reviewer"]["reason"] == "executor_missing"
    assert ("mark_waiting", "reviewer_unavailable") in store.calls


def test_model_unavailable_linker_fails_keeps_checkpoint_and_next_run_catches_up(kb):
    spawn = Spawner(kb, {"linker": ("failed", "model_unavailable", "")})
    out, _, store = go(kb, SAME_CLI, spawn=spawn)
    assert out["result"] == "failed" and "model_unavailable" in out["reasons"]
    assert [c["role"] for c in spawn.seen] == ["linker"]               # no reviewer over a failed interval
    assert runs.state(kb)["checkpoint"] is None
    assert [c[3] for c in store.calls if c[0] == "complete_run"] == ["unknown"]   # sealed unattested
    out, _, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and "backfill" in out["flags"] and runs.state(kb)["checkpoint"] is not None


def test_reviewer_without_model_evidence_stays_pending(kb, strict):
    spawn = Spawner(kb, {"reviewer": ("done", None, json.dumps({"modelUsage": {}}))})
    out, _, store = go(kb, SAME_CLI, spawn=spawn)
    sealed = [c for c in store.calls if c[0] == "complete_run"]
    assert sealed[-1][1:4] == ("reviewer", None, "unknown")
    assert out["result"] == "done" and "model_unattested" in out["reasons"]


class Pausing(Spawner):
    """The person presses «Пауза» while the linker is at the second of its pages, one record on each."""

    def __call__(self, argv, **kw):
        self.scan_window = False
        super().__call__(argv, **kw)
        principal = self.seen[-1]["principal"]
        first = scan.changed(self.kb, principal, limit=1)
        scan.changed(self.kb, principal, cursor=first["next"], limit=1)
        runs.ask_stop(self.kb)
        return SimpleNamespace(state="failed", reason="cancelled", stdout="", detail=None)


@pytest.mark.parametrize("again", (False, True))
def test_a_stopped_pass_keeps_what_is_done_and_the_next_one_goes_on_from_there(kb, monkeypatch, again):
    """again — everything was read once, and a changed access of Catalyst makes him read it from the beginning."""
    from test_link_review import note

    _, second, third = (note(kb, key, f"The {key} thing.") for key in ("first", "second", "third"))
    monkeypatch.setattr(scan, "window_end", lambda conn, *, lag=None: conn.execute(
        "SELECT clock_timestamp()").fetchone()[0])     # other tests' open transactions hold the real one back
    if again:
        go(kb, SAME_CLI, window=contextlib.nullcontext)
        kb.execute("UPDATE catalyst_policy_epoch SET epoch = epoch + 1")
    out, spawn, _ = go(kb, SAME_CLI, spawn=Pausing(kb), window=contextlib.nullcontext)
    assert (out["result"], out["reasons"]) == ("partial", ["stopped"])
    assert [c["role"] for c in spawn.seen] == ["linker"] and out["linker"]["state"] == "done"
    assert runs.state(kb)["last_result"] == "partial"
    out, spawn, _ = go(kb, SAME_CLI, window=contextlib.nullcontext)
    assert out["result"] == "done" and spawn.read == [second, third]


def test_a_pass_stopped_before_its_first_model_has_proposed_nothing(kb, monkeypatch):
    from test_link_review import note

    other, own = note(kb, "other", "Ten pages a day is enough."), note(kb, "own", "We read ten pages a day.")
    go(kb, SAME_CLI, store=enrichment.STORE, spawn=Working(kb, own, other))
    assert progress.progress(kb)["last"]["proposed"]["links"] == 1
    monkeypatch.setattr(runner, "_duplicates", lambda conn: runs.ask_stop(conn) or {})     # «Пауза» at the start
    out, spawn, _ = go(kb, SAME_CLI, store=enrichment.STORE)
    assert out["result"] == "partial" and spawn.seen == []
    assert progress.progress(kb)["last"]["proposed"]["links"] == 0


def test_a_client_gets_time_for_the_record_it_is_at(kb, monkeypatch):
    now = [100.0]
    monkeypatch.setattr(runner, "time", SimpleNamespace(monotonic=lambda: now[0]))

    def later(wish, seconds):
        now[0] += seconds
        return wish.is_set()

    with runs.lease(kb, holder="me"):
        run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
        wish = runner.Wish(kb)
        assert not later(wish, 5)
        runs.ask_stop(kb)
        assert not later(wish, 2) and not later(wish, runner.GRACE - 5)
        kb.execute("UPDATE maintenance_run SET scan_seen = 1 WHERE id = %s", (run,))
        assert later(wish, 2)                                       # done with it
        slow = runner.Wish(kb)
        assert not later(slow, 2) and later(slow, runner.GRACE)     # not longer than this
        closing = runner.Wish(kb, SimpleNamespace(is_set=lambda: True))
        assert closing.is_set()                                     # the end of the app waits for nothing


def test_a_portion_of_comparing_gets_minutes_its_verdicts_come_in_one_call(kb, monkeypatch):
    now = [100.0]
    monkeypatch.setattr(runner, "time", SimpleNamespace(monotonic=lambda: now[0]))
    with runs.lease(kb, holder="me"):
        runs.start(kb, role="verifier", client="claude-code", requested="claude-opus-5-5", interval_end=None)
        runs.ask_stop(kb)
        wish = runner.Wish(kb)
        for seconds, over in ((0, False), (runner.GRACE + 5, False), (runner.PORTION_GRACE, True)):
            now[0] += seconds
            assert wish.is_set() is over


def test_links_once_a_week_hold_only_the_passes_nobody_asked_for(kb, monkeypatch):
    from amemo.catalyst import recovery

    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(recovery, "credential_live", lambda *_: True)
    kb.execute("UPDATE maintenance_state SET links_weekly = true")
    out, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert out["result"] == "done" and [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    checkpoint = runs.state(kb)["checkpoint"]
    out, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert out["result"] == "done" and spawn.seen == [] and out["linker"]["reason"] == "links_weekly"
    assert runs.state(kb)["checkpoint"] == checkpoint               # what was not read waits for its week
    _, spawn, _ = go(kb, SAME_CLI)
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]
    kb.execute("UPDATE maintenance_run SET finished_at = finished_at - interval '7 days'")
    _, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert [c["role"] for c in spawn.seen] == ["linker", "reviewer"]


def test_a_switched_off_linker_looks_for_no_links_and_a_rewritten_task_goes_with_its_helper(kb):
    from amemo.catalyst import resources

    owner = resources.owner_of(kb, runs.owner())
    kb.execute("INSERT INTO catalyst_team(owner, config) VALUES (%s, %s)",
               (owner, json.dumps({"tasks": {"linker": "Связывай только опоры."}})))
    kb.execute("INSERT INTO catalyst_role_state(owner, role_id, archived) VALUES (%s, 'linker', true)", (owner,))
    out, spawn, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and out["linker"]["reason"] == "linker_off"
    assert [c["role"] for c in spawn.seen] == ["reviewer"]          # the proposals of other agents are still judged
    assert runs.state(kb)["checkpoint"] is None                     # nothing counts as read
    kb.execute("UPDATE catalyst_role_state SET archived = false")
    _, spawn, _ = go(kb, SAME_CLI)
    assert ["Связывай только опоры." in c["argv"][2] for c in spawn.seen] == [True, False]


def test_second_pass_reads_from_checkpoint(kb):
    go(kb, SAME_CLI)
    cp = runs.state(kb)["checkpoint"]
    out, spawn, _ = go(kb, SAME_CLI)
    assert "backfill" not in out["flags"] and cp.isoformat() in spawn.seen[0]["argv"][2]


def test_text_only_pass_is_flagged(kb):
    out, _, _ = go(kb, SAME_CLI, semantic_ok=False)
    assert "text_only" in out["flags"]


def test_executor_from_database_and_env_overrides_it(kb, strict):
    runs.set_executor(kb, "reviewer", "claude-code:claude-sonnet-5-5")
    out, spawn, _ = go(kb)
    assert out["publication"]["enabled"] and len(spawn.seen) == 2
    out, spawn, _ = go(kb, {"AMEMO_MAINTAIN_REVIEWER": "codex:gpt-5.5-codex"})
    assert out["publication"]["reason"] == "model_unattested"


def test_runs_have_english_labels(kb):
    out, _, _ = go(kb)
    assert out["label"] and out["label"].isascii()
    assert runner.label({"result": "paused"}) == "Paused by the owner; nothing ran."


def test_the_notes_of_the_person_are_read_first_and_their_failure_stops_nothing(kb, store, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    note = write(kb, store, "Менять трос весной. Поставь тег опоры.")
    seen = []
    model = Model(lambda _note, _data: [say("tag", "Поставь тег опоры", name="опоры")])

    def linker(argv, **kw):
        seen.append(text(kb, note))
        return spawn(argv, **kw)

    def broken(prompt, items):
        raise ValueError("no answer")
    spawn = Spawner(kb)
    out, *_ = go(kb, spawn=linker, owner=OWNER, ask=broken)
    assert out["requests"] == {"state": "failed", "reason": "runner_error", "read": 0}
    assert out["linker"]["state"] == "done" and seen[0] == "Менять трос весной. Поставь тег опоры."
    seen.clear()
    out, *_ = go(kb, spawn=linker, owner=OWNER, ask=model)
    assert out["requests"] == {"state": "done", "reason": None, "read": 1}
    assert seen[0] == "Менять трос весной." and len(model.seen) == 1
