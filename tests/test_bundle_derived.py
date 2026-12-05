"""Portable bundles of the personal-memory data: original authorship, reviewed machine links, owner withdrawals,
revision-bound splits and molecules (amemo/bundle.py, splits.jsonl and molecules.jsonl).

A bundle is not a vault backup: it carries what the records say and who made them, never the evidence of the
source base's reviews. So a machine link accepted there arrives as an unreviewed machine link, and a local owner's
withdrawal always wins. Splits travel bound to the parent revision by content_hash, with their stage and undo report;
a quote of a parent that does not travel (private) never leaves the source."""
import json
import hashlib
from pathlib import Path

import pytest

from amemo import authorship, bundle, db, derived, link_review, records
from amemo.records import Item
from test_link_review import ANSWER, QUESTION, end, running, seal_both, staged_accept

OWNER, OTHER = "person:owner", "person:other"
SPLIT_TEXT = "Проверить крепление. После испытания сравнить два покрытия."
EXACT = "Café у моста — запись «как набрал»"


def _note(conn, key, text, *, kind="fact", agent=OWNER, **extra):
    written = records.commit(conn, [Item("atom", {
        "ref": f"@{key}", "kind": kind, "key": key.replace("-", "_"), "label": {"ru": key},
        "summary_plain": {"ru": key}, "body": {"ru": text}, "codes": [], "basis": "author", **extra})], agent=agent)
    return written.refs[f"@{key}"]


def _payload(conn, ref):
    return conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (ref[4:],)).fetchone()[0]


def _edit(conn, ref, text, agent=OWNER):
    payload = _payload(conn, ref)
    payload["body"] = {"ru": text}
    records.commit(conn, [Item("atom", payload, record_id=ref[4:])], agent=agent)


def _parts(conn, ref):
    text = link_review.revision_text(_payload(conn, ref))
    return [{"start": text.index(q), "end": text.index(q) + len(q)}
            for q in ("Проверить крепление.", "После испытания сравнить два покрытия.")]


@pytest.fixture
def source(pg):
    db.prepare(pg)
    q = _note(pg, "question", QUESTION, kind="question")
    a = _note(pg, "answer", ANSWER)
    c = _note(pg, "third", "Закладка из картона, два слова карандашом.")
    lnk, rev = running("linker"), running()
    pid = link_review.propose(pg, principal=lnk, rel="answers", src=end(pg, a, "по ним нашёл нужный абзац"),
                              dst=end(pg, q, "место, где остановился"), reason="closes the question",
                              rules_version="linking/1")["proposal_id"]
    staged_accept(pg, pid, rev)
    seal_both(pg, lnk, rev)
    manual = records.commit(pg, [], [{"rel": "see_also", "src": c, "dst": q}], agent=OWNER).links[0]
    by_model = _note(pg, "model-note", "Черновик от агента", agent="model:claude-code")
    _edit(pg, by_model, "Черновик от агента, поправлен владельцем")
    exact = _note(pg, "exact", EXACT)
    p1 = _note(pg, "split-one", SPLIT_TEXT)
    kept = derived.split_apply(pg, p1, _parts(pg, p1), agent=OWNER, revision=1)
    p2 = _note(pg, "split-two", SPLIT_TEXT + " ")
    undone = derived.split_apply(pg, p2, _parts(pg, p2), agent=OWNER, revision=1)
    edited = undone["children"][0]["ref"]
    _edit(pg, edited, "Проверить крепление — правка владельца")
    derived.split_undo(pg, undone["op_id"], agent=OWNER, reason="лишнее")
    mol = derived.molecule_create(pg, agent=OWNER, name="Закладка", rationale="вопрос и ответ", members=[q, a])
    derived.molecule_update(pg, mol["id"], agent=OWNER, version=1, name="Закладка в книге")
    [(machine,)] = pg.execute("SELECT id FROM link WHERE retired_at IS NULL AND agent = %s",
                              (link_review.PUBLISHER,)).fetchall()
    assert link_review.review_classes(pg, [machine, manual]) == {machine: "accepted", manual: "manual"}
    return {"q": q, "a": a, "c": c, "machine": machine, "manual": manual, "by_model": by_model, "exact": exact,
            "p1": p1, "p2": p2, "edited": edited, "kept": kept, "undone": undone, "molecule": mol["id"]}


def _export(conn, folder, **kw):
    return bundle.export(conn, store=None, folder=folder, selection=bundle.Selection(), agent=OWNER, **kw)


def _split_view(view):
    """A split as the card reads it, without what is local to a base (changesets, times, staleness)."""
    keep = ("op_id", "parent", "revision", "state", "agent")
    return {**{k: view[k] for k in keep},
            "children": [{k: c[k] for k in ("ref", "position", "quote", "start", "end", "status")}
                         for c in view["children"]]}


def _molecule_view(view):
    return {**{k: view[k] for k in ("id", "name", "rationale", "state", "version", "agent", "created_at",
                                    "members")},
            "history": [{k: e[k] for k in ("version", "action", "detail", "agent", "at")} for e in view["history"]]}


def test_bundle_carries_authorship_splits_and_molecules_and_keeps_machine_links_unreviewed(
        pg, pg2, source, store2, tmp_path):
    s = source
    made = _export(pg, tmp_path / "b", with_history=True)
    assert made["counts"]["splits"] == 2 and made["counts"]["molecules"] == 1
    db.prepare(pg2)
    r = bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert r.counts["splits"] == 2 and r.counts["molecules"] == 1, r.warnings

    refs = [s[k] for k in ("q", "a", "c", "by_model", "exact", "p1", "p2", "edited")]
    assert authorship.origins(pg2, refs) == authorship.origins(pg, refs)
    assert authorship.origins(pg2, [s["by_model"]]) == {s["by_model"]: "model:claude-code"}
    # the reviewed machine link arrives with its id but unreviewed; the person's link is manual
    assert link_review.review_classes(pg2, [s["machine"], s["manual"]]) == {s["machine"]: "unknown",
                                                                              s["manual"]: "manual"}
    report = pg2.execute("SELECT c.agent, c.check_report FROM link l JOIN changeset c ON c.id = l.changeset_id "
                         "WHERE l.id = %s", (s["machine"],)).fetchone()
    assert report[0] == bundle.IMPORTED_MACHINE_LINK
    assert report[1]["link_agents"] == {str(s["machine"]): link_review.PUBLISHER}
    # splits: same op ids, parent revision, spans, quotes and stage; the edited child keeps the edit
    for parent in (s["p1"], s["p2"]):
        mine, theirs = derived.splits(pg2, parent)["as_parent"], derived.splits(pg, parent)["as_parent"]
        assert [_split_view(v) for v in mine] == [_split_view(v) for v in theirs]
    assert derived.splits(pg2, s["p2"])["as_parent"][0]["state"] == "undone"
    assert pg2.execute("SELECT undo_report FROM derived_op WHERE id = %s", (s["undone"]["op_id"],)).fetchone()[0] == \
        pg.execute("SELECT undo_report FROM derived_op WHERE id = %s", (s["undone"]["op_id"],)).fetchone()[0]
    assert _payload(pg2, s["edited"])["body"] == {"ru": "Проверить крепление — правка владельца"}
    assert derived.splits(pg2, s["edited"])["as_child"]["quote"] == "Проверить крепление."
    assert _molecule_view(derived.molecule(pg2, s["molecule"])) == _molecule_view(derived.molecule(pg, s["molecule"]))
    # the author's exact Unicode
    assert pg2.execute("SELECT v.strings FROM revision_verbatim v JOIN atom_current c ON c.id = v.revision_id "
                       "WHERE c.atom_id = %s", (s["exact"][4:],)).fetchone() == ({"body.ru": EXACT},)

    written = pg2.execute("SELECT count(*) FROM changeset").fetchone()[0]
    again = bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)       # a repeat adds nothing
    assert again.changeset_id is None
    assert pg2.execute("SELECT count(*) FROM changeset").fetchone()[0] == written
    assert again.counts["splits"] == 0 and again.counts["molecules"] == 0
    assert pg2.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 2
    assert pg2.execute("SELECT count(*) FROM molecule_event").fetchone()[0] == 2


def _as_legacy(folder: Path) -> None:
    """Rewrite a bundle as amemo wrote it before authorship, splits and molecules: no author field, no new parts."""
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    for name in bundle.DERIVED_PARTS:
        (folder / name).unlink()
        manifest["parts"].pop(name)
        manifest["counts"].pop(name.split(".")[0])
    for name in ("atoms.jsonl", "entities.jsonl"):
        rows = [json.loads(line) for line in (folder / name).read_text(encoding="utf-8").splitlines() if line]
        for row in rows:
            row.pop("author", None)
            for rev in [row["revision"], *row.get("history", [])]:
                rev.pop("verbatim", None)
        (folder / name).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
                                   encoding="utf-8")
        manifest["parts"][name] = hashlib.sha256((folder / name).read_bytes()).hexdigest()
    (folder / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")


def test_legacy_bundle_imports_without_accepting_machine_links_or_passing_a_veto(pg, pg2, source, store2, tmp_path):
    s = source
    _export(pg, tmp_path / "old", with_history=True)
    _as_legacy(tmp_path / "old")
    assert bundle.inspect(tmp_path / "old")["ok"]
    db.prepare(pg2)
    # the local owner withdrew the manual relation before the old bundle arrives (atoms exist from an earlier copy)
    first = tmp_path / "atoms-only"
    bundle.export(pg, store=None, folder=first, selection=bundle.Selection(refs=(s["q"], s["c"])), agent=OWNER)
    _as_legacy(first)
    bundle.import_(pg2, store2, first, agent=OTHER)
    link_review.withdraw(pg2, owner=OTHER, rel="see_also", src=s["c"], dst=s["q"], reason="не здесь")

    r = bundle.import_(pg2, store2, tmp_path / "old", agent=OTHER)
    assert "splits" not in r.counts and "molecules" not in r.counts
    assert any("retired locally" in w for w in r.warnings)
    assert pg2.execute("SELECT count(*) FROM link WHERE retired_at IS NULL AND rel = 'see_also' "
                       "AND %s IN (src_atom, dst_atom)", (s["c"][4:],)).fetchone()[0] == 0     # the veto holds
    assert link_review.review_classes(pg2, [s["machine"]]) == {s["machine"]: "unknown"}
    assert pg2.execute("SELECT count(*) FROM derived_op").fetchone()[0] == 0          # nothing invented
    child = s["kept"]["children"][0]["ref"]
    assert _payload(pg2, child)["derived_from"] == [s["p1"]]                         # record-level provenance stays
    # an old bundle credits the revision-1 agent: the model, not the owner who edited later
    assert authorship.origins(pg2, [s["by_model"]]) == {s["by_model"]: "model:claude-code"}


def test_quote_of_a_private_parent_never_leaves_the_source(pg, tmp_path):
    db.prepare(pg)
    public = _note(pg, "public", "Открытая заметка.")
    secret = _note(pg, "secret", "Проверить крепление. После испытания сравнить два покрытия.",
                   scope={"visibility": "private"})
    derived.split_apply(pg, secret, _parts(pg, secret), agent=OWNER, revision=1)
    made = _export(pg, tmp_path / "b")
    assert made["counts"]["splits"] == 0 and made["counts"]["atoms"] == 1
    for name in made["parts"]:
        assert "крепление" not in (tmp_path / "b" / name).read_text(encoding="utf-8"), name
    assert public


def test_import_split_at_the_parents_exact_codepoint_offsets(pg, pg2, store2, tmp_path):
    db.prepare(pg)
    db.prepare(pg2)
    first, second = "Cafe\u0301 у реки.", "Затем перейти мост."
    text = first + " " + second
    parent = _note(pg, "exact-split", text)
    shown = link_review.revision_text({"label": {"ru": "exact-split"}, "body": {"ru": text}})
    parts = [{"start": shown.index(q), "end": shown.index(q) + len(q)} for q in (first, second)]
    done = derived.split_apply(pg, parent, parts, agent=OWNER, revision=1)
    _export(pg, tmp_path / "exact-split")
    imported = bundle.import_(pg2, store2, tmp_path / "exact-split", agent=OTHER)
    assert imported.counts["splits"] == 1, imported.warnings
    saved = derived.splits(pg2, parent)["as_parent"]
    assert len(saved) == 1 and saved[0]["op_id"] == done["op_id"]
    assert [(p["quote"], p["start"], p["end"]) for p in saved[0]["children"]] == [
        (q, span["start"], span["end"]) for q, span in zip((first, second), parts)]
