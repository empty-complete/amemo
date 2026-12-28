"""Связи Каталиста при переименовании тега (amemo/tags.py, link_review.carry): связь остаётся на новой ревизии, если
цитата на месте; связь, в цитате которой был тег, снимается и считается. Спецификация
2026-12-21-amemo-tag-management-design, «Как это пишется», «Связи Каталиста»."""
import uuid

import pytest

from amemo import link_review, records, tags, verbatim
from amemo.records import Item
from amemo import db
from test_link_review import (ANSWER, OWNER, QUESTION, active_links, current_payload, proposal_state, review_rows,
                              revision, running, seal_both, staged_accept)

PERSON = "person:owner"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def tagged(kb, key, text, tagged=("yfxer",)):
    written = records.commit(kb, [Item("atom", {
        "ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": key}, "summary_plain": {"ru": key},
        "body": {"ru": text}, "codes": [], "tags": list(tagged)})], agent=OWNER)
    return written.refs[f"@{key}"]


def end(kb, ref, quote):
    text = link_review.revision_text(current_payload(kb, ref))
    start = text.index(quote)
    return {"ref": ref, "revision": revision(kb, ref), "quote": quote, "start": start, "end": start + len(quote)}


def propose(kb, q, a, a_quote, run):
    return link_review.propose(kb, principal=run, rel="answers", src=end(kb, a, a_quote),
                               dst=end(kb, q, "место, где остановился"), reason="the observation closes the question",
                               rules_version="linking/1")["proposal_id"]


def publish(kb, q, a, a_quote="по ним нашёл нужный абзац"):
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, q, a, a_quote, lnk)
    staged_accept(kb, pid, rev)
    seal_both(kb, lnk, rev)
    [(link_id, *_)] = active_links(kb)
    return pid, link_id


def pins(kb, pid):
    return kb.execute("SELECT src_revision, src_start, src_end, dst_revision, dst_start, dst_end FROM link_proposal "
                      "WHERE id = %s", (pid,)).fetchone()


def retired(kb, link_id):
    return kb.execute("SELECT retired_at FROM link WHERE id = %s", (link_id,)).fetchone()[0]


def test_tag_only_rename_keeps_a_published_link(kb):
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", ANSWER)
    pid, link_id = publish(kb, q, a)
    before = pins(kb, pid)
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert got["links_retired"] == 0 and retired(kb, link_id) is None
    assert proposal_state(kb, pid)[0] == "published"
    assert pins(kb, pid) == (2, *before[1:])


def test_quote_after_the_hashtag_moves_with_the_text(kb):
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", "#yfxer стенд готов. " + ANSWER)
    pid, link_id = publish(kb, q, a)
    _, start, end_ = pins(kb, pid)[:3]
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert retired(kb, link_id) is None
    rev, new_start, new_end = pins(kb, pid)[:3]
    assert rev == 2 and (new_start, new_end) == (start + 1, end_ + 1)        # «научка» на знак длиннее «yfxer»
    rev_id, payload = kb.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s",
                                 (uuid.UUID(a[4:]),)).fetchone()
    assert verbatim.quote_at(kb, "atom", rev_id, payload, link_review.revision_text, new_start, new_end,
                             "по ним нашёл нужный абзац")


def test_a_tidied_layout_moves_the_quote_with_its_letters(kb):
    """«Поправить оформление» (tags.tidy): связь держится, её цитата — те же буквы в новом оформлении."""
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", "Нужно:\n- стенд\n\n" + ANSWER.replace("по ним нашёл", "по ним  нашёл"))
    pid, link_id = publish(kb, q, a, "по ним  нашёл нужный абзац")
    assert tags.tidy(kb, uuid.UUID(a[4:]), 1, agent=PERSON) == (2, True)
    assert proposal_state(kb, pid)[0] == "published" and retired(kb, link_id) is None
    rev, start, stop = pins(kb, pid)[:3]
    text = link_review.revision_text(current_payload(kb, a))
    [quote] = kb.execute("SELECT src_quote FROM link_proposal WHERE id = %s", (pid,)).fetchone()
    assert rev == 2 and quote == text[start:stop] == "по ним нашёл нужный абзац"


def test_a_layout_that_parts_the_quote_would_end_the_link(kb):
    """«Прибирать записи» (maintenance.tidy) оставляет такой текст как был."""
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", ANSWER)
    publish(kb, q, a)
    atom, now = uuid.UUID(a[4:]), current_payload(kb, a)
    [rev] = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()

    def torn(at: str) -> bool:
        text = "## Закладка\n\n" + ANSWER.replace(f"{at} ", f"{at}\n\n")
        return link_review.torn(kb, atom, rev, {**now, "body": {"ru": text}})
    assert torn("нашёл") is True and torn("слова.") is False


def test_quote_that_holds_the_tag_is_retired_and_counted(kb):
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", "#yfxer стенд готов. " + ANSWER)
    pid, link_id = publish(kb, q, a, "#yfxer стенд")
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert got["links_retired"] == 1 and retired(kb, link_id) is not None
    assert proposal_state(kb, pid)[:2] == ("stale", "stale_revision")
    assert pins(kb, pid)[0] == 1


def test_pending_proposal_and_its_staged_verdict_stay(kb):
    q = tagged(kb, "question", QUESTION, ())
    a = tagged(kb, "answer", ANSWER)
    lnk, rev = running(kb, "linker"), running(kb)
    pid = propose(kb, q, a, "по ним нашёл нужный абзац", lnk)
    staged_accept(kb, pid, rev)
    tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert proposal_state(kb, pid)[0] == "pending" and pins(kb, pid)[0] == 2
    assert review_rows(kb, pid)[0][0] == "staged"


def test_both_ends_renamed_in_one_call(kb):
    q = tagged(kb, "question", QUESTION)
    a = tagged(kb, "answer", ANSWER)
    pid, link_id = publish(kb, q, a)
    got = tags.rename(kb, "yfxer", "научка", agent=PERSON)
    assert got["changed"] == 2 and got["links_retired"] == 0 and retired(kb, link_id) is None
    assert pins(kb, pid)[0] == 2 and pins(kb, pid)[3] == 2


@pytest.mark.parametrize("old, new, start, end, want", [
    ("abc abc", "abc abc", 4, 7, (4, 7)),
    ("#x стенд", "#yy стенд", 3, 8, (4, 9)),
    ("#x стенд", "#yy стенд", 0, 4, None),
    ("ab ab", "ab", 3, 5, (0, 2)),                       # its place is gone, the same words stand
    ("ночью  -5 °C", "ночью −5 °C", 7, 12, (6, 11)),     # the tidied layout: the same letters
    # a mechanical title cut one word earlier: the quote of the title now stands only in the body (review M2)
    ("#x на стенде получили запас…\n\n#x на стенде получили запас прочности",
     "#длинное на стенде получили…\n\n#длинное на стенде получили запас прочности", 22, 27, (58, 63)),
])
def test_moved(old, new, start, end, want):
    assert link_review._moved(old, new, start, end) == want


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_a_long_note_with_several_links_is_aligned_quickly():
    """A 20 000 character note whose hashtag is renamed in the title and the body: the texts are aligned once,
    every quote is placed, and it takes well under a second (review T2)."""
    import random
    import time
    rnd = random.Random(7)
    body = " ".join(f"слово{rnd.randint(0, 800)}" for _ in range(3000))[:20000]
    old = f"#yfxer {body[:70]}…\n\n#yfxer {body} #yfxer"
    new = f"#исследования {body[:65]}…\n\n#исследования {body} #исследования"
    began = time.perf_counter()
    same = link_review._same(old, new)
    for k in range(5):
        quote = body[3000 * k + 500:3000 * k + 540]
        start = old.index(quote, 200)
        at = link_review._moved(old, new, start, start + len(quote), same)
        assert at is not None and new[at[0]:at[1]] == quote
    assert time.perf_counter() - began < 0.5
