"""Exact quote offsets (requirement L1 at the link review and split boundary).

The public read shows the author's exact code points (amemo.verbatim). A linker or the split dialog takes quotes and
offsets from that text, so the review store and splits must check them against the same exact text, while the stored
canonical bodies and their hashes stay as they are and offsets recorded against the canonical text stay valid."""
import hashlib
import unicodedata
import uuid
from dataclasses import dataclass, replace

import pytest

from maintenance_support import run_id

from amemo import api, db, derived, enrichment, link_review, records
from amemo import link_review_claims as claims
from amemo.records import Item

OWNER = "person:owner"
ORIGIN = {"Sec-Fetch-Site": "same-origin", "Origin": "http://127.0.0.1:8767"}
# combining marks before the quotes (a lone leading U+0301, Latin "e" + U+0301 that NFC composes) and an emoji
QUESTION = "\u0301Cafe\u0301 \U0001f9ea re\u0301sume\u0301: где оставил закладку в книге?"
ANSWER = "Me\u0301mo \U0001f9ea e\u0301te\u0301. Оставил закладку на нужном абзаце."
PARENT = "\u0301Cafe\u0301 \U0001f9ea проверить крепление. После испытания сравнить два покрытия e\u0301mail \U0001f9ea."
FIRST, SECOND = "проверить крепление.", "После испытания сравнить два покрытия e\u0301mail \U0001f9ea."


@dataclass(frozen=True)
class Run:
    run_id: uuid.UUID
    role: str
    model: str | None
    model_source: str
    requested: str | None = None
    evidence_sha256: str | None = None
    client: str = "claude-code"


def run(kb, role, model):
    return Run(run_id(kb, role), role, model, "observed")


def sealed(r):
    return replace(r, requested=r.model, evidence_sha256=hashlib.sha256(r.run_id.bytes).hexdigest())


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(kb, key, text, kind="note"):
    return records.commit(kb, [Item("atom", {"ref": f"@{key}", "kind": kind, "key": key, "label": {"ru": key},
                                             "body": {"ru": text}, "codes": [], "basis": "author"})],
                          agent=OWNER).refs[f"@{key}"]


def stored(kb, ref):
    return kb.execute("SELECT n, payload, content_hash FROM atom_current WHERE atom_id = %s",
                      (ref.split(":")[1],)).fetchone()


def public_text(client, ref):
    """The text a client indexes: the public record read, rendered as the review store renders a revision."""
    view = client.get(f"/api/v1/records/{ref}", headers=ORIGIN).json()
    return view["revision"], link_review.revision_text(view["payload"])


def end(ref, revision, text, quote):
    start = text.index(quote)
    return {"ref": ref, "revision": revision, "quote": quote, "start": start, "end": start + len(quote)}


def test_public_exact_offsets_go_through_propose_claim_decision_and_history(kb, serve):
    q, a = note(kb, "question", QUESTION, "question"), note(kb, "answer", ANSWER)
    hashes = {ref: stored(kb, ref)[2] for ref in (q, a)}
    client = serve({"AMEMO_AGENT": OWNER})
    assert client.get("/api/v1/session", headers=ORIGIN).status_code == 200
    (qn, qtext), (an, atext) = public_text(client, q), public_text(client, a)
    assert "re\u0301sume\u0301" in qtext and "e\u0301te\u0301" in atext          # the public read is exact
    src, dst = end(a, an, atext, "Оставил закладку"), end(q, qn, qtext, "где оставил закладку")
    canonical = link_review.revision_text(stored(kb, q)[1])
    assert canonical.index("где оставил закладку") != dst["start"]             # the two texts index differently

    lnk, rev = run(kb, "linker", "claude-opus-5-5"), run(kb, "reviewer", "gpt-5.5-codex")
    pid = link_review.propose(kb, principal=lnk, rel="answers", src=src, dst=dst,
                              reason="the bookmark answers the question", rules_version="linking/1")["proposal_id"]
    [item] = claims.claim(kb, principal=rev)
    assert item["proposal_id"] == pid
    assert item["dst"]["text"] == qtext and item["src"]["text"] == atext       # the reviewer reads the same text
    assert item["dst"]["text"][item["dst"]["start"]:item["dst"]["end"]] == "где оставил закладку"
    claims.resolve(kb, pid, principal=rev, verdict="accept", reason="the bookmark closes the question")
    link_review.complete_run(kb, sealed(lnk), read_run=link_review.sealed_evidence)
    out = link_review.complete_run(kb, sealed(rev), read_run=link_review.sealed_evidence)
    assert out["published"] == 1

    [view] = link_review.history(kb, q, readable=lambda _atom: True)
    assert view["state"] == "published"
    assert view["dst"] == {**dst, "revision": qn} and view["src"] == {**src, "revision": an}
    assert {ref: stored(kb, ref)[2] for ref in (q, a)} == hashes               # canonical hashes untouched


def test_offsets_recorded_against_the_canonical_text_stay_valid(kb):
    q, a = note(kb, "question", QUESTION, "question"), note(kb, "answer", ANSWER)
    texts = {ref: link_review.revision_text(stored(kb, ref)[1]) for ref in (q, a)}
    src = end(a, 1, texts[a], "Оставил закладку")
    dst = end(q, 1, texts[q], "где оставил закладку")
    lnk, rev = run(kb, "linker", "claude-opus-5-5"), run(kb, "reviewer", "gpt-5.5-codex")
    pid = link_review.propose(kb, principal=lnk, rel="answers", src=src, dst=dst, reason="an older client sent offsets",
                              rules_version="linking/1")["proposal_id"]
    [item] = claims.claim(kb, principal=rev)
    assert item["proposal_id"] == pid
    assert item["dst"]["text"][dst["start"]:dst["end"]] == "где оставил закладку"


def test_manual_split_preview_and_apply_take_public_offsets_and_keep_exact_children(kb, serve):
    parent = note(kb, "parent", PARENT)
    before = stored(kb, parent)
    client = serve({"AMEMO_AGENT": OWNER})
    assert client.get("/api/v1/session", headers=ORIGIN).status_code == 200
    n, text = public_text(client, parent)
    parts = [end(parent, n, text, FIRST), end(parent, n, text, SECOND)]
    parts = [{"start": p["start"], "end": p["end"]} for p in parts]
    preview = derived.split_preview(kb, parent, parts)
    assert [p["quote"] for p in preview["parts"]] == [FIRST, SECOND]
    done = derived.split_apply(kb, parent, parts, agent=OWNER, revision=preview["revision"])
    assert stored(kb, parent) == before                                        # parent and its hash unchanged
    child = api.record(kb, done["children"][1]["ref"])
    assert child["payload"]["body"]["ru"] == SECOND                            # the exact code points survive
    assert stored(kb, child["ref"])[1]["body"]["ru"] == unicodedata.normalize("NFC", SECOND)
    assert [c["quote"] for c in derived.splits(kb, parent)["as_parent"][0]["children"]] == [FIRST, SECOND]


def test_machine_split_proposal_review_and_apply_use_the_same_exact_text(kb):
    parent = note(kb, "parent", PARENT)
    before = stored(kb, parent)
    text = link_review.revision_text(api.record(kb, parent)["payload"])
    parts = [{"start": text.index(FIRST), "end": text.index(FIRST) + len(FIRST)},
             {"start": text.index(SECOND), "end": text.index(SECOND) + len(SECOND)}]
    lnk, rev = run(kb, "linker", "claude-opus-5-5"), run(kb, "reviewer", "gpt-5.5-codex")
    p = enrichment.propose(kb, principal=lnk, op="split", body={"parent": parent, "revision": before[0],
                                                               "parts": parts, "reason": "two tasks"})
    assert [x["quote"] for x in p["body"]["parts"]] == [FIRST, SECOND]
    assert p["preview"]["parent_text"] == text
    enrichment.review(kb, p["id"], principal=rev, verdict="accept", reason="two independent tasks")
    enrichment.complete_run(kb, sealed(lnk), read_run=link_review.sealed_evidence)
    enrichment.complete_run(kb, sealed(rev), read_run=link_review.sealed_evidence)
    assert enrichment.proposal(kb, p["id"])["state"] == "applied"
    op = derived.splits(kb, parent)["as_parent"][0]
    assert api.record(kb, op["children"][1]["ref"])["payload"]["body"]["ru"] == SECOND
    assert stored(kb, parent) == before


def test_stored_canonical_split_spans_still_find_their_text(kb):
    parent = note(kb, "parent", PARENT)
    n, payload, _hash = stored(kb, parent)
    canonical = link_review.revision_text(payload)
    second = unicodedata.normalize("NFC", SECOND)
    old = [{"start": canonical.index(second), "end": canonical.index(second) + len(second), "quote": second}]
    assert derived.matching_payload(kb, uuid.UUID(parent[4:]), n, old) == payload
    exact_text = link_review.revision_text(api.record(kb, parent)["payload"])
    new = [{"start": exact_text.index(SECOND), "end": exact_text.index(SECOND) + len(SECOND), "quote": SECOND}]
    assert derived.matching_payload(kb, uuid.UUID(parent[4:]), n, new)["body"]["ru"] == PARENT
    assert derived.matching_payload(kb, uuid.UUID(parent[4:]), n, [{**new[0], "quote": "other"}]) is None
