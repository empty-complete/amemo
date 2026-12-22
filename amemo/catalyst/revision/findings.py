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
