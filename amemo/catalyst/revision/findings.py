"""Stable topics and primary-source credit for the exact verified quote."""

import hashlib
from urllib.parse import urlsplit

from .. import jobs


def evidence_count(citations):
    return len({primary for primary, _edition in citations if primary is not None})


def located(source):
    """The Verifier's rule for research: a text counts only with the place it came from, an exact document edition
    and page or a web address, so every quote can be found again."""
    if not isinstance(source, dict) or not isinstance(source.get("text"), str):
        return False
    if "object" in source:
        return all(type(source.get(k)) is int and source[k] > 0 for k in ("version", "page"))
    url = source.get("url")
    return isinstance(url, str) and urlsplit(url).scheme in ("http", "https") and bool(urlsplit(url).hostname)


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


CITED = 5     # members of a group of the same text that a duplicate finding cites


def structural(anchor, items, sources, distinct=frozenset(), members=None):
    """Deterministic structural and distribution checks of one record.

    items maps the page's atoms (and the cited members of its group) to (crystal, pinned metadata); sources are their
    exact excerpts; members are the records with the anchor's text that are not retired and not marked different from
    every other one (computed from items and distinct when not given). The topic of a finding depends only on the
    records it is about, never on the page around them: a duplicate names its text, the rest the record."""
    cite = {}
    for source in sources:
        cite.setdefault(source["atom"], source)
    crystal, meta = items.get(anchor, (None, {}))
    if anchor not in cite or not meta:
        return []
    found = []      # (kind, topic key, records cited, records it is about, extra)
    body = meta.get("body_key")
    if members is None:
        same = sorted(a for a, (_, m) in items.items() if body and m.get("body_key") == body
                      and m.get("status") not in RETIRED)
        members = [a for a in same if any(b != a and frozenset((a, b)) not in distinct for b in same)]
        members = members if len(members) >= 2 else []
    if body and anchor in members:
        shown = members[:CITED]
        found.append(("duplicate", body, shown, shown, {"members": len(members), "body_key": body}))
    if meta.get("kind_known") is False:
        found.append(("unknown_kind", [anchor], [anchor], [anchor], {}))
    edges = meta.get("edges", [])
    ends = [e["dst"] if e["src"] == anchor else e["src"] for e in edges]
    invalid = sorted({end for e, end in zip(edges, ends, strict=True) if not e.get("valid", True)})
    if invalid:
        found.append(("invalid_link", [anchor, *invalid], [anchor, *invalid], [anchor, *invalid], {}))
    if meta.get("unconfirmed_sources"):
        found.append(("unconfirmed_source", [anchor], [anchor], [anchor], {}))
    # distribution: every link the reader may see leads into one other crystal
    reach = meta.get("link_crystals") or {}
    if sum(reach.values()) >= 2 and len(reach) == 1 and crystal not in reach:
        (other,) = reach
        on_page = sorted({end for end in ends if end in items and items[end][0] == other})
        found.append(("placement", [anchor], [anchor, *on_page], [anchor], {}))
    result = []
    for kind, named, atoms, about, extra in found:
        evidence = [cite[a] for a in dict.fromkeys(atoms) if a in cite]
        result.append((jobs.digest([kind, named if isinstance(named, str) else sorted(set(named))]), {
            "kind": kind, "claim": cite[anchor]["quote"], "status": "structural", "alternative": "",
            "limitations": "", "action": "", "evidence": evidence, "unverified": False, "primary_count": 0,
            "documents": [], "structural": True, **extra,
            # the records a decline holds for: their revisions, not those of the neighbours it also shows
            "about": [{"atom": cite[a]["atom"], "revision": cite[a].get("revision")} for a in about if a in cite],
        }))
    return result
