"""Пути чтения HTTP v1 (подпроект 4, часть 4a, задача 6): каждый ответ сверяется со схемой контракта
docs/api/http-v1.openapi.yaml; операции amemo/api.py — нормализация пустых фильтров и проверка параметров.
starlette.testclient на настоящей базе (PostgreSQL 18), порт не слушается."""
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

import contract
from amemo import api, crystals, db, embed, folders, objects, recipes, records, review, rights
from amemo.ocfl_store import ObjectStore
from amemo.records import Item
from conftest import FakeProvider
from samples import make_xlsx

PERSON = "person:ann"          # человек службы в тестах (USER=ann)
PDF = "НД/СП 99.pdf"
NOTE = "Заметки/узел.md"
XLSX = "Таблицы/нагрузки.xlsx"
QUOTE = "Ветровой район II: w0 = 0,30 кПа"
V1 = "/api/v1"
PACKS = Path(__file__).with_name("packs")


def problem(response, status: int, code: str, path: str, method: str = "get") -> dict:
    """Ответ-ошибка по контракту: статус описан, тело — Problem с этим code."""
    assert response.status_code == status, response.text
    assert response.headers["content-type"].startswith("application/problem+json")
    body = contract.check(response, path, method)
    assert body["code"] == code
    return body


@pytest.fixture
def serve(serve, docs):
    """Служба с папкой документов фикстуры docs: личная база файл не копирует, служба читает его там (lit-1). Клиент —
    своя страница: программе не видны документы, которых никто не цитирует, и пути (tests/test_rights_roads.py)."""
    def start(env=None, *, page=True, **kw):
        return serve({"AMEMO_DOCS": str(docs), **(env or {})}, page=page, **kw)
    return start


@pytest.fixture
def wind(pg, docs, tmp_path):
    """Небольшая база: площадка ← станция ← датчик (part_of), факт о датчике с источником в PDF, урок, связь,
    папка, статус, пункт аудита; объекты — PDF, заметка .md, книга xlsx, переписка и страница сайта."""
    db.prepare(pg)
    store = ObjectStore(tmp_path / "objects", docs)        # то же хранилище, что у службы (AMEMO_DATA фикстуры serve)
    make_xlsx(docs / XLSX, {"Нагрузки": [["Район", "w0, кПа"], ["II", 0.3], ["III", 0.38]]})
    pdf = objects.ingest(pg, store, docs, PDF, agent=PERSON)
    note = objects.ingest(pg, store, docs, NOTE, agent=PERSON)
    book = objects.ingest(pg, store, docs, XLSX, agent=PERSON)
    letter = objects.message(pg, "Письмо о ветровом районе")
    site = objects.web(pg, "https://example.org/wind")
    fact = objects.resolve_sources(pg, store, docs, {
        "ref": "@w0", "kind": "fact", "key": "w0_ii", "label": {"ru": "Давление ветра для района II"},
        "summary_plain": {"ru": "Нормативное давление ветра во II районе — 0,30 кПа."}, "codes": ["w0"],
        "about": ["@sensor"], "tags": ["ветер"],
        "sources": [{"path": PDF, "selectors": [{"type": "page", "value": "2"}], "quote": QUOTE, "role": "primary"}],
    }, agent=PERSON)
    committed = records.commit(pg, [
        Item("atom", {"ref": "@area", "kind": "project", "key": "area", "label": {"ru": "Площадка"}}),
        Item("atom", {"ref": "@station", "kind": "artifact", "key": "station",
                      "label": {"ru": "Метеостанция"}}),
        Item("atom", {"ref": "@sensor", "kind": "artifact", "key": "sensor",
                      "label": {"ru": "Датчик ветра"}}),
        Item("atom", fact),
        Item("atom", {"ref": "@gusts", "kind": "lesson", "key": "gusts", "label": {"ru": "Порывы сильнее среднего"},
                      "summary_plain": {"ru": "Порывы ветра бывают сильнее среднего давления."}, "about": ["@sensor"]}),
    ], links=[{"rel": "part_of", "src": "@station", "dst": "@area"},
              {"rel": "part_of", "src": "@sensor", "dst": "@station"},
              {"rel": "depends_on", "src": "@gusts", "dst": "@w0", "confidence": 0.8, "note": "по замерам"}],
        agent=PERSON)
    refs = committed.refs
    folders.move(pg, refs["@w0"], "Проекты/Ветер", agent=PERSON)
    records.set_status(pg, "atom", records.resolve(pg, refs["@w0"])[1], "verified", agent=PERSON, reason="сверено")
    item = review.enqueue(pg, refs["@w0"], "audit", agent=PERSON, note="выборочно")
    return SimpleNamespace(conn=pg, store=store, docs=docs, refs=refs, w0=refs["@w0"], gusts=refs["@gusts"],
                           sensor=refs["@sensor"], station=refs["@station"], area=refs["@area"], item=item,
                           pdf=pdf, note=note, book=book, letter=letter, site=site)


def oid(version) -> str:
    return str(version.object_id)


# --- контракт: файл, копия в пакете, /openapi.json ---

def test_contract_is_valid_openapi_3_1():
    from openapi_spec_validator import validate

    validate(contract.spec())
    assert contract.spec()["openapi"].startswith("3.1")


def test_package_copy_of_the_contract_is_byte_for_byte_the_same():
    package = Path(api.__file__).parent / "service" / "http-v1.openapi.yaml"
    assert package.read_bytes() == contract.PATH.read_bytes(), \
        "копия контракта в пакете отстала: cp docs/api/http-v1.openapi.yaml amemo/service/"


def test_contract_copy_is_package_data():
    import tomllib

    data = tomllib.loads((contract.ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert "service/*.yaml" in data["tool"]["setuptools"]["package-data"]["amemo"]


def test_openapi_json_is_the_contract(serve):
    response = serve().get(f"{V1}/openapi.json")
    assert response.status_code == 200
    assert response.json() == yaml.safe_load(contract.PATH.read_text(encoding="utf-8"))


def test_contract_check_is_strict_but_problem_is_open():
    """Лишнее поле ответа — расхождение с контрактом; у Problem расширения RFC 9457 разрешены."""
    session = {"agent": "model:local", "base": "01900000-0000-7000-8000-000000000000", "base_name": None,
               "amem_version": "0.1.0", "semantic": "used", "can_write": True}
    contract.component("Session", session)
    with pytest.raises(AssertionError, match="secret"):
        contract.component("Session", {**session, "secret": 1})
    contract.component("Problem", {"type": "about:blank", "title": "Уже решено", "status": 409,
                                   "code": "review_closed", "by": "person:ann"})
    contract.component("RecordView", {"ref": "atm:x", "target": "atom", "revision": 1, "status": "draft",
                                      "review_state": "none", "recorded_at": "2026-11-07T09:00:00+00:00",
                                      "agent": "person:ann", "sources": [], "open_items": [],
                                      "payload": {"любое": "тело"}})                    # тело записи — открытое


# --- сессия ---

def test_session(serve, pg):
    client = serve(page=False)
    body = contract.check(client.get(f"{V1}/session"), "/session")
    assert (body["agent"], body["base_name"], body["semantic"]) == ("model:local", None, "unavailable")
    db.set_base_name(pg, "Метеоплощадка")
    assert contract.check(client.get(f"{V1}/session"), "/session")["base_name"] == "Метеоплощадка"


# --- поиск ---

def test_search(serve, wind):
    client = serve()
    body = contract.check(client.get(f"{V1}/search", params={"q": "w0"}), "/search")
    hit = next(h for h in body["items"] if h["ref"] == wind.w0)
    assert (hit["label"], hit["kind"], hit["status"]) == ("Давление ветра для района II", "fact", "verified")
    assert hit["about"] == [{"ref": wind.sensor, "label": "Датчик ветра", "kind": "artifact"}]
    code = next(m for m in hit["matches"] if m["channel"] == "code_exact")
    assert code["source_rank"] is None                        # у каналов кода своего ранга нет
    assert body["retrieval_id"]                               # явный поиск пишется в журнал выдачи
    agent = wind.conn.execute("SELECT agent FROM retrieval WHERE id = %s", (body["retrieval_id"],)).fetchone()[0]
    assert agent == "model:local"


def test_search_filters_and_empty_filter_is_no_filter(serve, wind):
    client = serve()

    def refs(**params):
        return [h["ref"] for h in contract.check(client.get(f"{V1}/search", params=params), "/search")["items"]]

    everything = refs(q="ветра")
    assert wind.w0 in everything and wind.sensor in everything
    assert refs(q="ветра", kind="lesson") == [wind.gusts]
    assert set(refs(q="ветра", kind=["fact", "lesson"])) == {wind.w0, wind.gusts}
    assert refs(q="ветра", entity_class="artifact") == [wind.sensor]
    assert wind.w0 not in refs(q="ветра", status="draft")
    assert refs(q="ветра", target="entity") == [wind.sensor]
    assert refs(q="ветра", status="") == everything           # пустой фильтр — без фильтра
    assert len(refs(q="ветра", limit=1)) == 1
    # операция напрямую: пустой список статусов — без фильтра (у recipes.exact_fact он дал бы пустую выдачу)
    direct = api.search(wind.conn, "ветра", agent=PERSON, status=[], kind=[], entity_class=[])
    assert [h["ref"] for h in direct["items"]] == everything


def test_search_takes_several_crystals_every_tag_and_a_time(serve, wind):
    """crystal повторяется — запись из любого; tag повторяется — у записи все; since — изменена не раньше. Доля
    записей с вектором — запрос по всей базе, поэтому только с coverage=1."""
    places = [crystals.create(wind.conn, name, agent=PERSON)["id"] for name in ("Первый", "Второй", "Третий")]

    def put(place, *tags):
        body = {"kind": "fact", "label": {"ru": "Шквал"}, "summary_plain": {"ru": f"Порыв {place}"}, "tags": list(tags)}
        done = records.commit(wind.conn, [Item("atom", body)], agent=PERSON, crystal=uuid.UUID(place))
        return f"atm:{done.revisions[0].record_id}"

    one, two, three = put(places[0], "ветер", "крыша"), put(places[1], "ветер"), put(places[2], "крыша")
    wind.conn.execute("UPDATE search_document SET updated_at = '2026-01-01T00:00:00Z' WHERE record_id = %s", (two[4:],))
    client = serve()

    def refs(**params):
        body = contract.check(client.get(f"{V1}/search", params={"q": "шквал", **params}), "/search")
        return {h["ref"] for h in body["items"]}

    assert refs() == {one, two, three} and refs(crystal=places[0]) == {one}
    assert refs(crystal=places[:2]) == {one, two}
    assert refs(tag="ветер") == {one, two} and refs(tag=["ветер", "крыша"]) == {one}
    assert refs(since="2026-06-01T00:00:00Z") == {one, three}
    assert refs(crystal=places[1:], tag="крыша", since="2026-06-01T00:00:00Z") == {three}
    problem(client.get(f"{V1}/search", params={"q": "шквал", "since": "2026-06-01"}), 400, "bad_request", "/search")

    provider = FakeProvider()
    model = embed.register_model(wind.conn, provider)
    embed.sync_embeddings(wind.conn, model["id"], provider)
    embed.activate_model(wind.conn, model["id"])
    shares = [contract.check(client.get(f"{V1}/search", params={"q": "шквал", **more}), "/search")["embedding_coverage"]
              for more in ({}, {"coverage": "1"})]
    assert shares == [None, 1.0]


@pytest.mark.parametrize("params, word", [
    ({}, "q"),
    ({"q": "w0", "limit": "0"}, "limit"),
    ({"q": "w0", "limit": "101"}, "limit"),
    ({"q": "w0", "limit": "много"}, "limit"),
    ({"q": "w0", "status": "забыт"}, "status"),
    ({"q": "w0", "target": "object"}, "target"),
])
def test_search_bad_parameters(serve, wind, params, word):
    body = problem(serve().get(f"{V1}/search", params=params), 400, "bad_request", "/search")
    assert word in body["detail"]


def test_search_private_text_is_removed_before_search_and_journal(serve, wind):
    body = contract.check(serve().get(f"{V1}/search", params={"q": "w0 <private>тайна</private>"}), "/search")
    query = wind.conn.execute("SELECT query FROM retrieval WHERE id = %s", (body["retrieval_id"],)).fetchone()[0]
    assert "тайна" not in query and wind.w0 in [h["ref"] for h in body["items"]]


def test_similar(serve, wind, pg):
    provider = FakeProvider()
    model = embed.register_model(pg, provider)
    embed.sync_embeddings(pg, model["id"], provider)
    embed.activate_model(pg, model["id"])
    client = serve(provider=provider)
    by_ref = contract.check(client.get(f"{V1}/similar", params={"ref": wind.w0}), "/similar")
    assert by_ref["semantic"] == "used" and wind.w0 not in [h["ref"] for h in by_ref["items"]]
    by_key = contract.check(client.get(f"{V1}/similar", params={"ref": "atm:w0_ii"}), "/similar")
    assert [h["ref"] for h in by_key["items"]] == [h["ref"] for h in by_ref["items"]]
    by_text = contract.check(client.get(f"{V1}/similar", params={"q": "давление ветра"}), "/similar")
    assert by_text["semantic"] == "used"
    for params in ({}, {"ref": wind.w0, "q": "ветер"}, {"ref": "w0_ii"}, {"q": "atm:w0_ii"}):
        problem(client.get(f"{V1}/similar", params=params), 400, "bad_request", "/similar")
    problem(client.get(f"{V1}/similar", params={"ref": "atm:no_such"}), 404, "not_found", "/similar")


def activate_fake_model(pg) -> FakeProvider:
    provider = FakeProvider()
    model = embed.register_model(pg, provider)
    embed.sync_embeddings(pg, model["id"], provider)
    embed.activate_model(pg, model["id"])
    return provider


def test_search_and_similar_degrade_when_the_provider_does_not_fit(serve, wind, pg):
    """Активная модель есть, а provider службы — не её (fastembed по умолчанию): поиск не падает 503, а отвечает
    лексическими каналами с причиной; similar по ссылке берёт вектор из базы — provider ему не нужен."""
    activate_fake_model(pg)
    client = serve()
    for path, params in (("/search", {"q": "w0"}), ("/similar", {"q": "давление ветра"})):
        body = contract.check(client.get(f"{V1}{path}", params=params), path)
        assert body["semantic"] == "unavailable"
        assert body["channels"]["reasons"] == {"vector": "provider_mismatch"}
        assert wind.w0 in [h["ref"] for h in body["items"]]
    assert pg.execute("SELECT count(*) FROM retrieval").fetchone()[0] == 2     # по строке журнала на поиск
    assert contract.check(client.get(f"{V1}/session"), "/session")["semantic"] == "unavailable"
    assert contract.check(client.get(f"{V1}/similar", params={"ref": wind.w0}), "/similar")["semantic"] == "used"


def test_default_provider_is_made_once_per_service(serve, wind, pg, monkeypatch):
    """provider по AMEMO_BACKEND создаётся при первом поиске один раз: модель fastembed не грузится на каждый запрос."""
    made = []

    class Fastembed(FakeProvider):
        name, version, backend = "fake-fastembed", "1", "fastembed"

        def __init__(self):
            super().__init__()
            made.append(self)

    model = embed.register_model(pg, Fastembed())
    embed.sync_embeddings(pg, model["id"], made[0])
    embed.activate_model(pg, model["id"])
    made.clear()
    monkeypatch.setattr(embed, "FastembedProvider", Fastembed)
    client = serve()
    for q in ("w0", "ветер", "давление"):
        assert contract.check(client.get(f"{V1}/search", params={"q": q}), "/search")["semantic"] == "used"
    assert contract.check(client.get(f"{V1}/similar", params={"q": "ветер"}), "/similar")["semantic"] == "used"
    contract.check(client.get(f"{V1}/session"), "/session")
    assert len(made) == 1 and len(made[0].calls) == 4


@pytest.mark.parametrize("path, params", [
    ("/search", {"q": "w0\x00"}), ("/search", {"q": "w0", "kind": "\x00"}), ("/search", {"q": "w0", "target": "\x00"}),
    ("/search", {"q": "w0", "limit": "1\x00"}), ("/similar", {"q": "\x00"}), ("/similar", {"ref": "atm:\x00"}),
    ("/records", {"tag": "\x00"}), ("/records", {"folder": "\x00"}), ("/records", {"about": "\x00"}),
    ("/records", {"cursor": "\x00"}), ("/records", {"status": "\x00"}), ("/changes", {"since": "\x00"}),
    ("/changes", {"who": "\x00"}), ("/graph", {"ref": "ent:sensor", "rels": "\x00"}), ("/graph", {"ref": "ent:\x00"}),
])
def test_nul_in_a_parameter_is_400(serve, wind, path, params):
    """Знак NUL PostgreSQL не принимает: ответ — 400 о параметре, а не 500 из базы."""
    body = problem(serve().get(f"{V1}{path}", params=params), 400, "bad_request", path)
    assert "NUL" in body["detail"]


def test_nul_in_a_path_is_400(serve, wind):
    client = serve()
    for url, path in ((f"{V1}/vocab/%00", "/vocab/{scheme}"), (f"{V1}/records/atm:%00", "/records/{ref}"),
                      (f"{V1}/entities/ent:%00/card", "/entities/{ref}/card"), (f"{V1}/objects/%00", "/objects/{id}"),
                      (f"{V1}/objects/{oid(wind.book)}/versions/1/sheet?name=%00",
                       "/objects/{id}/versions/{n}/sheet")):
        problem(client.get(url), 400, "bad_request", path)
    # операция напрямую — так же: MCP и CLI получают тот же отказ
    with pytest.raises(api.BadRequest, match="NUL"):
        api.record_list(wind.conn, tag="a\x00b")


# --- папки и список записей ---

def test_folders(serve, wind):
    body = contract.check(serve().get(f"{V1}/folders"), "/folders")
    projects = next(f for f in body["folders"] if f["path"] == "Проекты")
    assert projects["count"] == 1 and projects["children"][0]["path"] == "Проекты/Ветер"
    assert (body["unfiled"], body["total"]) == (4, 5)
    # one crystal's tree and the author filter go through the same route; a bad value is refused
    client = serve()
    mine = contract.check(client.get(f"{V1}/folders", params={"author": "library"}), "/folders")
    assert mine["keeper"] == 0 and mine["total"] == 5
    assert client.get(f"{V1}/folders", params={"author": "robots"}).status_code == 400
    assert client.get(f"{V1}/folders", params={"crystal": "x"}).status_code == 400


def test_records_list_filters_and_about(serve, wind):
    client = serve()

    def listed(**params):
        return contract.check(client.get(f"{V1}/records", params=params), "/records")

    every = listed()
    assert every["total"] == 5 and every["next_cursor"] is None
    w0 = next(i for i in every["items"] if i["ref"] == wind.w0)
    assert (w0["folder"], w0["status"], w0["kind_or_class"], w0["tags"]) == ("Проекты/Ветер", "verified", "fact",
                                                                             ["ветер"])
    assert w0["about"] == [{"ref": wind.sensor, "label": "Датчик ветра", "kind": "artifact"}]
    assert [i["ref"] for i in listed(folder="Проекты")["items"]] == [wind.w0]
    assert listed(folder="Проекты", nested="false")["total"] == 0          # w0 — во вложенной «Проекты/Ветер»
    assert [i["ref"] for i in listed(folder="Проекты/Ветер", nested="false")["items"]] == [wind.w0]
    assert listed(folder="-")["total"] == 4
    assert {i["ref"] for i in listed(kind="artifact")["items"]} == {wind.station, wind.sensor}
    assert {i["ref"] for i in listed(kind=["fact", "lesson"])["items"]} == {wind.w0, wind.gusts}
    assert [i["ref"] for i in listed(status="verified")["items"]] == [wind.w0]
    assert listed(status="", kind="")["total"] == 5            # пустые фильтры — без фильтра
    assert [i["ref"] for i in listed(tag="ветер")["items"]] == [wind.w0]
    assert [i["ref"] for i in listed(tag=["ветер", "ветер"])["items"]] == [wind.w0]
    assert listed(tag=["ветер", "снег"])["total"] == 0         # несколько тегов — нужны все
    named = listed(about=wind.sensor)
    assert {i["ref"] for i in named["items"]} == {wind.w0, wind.gusts}
    assert named["kinds"] == [{"kind": kind, "count": 1, "tags": []} for kind in ("fact", "lesson")]
    assert {i["ref"] for i in listed(about="ent:sensor")["items"]} == {wind.w0, wind.gusts}
    assert [i["ref"] for i in listed(about=f"obj:{oid(wind.pdf)}")["items"]] == [wind.w0]   # цитирует объект
    assert [i["ref"] for i in listed(about=oid(wind.pdf))["items"]] == [wind.w0]
    assert listed(about="ent:no_such")["items"] == []
    # проект — с тем, что в него входит, и с записями о частях; несколько — любой из них
    assert {i["ref"] for i in listed(project=wind.sensor)["items"]} == {wind.sensor, wind.w0, wind.gusts}
    assert listed(project=wind.area)["total"] == 5
    assert listed(project=[wind.sensor, wind.station], kind="artifact")["total"] == 2
    assert listed(project="atm:no_such")["items"] == []


def test_a_deprecated_project_stays_a_subject_of_live_records(wind):
    note = Item("atom", {"kind": "note", "label": {"ru": "Отчёт"}, "about": [wind.area]})
    row = records.commit(wind.conn, [note], agent=PERSON).revisions[0]
    records.set_status(wind.conn, "atom", records.resolve(wind.conn, wind.area)[1], "deprecated", agent=PERSON)
    page = api.record_list(wind.conn, subject=wind.area)
    assert [r["ref"] for r in page["items"]] == [f"atm:{row.record_id}"]
    counts = api.record_counts(wind.conn, by="subject,project", words="Отчёт")
    assert counts["subject"]["items"] == [{"id": wind.area, "name": "Площадка", "n": page["total"]}]
    assert counts["project"]["items"] == []


def test_subject_choices_apply_within_about_and_do_not_clear_it(wind):
    rows = [Item("atom", {"kind": "note", "label": {"ru": "Осмотр"}, "about": [wind.station, wind.sensor]}),
            Item("atom", {"kind": "note", "label": {"ru": "Станция"}, "about": [wind.station]})]
    both = records.commit(wind.conn, rows, agent=PERSON).revisions[0]
    query = {"about": wind.station, "subject": [wind.sensor, wind.area]}
    page = api.record_list(wind.conn, **query)
    assert [r["ref"] for r in page["items"]] == [f"atm:{both.record_id}"]
    assert api.record_list(wind.conn, about="atm:missing", subject=wind.sensor)["total"] == 0
    counts = api.record_counts(wind.conn, by="subject", **query)
    assert {r["id"]: r["n"] for r in counts["subject"]["items"]} == {wind.station: 2, wind.sensor: 1}


def test_list_filters_before_the_first_page_and_keeps_the_author_scope(serve, wind):
    from amemo.catalyst import credits
    client, conn = serve(), wind.conn
    home = str(crystals.main_id(conn))
    other = crystals.create(conn, "South", agent=PERSON)["id"]
    row = records.commit(conn, [Item("atom", {"kind": "note", "label": {"ru": "Датчик давления"}})],
                         agent="model:sender", crystal=uuid.UUID(other)).revisions[0]
    credits.save(conn, row.revision_id, {"writer": None})

    def listed(**params):
        return contract.check(client.get(f"{V1}/records", params=params), "/records")

    params = {"crystal": [home, other], "writer": [PERSON, "unknown"], "words": "ДАТЧИК"}
    assert listed(**params, limit=1)["total"] == 2
    assert listed(**params, author="mine")["total"] == 1
    assert listed(writer="unknown")["items"][0]["ref"] == f"atm:{row.record_id}"
    assert listed(writer="model:sender")["total"] == 0
    counted = api.record_counts(conn, by="author", **params)
    assert {r["id"]: r["n"] for r in counted["author"]["items"]} == {PERSON: 1, "unknown": 1}
    assert listed(subject=[wind.station, "ent:sensor", "atm:missing"])["total"] == 2
    at = listed(writer="unknown")["items"][0]["recorded_at"]
    assert listed(since=at, writer="unknown")["total"] == 1
    assert listed(until=at, writer="unknown")["total"] == 0
    for bad in ({"writer": "robots"}, {"subject": "wrong"}, {"since": "2026-01-01"}, {"until": "bad"}):
        problem(client.get(f"{V1}/records", params=bad), 400, "bad_request", "/records")


def test_filter_counts_equal_the_lists_for_every_field_and_pair(serve, wind):
    conn, client = wind.conn, serve()
    other = crystals.create(conn, "South", agent=PERSON)["id"]
    records.commit(conn, [Item("atom", {"kind": "note", "label": {"ru": "Река"}, "tags": ["вода"]})],
                   agent="model:sender", crystal=uuid.UUID(other))
    selected = {"author": PERSON, "tag": "ветер", "project": wind.area, "subject": wind.sensor, "kind": "fact",
                "status": "verified", "crystal": str(crystals.main_id(conn))}
    query = {"by": ",".join(selected), "limit": 1}
    counts = contract.check(client.get(f"{V1}/records/counts", params=query), "/records/counts")
    assert counts.keys() == selected.keys()
    assert counts["project"]["items"] == [{"id": wind.area, "name": "Площадка", "n": 5}]
    assert counts["subject"]["items"] == [{"id": wind.sensor, "name": "Датчик ветра", "n": 2}]
    assert [r["n"] for r in counts["author"]["items"]] == [5, 1]
    for chosen, value in selected.items():
        key = "writer" if chosen == "author" else chosen
        narrowed = api.record_counts(conn, **query, **{key: value})
        if chosen != "tag":
            assert narrowed[chosen] == counts[chosen]
        for field, page in counts.items():
            name = "writer" if field == "author" else field
            expected = {}
            for row in page["items"]:
                filters = {key: value, name: row["id"]}
                if chosen == field == "tag":
                    filters["tag"] = [value, row["id"]]
                total = api.record_list(conn, **filters, limit=1)["total"]
                if total:
                    expected[row["id"]] = total
            assert {r["id"]: r["n"] for r in narrowed[field]["items"]} == expected, (chosen, field)
            assert not narrowed[field]["more"]
    for by in (None, "tag,other"):
        problem(client.get(f"{V1}/records/counts", params={"by": by}), 400, "bad_request", "/records/counts")


def test_counts_limit_values_and_only_include_requested_put_away_statuses(serve, wind):
    conn = wind.conn
    rows = [Item("atom", {"kind": "note", "label": {"ru": f"Пример {i}"}, "tags": [f"t{i}"]}) for i in range(200)]
    records.commit(conn, rows, agent=PERSON)
    page = api.record_counts(conn, by="tag")["tag"]
    assert page["more"] and len(page["items"]) == 200
    tags = {f"t{i}" for i in range(200)} | {"ветер"}
    missing, = tags - {r["id"] for r in page["items"]}
    assert {"id": missing, "n": 1} in api.record_counts(conn, by="tag", q=missing.upper())["tag"]["items"]
    query = {"by": "tag,subject", "q": "ЕТ", "words": "давление"}
    found = contract.check(serve().get(f"{V1}/records/counts", params=query), "/records/counts")
    assert found["tag"] == {"items": [{"id": "ветер", "n": 1}], "more": False}
    assert found["subject"] == {"items": [{"id": wind.sensor, "name": "Датчик ветра", "n": 1}], "more": False}
    records.set_status(conn, "atom", records.resolve(conn, wind.w0)[1], "deprecated", agent=PERSON)
    page = api.record_counts(conn, by="tag")["tag"]
    assert not page["more"] and len(page["items"]) == 200
    away = api.record_counts(conn, by="tag,status", status="deprecated")
    assert away["tag"]["items"] == [{"id": "ветер", "n": 1}]
    assert {"id": "deprecated", "n": 1} in away["status"]["items"]


def test_deprecated_entity_target_lists_object_kinds(serve, wind):
    """target=entity (до 0.3.0) — атомы видов семьи object; target=atom — все записи: объект — тоже атом."""
    client = serve()

    def every(**params):
        return contract.check(client.get(f"{V1}/records", params=params), "/records")

    assert {i["ref"] for i in every(target="entity")["items"]} == {wind.area, wind.station, wind.sensor}
    assert {i["target"] for i in every(target="entity")["items"]} == {"atom"}
    assert every(target="atom")["total"] == 5
    assert every(target="entity", kind="fact")["total"] == 0

    def listed(**params):
        return contract.check(client.get(f"{V1}/records", params={"kind": "artifact", **params}), "/records")

    assert listed()["total"] == listed(target="atom")["total"] == 2

    # More matching atoms than fit in the largest page, including a non-active status.
    result = records.commit(wind.conn, [
        Item("atom", {"ref": f"@part{i}", "kind": "artifact", "label": {"en": f"Sample {i}"}})
        for i in range(203)
    ], agent=PERSON)
    records.set_status(wind.conn, "atom", records.resolve(wind.conn, result.refs["@part0"])[1],
                       "deprecated", agent=PERSON, reason="retired sample")
    templates = client.get(f"{V1}/templates", params={"target": "atom"}).json()
    tile = next(t for t in templates if t["code"] == "artifact")
    first = listed(target="atom", limit=200)
    second = listed(target="atom", limit=200, cursor=first["next_cursor"])
    assert first["total"] == second["total"] == 205
    assert tile["records"] == 204                           # the number leaves out a record that is out of use
    assert len(first["items"]) == 200 and len(second["items"]) == 5 and second["next_cursor"] is None
    assert {item["ref"] for item in first["items"] + second["items"]} == {*result.refs.values(), wind.station,
                                                                          wind.sensor}
    assert listed()["total"] == 205
    assert listed(target="entity", tag="ветер")["total"] == 0


def test_records_list_pages_by_cursor(serve, wind):
    client = serve()
    seen, cursor = [], None
    while True:
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        page = contract.check(client.get(f"{V1}/records", params=params), "/records")
        seen += [i["ref"] for i in page["items"]]
        assert page["total"] == 5
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert len(seen) == len(set(seen)) == 5


@pytest.mark.parametrize("params", [{"limit": "0"}, {"limit": "201"}, {"status": "забыт"}, {"cursor": "не-курсор"},
                                    {"about": "мусор"}, {"nested": "иногда"}, {"target": "folder"}])
def test_records_list_bad_parameters(serve, wind, params):
    problem(serve().get(f"{V1}/records", params=params), 400, "bad_request", "/records")


def test_records_list_bad_folder_is_422(serve, wind):
    problem(serve().get(f"{V1}/records", params={"folder": "a/../b"}), 422, "folder_invalid", "/records")


# --- запись ---

def test_record_view_of_a_revision(serve, wind):
    client = serve()
    path = "/records/{ref}"
    now = contract.check(client.get(f"{V1}/records/{wind.w0}"), path)
    first = contract.check(client.get(f"{V1}/records/{wind.w0}", params={"revision": "1"}), path)
    assert first == now                                     # ревизия одна — она и показана
    problem(client.get(f"{V1}/records/{wind.w0}", params={"revision": "2"}), 404, "not_found", path)
    problem(client.get(f"{V1}/records/{wind.w0}", params={"revision": "0"}), 400, "bad_request", path)


def test_record_view(serve, wind):
    client = serve()
    body = contract.check(client.get(f"{V1}/records/{wind.w0}"), "/records/{ref}")
    assert (body["ref"], body["target"], body["revision"], body["status"]) == (wind.w0, "atom", 1, "verified")
    assert body["payload"]["label"] == {"ru": "Давление ветра для района II"} and "id" not in body["payload"]
    assert (body["folder"], body["agent"]) == ("Проекты/Ветер", PERSON)
    assert body["about"] == [{"ref": wind.sensor, "label": "Датчик ветра", "kind": "artifact"}]
    # цепочка part_of первой сущности about — от корня, без неё самой
    assert [a["ref"] for a in body["ancestors"]] == [wind.area, wind.station]
    [source] = body["sources"]
    assert source["object"] == oid(wind.pdf)                    # голый UUID, как id у ObjectView
    assert (source["object_name"], source["object_kind"], source["media_type"]) == ("СП 99.pdf", "file",
                                                                                     "application/pdf")
    assert (source["quote"], source["role"], source["verdict"]) == (QUOTE, "primary", None)   # ещё не сверялся
    [item] = body["open_items"]
    assert (item["id"], item["reason"], item["state"], item["label"]) == (str(wind.item), "audit", "queued",
                                                                          "Давление ветра для района II")
    assert item["kind_or_class"] == "fact" and item["details"] == {"note": "выборочно"}
    assert body["usefulness"] == 0.0
    by_key = contract.check(client.get(f"{V1}/records/atm:w0_ii"), "/records/{ref}")
    assert by_key["ref"] == wind.w0

    entity = contract.check(client.get(f"{V1}/records/{wind.sensor}"), "/records/{ref}")
    assert (entity["target"], entity["about"], entity["usefulness"]) == ("atom", [], 0.0)
    assert [a["ref"] for a in entity["ancestors"]] == [wind.area, wind.station]
    old = contract.check(client.get(f"{V1}/records/ent:sensor"), "/records/{ref}")      # ent: — тот же адрес
    assert old["ref"] == wind.sensor


def test_record_with_every_revision_declined_is_still_shown(serve, wind, pg):
    """Список записей показывает такую запись по последней ревизии — и страница записи тоже, а не 404."""
    written = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Черновик модели"}},
                                       review_state="pending")], agent="model:bot")
    revision = written.revisions[0]
    records.decide(pg, "atom", revision.revision_id, False, agent=PERSON)
    ref = f"atm:{revision.record_id}"
    client = serve()
    assert ref in [i["ref"] for i in contract.check(client.get(f"{V1}/records"), "/records")["items"]]
    body = contract.check(client.get(f"{V1}/records/{ref}"), "/records/{ref}")
    assert (body["revision"], body["review_state"], body["agent"]) == (1, "declined", "model:bot")


def test_record_errors(serve, wind):
    client = serve()
    problem(client.get(f"{V1}/records/atm:01900000-0000-7000-8000-000000000000"), 404, "not_found", "/records/{ref}")
    problem(client.get(f"{V1}/records/atm:no_such"), 404, "not_found", "/records/{ref}")
    problem(client.get(f"{V1}/records/w0_ii"), 400, "bad_request", "/records/{ref}")
    problem(client.get(f"{V1}/records/atm:no_such/history"), 404, "not_found", "/records/{ref}/history")
    problem(client.get(f"{V1}/records/ent:no_such/links"), 404, "not_found", "/records/{ref}/links")


def test_record_history(serve, wind):
    body = contract.check(serve().get(f"{V1}/records/{wind.w0}/history"), "/records/{ref}/history")
    assert body["ref"] == wind.w0
    types = [e["type"] for e in body["events"]]
    assert {"revision", "status", "folder", "link_created"} <= set(types)
    revision = next(e for e in body["events"] if e["type"] == "revision")
    assert isinstance(revision["changes"], list) and revision["label"] == "Давление ветра для района II"
    assert "content_hash" not in revision and "previous_content_hash" not in revision   # служебные хэши — не наружу
    assert revision["recorded_at"] and revision["valid_from"] is None
    move = next(e for e in body["events"] if e["type"] == "folder")
    assert (move["from"], move["to"], move["agent"]) == (None, "Проекты/Ветер", PERSON)
    link = next(e for e in body["events"] if e["type"] == "link_created")
    assert (link["ref"], link["src"], link["dst"]) == (wind.w0, wind.gusts, wind.w0)   # событие этой записи


def test_record_links(serve, wind):
    client = serve()
    [link] = contract.check(client.get(f"{V1}/records/{wind.w0}/links"), "/records/{ref}/links")
    assert (link["rel"], link["direction"], link["note"], link["confidence"]) == ("depends_on", "in", "по замерам", 0.8)
    assert link["other"] == {"ref": wind.gusts, "label": "Порывы сильнее среднего", "kind": "lesson",
                             "status": "draft", "tags": []}
    [up] = contract.check(client.get(f"{V1}/records/{wind.sensor}/links"), "/records/{ref}/links")
    assert (up["rel"], up["direction"], up["other"]["ref"]) == ("part_of", "out", wind.station)
    assert up["note"] is None and up["confidence"] is None


@pytest.mark.parametrize("note", [
    {"ru": "по замерам"}, {"en": "measured"}, {"ru": "по замерам", "en": "measured"},
    {"ru": None, "en": "measured"}, {"ru": "по замерам", "en": None},
])
def test_record_links_preserve_localized_note(serve, wind, note):
    records.commit(wind.conn, [], links=[{"rel": "see_also", "src": wind.w0, "dst": wind.gusts, "note": note}],
                   agent=PERSON)
    response = serve().get(f"{V1}/records/{wind.w0}/links", headers={"Accept-Language": "en"})
    assert response.status_code == 200
    links = contract.check(response, "/records/{ref}/links")
    assert next(link["note"] for link in links if link["rel"] == "see_also") == note


@pytest.mark.parametrize("note", [{}, {"ru": None}, {"ru": None, "en": None}, {"en": 2}, {"ru": "да", "fr": "oui"}])
def test_link_view_rejects_malformed_localized_note(note):
    with pytest.raises(AssertionError, match="note"):
        contract.component("LinkView", {"id": "link", "rel": "see_also", "direction": "out",
                                        "other": {"ref": "atm:a", "label": "A"}, "note": note})


# --- карточка и граф ---

def test_card(serve, wind):
    client = serve()
    body = contract.check(client.get(f"{V1}/entities/{wind.sensor}/card"), "/entities/{ref}/card")
    assert body["format"] == "amem.card/1"
    assert body["entity"] == {"ref": wind.sensor, "label": "Датчик ветра", "kind": "artifact",
                              "entity_class": "artifact"}
    assert [a["ref"] for a in body["ancestors"]] == [wind.area, wind.station]   # от корня
    assert body["ancestors"][0] == {"ref": wind.area, "label": "Площадка", "kind": "project",
                                    "entity_class": "project"}
    flat = contract.check(client.get(f"{V1}/entities/ent:sensor/card", params={"ancestors": "false"}),
                          "/entities/{ref}/card")
    assert flat["ancestors"] == []
    # свойства есть у любой записи: у вида без профиля поля пусты
    atom = contract.check(client.get(f"{V1}/entities/{wind.w0}/card"), "/entities/{ref}/card")
    assert atom["entity"]["ref"] == wind.w0 and atom["fields"] == []
    problem(client.get(f"{V1}/entities/ent:no_such/card"), 404, "not_found", "/entities/{ref}/card")
    problem(client.get(f"{V1}/entities/{wind.sensor}/card", params={"ancestors": "может"}), 400, "bad_request",
            "/entities/{ref}/card")


def test_properties_route_and_deprecated_card_alias(serve, wind):
    client = serve()
    new = client.get(f"{V1}/records/{wind.sensor}/properties")
    body = contract.check(new, "/records/{ref}/properties")
    assert body["format"] == "amem.card/2"
    assert body["record"] == {"ref": wind.sensor, "label": "Датчик ветра", "kind": "artifact"}
    assert "Deprecation" not in new.headers
    old = client.get(f"{V1}/entities/{wind.sensor.replace('atm:', 'ent:')}/card")
    assert old.status_code == 200 and old.json()["format"] == "amem.card/1"
    assert old.headers["Deprecation"] == "true" and "2027" in old.headers["Sunset"]
    listed = client.get(f"{V1}/records", params={"target": "entity"})
    assert listed.status_code == 200 and listed.headers["Deprecation"] == "true"
    assert all(i["ref"].startswith("atm:") for i in listed.json()["items"])
    assert "Deprecation" not in client.get(f"{V1}/records").headers
    vocab = client.get(f"{V1}/vocab/entity_class")
    assert vocab.headers["Deprecation"] == "true" and "artifact" in {e["code"] for e in vocab.json()}


def test_card_fields_have_property_labels_and_text_prompts(serve, pg, monkeypatch):
    """Поле карточки — с подписью величины из словаря; ask, hint, when (LangString библиотеки) — строкой ru."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(pg)
    done = records.commit(pg, [Item("atom", {"kind": "device", "label": {"ru": "Насос"}})], agent=PERSON)
    ref = f"atm:{done.revisions[0].record_id}"
    body = contract.check(serve().get(f"{V1}/entities/{ref}/card"), "/entities/{ref}/card")
    fields = {f["property"]: f for f in body["fields"]}
    mass, temperature = fields["mass"], fields["temperature"]
    assert (mass["label"], mass["ask"], mass["hint"], mass["state"]) == ("масса", "изготовитель", "паспорт, табличка",
                                                                         "missing")
    assert (temperature["label"], temperature["when"]) == ("температура", "если не задано заданием")
    assert temperature["default"] == {"amount": 20, "unit": "Cel"}


def test_graph(serve, wind):
    client = serve()
    body = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "depth": 2}), "/graph")
    nodes = {n["ref"]: n for n in body["nodes"]}
    assert body["ref"] == wind.sensor and body["truncated"] is False and body["total"] == len(nodes)
    assert {wind.sensor, wind.station, wind.w0, wind.gusts, wind.area} <= set(nodes)
    assert (nodes[wind.w0]["family"], nodes[wind.gusts]["family"], nodes[wind.station]["family"]) == \
        ("source", "work", "object")
    assert nodes[wind.w0]["label"] == "Давление ветра для района II" and nodes[wind.sensor]["depth"] == 0
    assert all(e["src"] in nodes and e["dst"] in nodes for e in body["edges"])
    # степень — все текущие связи в базе: part_of к станции, about от факта и урока
    assert (nodes[wind.sensor]["degree"], nodes[wind.w0]["degree"], nodes[wind.area]["degree"]) == (3, 2, 1)
    assert {ref for ref, n in nodes.items() if n["pending"]} == {wind.w0}               # пункт аудита открыт
    only = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "rels": "part_of"}), "/graph")
    assert {n["ref"] for n in only["nodes"]} == {wind.sensor, wind.station}
    assert {n["ref"]: n["degree"] for n in only["nodes"]}[wind.sensor] == 3          # степень — не по выдаче
    every = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "rels": "", "status": ""}),
                           "/graph")
    assert {n["ref"] for n in every["nodes"]} == {n["ref"] for n in contract.check(
        client.get(f"{V1}/graph", params={"ref": wind.sensor}), "/graph")["nodes"]}       # пустой — без фильтра
    for params in ({"ref": wind.sensor, "depth": "4"}, {"ref": wind.sensor, "rels": "no_such"},
                   {"limit": "0"}, {"limit": "1001"}, {"limit": "много"}, {"ref": wind.sensor, "limit": "-1"},
                   {"project": "проект"}, {"project": "ent:\x00"}, {"limit": "\x00"},
                   {"depth": "0"}, {"ref": wind.sensor, "limit": "all"}):
        problem(client.get(f"{V1}/graph", params=params), 400, "bad_request", "/graph")
    problem(client.get(f"{V1}/graph", params={"ref": "ent:no_such"}), 404, "not_found", "/graph")
    problem(client.get(f"{V1}/graph", params={"project": "ent:no_such"}), 404, "not_found", "/graph")


def test_centered_map_returns_induced_edges_among_the_bounded_neighbours(serve, wind):
    root, a, b = wind.sensor, wind.w0, wind.gusts
    records.commit(wind.conn, [], [
        {"rel": "refines", "src": b, "dst": a},      # parallel to depends_on
        {"rel": "example_of", "src": a, "dst": b},   # reverse edge makes a cycle
        {"rel": "used_in", "src": a, "dst": root},   # parallel to the structural about edge
    ], agent=PERSON)
    client = serve()

    def graph(**params):
        return contract.check(client.get(f"{V1}/graph", params={"ref": root, **params}), "/graph")

    def triples(g):
        return sorted((e["src"], e["rel"], e["dst"]) for e in g["edges"])

    about = [(a, "about", root), (b, "about", root)]
    lateral = [(b, "depends_on", a), (b, "refines", a), (a, "example_of", b)]
    expected = [*about, *lateral, (root, "part_of", wind.station), (a, "used_in", root)]
    full = graph()
    tree = recipes.around_entity(wind.conn, root)
    assert [(n["ref"], n["depth"]) for n in full["nodes"]] == [(n["ref"], n["depth"]) for n in tree["nodes"]]
    assert len(tree["paths"]) == len(tree["edges"]) == len(full["nodes"]) - 1
    assert triples(full) == sorted(expected)
    assert triples(graph(rels=["about", "refines"])) == sorted([*about, (b, "refines", a)])
    assert triples(graph(status="verified")) == [(a, "about", root), (a, "used_in", root)]
    assert graph(rels="derived_from")["nodes"] == [full["nodes"][0]]
    assert graph(limit=1)["edges"] == []

    for limit in (2, 3):
        cut = graph(limit=limit)
        assert cut["total"] == len(full["nodes"]) and cut["truncated"]
        assert cut["nodes"] == full["nodes"][:limit]
        kept = {n["ref"] for n in cut["nodes"]}
        assert triples(cut) == sorted(e for e in expected if e[0] in kept and e[2] in kept)


def test_centered_map_keeps_one_snapshot(serve, wind, monkeypatch):
    client = serve()
    params = {"ref": wind.sensor, "depth": 1}
    before = contract.check(client.get(f"{V1}/graph", params=params), "/graph")
    link_id, = wind.conn.execute("SELECT id FROM link WHERE rel = 'depends_on'").fetchone()
    marks = recipes._graph_marks

    def retire_after_traversal(conn, nodes):
        records.retire_link(wind.conn, link_id, agent=PERSON, reason="concurrent graph edit")
        marks(conn, nodes)

    with monkeypatch.context() as patch:
        patch.setattr(recipes, "_graph_marks", retire_after_traversal)
        assert contract.check(client.get(f"{V1}/graph", params=params), "/graph") == before
    after = contract.check(client.get(f"{V1}/graph", params=params), "/graph")
    assert len(after["edges"]) == len(before["edges"]) - 1
    assert [n["ref"] for n in after["nodes"]] == [n["ref"] for n in before["nodes"]]


def test_graph_without_ref_is_the_overview(serve, wind):
    """Без ref — обзор базы: узлы по degree по убыванию, рёбра между вернувшимися, total без предела, ref — null."""
    client = serve()
    body = contract.check(client.get(f"{V1}/graph"), "/graph")
    assert body["ref"] is None and body["truncated"] is False
    degrees = [n["degree"] for n in body["nodes"]]
    assert degrees == sorted(degrees, reverse=True) and body["nodes"][0]["ref"] == wind.sensor
    assert {n["ref"] for n in body["nodes"]} == {wind.sensor, wind.station, wind.area, wind.w0, wind.gusts}
    assert body["total"] == 5 and all("depth" not in n for n in body["nodes"])
    assert {n["ref"] for n in body["nodes"] if n["pending"]} == {wind.w0}
    assert len(body["edges"]) == 5 and contract.check(client.get(f"{V1}/graph", params={"ref": ""}), "/graph") == body
    # фильтры обзора: тег (w0 — «ветер»; объект — такой же атом: без тега не попадает); вид; папка
    by_tag = contract.check(client.get(f"{V1}/graph", params={"tag": "ветер"}), "/graph")
    assert {n["ref"] for n in by_tag["nodes"]} == {wind.w0}
    assert {n["ref"] for n in contract.check(client.get(f"{V1}/graph", params={"kind": "lesson"}),
                                             "/graph")["nodes"]} == {wind.gusts}
    assert {n["ref"] for n in contract.check(client.get(f"{V1}/graph", params={"folder": "Проекты"}),
                                             "/graph")["nodes"]} == {wind.w0}
    problem(client.get(f"{V1}/graph", params={"folder": "a/../b"}), 422, "folder_invalid", "/graph")
    cut = contract.check(client.get(f"{V1}/graph", params={"limit": "2", "depth": "3"}), "/graph")
    kept = {n["ref"] for n in cut["nodes"]}
    assert (len(kept), cut["total"], cut["truncated"]) == (2, 5, True)
    assert [n["ref"] for n in cut["nodes"]] == [n["ref"] for n in body["nodes"]][:2]
    assert cut["edges"] and all(e["src"] in kept and e["dst"] in kept for e in cut["edges"])   # хаб и сосед
    verified = contract.check(client.get(f"{V1}/graph", params={"status": "verified"}), "/graph")
    assert [n["ref"] for n in verified["nodes"]] == [wind.w0] and verified["edges"] == []
    assert contract.check(client.get(f"{V1}/graph", params={"rels": "part_of"}), "/graph")["total"] == 5


def test_graph_overview_of_a_project(serve, wind):
    """project — атомы с scope.project и записи, связанные с ними; с ref project окрестность не сужает. Фильтры
    (тег, вид, папка) — одинаково ко всем записям: объект — такой же атом."""
    records.commit(wind.conn, [Item("atom", {
        "kind": "lesson", "key": "mast", "label": {"ru": "Мачта качается"}, "about": [wind.station],
        "summary_plain": {"ru": "В сильный ветер мачта станции качается."}, "tags": ["мачта"],
        "scope": {"project": wind.area}})],
        agent=PERSON)
    mast = f"atm:{records.resolve(wind.conn, 'atm:mast')[1]}"
    client = serve()
    body = contract.check(client.get(f"{V1}/graph", params={"project": "ent:area"}), "/graph")
    assert body["ref"] is None and body["total"] == 2
    assert {n["ref"] for n in body["nodes"]} == {mast, wind.station}
    assert [(e["src"], e["dst"], e["rel"]) for e in body["edges"]] == [(mast, wind.station, "about")]
    assert {n["ref"]: n["degree"] for n in body["nodes"]}[wind.station] == 3            # part_of ×2 и about
    for filters, expected in [({}, {mast, wind.station}), ({"kind": "artifact"}, {wind.station}),
                              ({"tag": "мачта", "folder": "-"}, {mast}),
                              ({"rels": "part_of"}, {mast, wind.station}), ({"tag": "ветер"}, set()),
                              ({"folder": "Проекты"}, set()), ({"status": "verified"}, set())]:
        full = contract.check(client.get(f"{V1}/graph", params={"limit": "all", "project": "ent:area", **filters}),
                              "/graph")
        assert {n["ref"] for n in full["nodes"]} == expected
        assert full["total"] == len(expected) and not full["truncated"]
        if "rels" in filters:
            assert full["edges"] == []
    assert client.get(f"{V1}/graph", params={"limit": 1000, "project": "ent:area", "kind": "artifact"}).json() == body
    around = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "project": wind.area}), "/graph")
    assert around["ref"] == wind.sensor and wind.w0 in {n["ref"] for n in around["nodes"]}


def test_full_graph_keeps_one_snapshot(serve, wind, monkeypatch):
    client = serve()
    before = contract.check(client.get(f"{V1}/graph"), "/graph")
    link_id, = wind.conn.execute("SELECT id FROM link WHERE rel = 'depends_on'").fetchone()
    read_nodes = recipes._graph_node_rows

    def retire_after_ranking(conn, refs):
        records.retire_link(wind.conn, link_id, agent=PERSON, reason="concurrent graph edit")
        return read_nodes(conn, refs)

    with monkeypatch.context() as patch:
        patch.setattr(recipes, "_graph_node_rows", retire_after_ranking)
        snapshot = contract.check(client.get(f"{V1}/graph", params={"limit": "all"}), "/graph")
    assert snapshot == before
    after = contract.check(client.get(f"{V1}/graph", params={"limit": "all"}), "/graph")
    assert len(after["edges"]) == len(before["edges"]) - 1


def test_full_graph_fails_if_a_ranked_node_is_missing(serve, wind, monkeypatch):
    client = serve(raise_server_exceptions=False)
    read_nodes = recipes._graph_node_rows

    def miss_one(conn, refs):
        return read_nodes(conn, refs[1:])

    monkeypatch.setattr(recipes, "_graph_node_rows", miss_one)
    problem(client.get(f"{V1}/graph", params={"limit": "all"}), 500, "internal", "/graph")


def test_graph_is_cut_to_the_node_limit(serve, wind):
    client = serve()
    full = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "depth": 3}), "/graph")
    assert full["truncated"] is False and full["total"] == len(full["nodes"]) == 5
    body = contract.check(client.get(f"{V1}/graph", params={"ref": wind.sensor, "depth": 3, "limit": 3}), "/graph")
    assert body["truncated"] is True and len(body["nodes"]) == 3 and body["total"] == 5
    kept = {n["ref"] for n in body["nodes"]}
    assert wind.sensor in kept and max(n["depth"] for n in body["nodes"]) <= 1      # ближние остаются
    assert all(e["src"] in kept and e["dst"] in kept for e in body["edges"])
    assert api.graph(wind.conn, wind.sensor, limit="1000")["total"] == 4            # глубина 1 по умолчанию


# --- изменения ---

def test_changes(serve, wind):
    client = serve()
    body = contract.check(client.get(f"{V1}/changes"), "/changes")
    assert body["ref"] is None and {"revision", "status", "folder", "link_created"} <= {e["type"] for e in
                                                                                        body["events"]}
    events = body["events"]
    assert all(e["crystal"]["id"] for e in events if e.get("ref"))
    assert any(e.get("whole_batch") for e in events)
    assert [e["at"] for e in events] == sorted(e["at"] for e in events)
    assert len(contract.check(client.get(f"{V1}/changes", params={"limit": 2}), "/changes")["events"]) == 2
    assert contract.check(client.get(f"{V1}/changes", params={"who": "model"}), "/changes")["events"] == []
    after = events[-1]["at"]
    late = contract.check(client.get(f"{V1}/changes", params={"since": after}), "/changes")
    assert late["since"] is not None and all(e["at"] >= after for e in late["events"])
    early = contract.check(client.get(f"{V1}/changes", params={"until": events[0]["at"]}), "/changes")
    assert early["events"] == []
    # «+05:00» без %2B: «+» в строке запроса — пробел; время всё равно читается
    plus = client.get(f"{V1}/changes?since=2026-01-01T00:00:00+05:00")
    assert contract.check(plus, "/changes")["since"] == "2026-01-01T00:00:00+05:00"
    for params in ({"who": "robot"}, {"limit": "0"}, {"limit": "501"}, {"since": "вчера"},
                   {"since": "2026-11-07T09:00:00"}, {"since": after, "until": after}):
        problem(client.get(f"{V1}/changes", params=params), 400, "bad_request", "/changes")


# --- объекты ---

def test_object_view(serve, wind, pg):
    client = serve()
    objects.text(pg, wind.store, wind.pdf.object_id, 1)
    body = contract.check(client.get(f"{V1}/objects/{oid(wind.pdf)}"), "/objects/{id}")
    assert (body["id"], body["kind"], body["original_name"], body["media_type"]) == (oid(wind.pdf), "file",
                                                                                     "СП 99.pdf", "application/pdf")
    assert body["logical_paths"] == [PDF] and body["pages"] == 3 and body["sheets"] is None
    [version] = body["versions"]
    assert (version["n"], version["cited_by"]) == (1, 1) and version["digest"].startswith("sha256:")
    assert version["state"] == "in_place"                     # файл на месте, копии нет (lit-1)
    [cited] = body["cited_by"]
    assert cited["record"] == {"ref": wind.w0, "label": "Давление ветра для района II", "kind": "fact"}
    assert (cited["version"], cited["quote"]) == (1, QUOTE)
    assert contract.check(client.get(f"{V1}/objects/obj:{oid(wind.pdf)}"), "/objects/{id}")["id"] == oid(wind.pdf)

    site = contract.check(client.get(f"{V1}/objects/{oid(wind.site)}"), "/objects/{id}")
    assert "original_name" not in site and site["url"] == "https://example.org/wind"
    assert (site["versions"][0]["digest"], site["versions"][0]["size"]) == (None, None)
    letter = contract.check(client.get(f"{V1}/objects/{oid(wind.letter)}"), "/objects/{id}")
    assert (letter["original_name"], letter["versions"][0]["digest"], letter["url"]) == (
        "Письмо о ветровом районе", None, None)

    problem(client.get(f"{V1}/objects/01900000-0000-7000-8000-000000000000"), 404, "not_found", "/objects/{id}")
    problem(client.get(f"{V1}/objects/не-uuid"), 400, "bad_request", "/objects/{id}")


def test_object_content(serve, wind, docs):
    client = serve()
    url = f"{V1}/objects/{oid(wind.pdf)}/versions/1/content"
    whole = client.get(url)
    contract.check(whole, "/objects/{id}/versions/{n}/content")
    assert whole.status_code == 200 and whole.content == (docs / PDF).read_bytes()
    assert whole.headers["content-type"] == "application/pdf"
    assert whole.headers["x-content-type-options"] == "nosniff"
    assert whole.headers["content-security-policy"] == "sandbox"
    assert whole.headers["content-disposition"].startswith("inline")
    part = client.get(url, headers={"Range": "bytes=0-9"})
    contract.check(part, "/objects/{id}/versions/{n}/content")
    assert part.status_code == 206 and part.content == whole.content[:10]
    assert part.headers["content-range"] == f"bytes 0-9/{len(whole.content)}"
    # неверный и невыполнимый Range — problem+json с nosniff, а не text/plain
    for bad in ("bytes=5-2", "items=0-1", "bytes=abc"):
        refused = problem(client.get(url, headers={"Range": bad}), 400, "bad_request",
                          "/objects/{id}/versions/{n}/content")
        assert "Range" in refused["detail"]
    for response in [client.get(url, headers={"Range": bad}) for bad in ("bytes=5-2", "items=0-1")]:
        assert response.headers["x-content-type-options"] == "nosniff"
    beyond = client.get(url, headers={"Range": f"bytes={len(whole.content) + 10}-"})
    problem(beyond, 416, "range_not_satisfiable", "/objects/{id}/versions/{n}/content")
    assert beyond.headers["content-range"] == f"bytes */{len(whole.content)}"
    assert beyond.headers["x-content-type-options"] == "nosniff"

    md = client.get(f"{V1}/objects/{oid(wind.note)}/versions/1/content")    # text/markdown — не из белого списка
    assert md.status_code == 200 and md.content == (docs / NOTE).read_bytes()
    assert md.headers["content-type"] == "application/octet-stream"
    assert md.headers["content-disposition"].startswith("attachment")
    assert "filename*=utf-8''%D1%83%D0%B7%D0%B5%D0%BB.md" in md.headers["content-disposition"]
    assert md.headers["x-content-type-options"] == "nosniff"

    path = "/objects/{id}/versions/{n}/content"
    problem(client.get(f"{V1}/objects/{oid(wind.letter)}/versions/1/content"), 404, "not_found", path)  # без файла
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/2/content"), 404, "not_found", path)
    problem(client.get(f"{V1}/objects/01900000-0000-7000-8000-000000000000/versions/1/content"), 404, "not_found",
            path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/0/content"), 400, "bad_request", path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/первая/content"), 400, "bad_request", path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/2147483648/content"), 400, "bad_request", path)


def test_store_without_its_root_reads_files_in_place(serve, wind, tmp_path):
    """П6.37: AMEMO_DATA без корня OCFL, а все файлы базы на месте — копий не было, файлы читаются оттуда."""
    client = serve({"AMEMO_DATA": str(tmp_path / "другое-хранилище")})
    url = f"{V1}/objects/{{}}/versions/1/{{}}"
    assert client.get(url.format(oid(wind.pdf), "content")).status_code == 200
    assert contract.check(client.get(url.format(oid(wind.pdf), "text")), "/objects/{id}/versions/{n}/text")["pages"]
    assert client.get(url.format(oid(wind.book), "sheet"), params={"name": "Нагрузки"}).status_code == 200


def test_store_without_its_root_is_503_when_copies_were_made(serve, wind, tmp_path):
    """AMEMO_DATA без корня OCFL, а у базы были копии, которых нигде больше нет, — том данных не подключён: это
    недоступность службы, а не «нет файла»."""
    picture = tmp_path / "picture.png"
    picture.write_bytes(b"\x89PNG\r\n\x1a\n fixture")
    kept = objects.store_file(wind.conn, wind.store, picture, "picture.png", agent=PERSON)
    client = serve({"AMEMO_DATA": str(tmp_path / "другое-хранилище")})
    body = problem(client.get(f"{V1}/objects/{oid(kept)}/versions/1/content"), 503, "store_unavailable",
                   "/objects/{id}/versions/{n}/content")
    assert "AMEMO_DATA" in body["detail"] and str(tmp_path) not in body["detail"]      # путь — только в журнал


def test_file_not_here_is_404_and_logged(serve, wind, docs, tmp_path, caplog):
    """Файл ушёл из папки документов, копии нет, или копия — ссылка за пределы папки объекта: 404 с подсказкой и
    предупреждение в журнале службы, а не 500. Текст, уже извлечённый в кэш, отдаётся и без файла (П6.14)."""
    (docs / PDF).unlink()
    (docs / XLSX).unlink()
    objects.text(wind.conn, wind.store, wind.note.object_id, 1)
    (docs / NOTE).unlink()
    picture = tmp_path / "picture.png"
    picture.write_bytes(b"\x89PNG\r\n\x1a\n fixture")
    kept = objects.store_file(wind.conn, wind.store, picture, "picture.png", agent=PERSON)
    copy = wind.store.content(kept.object_id, 1)
    outside = wind.store.root.parent / "чужой.png"
    copy.rename(outside)
    copy.symlink_to(outside)
    client = serve()
    url = f"{V1}/objects/{{}}/versions/1/{{}}"
    with caplog.at_level("WARNING", logger="amemo.service"):
        for tail, object_id, params in (("content", wind.pdf, None), ("text", wind.pdf, None),
                                        ("content", wind.book, None), ("sheet", wind.book, {"name": "Нагрузки"}),
                                        ("content", wind.note, None), ("content", kept, None)):
            body = problem(client.get(url.format(oid(object_id), tail), params=params), 404, "not_found",
                           f"/objects/{{id}}/versions/{{n}}/{tail}")
            assert "is not here" in body["detail"] and str(wind.store.root) not in body["detail"]
    assert caplog.text.count("is not here") >= 6
    assert contract.check(client.get(url.format(oid(wind.note), "text")), "/objects/{id}/versions/{n}/text")["pages"]
    view = contract.check(client.get(f"{V1}/objects/{oid(wind.pdf)}"), "/objects/{id}")
    assert view["versions"][0]["state"] == "not_found"


def test_object_text(serve, wind):
    client = serve()
    path = "/objects/{id}/versions/{n}/text"
    pages = contract.check(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/1/text"), path)["pages"]
    assert len(pages) == 3 and "w0 = 0,30" in pages[1]
    one = contract.check(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/1/text", params={"page": 2}), path)
    assert one["pages"] == [pages[1]]
    assert contract.check(client.get(f"{V1}/objects/{oid(wind.letter)}/versions/1/text"), path)["pages"] == []
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/1/text", params={"page": 4}), 404, "not_found", path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/1/text", params={"page": 0}), 400, "bad_request",
            path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/3/text"), 404, "not_found", path)


def test_object_sheet(serve, wind):
    client = serve()
    path = "/objects/{id}/versions/{n}/sheet"
    url = f"{V1}/objects/{oid(wind.book)}/versions/1/sheet"
    window = contract.check(client.get(url, params={"name": "Нагрузки"}), path)
    assert window == {"name": "Нагрузки", "range": "A1:B3", "rows": [["Район", "w0, кПа"], ["II", "0.3"],
                                                                     ["III", "0.38"]]}
    assert contract.check(client.get(url, params={"name": "Нагрузки", "range": ""}), path) == window
    cells = contract.check(client.get(url, params={"name": "Нагрузки", "range": "B2:B3"}), path)
    assert cells["rows"] == [["0.3"], ["0.38"]]
    problem(client.get(url, params={"name": "Нагрузки", "range": "A1:Z1000"}), 413, "too_large", path)
    problem(client.get(url, params={"name": "Нет такого"}), 404, "not_found", path)
    problem(client.get(url), 400, "bad_request", path)
    problem(client.get(url, params={"name": "Нагрузки", "range": "B2-D10"}), 400, "bad_request", path)
    problem(client.get(f"{V1}/objects/{oid(wind.pdf)}/versions/1/sheet", params={"name": "Лист1"}), 400,
            "bad_request", path)


# --- словарь, база, бэкапы ---

def test_vocab(serve, wind):
    client = serve()
    kinds = contract.check(client.get(f"{V1}/vocab/kind"), "/vocab/{scheme}")
    fact = next(k for k in kinds if k["code"] == "fact")
    assert (fact["family"], fact["pack"]) == ("source", "core") and fact["label"]["ru"]
    classes = contract.check(client.get(f"{V1}/vocab/entity_class"), "/vocab/{scheme}")
    assert "artifact" in [c["code"] for c in classes] and all("family" not in c for c in classes)
    assert contract.check(client.get(f"{V1}/vocab/no_such"), "/vocab/{scheme}") == []


def test_tags(serve, wind):
    client = serve()
    assert contract.check(client.get(f"{V1}/tags"), "/tags") == [{"tag": "ветер", "count": 1}]
    assert contract.check(client.get(f"{V1}/tags", params={"q": "#ВЕТ"}), "/tags") == [{"tag": "ветер", "count": 1}]
    assert contract.check(client.get(f"{V1}/tags", params={"q": "%"}), "/tags") == []
    problem(client.get(f"{V1}/tags", params={"limit": "0"}), 400, "bad_request", "/tags")
    assert contract.check(client.get(f"{V1}/tags", params={"order": "recent"}), "/tags") == \
        [{"tag": "ветер", "count": 1}]
    problem(client.get(f"{V1}/tags", params={"order": "newest"}), 400, "bad_request", "/tags")


def test_tags_of_one_crystal(serve, wind, pg):
    """?crystal= narrows the pool to that crystal's records, as the map does; not a UUID is 400."""
    client = serve()
    main = str(crystals.main_id(pg))
    other = crystals.create(pg, "Работа", agent=PERSON)["id"]
    assert contract.check(client.get(f"{V1}/tags", params={"crystal": main}), "/tags") == \
        [{"tag": "ветер", "count": 1}]
    assert contract.check(client.get(f"{V1}/tags", params={"crystal": str(other)}), "/tags") == []
    problem(client.get(f"{V1}/tags", params={"crystal": "x"}), 400, "bad_request", "/tags")


def test_base(serve, wind, pg):
    client = serve()
    body = contract.check(client.get(f"{V1}/base"), "/base")
    assert body["base_id"] == pg.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    assert body["name"] is None and "core" in [p["name"] for p in body["packs"]]
    # entities слились с атомами (0029): счётчика сущностей больше нет
    assert body["counts"] == {"atoms": 5, "objects": 5, "links": 3}
    assert (body["review_open"], body["to_compare"]) == (1, 0)          # человек сам отложил запись себе
    record_id = records.resolve(pg, wind.w0)[1]
    revision = pg.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    pg.execute("UPDATE source SET verdict = 'ok', checked_at = now() WHERE atom_revision_id = %s", (revision,))
    now = datetime.now(timezone.utc)
    for reason, numbers in (("semantic", (1, 1)), ("edit", (2, 1))):    # сравнит Каталист; решит человек
        review.insert_item(pg, "atom", record_id, revision, reason, changeset_id=None, details={}, agent=PERSON,
                           at=now)
        body = contract.check(client.get(f"{V1}/base"), "/base")
        assert (body["review_open"], body["to_compare"]) == numbers
    # в кристалле, который Каталист только читает, сравнивать ему нечего, как и в числе обхода; вопросы — те же
    rights.choose(pg, PERSON, "catalyst", seen=rights.version(pg, PERSON), crystal=crystals.main_id(pg), mode="read")
    body = contract.check(client.get(f"{V1}/base"), "/base")
    assert (body["review_open"], body["to_compare"]) == (2, 0)
    db.set_base_name(pg, "Метеоплощадка")
    assert contract.check(client.get(f"{V1}/base"), "/base")["name"] == "Метеоплощадка"


def test_vault_composition_against_mixed_fixture(serve, wind):
    # Both graph projections and /base refer to this one disposable fixture.
    addition = records.commit(wind.conn, [Item("atom", {
        "kind": "note", "label": {"ru": "Лист", "en": "Leaf"}, "summary_plain": {"en": "A later note"},
        "derived_from": [wind.w0],
    })], links=[{"rel": "refines", "src": wind.w0, "dst": wind.gusts}], agent=PERSON)
    records.retire_link(wind.conn, addition.links[0], agent=PERSON, reason="fixture")
    client = serve()

    def read(path, **params):
        return contract.check(client.get(f"{V1}{path}", params=params), path)

    counts = read("/base")["counts"]
    page = read("/records")
    assert page["next_cursor"] is None
    assert counts["atoms"] == len({r["ref"] for r in page["items"]}) and "entities" not in counts
    objects_page = read("/objects")
    assert objects_page["next_cursor"] is None
    assert counts["objects"] == len({r["id"] for r in objects_page["items"]}) == 5
    graph = read("/graph", limit="all")
    assert not graph["truncated"]
    structural = [e for e in graph["edges"] if e["rel"] in {"about", "derived_from"}]
    assert sorted(e["rel"] for e in structural) == ["about", "about", "derived_from"]
    assert "refines" not in {e["rel"] for e in graph["edges"]}
    assert counts["links"] == len(graph["edges"]) - len(structural) == 3


def test_backups(serve, tmp_path):
    client = serve()
    assert contract.check(client.get(f"{V1}/backups"), "/backups") == []          # каталога ещё нет
    backups = tmp_path / "backups"
    backups.mkdir()
    for name, size in (("2026-11-05T08-00-00Z", 7), ("2026-11-06T08-00-00Z", 3)):
        (backups / f"{name}.dump").write_bytes(b"x" * size)
        (backups / f"{name}.json").write_text(json.dumps(
            {"kind": "amemo.pg_dump", "format": 1, "file": f"{name}.dump", "size": size}), encoding="utf-8")
    snapshot = backups / "2026-11-05T09-00-00Z"                                  # снимок — папка с манифестом
    snapshot.mkdir()
    (snapshot / "manifest.json").write_text(json.dumps(
        {"kind": "amemo.snapshot", "format": 1, "created_at": "2026-11-05T09:00:00+00:00"}), encoding="utf-8")
    body = contract.check(client.get(f"{V1}/backups"), "/backups")
    assert body == [{"name": "2026-11-05T08-00-00Z", "created_at": "2026-11-05T08:00:00+00:00", "size": 7,
                     "kind": "dump"},
                    {"name": "2026-11-05T09-00-00Z", "created_at": "2026-11-05T09:00:00+00:00", "kind": "snapshot"},
                    {"name": "2026-11-06T08-00-00Z", "created_at": "2026-11-06T08:00:00+00:00", "size": 3,
                     "kind": "dump"}]
    assert str(tmp_path) not in json.dumps(body)                                  # пути наружу не отдаются


def test_suggest_by_part_of_the_label(serve, wind):
    """Подсказки по части названия без учёта регистра; пустой запрос — последние; target сужает."""
    client = serve()
    hits = contract.check(client.get(f"{V1}/suggest", params={"q": "ВЕТР"}), "/suggest")
    assert wind.sensor in [h["ref"] for h in hits] and all("ветр" in h["label"].lower() for h in hits)
    only = contract.check(client.get(f"{V1}/suggest", params={"q": "ветр", "target": "entity"}), "/suggest")
    assert {h["target"] for h in only} == {"atom"}                       # target=entity — виды семьи object
    assert {h["ref"] for h in only} <= {wind.area, wind.station, wind.sensor}
    by_name = contract.check(client.get(f"{V1}/suggest", params={"q": "@ДАТЧ", "target": "entity"}), "/suggest")
    assert [h["ref"] for h in by_name] == [wind.sensor]
    assert len(contract.check(client.get(f"{V1}/suggest"), "/suggest")) == 5          # все пять записей мира
    assert contract.check(client.get(f"{V1}/suggest", params={"q": "%"}), "/suggest") == []
    problem(client.get(f"{V1}/suggest", params={"target": "x"}), 400, "bad_request", "/suggest")
    # kind narrows on the server, so records of other kinds cannot crowd out the ones asked for
    sensor_kind = next(h["kind_or_class"] for h in hits if h["ref"] == wind.sensor)
    of_kind = contract.check(client.get(f"{V1}/suggest", params={"kind": sensor_kind, "limit": 50}), "/suggest")
    assert wind.sensor in [h["ref"] for h in of_kind] and {h["kind_or_class"] for h in of_kind} == {sensor_kind}
