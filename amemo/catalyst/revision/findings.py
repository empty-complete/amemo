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
    """Deterministic structural and distribution checks of one page.

    items maps each atom of the page to (crystal, pinned metadata); sources are the page's exact excerpts; distinct
    holds the pairs a person called different (frozensets of two atom ids). A finding cites one excerpt of each atom
    it names that is on the page, so it opens like a model finding."""
    cite = {}
    for source in sources:
        cite.setdefault(source["atom"], source)
    crystal, meta = items.get(anchor, (None, {}))
    if anchor not in cite or not meta:
        return []
    found = []
    body = meta.get("body_key")
    # a merged, rejected or deprecated copy is already resolved, and so is a pair the person called different
    if meta.get("status") not in RETIRED:
        twins = sorted(
            a for a, (_, m) in items.items()
            if a != anchor and body and m.get("body_key") == body and m.get("status") not in RETIRED
            and frozenset((anchor, a)) not in distinct
        )
        if twins:
            found.append(("duplicate", [anchor, *twins]))
    if meta.get("kind_known") is False:
        found.append(("unknown_kind", [anchor]))
    edges = meta.get("edges", [])
    ends = [e["dst"] if e["src"] == anchor else e["src"] for e in edges]
    invalid = sorted({end for e, end in zip(edges, ends) if not e.get("valid", True)})
    if invalid:
        found.append(("invalid_link", [anchor, *invalid]))
    if meta.get("unconfirmed_sources"):
        found.append(("unconfirmed_source", [anchor]))
    # distribution: every link the reader may see leads into one other crystal
    reach = meta.get("link_crystals") or {}
    if sum(reach.values()) >= 2 and len(reach) == 1 and crystal not in reach:
        (other,) = reach
        on_page = sorted({end for end in ends if end in items and items[end][0] == other})
        found.append(("placement", [anchor, *on_page]))
    result = []
    for kind, atoms in found:
        evidence = [cite[a] for a in dict.fromkeys(atoms) if a in cite]
        result.append((jobs.digest([kind, sorted(set(atoms))]), {
            "kind": kind, "claim": cite[anchor]["quote"], "status": "structural", "alternative": "",
            "limitations": "", "action": "", "evidence": evidence, "unverified": False, "primary_count": 0,
            "documents": [], "structural": True,
        }))
    return result
