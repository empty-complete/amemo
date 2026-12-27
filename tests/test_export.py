"""Экспорт карточек и запомненные файлы (литература 8.1, lit-26): П8.4 (без «С путями» путей нет), П8.7 (файл пишется
только по «Обновить»; другие концы строк — не изменение; правленный руками не переписан), П6.4 (папка запомненного
файла — билет окна один раз). Тесты идут только в CI."""
import json
import uuid
from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from amemo import exchange, objects, places
from amemo.service import tickets
from test_references_api import note_without_a_card, setup
from test_service_write import MD, PERSON, ref_of, written

pytest_plugins = ["test_service_write", "test_cli"]

V1 = "/api/v1"


def card_with_file(kb, store, docs):
    """Заметка, карточка с файлом (живое место на диске), стандарт и путь файла."""
    note, card, standard = setup(kb, store, docs)
    object_id = kb.execute("SELECT s.object_id, s.object_version FROM atom_current r JOIN source s ON "
                           "s.atom_revision_id = r.id WHERE r.atom_id = %s AND s.quote IS NULL", (card[4:],)).fetchone()
    places.note(kb, object_id[0], object_id[1], docs / MD, added_by="person", at=datetime.now(timezone.utc))
    return note, card, standard, str(docs / MD)


def test_p8_4_without_the_choice_no_path_is_in_any_format(kb, store, docs):
    note, card, _, path = card_with_file(kb, store, docs)
    for fmt in exchange.FORMATS:
        got = exchange.export(kb, {"refs": [card]}, fmt)
        assert got["count"] == 1 and path not in got["text"] and str(docs) not in got["text"], fmt
    assert path in exchange.export(kb, {"refs": [card]}, "bibtex", with_paths=True)["text"]
    assert path in exchange.export(kb, {"refs": [card]}, "ris", with_paths=True)["text"]
    folder = exchange.export(kb, {"folder": "Статья"}, "csl")
    assert folder["name"] == "Статья.json" and folder["count"] == 1


def test_an_export_names_the_cited_files_left_out_and_counts_the_cards_without_a_path(kb, store, docs, tmp_path):
    """The file went out without a word about a cited file that has no card and about a file that has no place now."""
    _, card, standard, _ = card_with_file(kb, store, docs)
    lone = note_without_a_card(kb, store, docs)
    folder = tmp_path / "article"
    folder.mkdir()
    source = {"refs": [card, lone]}
    got = exchange.export(kb, source, "bibtex")
    assert (got["count"], got["left"]) == (1, ["other.md"]) and "missing" not in got and "no_path" not in got
    made = exchange.remember(kb, folder, source, "bibtex", with_paths=True)
    assert made["left"] == ["other.md"] and "no_path" not in made
    assert exchange.export(kb, {"text": "[@nobody2020]"}, "ris")["missing"] == ["nobody2020"]

    page = objects.web(kb, "https://example.org/study")          # a page has no path to lose, a standard has no file
    site = ref_of(written(kb, store, docs, {"ref": "@w", "kind": "document", "label": {"ru": "x"},
                                            "bib": {"type": "webpage", "title": "A study"},
                                            "sources": [{"object": page.ref, "object_version": page.n}]}, agent=PERSON))
    every = {"refs": [card, standard, site]}
    assert "no_path" not in exchange.export(kb, every, "bibtex", with_paths=True)
    kb.execute("UPDATE object_place SET gone_at = now() WHERE kind = 'path'")
    got = exchange.export(kb, every, "ris", with_paths=True)
    assert (got["count"], got["no_path"]) == (3, 1) and "left" not in got
    assert "no_path" not in exchange.export(kb, every, "bibtex")
    assert "no_path" not in exchange.export(kb, every, "csl", with_paths=True)       # CSL-JSON has no field for it
    assert exchange.refresh(kb, made["id"])["no_path"] == 1
    assert not {"left", "no_path"} & set(exchange.files(kb)[0])


def test_p8_7_a_remembered_file_is_written_only_by_refresh_and_never_over_a_hand_edit(kb, store, docs, tmp_path):
    _, card, standard, _ = card_with_file(kb, store, docs)
    folder = tmp_path / "article"
    folder.mkdir()
    (folder / "references.bib").write_text("mine", encoding="utf-8")       # a file of the person, same name
    made = exchange.remember(kb, folder, {"refs": [card]}, "bibtex")
    assert made["name"] == "references-2.bib"
    assert (folder / "references.bib").read_text(encoding="utf-8") == "mine"
    file = folder / made["name"]
    first = file.read_text(encoding="utf-8")
    # the card changes: the file stays as it was until «Обновить»
    kb.execute("UPDATE bib_export SET selection = %s WHERE id = %s",
               (Jsonb({"source": {"refs": [card, standard]}, "paths": False}), made["id"]))
    assert file.read_text(encoding="utf-8") == first
    exchange.refresh(kb, made["id"])
    second = file.read_text(encoding="utf-8")
    assert second != first and "@misc" in second
    # another editor saved it with CRLF: not a change
    file.write_bytes(second.replace("\n", "\r\n").encode("utf-8"))
    exchange.refresh(kb, made["id"])
    # edited by hand: refused, then «Сохранить рядом» keeps the person's text
    file.write_text(second + "\n% my note\n", encoding="utf-8")
    try:
        exchange.refresh(kb, made["id"])
        raise AssertionError("a hand-edited file was written over")
    except exchange.ExchangeError as e:
        assert e.code == "export_changed"
    beside = exchange.refresh(kb, made["id"], "beside")
    assert "% my note" in file.read_text(encoding="utf-8") and beside["name"] == "references-3.bib"
    assert [f["id"] for f in exchange.files(kb)] == [made["id"]]
    exchange.forget(kb, uuid.UUID(made["id"]))
    assert exchange.files(kb) == [] and file.exists()


def test_the_file_of_every_card_takes_the_cards_added_since(kb, store, docs, tmp_path):
    """«Экспорт» under «Ещё»: no row is chosen, the whole library goes; «Обновить» of its file takes new cards."""
    card_with_file(kb, store, docs)
    got = exchange.export(kb, {"all": True}, "csl")
    assert got["count"] == 2 and got["name"] == "references.json"
    folder = tmp_path / "library"
    folder.mkdir()
    made = exchange.remember(kb, folder, {"all": True}, "bibtex")
    assert made["source"] == {"all": True}
    written(kb, store, docs, {"ref": "@n", "kind": "document", "label": {"ru": "x"},
                              "bib": {"type": "book", "title": "Snow on roofs"}}, agent=PERSON)
    assert "Snow on roofs" not in (folder / made["name"]).read_text(encoding="utf-8")
    exchange.refresh(kb, made["id"])
    assert "Snow on roofs" in (folder / made["name"]).read_text(encoding="utf-8")
    for bad in ({"all": False}, {"all": True, "tag": "x"}):
        try:
            exchange.export(kb, bad, "csl")
            raise AssertionError(bad)
        except exchange.ExchangeError as e:
            assert e.code == "bad_request"


def test_p6_3_p6_4_remembered_files_are_the_person_s_and_a_folder_ticket_works_once(start, kb, store, docs, tmp_path,
                                                                                    monkeypatch):
    _, card, _, _ = card_with_file(kb, store, docs)
    folder = tmp_path / "out"
    folder.mkdir()
    body = {"source": {"refs": [card]}, "format": "ris", "paths": False}
    model = start()
    for method, url, sent in (("post", "/references/files", {**body, "path": str(folder)}),
                              ("get", "/references/files", None),
                              ("post", "/references/export", {**body, "paths": True})):
        got = getattr(model, method)(f"{V1}{url}", **({"json": sent} if sent else {}))
        assert got.status_code == 403 and got.json()["code"] == "person_required", url
    assert model.post(f"{V1}/references/export", json=body).status_code == 200      # without paths: anyone local
    person = start(person=True)
    monkeypatch.setenv("AMEMO_DESKTOP_PIPE", "1")
    got = person.post(f"{V1}/references/files", json={**body, "path": str(folder)})
    assert got.status_code == 403 and got.json()["code"] == "ticket_required"
    root = person.app.state.settings.state / tickets.ADD
    root.mkdir(parents=True, exist_ok=True)
    ticket = "0193b7c2-5e1a-7d40-9f2e-0000000000ab"
    (root / f"{ticket}.ready").write_text(json.dumps({"kind": "folder", "paths": [str(folder)]}), encoding="utf-8")
    made = person.post(f"{V1}/references/files", json={**body, "ticket": ticket})
    assert made.status_code == 200 and made.json()["name"] == "references.ris"
    again = person.post(f"{V1}/references/files", json={**body, "ticket": ticket})
    assert again.status_code == 409 and again.json()["code"] == "ticket_unavailable"
    refreshed = person.post(f"{V1}/references/files/{made.json()['id']}/refresh", json={})
    assert refreshed.status_code == 200
