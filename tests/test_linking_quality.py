from pathlib import Path

import yaml

from amemo.maintenance.quality import score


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
