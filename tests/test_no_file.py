"""«Файла здесь нет» (lit-5, П7.5 — значок командной строки и панель источника): источник без файла тихий, цитата
остаётся, запись не падает; содержимое версии без файла — прежний 404. Тесты идут только в CI."""
from amemo import api, objects, sources
from amemo.cli.commands.read import record_text
from test_capture_drafts import person
from test_service_write import MD, QUOTE, batch, fact

pytest_plugins = ["test_service_write"]

V1 = "/api/v1"
PERSON = "person:ann"


def without_file(kb, store, docs) -> tuple[str, objects.Version]:
    """Запись, чей файл ушёл до сверки: ни копии, ни файла на месте, ни прочитанного текста."""
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    objects.init_store(kb, store)            # корень, как после amemo init: без него ушедший файл читается как
    (docs / MD).unlink()                     # неподключённый том (had_copies) и ответ — 503, не 404
    result = api.submit(kb, store, docs, agent=PERSON, proposals=batch(fact(sources=[
        {"object": version.ref, "object_version": 1, "digest": version.digest,
         "selectors": [{"type": "heading", "value": "Кронштейн"}], "quote": QUOTE}]))["proposals"])
    return f"atm:{result['records'][0]['record_id']}", version


def test_the_command_line_shows_no_warning_mark_for_a_missing_file(kb, store, docs):
    assert "no_file" not in sources.MARKS
    assert {"no_file", "no_text", "external"}.isdisjoint(sources.MARKS)
    ref, _ = without_file(kb, store, docs)
    view = api.record(kb, ref)
    [source] = view["sources"]
    assert source["verdict"] == "no_file" and source["quote"] == QUOTE
    line = next(x for x in record_text(view).splitlines() if x.strip().startswith("Source:"))
    assert "no_file" in line and QUOTE in line and "⚠" not in line


def test_the_source_panel_gets_the_quote_and_the_content_stays_404(serve, kb, store, docs):
    ref, version = without_file(kb, store, docs)
    client = person(serve({"AMEMO_DOCS": str(docs)}))
    view = client.get(f"{V1}/records/{ref}").json()
    [source] = view["sources"]
    assert (source["verdict"], source["quote"]) == ("no_file", QUOTE)
    assert view["status"] != "rejected"
    content = client.get(f"{V1}/objects/{version.object_id}/versions/1/content")
    assert content.status_code == 404, content.text
    assert client.get(f"{V1}/objects/{version.object_id}").json()["versions"][0]["state"] == "not_found"
