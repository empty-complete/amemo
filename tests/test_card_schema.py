"""Данные карточки (литература, lit-12a; П4.8): в схеме, базе и правилах слияния есть место для блока bib, но
писать его ещё никому нельзя. Тесты идут только в CI."""
from amemo import check, model_v1, sync_schema
from amemo.check import Proposal
from test_service_write import PERSON, fact

pytest_plugins = ["test_service_write"]

CARD = {"type": "book", "title": "Метеостанции", "issued": {"date-parts": [[2019]]}}


def document(**fields) -> dict:
    return {"ref": "@d", "kind": "document", "label": {"ru": "Метеостанции"}, **fields}


def test_p4_8_a_body_with_bib_on_another_kind_is_rejected(kb, store, docs):
    result = check.submit(kb, store, docs, [Proposal("atom", fact(bib=CARD))], agent=PERSON)
    assert result.state == "rejected"
    bad = [i for i in result.report["issues"] if i["code"] == "schema" and "bib" in str(i.get("message"))]
    assert any("kind document only" in i["message"] for i in bad), result.report["issues"]


def test_until_the_card_rules_no_body_with_bib_is_written(kb, store, docs):
    """Временная задвижка lit-12a: служба ещё не ставит название и происхождение; lit-12b её снимает."""
    for field in ("bib", "bib_en", "bib_by"):
        result = check.submit(kb, store, docs, [Proposal("atom", document(**{field: CARD}))], agent=PERSON)
        assert result.state == "rejected"
        assert any(f"{field}: document cards are not written yet" in i["message"]
                   for i in result.report["issues"]), result.report["issues"]
    assert kb.execute("SELECT count(*) FROM atom_revision WHERE payload ? 'bib'").fetchone()[0] == 0


def test_a_document_without_bib_is_written_as_before(kb, store, docs):
    result = check.submit(kb, store, docs, [Proposal("atom", document())], agent=PERSON)
    assert result.state != "rejected", result.report["issues"]
    payload = kb.execute("SELECT payload FROM atom_revision ORDER BY recorded_at DESC LIMIT 1").fetchone()[0]
    assert not {"bib", "bib_en", "bib_by"} & set(payload)


def test_the_schema_knows_the_three_fields_and_the_body_without_them_is_unchanged():
    for field in ("bib", "bib_en", "bib_by"):
        assert field in model_v1.AtomPayload.model_fields
    body = {"kind": "fact", "label": {"ru": "Кронштейн"}}
    assert model_v1.AtomPayload(**body).model_dump(exclude_none=True) == body


def test_the_card_tables_exist_with_their_marks(kb):
    tables = {r[0] for r in kb.execute(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()")}
    assert {"card_key", "cite_key", "card_raw", "card_proposal", "sync_need"} <= tables
    assert sync_schema.TABLES["card_key"][0] == sync_schema.DERIVED
    assert {sync_schema.TABLES[t][0] for t in ("cite_key", "card_raw", "card_proposal")} == {sync_schema.LOCAL}
    assert sync_schema.TABLES["sync_need"][0] == sync_schema.SERVER
