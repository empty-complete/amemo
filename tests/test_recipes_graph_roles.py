"""Recipe graph_roles: the semantic projection of visible active atoms on one snapshot (nine atoms of the linking
policy). Scope uses original authorship; only manual and reviewed (accepted or reviewed) links count, old machine links stay apart."""
import uuid

import pytest

from amemo import db, graph_roles, recipes, records
from amemo.records import Item

OWNER, OTHER, AI = "person:ann", "person:bob", "model:ai"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(key, *, about=(), status=None, record_id=None):
    payload = {"kind": "fact", "key": key, "label": {"ru": key}, "summary_plain": {"ru": key}, "about": list(about)}
    return Item("atom", payload, status=status, record_id=record_id)


def write(conn, key, agent, **kw):
    return f"atm:{records.commit(conn, [atom(key, **kw)], agent=agent).revisions[0].record_id}"


def link(conn, rel, a, b, agent=OWNER):
    records.commit(conn, [], [{"rel": rel, "src": a, "dst": b}], agent=agent)


def nine(kb):
    """A..F, L, O — the owner's, X — the model's, T — the owner's project (an atom of the preset kind project) that
    every atom mentions. Returns letter → atm:UUID."""
    topic = records.commit(kb, [Item("atom", {"kind": "project", "key": "topic",
                                              "label": {"ru": "topic"}})], agent=OWNER).revisions[0].record_id
    refs = {"T": f"atm:{topic}", "X": write(kb, "X", AI, about=[f"atm:{topic}"])}
    refs |= {k: write(kb, k, OWNER, about=[f"atm:{topic}"]) for k in "ABCDEFLO"}
    for rel, a, b in [("refines", "A", "B"), ("example_of", "B", "A"), ("depends_on", "B", "C"),
                      ("answers", "C", "A"), ("refines", "D", "E"), ("contradicts", "E", "F"),
                      ("example_of", "F", "D"), ("depends_on", "C", "X"), ("answers", "X", "D"),
                      ("refines", "L", "A"), ("see_also", "C", "O")]:
        link(kb, rel, refs[a], refs[b])
    link(kb, "answers", refs["O"], refs["A"], agent=AI)          # an old machine edge with no review record
    return refs


def roles(kb, **kw):
    return recipes.graph_roles(kb, owner=OWNER, **kw)


def by_ref(result):
    return {node["ref"]: node for node in result["nodes"]}


def test_all_scope_matches_the_oracle(kb):
    refs = nine(kb)
    result = roles(kb)
    assert result["recipe"] == "graph_roles" and result["scope"] == "all" and result["rules"] == "graph-roles/1"
    assert result["totals"] == {"atoms": 10, "pairs": 9, "isolated": 2, "two_core_atoms": 7, "tight_core_atoms": 0,
                                "unreviewed_pairs": 1}
    nodes = by_ref(result)
    assert [nodes[refs[k]]["neighbours"] for k in "ABCDEFXLO"] == [3, 2, 3, 3, 2, 2, 2, 1, 0]
    assert (nodes[refs["O"]]["unreviewed_neighbours"], nodes[refs["A"]]["unreviewed_neighbours"]) == (1, 1)
    assert nodes[refs["O"]]["stage"] == "seed"                    # isolate stays in scope; see_also does not grow it
    assert [b["ref"] for b in result["bridges"]] == [refs["X"]]
    assert nodes[refs["T"]]["neighbours"] == 0                    # about is a mention, not a semantic pair


def test_bridge_detail_uses_the_same_scope_and_snapshot(kb):
    refs = nine(kb)
    summary = roles(kb)
    detail = recipes.graph_bridge(kb, refs["X"], owner=OWNER, snapshot=summary["snapshot"])
    assert detail["ref"] == refs["X"] and detail["snapshot"] == summary["snapshot"]
    assert [sorted(g["atoms"]) for g in detail["groups"]] == [sorted(refs[k] for k in "ABCL"),
                                                             sorted(refs[k] for k in "DEF")]
    assert all(g["path"][0] == refs["X"] for g in detail["groups"])
    assert recipes.graph_bridge(kb, refs["C"], owner=OWNER, snapshot=summary["snapshot"]) is None
    link(kb, "answers", refs["B"], refs["E"])                    # the scope changed after the summary
    with pytest.raises(graph_roles.SnapshotMismatch):
        recipes.graph_bridge(kb, refs["X"], owner=OWNER, snapshot=summary["snapshot"])


def test_mine_scope_hides_the_ai_atom_everywhere(kb):
    refs = nine(kb)
    result = roles(kb, scope="mine")
    assert result["totals"]["atoms"] == 9 and result["totals"]["pairs"] == 7          # with the project T
    assert by_ref(result)[refs["C"]]["neighbours"] == 2 and result["bridges"] == []
    assert refs["X"].split(":", 1)[1] not in repr(result)
    assert recipes.graph_bridge(kb, refs["X"], scope="mine", owner=OWNER) is None


def test_ai_scope_has_only_model_authored_atoms(kb):
    refs = nine(kb)
    result = roles(kb, scope="ai")
    assert [n["ref"] for n in result["nodes"]] == [refs["X"]] and result["totals"]["pairs"] == 0


def test_graph_roles_follow_the_writer_of_the_current_revision(kb):
    refs = nine(kb)
    record_id = uuid.UUID(refs["A"].split(":", 1)[1])
    records.commit(kb, [atom("A2", record_id=record_id)], agent=AI)
    assert refs["A"] not in by_ref(roles(kb, scope="mine")) and refs["A"] in by_ref(roles(kb, scope="ai"))
    records.commit(kb, [atom("A3", record_id=record_id)], agent=OWNER)
    assert refs["A"] in by_ref(roles(kb, scope="mine")) and refs["A"] not in by_ref(roles(kb, scope="ai"))


def test_other_person_is_only_in_all(kb):
    nine(kb)
    other = write(kb, "bob", OTHER)
    assert other in by_ref(roles(kb))
    assert other not in by_ref(roles(kb, scope="mine")) and other not in by_ref(roles(kb, scope="ai"))


def test_statuses_and_tight_core(kb):
    refs = nine(kb)
    gone = write(kb, "Z", OWNER, status="deprecated")
    link(kb, "refines", gone, refs["A"])
    assert gone not in by_ref(roles(kb))
    assert gone in by_ref(roles(kb, statuses=["verified", "draft", "deprecated"]))
    g = write(kb, "G", OWNER)
    for k in "ABC":
        link(kb, "refines", g, refs[k])
    result = roles(kb)
    assert result["totals"]["pairs"] == 12 and result["totals"]["tight_core_atoms"] == 4
    assert sorted(b["ref"] for b in result["bridges"]) == sorted([refs["C"], refs["X"]])


def test_retired_links_and_non_semantic_rels_do_not_count(kb):
    refs = nine(kb)
    link_id = kb.execute("SELECT id FROM link WHERE src_atom = %s AND dst_atom = %s",
                         (refs["X"].split(":", 1)[1], refs["D"].split(":", 1)[1])).fetchone()[0]
    records.retire_link(kb, link_id, agent=OWNER, reason="the owner withdrew it")
    result = roles(kb)
    assert result["bridges"] == [] and by_ref(result)[refs["X"]]["neighbours"] == 1


def test_empty_base(kb):
    result = roles(kb)
    assert result["totals"]["atoms"] == 0 and result["nodes"] == [] and result["bridges"] == []


def test_bad_scope(kb):
    with pytest.raises(ValueError):
        roles(kb, scope="theirs")


def published(conn, src: str, dst: str, rel: str = "answers"):
    """A machine link published by an applied independent review (link_review store): an accepted proposal row."""
    from amemo.ids import uuid7

    a, b = (uuid.UUID(r.split(":", 1)[1]) for r in (src, dst))
    link_id = conn.execute("SELECT id FROM link WHERE src_atom = %s AND dst_atom = %s AND rel = %s "
                           "AND retired_at IS NULL", (a, b, rel)).fetchone()[0]
    conn.execute(
        "INSERT INTO link_proposal (id, rel, src_atom, src_revision, src_quote, src_start, src_end, dst_atom, "
        "dst_revision, dst_quote, dst_start, dst_end, reason, rules_version, origin, proposer_run_id, "
        "proposer_model_source, state, link_id, link_created, decided_at) VALUES (%s, %s, %s, 1, 'q', 0, 1, %s, 1, "
        "'q', 0, 1, 'closes the question', 'linking/1', 'linker', %s, 'observed', 'published', %s, true, now())",
        (uuid7(), rel, a, b, uuid7(), link_id))


def test_reviewed_machine_link_counts_and_unreviewed_stays_apart(kb):
    refs = nine(kb)
    o, a = refs["O"], refs["A"]
    before = by_ref(roles(kb))[o]
    assert (before["neighbours"], before["unreviewed_neighbours"], before["stage"]) == (0, 1, "seed")
    published(kb, o, a)                                           # the same machine link, now accepted by review
    after = roles(kb)
    assert (by_ref(after)[o]["neighbours"], by_ref(after)[o]["unreviewed_neighbours"]) == (1, 0)
    assert after["totals"]["pairs"] == 10 and after["totals"]["unreviewed_pairs"] == 0
    assert after["snapshot"] != roles(kb, scope="mine")["snapshot"]


def test_a_keeper_reviewed_link_counts_like_an_accepted_one(kb):
    from amemo.ids import uuid7

    refs = nine(kb)
    o, a = refs["O"], refs["A"]
    published(kb, o, a)
    link_id, pid = kb.execute("SELECT link_id, id FROM link_proposal WHERE state = 'published'").fetchone()
    kb.execute("INSERT INTO link_review (id, proposal_id, reviewer_run_id, verdict, reason, outcome, finalized_at, "
               "link_id, independent) VALUES (%s, %s, %s, 'accept', 'same keeper', 'applied', now(), %s, false)",
               (uuid7(), pid, uuid7(), link_id))
    assert by_ref(roles(kb))[o]["neighbours"] == 1
