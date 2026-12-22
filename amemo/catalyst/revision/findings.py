"""Stable topics and primary-source credit for the exact verified quote."""

import hashlib

from .. import jobs


def evidence_count(citations):
    return len({primary for primary, _edition in citations if primary is not None})


def reviewed(values, inputs):
    docs = {a["atom"]: a["documents"] for a in inputs["observations"]}
    for finding in values:
        atoms = sorted({s["atom"] for s in finding["evidence"]})
        originals = {}
        for citation in finding["evidence"]:
            quote_hash = hashlib.sha256(citation["quote"].encode()).hexdigest()
            for doc in docs.get(citation["atom"], []):
                if (
                    doc["quote_hash"] == quote_hash
                    and doc["role"] == "primary"
                    and doc["verdict"] in ("ok", "moved")
                ):
                    originals[doc["id"]] = {k: doc[k] for k in ("id", "object", "edition", "page")}
        primary = [(d["object"], d["edition"]) for d in originals.values()]
        yield (
            jobs.digest([finding["kind"].casefold().strip(), atoms or [inputs["anchor"]]]),
            {**finding, "primary_count": evidence_count(primary), "documents": list(originals.values())},
        )


# The first pass reads only the pinned metadata: the same snapshot always gives the same findings, with no model.
STRUCTURAL = ("duplicate", "unknown_kind", "invalid_link", "unconfirmed_source", "placement")


RETIRED = ("rejected", "deprecated", "superseded")


def structural(anchor, items, sources, distinct=frozenset()):
    """Deterministic structural and distribution checks of one record.

    items maps the page's atoms and the anchor's twins (the same body anywhere in the snapshot) to (crystal, pinned
    metadata); sources are their exact excerpts; distinct holds the pairs a person called different (frozensets of
    two atom ids). The topic of a finding depends only on the records it is about, never on the page around them,
    so a neighbour that moves off the page does not make it vanish or reappear."""
    cite = {}
    for source in sources:
        cite.setdefault(source["atom"], source)
    crystal, meta = items.get(anchor, (None, {}))
    if anchor not in cite or not meta:
        return []
    found = []      # (kind, records the topic names, records cited)
    body = meta.get("body_key")
    # a merged, rejected or deprecated copy is already resolved, and so is a pair the person called different
    if body and meta.get("status") not in RETIRED:
        for twin in sorted(
            a for a, (_, m) in items.items()
            if a != anchor and m.get("body_key") == body and m.get("status") not in RETIRED
            and frozenset((anchor, a)) not in distinct
        ):
            pair = sorted((anchor, twin))
            found.append(("duplicate", pair, pair))
    if meta.get("kind_known") is False:
        found.append(("unknown_kind", [anchor], [anchor]))
    edges = meta.get("edges", [])
    ends = [e["dst"] if e["src"] == anchor else e["src"] for e in edges]
    invalid = sorted({end for e, end in zip(edges, ends) if not e.get("valid", True)})
    if invalid:
        found.append(("invalid_link", [anchor, *invalid], [anchor, *invalid]))
    if meta.get("unconfirmed_sources"):
        found.append(("unconfirmed_source", [anchor], [anchor]))
    # distribution: every link the reader may see leads into one other crystal
    reach = meta.get("link_crystals") or {}
    if sum(reach.values()) >= 2 and len(reach) == 1 and crystal not in reach:
        (other,) = reach
        on_page = sorted({end for end in ends if end in items and items[end][0] == other})
        found.append(("placement", [anchor], [anchor, *on_page]))
    result = []
    for kind, named, atoms in found:
        evidence = [cite[a] for a in dict.fromkeys(atoms) if a in cite]
        result.append((jobs.digest([kind, sorted(set(named))]), {
            "kind": kind, "claim": cite[anchor]["quote"], "status": "structural", "alternative": "",
            "limitations": "", "action": "", "evidence": evidence, "unverified": False, "primary_count": 0,
            "documents": [], "structural": True,
        }))
    return result
