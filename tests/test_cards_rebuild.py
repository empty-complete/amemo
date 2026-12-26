"""П4.4 (литература, lit-12b): card_key, record_name, search_document и search_code, построенные заново из текущих
ревизий, совпадают с прежними. Тесты идут только в CI."""
from amemo import check, records, search
from amemo.check import Proposal
from test_service_write import PERSON, fact

pytest_plugins = ["test_service_write"]

TABLES = {"card_key": "SELECT atom_id, kind, value, origin, trusted FROM card_key",
          "record_name": "SELECT * FROM record_name",
          "search_document": "SELECT * FROM search_document",
          "search_code": "SELECT * FROM search_code"}


def snapshot(kb) -> dict:
    return {name: sorted(map(repr, kb.execute(sql).fetchall())) for name, sql in TABLES.items()}


def test_p4_4_derived_tables_rebuilt_from_current_revisions_are_the_same(kb, store, docs):
    bodies = [{"ref": "@c", "kind": "document", "label": {"ru": "x"},
               "bib": {"type": "article-journal", "title": "Ветер", "DOI": "https://doi.org/10.1000/ABC",
                       "ISBN": "5-02-013850-9", "author": [{"family": "Иванов", "given": "И."}],
                       "issued": {"date-parts": [[2019]]}}},
              {"ref": "@s", "kind": "document", "label": {"ru": "x"},
               "bib": {"type": "standard", "number": "ГОСТ 30698-2014", "title": "Стекло закалённое"}},
              fact()]
    result = check.submit(kb, store, docs, [Proposal("atom", b) for b in bodies], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    before = snapshot(kb)
    assert len(before["card_key"]) >= 5
    kb.execute("DELETE FROM card_key")
    records.rebuild_projections(kb)
    search.rebuild_search(kb)
    assert snapshot(kb) == before
