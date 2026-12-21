"""Vault recovery of the personal-memory data (0014 link review, 0015 maintenance, 0016 receipts, 0017 derived).

A vault backup is a whole-database copy: original authorship, the link review store (proposals, verdicts, owner
withdrawals), splits with their stages and undo reports, molecules with their history and the author's exact strings
come back as they were. What does not come back is anything that could act by itself: a one-run credential, a
runner's lease, a reviewer's claim on a proposal or an agent's claim on a task. Restore makes them inert even for a
dump written before this rule. Manifests count each new table only once its migration is applied.
Needs the PostgreSQL 18 client (AMEMO_PG_BIN or PATH)."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest

from amemo import authorship, backup, db, derived, enrichment, link_review, records, tasks
from amemo import link_review_claims as claims
from amemo.maintenance import runs
from amemo.records import Item
from test_backup import NOW, fill
from test_link_review import ANSWER, QUESTION, end, linker, running, seal, seal_both, staged_accept

OWNER = "person:owner"
SPLIT_TEXT = "Проверить крепление. После испытания сравнить два покрытия."
EXACT = "Café у моста — запись «как набрал»"                  # e + U+0301: not NFC on purpose


def _note(conn, key, text, *, kind="fact", agent=OWNER):
    written = records.commit(conn, [Item("atom", {
        "ref": f"@{key}", "kind": kind, "key": key, "label": {"ru": key}, "summary_plain": {"ru": key},
        "body": {"ru": text}, "codes": []})], agent=agent)
    return written.refs[f"@{key}"]


def _edit(conn, ref, text, agent=OWNER):
    payload = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (ref[4:],)).fetchone()[0]
    payload["body"] = {"ru": text}
    records.commit(conn, [Item("atom", payload, record_id=ref[4:])], agent=agent)


def _span(conn, ref, quote):
    payload = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (ref[4:],)).fetchone()[0]
    text = link_review.revision_text(payload)
    return {"start": text.index(quote), "end": text.index(quote) + len(quote)}


def seed(dsn, tmp_path, docs) -> dict:
    """A vault with every kind of new data and live automatic work in flight."""
    fill(dsn, tmp_path / "objects", docs)
    with db.connect(dsn) as conn:
        q = _note(conn, "question", QUESTION, kind="question")
        a = _note(conn, "answer", ANSWER)
        c = _note(conn, "third", "Закладка из картона, два слова карандашом.")
        # a reviewed machine link: proposal, staged accept, both runs sealed on different models
        lnk, rev = running(conn, "linker"), running(conn)
        pid = link_review.propose(conn, principal=lnk, rel="answers", src=end(conn, a, "по ним нашёл нужный абзац"),
                                  dst=end(conn, q, "место, где остановился"), reason="closes the question",
                                  rules_version="linking/1")["proposal_id"]
        staged_accept(conn, pid, rev)
        seal_both(conn, lnk, rev)
        # an owner withdrawal of a manual link
        records.commit(conn, [], [{"rel": "see_also", "src": a, "dst": c}], agent=OWNER)
        link_review.withdraw(conn, owner=OWNER, rel="see_also", src=a, dst=c, reason="не про это")
        # a pending proposal that a reviewer has claimed (a live lease)
        pending = link_review.propose(conn, principal=linker(conn), rel="refines", src=end(conn, c, "два слова"),
                                      dst=end(conn, q, "в книге"), reason="the same bookmark habit",
                                      rules_version="linking/1")["proposal_id"]
        assert [i["proposal_id"] for i in claims.claim(conn, principal=running(conn), limit=5)] == [pending]
        for (rid,) in conn.execute("SELECT id FROM maintenance_run WHERE state='running'"):
            runs.finish(conn, rid, state="done")
        # authorship: a model wrote it, the owner edited it — the model stays the author
        by_model = _note(conn, "model-note", "Черновик от агента", agent="model:claude-code")
        _edit(conn, by_model, "Черновик от агента, поправлен владельцем")
        exact = _note(conn, "exact", EXACT)
        # splits: one applied, one undone after its child was edited by hand
        p1 = _note(conn, "split-one", SPLIT_TEXT)
        parts = lambda ref: [_span(conn, ref, "Проверить крепление."),                       # noqa: E731
                             _span(conn, ref, "После испытания сравнить два покрытия.")]
        kept = derived.split_apply(conn, p1, parts(p1), agent=OWNER, revision=1)
        p2 = _note(conn, "split-two", SPLIT_TEXT + " ")
        undone = derived.split_apply(conn, p2, parts(p2), agent=OWNER, revision=1, client_key="split-two-0001")
        _edit(conn, undone["children"][0]["ref"], "Проверить крепление — правка владельца")
        derived.split_undo(conn, undone["op_id"], agent=OWNER, reason="лишнее")
        # a molecule with history
        mol = derived.molecule_create(conn, agent=OWNER, name="Закладка", rationale="вопрос и ответ",
                                      members=[q, a], client_key="molecule-0001")
        derived.molecule_update(conn, mol["id"], agent=OWNER, version=1, name="Закладка в книге")
        # automatic work in flight: a runner lease, a running run with a live credential, a claimed task
        run = runs.start(conn, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
        secret = runs.issue_credential(conn, run)
        runs.force_holder(conn, "runner:elsewhere", until=datetime.now(timezone.utc) + timedelta(minutes=20))
        object_id = conn.execute("SELECT object_id FROM object_version ORDER BY object_id, n LIMIT 1").fetchone()[0]
        task, _ = tasks.create(conn, "parse", object_id, 1, agent=OWNER)
        assert tasks.claim(conn, task["id"], agent="model:claude-code")["state"] == "claimed"
        assert runs.principal(conn, secret) is not None
    return {"q": q, "a": a, "c": c, "pid": pid, "pending": pending, "by_model": by_model, "exact": exact,
            "p1": p1, "p2": p2, "kept": kept, "undone": undone, "molecule": mol["id"], "run": run,
            "secret": secret, "task": task["id"]}


DURABLE = {
    "link": "SELECT id, rel, src_atom, dst_atom, agent, retired_at FROM link ORDER BY id",
    "link_proposal": "SELECT id, rel, src_atom, src_revision, src_quote, dst_atom, dst_revision, dst_quote, state, "
                     "pending_reason, link_id, link_created, proposer_model FROM link_proposal ORDER BY id",
    "link_review": "SELECT id, proposal_id, verdict, outcome, void_reason, reviewer_model, link_id FROM link_review "
                   "ORDER BY id",
    "link_run": "SELECT run_id, role, model, model_source FROM link_run ORDER BY run_id",
    "link_veto": "SELECT id, rel, a_atom, b_atom, owner, reason, lifted_at FROM link_veto ORDER BY id",
    "derived_op": "SELECT id, parent_atom, parent_revision, agent, state, changeset_id, undo_changeset_id, "
                  "undo_report, client_key FROM derived_op ORDER BY id",
    "derived_part": "SELECT op_id, position, atom_id, span_start, span_end, quote FROM derived_part ORDER BY 1, 2",
    "molecule": "SELECT id, name, rationale, state, version, agent, client_key FROM molecule ORDER BY id",
    "molecule_member": "SELECT molecule_id, atom_id, added_by, removed_by FROM molecule_member ORDER BY 1, 2",
    "molecule_event": "SELECT id, molecule_id, version, action, detail FROM molecule_event ORDER BY id",
    "revision_verbatim": "SELECT revision_id, target, strings FROM revision_verbatim ORDER BY revision_id",
    "maintenance_state": "SELECT enabled, paused, linker, reviewer, checkpoint FROM maintenance_state",
}


def durable(dsn):
    with psycopg.connect(dsn) as conn:
        return {name: conn.execute(sql).fetchall() for name, sql in DURABLE.items()}


def views(dsn, s):
    with db.connect(dsn) as conn:
        refs = [s[k] for k in ("q", "a", "c", "by_model", "exact", "p1", "p2")]
        refs += [ch["ref"] for op in (s["kept"], s["undone"]) for ch in op["children"]]
        return {"origins": authorship.origins(conn, refs),
                "classes": {str(k): v for k, v in link_review.review_classes(conn).items()},
                "splits": {r: derived.splits(conn, r) for r in (s["p1"], s["p2"])},
                "child": derived.splits(conn, s["undone"]["children"][0]["ref"]),
                "molecule": derived.molecule(conn, s["molecule"]),
                "exact": conn.execute("SELECT strings FROM revision_verbatim v JOIN atom_current c ON c.id = "
                                      "v.revision_id WHERE c.atom_id = %s", (s["exact"][4:],)).fetchone()}


def test_snapshot_restores_authorship_reviews_withdrawals_splits_and_molecules(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    s = seed(src, tmp_path, docs)
    before, seen = durable(src), views(src, s)
    assert seen["origins"][s["by_model"]] == "model:claude-code"
    assert seen["exact"] == ({"body.ru": EXACT},)
    assert seen["splits"][s["p2"]]["as_parent"][0]["state"] == "undone"
    assert "accepted" in seen["classes"].values()     # the reviewed machine link

    snap = backup.snapshot(src, tmp_path / "objects", tmp_path / "snap", now=NOW)
    report = backup.restore(snap["path"], dst, objects_root=tmp_path / "restored")

    assert durable(dst) == before and views(dst, s) == seen
    undo = views(dst, s)["splits"][s["p2"]]["as_parent"][0]
    assert undo["undo_changeset_id"] and [c["status"] for c in undo["children"]] == ["deprecated", "deprecated"]
    with psycopg.connect(dst) as conn:
        stored = conn.execute("SELECT undo_report FROM derived_op WHERE id = %s", (s["undone"]["op_id"],)).fetchone()[0]
    assert [m["ref"] for m in stored["modified"]] == [s["undone"]["children"][0]["ref"]]   # the edited child is named
    assert report["quiesced"]["run_credential"] == 0                       # a new dump carries no credential at all


def test_restore_brings_back_no_credential_lease_or_claim(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    s = seed(src, tmp_path, docs)
    made = backup.create(src, tmp_path / "bk", now=NOW)
    report = backup.restore(made["manifest"], dst)
    with db.connect(dst) as conn:
        assert runs.principal(conn, s["secret"]) is None
        assert conn.execute("SELECT count(*) FROM run_credential").fetchone()[0] == 0
        assert conn.execute("SELECT state, reason FROM maintenance_run WHERE id = %s", (s["run"],)).fetchone() == (
            "failed", "restored from a backup")
        assert conn.execute("SELECT holder, held_until FROM maintenance_state").fetchone() == (None, None)
        assert conn.execute("SELECT state, claimed_by, claimed_until FROM link_proposal WHERE id = %s",
                            (s["pending"],)).fetchone() == ("pending", None, None)
        assert conn.execute("SELECT state, claimed_by, claimed_until FROM task WHERE id = %s",
                            (s["task"],)).fetchone() == ("open", None, None)
    assert report["quiesced"] == {"run_credential": 0, "maintenance_run": 1, "maintenance_lease": 1,
                                  "link_proposal": 1, "task": 1, "access_token": 0, "invitation": 0,
                                  "oauth_grant": 0, "cloud_access": 0}
    with db.connect(src) as conn:                                     # the backup only read the working vault
        assert runs.principal(conn, s["secret"]) is not None
        assert conn.execute("SELECT state FROM task WHERE id = %s", (s["task"],)).fetchone()[0] == "claimed"


def test_dump_from_before_the_rule_has_its_credentials_revoked(pgdb, tmp_path, docs, monkeypatch):
    """An older dump still holds credential hashes: restore revokes every one before the base is handed over."""
    src, dst = pgdb(), pgdb()
    s = seed(src, tmp_path, docs)
    monkeypatch.setattr(backup, "NO_DATA", ())                        # the dump as an older amemo wrote it
    made = backup.create(src, tmp_path / "bk", now=NOW)
    report = backup.restore(made["manifest"], dst)
    with db.connect(dst) as conn:
        assert conn.execute("SELECT count(*), count(revoked_at) FROM run_credential").fetchone() == (1, 1)
        assert runs.principal(conn, s["secret"]) is None
    assert report["quiesced"]["run_credential"] == 1


@pytest.mark.parametrize("recovery", ["restore", "takeover"])
def test_interrupted_staged_reviews_return_to_queue(pgdb, tmp_path, recovery):
    source = pgdb()
    with db.connect(source) as conn:
        db.prepare(conn)
        question = _note(conn, "question", QUESTION, kind="question")
        answer = _note(conn, "answer", ANSWER)
        proposer = linker(conn)
        pair = link_review.propose(conn, principal=proposer, rel="answers",
                                   src=end(conn, answer, "по ним нашёл нужный абзац"),
                                   dst=end(conn, question, "место, где остановился"),
                                   reason="answers the question", rules_version="linking/1")["proposal_id"]
        batch = enrichment.propose(conn, principal=proposer, op="classify", body={"items": [
            {"atom": answer, "revision": 1, "kind": "note", "reason": "records an observation"}]})["id"]
        seal(conn, proposer, "claude-opus-5-5")
        run = runs.start(conn, role="reviewer", client="codex", requested=None, interval_end=None)
        reviewer = runs.principal(conn, runs.issue_credential(conn, run))
        staged_accept(conn, pair, reviewer)
        enrichment.review(conn, batch, principal=reviewer, verdict="accept", reason="matches the text")
    if recovery == "restore":
        destination = pgdb()
        made = backup.create(source, tmp_path / "bk", now=NOW)
        backup.restore(made["manifest"], destination)
        reason = "restore_interrupted"
    else:
        destination = source
        with db.connect(source) as conn, runs.lease(conn, holder="replacement") as acquired:
            assert acquired
        reason = "interrupted"
    with db.connect(destination) as conn:
        replacement = running(conn)
        assert [p["proposal_id"] for p in claims.claim(conn, principal=replacement)] == [pair]
        assert [p["id"] for p in enrichment.queue(conn, principal=replacement)] == [batch]
        for table in ("link_review", "enrich_review"):
            assert conn.execute(f"SELECT outcome, void_reason FROM {table}").fetchall() == [
                ("void", reason)]


def test_manifest_counts_new_tables_only_after_their_migration(pgdb, tmp_path):
    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        records.commit(conn, [Item("atom", {"kind": "fact", "label": {"ru": "Заметка"}})], agent=OWNER)
    full = backup.create(src, tmp_path / "full", now=NOW)
    for table in ("submit_receipt", "derived_op", "derived_part", "molecule", "molecule_member", "molecule_event",
                  "link_proposal", "maintenance_run", "revision_verbatim", "kind_pin", "kind_event", "enrich_proposal",
                  "enrich_review", "kind_alias"):
        assert full["counts"][table] == 0
    with psycopg.connect(src, autocommit=True) as conn:              # a vault as it stood before 0016
        # 0029 stays recorded: the tables it removed are gone from this base (backup.COUNTED_UNTIL)
        conn.execute("DELETE FROM schema_migrations WHERE name >= '0016' AND name < '0029'")
    old = backup.create(src, tmp_path / "old", now=NOW)
    assert "link_veto" in old["counts"] and "maintenance_run" in old["counts"]
    assert not {"submit_receipt", "derived_op", "molecule"} & set(old["counts"])
    assert backup.restore(old["manifest"], dst)["counts"] == old["counts"]

    # Older writers also made dumps of databases that already contained these tables.
    manifest = Path(full["manifest"])
    data = json.loads(manifest.read_text())
    del data["counts_version"]
    for tables in backup.EXTENDED_COUNTS.values():
        for table in tables:
            del data["counts"][table]
    manifest.write_text(json.dumps(data))
    assert backup.restore(manifest, pgdb())["counts"] == data["counts"]
