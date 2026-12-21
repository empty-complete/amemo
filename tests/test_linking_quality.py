import uuid
from dataclasses import dataclass
from pathlib import Path

import yaml

from amemo import db, link_review, records
from amemo.maintenance.quality import from_db, score
from amemo.records import Item
from maintenance_support import run_id


FIXTURE = yaml.safe_load((Path(__file__).parent / "fixtures/linking/semantic_pairs.yaml").read_text(encoding="utf-8"))
POSITIVES = [(p["src"], p["dst"], p["expect"]) for p in FIXTURE["pairs"] if p["expect"] != "abstain"]


def test_complete_fixture_matches_distinct_directed_edges_and_all_six_types():
    result = score(FIXTURE, iter([*POSITIVES, *POSITIVES, ("t_ten", "t_eight", "contradicts")]))
    assert (result.correct, result.false_positive, result.missed) == (7, 0, 0)
    assert len(result.recall_by_rel) == 6 and all(value == 1 for value in result.recall_by_rel.values())
    assert result.cross_topic_recall == result.recall == result.precision == 1
    assert result.passes(min_precision=0.9, min_recall=0.6)


def test_unsupported_pairs_directions_and_wrong_types_are_counted():
    result = score(FIXTURE, [("x_sort", "x_label", "see_also"), ("q_bookmark", "o_bookmark", "answers"),
                             ("k_index", "k_hook", "see_also"), ("t_eight", "t_ten", "refines")])
    assert (result.correct, result.false_positive, result.missed) == (1, 3, 6)
    assert result.false_on_abstain == 1
    assert result.precision == 0.25 and result.recall == 1 / 7
    assert result.cross_topic_recall == 1


def test_abstaining_from_every_pair_does_not_pass():
    result = score(FIXTURE, [])
    assert (result.precision, result.recall, result.false_on_abstain) == (1, 0, 0)
    assert not result.passes(min_precision=0.9, min_recall=0.6)


@dataclass(frozen=True)
class Run:
    run_id: uuid.UUID
    role: str = "linker"
    model: str | None = "claude-opus-5-5"
    model_source: str = "observed"
    requested: str | None = None
    evidence_sha256: str | None = None
    client: str = "claude-code"


def test_stored_linker_proposals_map_back_to_fixture_keys(pg):
    db.prepare(pg)

    def write(text):
        rev = records.commit(pg, [Item("atom", {"kind": "fact", "label": {"ru": text}})],
                             agent="person:owner").revisions[0]
        return {"ref": f"atm:{rev.record_id}", "revision": rev.n}

    def end(atom, text, quote):
        start = text.index(quote)
        return {**atom, "quote": quote, "start": start, "end": start + len(quote)}

    texts = {key: FIXTURE["atoms"][key]["text"] for key in ("o_bookmark", "q_bookmark")}
    atoms = {key: write(text) for key, text in texts.items()}
    stray_text = "Чайник стоит на верхней полке."
    stray = write(stray_text)
    for src, dst, src_quote, dst_quote in [(atoms["o_bookmark"], atoms["q_bookmark"], "нашёл нужный абзац",
                                            "найти абзац"), (stray, atoms["q_bookmark"], "верхней полке", "найти абзац")]:
        src_text = texts["o_bookmark"] if src is atoms["o_bookmark"] else stray_text
        link_review.propose(pg, principal=Run(run_id(pg, "linker")), rel="answers", src=end(src, src_text, src_quote),
                            dst=end(dst, texts["q_bookmark"], dst_quote), reason="a fixture link for quality", rules_version="linking/1")
    edges = from_db(pg, FIXTURE)
    assert edges == [("o_bookmark", "q_bookmark", "answers"), (stray["ref"], "q_bookmark", "answers")]
    s = score(FIXTURE, edges)
    assert (s.correct, s.false_positive) == (1, 1)
