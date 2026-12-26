"""read-7 witness-programs-3: a unit sent under a model's name (a record a program wrote) keeps the person's signed
witnesses: they go to witness.take; an unsigned one is refused. No database."""
from amemo import sync_docs, witness


def test_under_a_model_only_signed_witnesses_reach_take(monkeypatch):
    seen = []
    monkeypatch.setattr(witness, "take", lambda conn, item, **kw: seen.append(item) or witness.KEPT)
    signed, plain = {"signed": "{}", "sig": "x"}, {"claim": {}}
    got = sync_docs._keep_witnesses(None, [signed, plain], person=None, agent="model:bot", crystal=None)
    assert got == [witness.KEPT, witness.REFUSED] and seen == [signed]
    assert sync_docs._keep_witnesses(None, [plain], person=None, agent="person:ann", crystal=None) == [witness.KEPT]
