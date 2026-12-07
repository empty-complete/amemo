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


def _words(text: str) -> str:
    return " ".join(text.split())


def from_db(conn, fixture: dict) -> list[Edge]:
    """Edges the linker proposed in this vault, mapped back to fixture keys by atom text.

    Every linker proposal counts, whatever its review outcome: the score measures the proposer. A proposal whose end
    matches no fixture atom is kept under its record reference, so it lowers precision instead of disappearing."""
    from ..link_review import revision_text

    texts = {_words(atom["text"]): key for key, atom in fixture["atoms"].items()}

    def key_of(atom_id, payload) -> str:
        text = _words(revision_text(payload))
        if text in texts:
            return texts[text]
        return next((key for known, key in texts.items() if known in text or (text and text in known)),
                    f"atm:{atom_id}")

    rows = conn.execute("""
        SELECT p.rel, p.src_atom, s.payload, p.dst_atom, d.payload FROM link_proposal p
        JOIN atom_revision s ON s.atom_id = p.src_atom AND s.n = p.src_revision
        JOIN atom_revision d ON d.atom_id = p.dst_atom AND d.n = p.dst_revision
        WHERE p.origin = 'linker' ORDER BY p.created_at, p.id""").fetchall()
    return [(key_of(src, src_payload), key_of(dst, dst_payload), rel) for rel, src, src_payload, dst, dst_payload in rows]
