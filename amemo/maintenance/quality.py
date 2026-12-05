"""Compare predicted typed edges with a labelled, closed set of candidate pairs."""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass


Edge = tuple[str, str, str]


def _edge(src: str, dst: str, relation: str) -> Edge:
    if relation in {"contradicts", "see_also"} and dst < src:
        return dst, src, relation
    return src, dst, relation


@dataclass(frozen=True)
class Score:
    correct: int
    false_positive: int
    missed: int
    false_on_abstain: int
    recall_by_rel: dict[str, float]
    cross_topic_recall: float

    @property
    def precision(self) -> float:
        proposed = self.correct + self.false_positive
        return self.correct / proposed if proposed else 1.0

    @property
    def recall(self) -> float:
        expected = self.correct + self.missed
        return self.correct / expected if expected else 1.0

    def passes(self, *, min_precision: float, min_recall: float) -> bool:
        return self.precision >= min_precision and self.recall >= min_recall


def score(fixture: dict, proposals: Iterable[Edge]) -> Score:
    expected: set[Edge] = set()
    cross_topic: set[Edge] = set()
    abstain: set[frozenset[str]] = set()
    by_relation: dict[str, set[Edge]] = {}
    for pair in fixture["pairs"]:
        src, dst, relation = pair["src"], pair["dst"], pair["expect"]
        if relation == "abstain":
            abstain.add(frozenset((src, dst)))
            continue
        edge = _edge(src, dst, relation)
        expected.add(edge)
        by_relation.setdefault(relation, set()).add(edge)
        if pair.get("cross_topic"):
            cross_topic.add(edge)

    proposed = {_edge(src, dst, relation) for src, dst, relation in proposals}
    correct = proposed & expected
    false_positive = proposed - expected
    return Score(
        correct=len(correct),
        false_positive=len(false_positive),
        missed=len(expected - proposed),
        false_on_abstain=sum(frozenset((src, dst)) in abstain for src, dst, _ in false_positive),
        recall_by_rel={rel: len(correct & edges) / len(edges) for rel, edges in by_relation.items()},
        cross_topic_recall=len(correct & cross_topic) / len(cross_topic) if cross_topic else 1.0,
    )
