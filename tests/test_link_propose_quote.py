"""amemo_link_propose без пробных вызовов (спецификация 2026-12-15, раздел 4): цитата текстом, место находит служба;
режим без записи; причина-заглушка отклоняется, а ждущие с такой причиной снимает обход."""
import uuid

import pytest

from amemo import db, link_review, records
from amemo.agents import note_rules
from amemo.maintenance import runs
from amemo.records import Item

OWNER = "person:owner"
QUESTION = "Как найти вечером место, где остановился в книге? Где ключ от подвала?"
ANSWER = "Оставил на закладке два слова. Вечером по ним нашёл нужный абзац. Два слова помогли."
REASON = "The bookmark note answers the reading question"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(kb, key, text):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": key}, "summary_plain": {"ru": key},
        "body": {"ru": text}, "codes": []})], agent=OWNER)
    return written.refs[f"@{key}"]


@pytest.fixture
def pair(kb):
    return note(kb, "question", QUESTION), note(kb, "answer", ANSWER)


def linker(kb):
    run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    return runs.RunPrincipal(run_id=run, role="linker", agent="model:claude-code", model=None, model_source="unknown")


def text_end(ref, quote):
    return {"ref": ref, "revision": 1, "quote": quote}


def count(kb):
    return kb.execute("SELECT count(*) FROM link_proposal").fetchone()[0]


def test_quote_text_finds_the_place(kb, pair):
    q, a = pair
    out = link_review.propose(kb, principal=linker(kb), rel="answers", src=text_end(a, "нашёл нужный абзац"),
                              dst=text_end(q, "где остановился в книге"), reason=REASON, rules_version="linking/1")
    assert out["state"] == "pending"
    row = kb.execute("SELECT src_quote, src_start, src_end FROM link_proposal").fetchone()
    text = link_review.revision_text(kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                (a[4:],)).fetchone()[0])
    assert text[row[1]:row[2]] == row[0] == "нашёл нужный абзац"


def test_missing_or_repeated_quote_is_refused_and_nothing_is_created(kb, pair):
    q, a = pair
    with pytest.raises(link_review.Invalid) as missing:
        link_review.propose(kb, principal=linker(kb), rel="answers", src=text_end(a, "нет такого текста"),
                            dst=text_end(q, "в книге"), reason=REASON, rules_version="linking/1")
    assert missing.value.code == "quote_not_found"
    with pytest.raises(link_review.Invalid) as twice:
        link_review.propose(kb, principal=linker(kb), rel="answers", src=text_end(a, "слова"),
                            dst=text_end(q, "в книге"), reason=REASON, rules_version="linking/1")
    assert twice.value.code == "quote_ambiguous" and "2 times" in str(twice.value)
    assert count(kb) == 0


def test_offsets_still_work(kb, pair):
    q, a = pair
    text = link_review.revision_text(kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s",
                                                (a[4:],)).fetchone()[0])
    start = text.index("слова. Вечером")
    src = {"ref": a, "revision": 1, "quote": "слова. Вечером", "start": start, "end": start + 14}
    out = link_review.propose(kb, principal=linker(kb), rel="answers", src=src, dst=text_end(q, "в книге"),
                              reason=REASON, rules_version="linking/1")
    assert out["state"] == "pending"


def test_dry_run_writes_nothing(kb, pair):
    q, a = pair
    args = {"rel": "answers", "src": text_end(a, "нашёл нужный абзац"), "dst": text_end(q, "в книге"),
            "reason": REASON, "rules_version": "linking/1"}
    who = linker(kb)
    out = link_review.propose(kb, principal=who, dry_run=True, **args)
    assert out["state"] == "would_create" and out["dry_run"] is True and out["proposal_id"] is None
    assert out["src"]["quote"] == "нашёл нужный абзац" and out["src"]["end"] > out["src"]["start"]
    assert count(kb) == 0
    link_review.propose(kb, principal=who, **args)
    assert link_review.propose(kb, principal=who, dry_run=True, **args)["state"] == "duplicate"
    assert count(kb) == 1


@pytest.mark.parametrize("reason", ["probe", "test", "тест", "probe 1", "ok"])
def test_placeholder_reason_is_refused(kb, pair, reason):
    q, a = pair
    with pytest.raises(link_review.Invalid) as refused:
        link_review.propose(kb, principal=linker(kb), rel="answers", src=text_end(a, "нашёл нужный абзац"),
                            dst=text_end(q, "в книге"), reason=reason, rules_version="linking/1")
    assert refused.value.code == "reason_placeholder"
    assert str(refused.value) == note_rules.PLACEHOLDER
    assert count(kb) == 0


def test_the_pass_withdraws_pending_placeholder_proposals(kb, pair):
    q, a = pair
    good = link_review.propose(kb, principal=linker(kb), rel="answers", src=text_end(a, "нашёл нужный абзац"),
                               dst=text_end(q, "в книге"), reason=REASON, rules_version="linking/1")["proposal_id"]
    probe = link_review.propose(kb, principal=linker(kb), rel="see_also", src=text_end(a, "на закладке"),
                                dst=text_end(q, "ключ от подвала"), reason="The placeholder is replaced below",
                                rules_version="linking/1")["proposal_id"]
    kb.execute("UPDATE link_proposal SET reason = 'probe' WHERE id = %s", (probe,))   # как у владельца 15 декабря
    assert link_review.withdraw_placeholders(kb) == 1
    states = dict(kb.execute("SELECT id::text, state || '/' || coalesce(pending_reason, '') FROM link_proposal"))
    assert states == {good: "pending/", probe: "withdrawn/placeholder_reason"}
    assert link_review.withdraw_placeholders(kb) == 0
    assert uuid.UUID(probe)
