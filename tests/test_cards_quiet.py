"""Карточка — не задача (литература 5.7, lit-13; П5.7, П5.8): карточки не будят модель, проверку, векторы,
обычный поиск и проходы Каталиста. Тесты идут только в CI."""
from datetime import datetime, timezone

import pytest
from psycopg.types.json import Jsonb

import cards_support
from amemo import (api, cards, check, crystals, duplicates, embed, enrichment, folders, lookup, objects, recipes,
                   records, review)
from amemo.catalyst.revision import snapshot
from amemo.check import Proposal
from amemo.maintenance import runner, verify
from amemo.records import Item
from conftest import FakeProvider
from maintenance_support import run_id
from test_enrichment import Run
from test_service_write import MD, PERSON, fact

pytest_plugins = ["test_service_write"]

BOT = "model:bot"


def written(kb, store, docs, body, agent=PERSON, **kw) -> dict:
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=agent, **kw)
    assert result.state == "approved", result.report["issues"]
    return {**result.records[0], "ref": f"atm:{result.records[0]['record_id']}"}


def committed(kb, payload, agent=PERSON) -> str:
    """Запись мимо проверки (records.commit): для проходов, которым проверка не нужна."""
    return str(records.commit(kb, [Item("atom", payload)], agent=agent).revisions[0].record_id)


def card(label, bib) -> dict:
    return cards_support.body(label, bib, ref="@c")


def refs(kb, query, **kw) -> list[str]:
    return [i["ref"] for i in recipes.exact_fact(kb, query, agent=BOT, log=False, **kw)["items"]]


def count(kb, table) -> int:
    return kb.execute(f"SELECT count(*) FROM {table}").fetchone()[0]


# --- П5.7: три тысячи карточек ---

def test_p5_7_three_thousand_cards_wake_no_model_no_review_no_pair_no_vector_and_search_answers_as_before(
        kb, store, docs, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "fastembed")          # с явным провайдером берётся он (embed.get_provider)
    provider = FakeProvider()
    written(kb, store, docs, fact(), provider=provider)
    assert embed.keep(kb, provider, batch=100)["state"] in ("on", "enabling")
    before = refs(kb, "Кронштейн", provider=provider)
    calls, items, vectors = len(provider.calls), count(kb, "review_item"), count(kb, "embedding")

    cards_support.write(kb, store, docs, cards_support.many(3000), provider=provider)

    assert len(provider.calls) == calls                        # ни запроса к модели при записи
    assert count(kb, "review_item") == items                   # ни пункта проверки
    assert duplicates.find(kb) == ([], False)                  # ни пары
    kept = embed.keep(kb, provider, batch=5000)
    assert kept["embedded"] == 0 and kept["missing"] == 0
    assert len(provider.calls) == calls and count(kb, "embedding") == vectors      # ни вектора
    assert refs(kb, "Кронштейн", provider=provider) == before  # «Отчёт об испытаниях кронштейнов N» не встал


# --- П5.8: доверенный ключ ---

def test_a_query_gives_the_keys_it_could_equal():
    assert ("doi", "10.1234/wind.2019.7") in cards.query_keys("https://doi.org/10.1234/WIND.2019.7")
    assert ("number", cards._fold("СП 20.13330.2016")) in cards.query_keys(" СП  20.13330.2016 ")
    assert cards.query_keys("Нагрузки и воздействия") == []

def test_p5_8_search_finds_a_card_by_a_trusted_doi_and_not_by_a_doi_from_a_pattern(kb, store, docs):
    trusted = written(kb, store, docs, card("Ветер", cards_support.SAMPLES["article"]))
    other = written(kb, store, docs, card("Снег", {**cards_support.SAMPLES["article"], "title": "Снеговая нагрузка",
                                                   "DOI": "10.1234/snow.7"}))
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (other["record_id"],)).fetchone()[0]
    cards.refresh_keys(kb, other["record_id"], "document", {**body, "bib_by": {**body["bib_by"], "DOI": "pattern"}})
    assert refs(kb, "10.1234/wind.2019.7") == [trusted["ref"]]
    assert refs(kb, "https://doi.org/10.1234/WIND.2019.7") == [trusted["ref"]]
    assert refs(kb, "10.1234/snow.7") == []


def test_ordinary_search_leaves_cards_out_unless_the_kind_document_is_asked(kb, store, docs):
    got = written(kb, store, docs, card("Ветер", cards_support.SAMPLES["article"]))
    assert refs(kb, "Ветровая нагрузка") == []
    assert refs(kb, "Ветровая нагрузка", kind="document") == [got["ref"]]


def test_a_card_is_no_row_of_the_library_list_unless_the_kind_document_is_asked(kb, store, docs):
    got = committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    note = committed(kb, {"kind": "fact", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Заметка."}})
    listed = {i["ref"] for i in lookup.list_records(kb)["items"]}
    assert f"atm:{note}" in listed and f"atm:{got}" not in listed
    assert f"atm:{got}" in {i["ref"] for i in lookup.list_records(kb, kinds=["document"])["items"]}


def test_sample_tools_refuse_a_base_with_only_a_document_card_unless_forced(kb, tmp_path, monkeypatch):
    from contextlib import nullcontext
    from pathlib import Path
    from types import SimpleNamespace
    from unittest.mock import Mock

    from amemo import db, settings

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "tools"))
    import seed_sample
    import seed_sample_en

    committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    assert api.base(kb)["counts"]["atoms"] == 0
    cfg = SimpleNamespace(dsn="", data=tmp_path, docs=tmp_path, agent=PERSON)
    monkeypatch.setattr(settings, "load", lambda: cfg)
    monkeypatch.setattr(db, "connect", lambda dsn: nullcontext(kb))
    monkeypatch.setattr(db, "prepare", lambda conn: None)
    monkeypatch.setenv("AMEMO_PACKS", "")
    for tool in (seed_sample, seed_sample_en):
        seed = Mock(return_value={"records": 1, "open": 0})
        monkeypatch.setattr(tool, "seed", seed)
        assert tool.main([]) == 2
        seed.assert_not_called()
        assert tool.main(["--force"]) == 0
        seed.assert_called_once()


def test_the_number_beside_a_folder_leaves_out_the_cards_its_list_does_not_show(kb, store, docs):
    got = committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    note = committed(kb, {"kind": "fact", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Заметка."}})
    for ref in (got, note):
        folders.move(kb, f"atm:{ref}", "Площадка", agent=PERSON)
    committed(kb, {"kind": "document", "label": {"ru": "Папка проекта"}})      # без bib — не карточка
    for tree in (folders.tree(kb), folders.tree(kb, crystal=crystals.main_id(kb))):
        place = next(f for f in tree["folders"] if f["path"] == "Площадка")
        assert place["count"] == lookup.list_records(kb, folder="Площадка")["total"] == 1
        assert tree["total"] == lookup.list_records(kb)["total"] == 2 and tree["unfiled"] == 1
    held = crystals.get(kb, crystals.main_id(kb))
    assert (held["atoms"], held["atoms_all"]) == (2, 3)
    for crystal in (None, held["id"]):
        assert api.base(kb, crystal=crystal)["counts"]["atoms"] == held["atoms"]


def test_a_card_is_no_dot_of_the_map_and_no_record_of_its_statistics(kb, store, docs):
    """Литература 5.7: библиотека из сотен карточек не рисует сотни точек; «Статистика» считает то же, что карта."""
    got = f"atm:{committed(kb, card('Метеостанции', cards_support.SAMPLES['book']))}"
    plain = f"atm:{committed(kb, {'kind': 'document', 'label': {'ru': 'Папка проекта'}})}"      # без bib — не карточка
    note = "atm:" + committed(kb, {"kind": "fact", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Заметка."},
                                   "about": [got, plain]})
    for limit in (None, 300):
        whole = recipes.overview(kb, limit=limit)
        assert {n["ref"] for n in whole["nodes"]} == {plain, note}
        assert (whole["total"], whole["truncated"], len(whole["edges"])) == (2, False, 1)
    assert recipes.graph_roles(kb, owner=PERSON)["totals"]["atoms"] == 2
    assert {n["ref"] for n in recipes.overview(kb, kinds=["document"])["nodes"]} == {got, plain}
    mine = recipes.overview(kb, author="mine", owner=PERSON)
    assert {n["ref"] for n in mine["nodes"]} == {plain, note}
    # окрестность: карточка — не сосед и не входит в счёт за пределом; своя карта у неё есть
    around = recipes.around_entity(kb, note, depth=2)
    assert {n["ref"] for n in around["nodes"]} == {plain, note} and around["total"] == 2
    assert recipes.around_entity(kb, note, limit=1)["total"] == 2
    assert {n["ref"] for n in recipes.around_entity(kb, got, depth=2)["nodes"]} == {got, note, plain}


# --- векторы ---

def test_a_card_gets_a_vector_only_when_a_record_cites_it(kb, store, docs, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "fastembed")
    provider = FakeProvider()
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    got = written(kb, store, docs, card("Узел", {"type": "report", "title": "Узел крепления"}) | {"sources": [own]})
    embed.keep(kb, provider, batch=100)
    vectored = "SELECT count(*) FROM embedding e JOIN atom_current c ON c.id = e.revision_id WHERE c.atom_id = %s"
    assert kb.execute(vectored, (got["record_id"],)).fetchone()[0] == 0
    written(kb, store, docs, fact(), provider=provider)       # цитата из того же файла
    embed.keep(kb, provider, batch=100)
    assert kb.execute(vectored, (got["record_id"],)).fetchone()[0] == 1


# --- проходы Каталиста: по одной проверке на каждый ---

def test_the_keeper_proposes_nothing_for_a_card(kb):
    ref = "atm:" + committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (ref[4:],)).fetchone()[0]
    lnk = Run(run_id(kb, "linker"), "linker", "claude-opus-5-5", "observed")
    with pytest.raises(enrichment.NotFound):
        enrichment.propose(kb, principal=lnk, op="classify", body={"items": [
            {"atom": ref, "revision": n, "kind": "fact", "reason": "reads as a fact"}]})


def test_a_card_is_outside_the_window_of_a_pass(kb):
    committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    committed(kb, {"kind": "fact", "label": {"ru": "Кронштейн"}, "summary_plain": {"ru": "Кронштейн."}})
    words = runner._batch_query(kb, None)
    assert "Кронштейн" in words and "Метеостанции" not in words


def test_a_card_is_no_page_of_a_catalyst_revision(kb):
    got = committed(kb, card("Метеостанции", cards_support.SAMPLES["book"]))
    note = committed(kb, {"kind": "fact", "label": {"ru": "Кронштейн"}, "summary_plain": {"ru": "Кронштейн."}})
    pages = {str(r[0]) for r in kb.execute(f"SELECT q.* FROM ({snapshot.metadata_sql(frozenset())}) q",
                                           (Jsonb({}), Jsonb({})))}
    assert note in pages and got not in pages


def test_an_old_review_item_of_a_card_never_reaches_the_keeper(kb, store, docs):
    note = written(kb, store, docs, fact(), agent=BOT)
    body = card("Метеостанции", cards_support.SAMPLES["book"])
    body["sources"] = kb.execute("SELECT payload->'sources' FROM atom_current WHERE id = %s",
                                 (note["revision_id"],)).fetchone()[0]
    got = records.commit(kb, [Item("atom", body)], agent=BOT).revisions[0]
    kb.execute("UPDATE source SET verdict = 'ok', checked_at = now() WHERE atom_revision_id = %s",
               (got.revision_id,))
    with kb.transaction():
        review.insert_item(kb, "atom", got.record_id, got.revision_id, "semantic", changeset_id=None, details={},
                           agent=BOT, at=datetime.now(timezone.utc))
    claimed = review.claim(kb, agent=verify.KEEPER, limit=10, run_id=run_id(kb, "verifier"))
    assert [c["record_id"] for c in claimed] == [note["record_id"]]
