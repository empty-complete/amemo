"""Импорт списков (литература 8.2, lit-27): П5.3 (импорт), П8.1, П8.5, П8.6, П8.31; файл из чужой программы — данные
(предел размера и времени, ни одна команда не исполняется, ни один путь не открывается, сломанная запись названа);
та же запись второй раз — ничего; импорт отменяется одним действием. Тесты с базой идут только в CI."""
import json
import re
from pathlib import Path

import pytest

from amemo import card_proposals, exchange
from amemo.cite import bibtex, names
from test_service_write import PERSON

pytest_plugins = ["test_service_write"]

SAMPLES = Path(__file__).parent / "fixtures" / "references"


# --- без базы: чтение файла


def test_p8_1_samples_of_four_programs_read_right_in_five_encodings():
    """Zotero, Mendeley (.bib), EndNote, Scopus (.ris) и Zotero (.json): UTF-8 с меткой и без, UTF-16, Windows-1251;
    Windows-1252 — латинские записи. «Müller» остаётся «Müller», кириллица — кириллицей."""
    for sample in sorted(SAMPLES.iterdir()):
        text = sample.read_text("utf-8")
        chunks = re.split(r"\r?\n\r?\n", text) if sample.suffix != ".json" else []
        latin = next((c for c in chunks if "Müller" in c), None)
        cases = [(text.encode("utf-8-sig"), "UTF-8"), (text.encode(), "UTF-8"), (text.encode("utf-16"), "UTF-16"),
                 (text.replace("Müller", "Muller").replace('M{\\"{u}}ller', "Muller").encode("cp1251"),
                  "Windows-1251")]
        if latin:
            cases.append((latin.encode("cp1252"), "Windows-1252"))
        for data, encoding in cases:
            got = exchange.parse(data, sample.name)
            assert got["encoding"] == encoding, (sample.name, encoding)
            assert got["unread"] == [], (sample.name, encoding)
            first = got["entries"][0]["bib"]
            assert first["title"] == "Thermal bridges in glass facades"
            assert first["DOI"] == "10.1016/j.example.2019.01.002"
            if encoding != "Windows-1251":
                assert first["author"][0]["family"] == "Müller", (sample.name, encoding)
            if encoding != "Windows-1252":
                book = got["entries"][1]["bib"]
                assert book["title"] == "Стекло в строительстве" and book["author"][0]["family"] == "Иванов"
                assert book["type"] == "book" and book["language"] == "ru"


def test_p8_6_names_without_a_comma_whose_other_words_are_initials_have_the_first_word_as_family():
    assert names.person("Иванов И. И.") == {"family": "Иванов", "given": "И. И."}
    assert names.person("Иванов И.И.") == {"family": "Иванов", "given": "И. И."}
    assert names.person("Иванов И. И.", braced=True) == {"family": "Иванов", "given": "И. И."}
    assert names.person("Ivanov, Ivan") == {"family": "Ivanov", "given": "Ivan"}
    assert names.person("Hans Müller") == {"family": "Müller", "given": "Hans"}
    assert names.person("I. Ivanov") == {"family": "Ivanov", "given": "I."}
    assert names.person("van der Berg, Jan") == {"family": "Berg", "non-dropping-particle": "van der",
                                                 "given": "Jan"}
    assert names.person("World Health Organization", braced=True) == {"literal": "World Health Organization"}


def test_p8_5_notes_and_keywords_stay_out_of_the_card():
    """N1 и annote в карточку не идут, KW и keywords ждут предложением «Теги»; в bib.keyword их нет."""
    for sample in ("zotero.bib", "endnote.ris", "zotero.json"):
        entries = exchange.parse((SAMPLES / sample).read_bytes(), sample)["entries"]
        assert entries[0]["tags"] == ["facade", "glass"]
        for entry in entries:
            text = json.dumps(entry["bib"], ensure_ascii=False)
            assert "keyword" not in entry["bib"] and "note" not in entry["bib"] and "annote" not in entry["bib"]
            assert "заметки" not in text and "private note" not in text


def test_a_file_from_outside_is_data_size_time_macros_paths():
    """Предел размера и времени; @string не раздувает значение; \\input и \\write18 ничего не делают; путь списка
    только записан, файл не открывается и не проверяется."""
    with pytest.raises(exchange.ExchangeError) as e:
        exchange.parse(b"@misc{a, title={x}}" + b" " * exchange.MAX_BYTES, "big.bib")
    assert e.value.code == "import_too_large"
    many = "".join(f"@misc{{k{i}, title={{T{i}}}}}\n" for i in range(600)).encode()
    with pytest.raises(exchange.ExchangeError) as e:
        exchange.parse(many, "slow.bib", seconds=-1)
    assert e.value.code == "import_slow"
    bomb = "@string{a = \"xxxxxxxxxxxxxxxx\"}\n" + "".join(
        f"@string{{{chr(98 + i)} = {chr(97 + i)} # {chr(97 + i)} # {chr(97 + i)} # {chr(97 + i)}}}\n"
        for i in range(10)) + "@misc{boom, title = k}\n@misc{fine, title = {Fine}}\n"
    got = bibtex.read(bomb)
    assert [e["key"] for e in got["entries"]] == ["fine"]
    assert {u["reason"] for u in got["unread"]} == {"too_long"}
    evil = r"@misc{e, title = {A \input{/etc/passwd} B \immediate\write18{touch x} C}, file = {/nowhere/x.pdf}}"
    entry = bibtex.read(evil)["entries"][0]
    assert "\\" not in entry["bib"]["title"] and "passwd" not in entry["bib"]["title"]   # no command is left
    assert entry["files"] == ["/nowhere/x.pdf"]          # named, never opened: the path does not exist


def test_the_preview_counts_named_files_by_a_look_at_the_name_only(tmp_path, monkeypatch):
    """Предпросмотр считает найденные файлы по именам, не открывая их до «Добавить»."""
    here = tmp_path / "a.pdf"
    here.write_bytes(b"%PDF-1.4 secret")

    real_open, real_path_open = open, Path.open

    def no_open(file, *args, **kwargs):
        if str(file).startswith(str(tmp_path)):
            raise AssertionError("a file of the list was opened")
        return real_open(file, *args, **kwargs)

    def no_path_open(self, *args, **kwargs):
        if str(self).startswith(str(tmp_path)):
            raise AssertionError("a file of the list was opened")
        return real_path_open(self, *args, **kwargs)
    monkeypatch.setattr("builtins.open", no_open)
    monkeypatch.setattr(Path, "open", no_path_open)
    assert exchange._found([str(here), str(tmp_path / "gone.pdf")]) == 1


def test_read9_files_import_1_a_network_path_of_a_list_is_not_looked_at_before_a_press(monkeypatch):
    """amemo on Windows: a share named by a list (three spellings) or a drive mapped to one is neither stat-ed nor
    resolved, by the preview or by «Добавить»: no connection to a host the author of the list chose."""
    import uuid
    from amemo import places
    monkeypatch.setattr(places, "this_side", lambda: "win")
    monkeypatch.setattr(places, "_mapped", lambda letter, side: letter.upper() == "Z")

    def touched(self, *args, **kwargs):
        raise AssertionError(f"{self} was looked at")
    for name in ("is_file", "exists", "stat", "resolve"):
        monkeypatch.setattr(Path, name, touched)

    class Conn:
        def execute(self, *args, **kwargs):
            return self

        def fetchone(self):
            return (1,)
    paths = ["\\\\evil.example\\share\\a.pdf", "//evil.example/share/a.pdf",
             "\\\\?\\UNC\\evil.example\\share\\a.pdf", "Z:\\Docs\\a.pdf"]
    monkeypatch.setattr(exchange, "_import_cards", lambda conn, import_id: [(uuid.uuid4(), paths)])
    try:
        found = exchange._found(paths)
        linked = exchange.link_files(Conn(), None, uuid.uuid4(), agent="person:a")
    finally:
        monkeypatch.undo()                     # pytest itself stats files when it reports
    assert found == 0 and linked == {"linked": 0, "missing": 4, "count": 4}


def test_read9_files_import_3_a_windows_path_of_a_list_is_found_by_amemo_in_wsl(monkeypatch):
    """A .bib or .ris made on Windows names C:\\…: amemo in WSL looks for it under /mnt/c/…, not nowhere."""
    from amemo import places
    monkeypatch.setattr(places, "this_side", lambda: "wsl")
    assert exchange._local(r"C:\Docs\A.pdf") == Path("/mnt/c/Docs/A.pdf")
    assert exchange._local(r"\\srv\share\A.pdf") is None


def test_a_broken_entry_is_named_by_its_line_and_the_others_are_read():
    text = "@article{ok1, title={One}}\n\n@article{bad, title={Two\n\n@book{ok2, title={Three}}\n"
    got = exchange.parse(text.encode(), "list.bib")
    assert [e["key"] for e in got["entries"]] == ["ok1", "ok2"]
    assert got["unread"] == [{"line": 3, "reason": "broken"}]
    ris = "TY  - JOUR\nTI  - One\nER  - \nTY  - JOUR\nTI  - No end\nTY  - BOOK\nTI  - Three\nER  - \n"
    got = exchange.parse(ris.encode(), "list.ris")
    assert [e["bib"]["title"] for e in got["entries"]] == ["One", "Three"]
    assert got["unread"] == [{"line": 4, "reason": "broken"}]


# --- с базой (CI)


def test_a_bare_percent_is_text_not_a_comment():
    """read-8 import-second-2: «50%» в поле с { или ~ не обрезает название и аннотацию."""
    text = ("@article{p, title = {Growth of {DNA} by 50% in glass},\n"
            "  abstract = {The {U}-value fell by 30% after ~5 years.\nSecond line stays.}, year = 2020}\n")
    bib = bibtex.read(text)["entries"][0]["bib"]
    assert bib["title"] == "Growth of DNA by 50% in glass"
    assert bib["abstract"] == "The U-value fell by 30% after 5 years. Second line stays."
    assert bibtex.latex(r"50\% off") == "50% off"


def test_deep_optional_arguments_name_the_entry_unread_at_once():
    """read-8 import-second-1: вложенные «\\sqrt[» не держат службу: запись — «не прочитано», соседние читаются."""
    import time
    deep = "\\sqrt[" * 30 + "x"
    text = f"@article{{a, title = {{{deep}}}, year = 2020}}\n@article{{b, title = {{Fine}}, year = 2020}}\n"
    start = time.monotonic()
    got = bibtex.read(text)
    assert time.monotonic() - start < 2
    assert [e["bib"]["title"] for e in got["entries"]] == ["Fine"]
    assert got["unread"] == [{"line": 1, "reason": "broken"}]
    assert bibtex.latex(r"\sqrt[3]{x} and \cite[p.~5]{k}")          # shallow ones are read as before


def test_nul_and_lone_surrogates_do_not_stop_the_preview():
    """read-8 import-second-3: NUL в заметке и одиночная половина пары в CSL-JSON — данные, не ошибка файла."""
    got = exchange.parse(b"@article{a, title={Fine}, note={x\x00y}, year=2020}\n", "a.bib")
    assert "\x00" not in got["entries"][0]["raw"]
    data = json.dumps([{"type": "book", "title": "Half \ud800 pair", "note": "\ud800"}]).encode()
    got = exchange.parse(data, "a.json")
    assert got["entries"][0]["bib"]["title"].startswith("Half")
    exchange._raw_hash(got["entries"][0]["raw"])


ARTICLE = ("@article{muller2019,\n  author = {M{\\\"u}ller, Hans},\n  title = {Thermal bridges in glass facades},\n"
           "  journal = {Building and Environment},\n  year = {2019},\n  doi = {10.1016/j.example.2019.01.002},\n"
           "  keywords = {facade, glass}\n}\n")
BOOK = "@book{ivanov2015,\n  author = {{Иванов И. И.}},\n  title = {{Стекло в строительстве}},\n  year = {2015}\n}\n"


def _cards(kb) -> dict:
    rows = kb.execute("SELECT a.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE "
                      "a.kind = 'document' AND a.status NOT IN ('rejected', 'deprecated', 'superseded')").fetchall()
    return {p["bib"].get("title"): (atom, p) for atom, p in rows}


def test_p5_3_the_main_road_preview_writes_nothing_import_gives_cards_with_labels_and_again_nothing(kb, store, docs):
    data = (ARTICLE + "\n" + BOOK).encode()
    seen = exchange.inspect(kb, data, "list.bib")
    assert (seen["entries"], seen["new"], seen["known"]) == (2, 2, 0)
    assert seen["first"][0]["title"] == "Thermal bridges in glass facades" and seen["first"][0]["year"] == 2019
    assert _cards(kb) == {} and kb.execute("SELECT count(*) FROM bib_import").fetchone()[0] == 0
    done = exchange.run(kb, store, docs, data, "list.bib", agent=PERSON)
    assert (done["added"], done["known"]) == (2, 0)
    cards_ = _cards(kb)
    atom, article = cards_["Thermal bridges in glass facades"]
    assert article["bib"]["author"] == [{"family": "Müller", "given": "Hans"}]
    assert article["bib_by"]["title"] == "import" and "keyword" not in article["bib"]
    assert kb.execute("SELECT key FROM cite_key WHERE atom_id = %s AND main", (atom,)).fetchone()[0] == "muller2019"
    assert cards_["Стекло в строительстве"][1]["bib"]["author"] == [{"family": "Иванов", "given": "И. И."}]
    assert exchange.inspect(kb, data, "list.bib")["known"] == 2
    again = exchange.run(kb, store, docs, data, "list.bib", agent=PERSON)
    assert (again["added"], again["proposals"], again["known"]) == (0, 0, 2)
    assert len(_cards(kb)) == 2


def test_p5_3_a_known_work_keeps_the_person_s_fields_fills_empty_ones_and_offers_the_rest(kb, store, docs):
    from test_service_write import written
    mine = {"type": "article-journal", "title": "Thermal bridges in glass facades",
            "DOI": "10.1016/j.example.2019.01.002", "container-title": "Моё название журнала"}
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"en": "x"}, "bib": mine},
                   agent=PERSON).records[0]["record_id"]
    skipped = exchange.run(kb, store, docs, ARTICLE.encode(), "list.bib", agent=PERSON, new_only=True)
    assert (skipped["added"], skipped["known"], skipped["proposals"]) == (0, 1, 0)
    before = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]
    assert "author" not in before["bib"]
    done = exchange.run(kb, store, docs, ARTICLE.encode(), "list.bib", agent=PERSON)
    assert (done["added"], done["known"]) == (0, 1)
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]
    assert payload["bib"]["container-title"] == "Моё название журнала"          # the person's field stays
    assert payload["bib"]["author"] == [{"family": "Müller", "given": "Hans"}]   # an empty field is filled
    offers = dict(kb.execute("SELECT origin, fields FROM card_proposal WHERE atom_id = %s AND state = 'open' "
                             "AND NOT fields ? 'tags'", (card,)).fetchall())
    assert offers["import"]["container-title"]["value"] == "Building and Environment"


def test_p8_5_tags_of_an_import_wait_until_accept(kb, store, docs):
    exchange.run(kb, store, docs, ARTICLE.encode(), "list.bib", agent=PERSON)
    atom, card = _cards(kb)["Thermal bridges in glass facades"]
    assert not card.get("tags")
    pid, fields = kb.execute("SELECT id, fields FROM card_proposal WHERE atom_id = %s AND fields ? 'tags'",
                             (atom,)).fetchone()
    assert fields == {"tags": ["facade", "glass"]}
    card_proposals.accept(kb, store, [{"id": str(pid)}], agent=PERSON)
    assert kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()[0]["tags"] == [
        "facade", "glass"]


def test_p8_31_isbn_recognises_only_a_book(kb, store, docs):
    chapters = ("@incollection{c1, title={Chapter one}, booktitle={Handbook}, isbn={978-5-00000-000-2}, year=2015}\n"
                "@incollection{c2, title={Chapter two}, booktitle={Handbook}, isbn={978-5-00000-000-2}, year=2015}\n")
    assert exchange.run(kb, store, docs, chapters.encode(), "c.bib", agent=PERSON)["added"] == 2
    book = "@book{b, title={Handbook}, isbn={978-5-00000-000-2}, year=2015}\n"
    assert exchange.run(kb, store, docs, book.encode(), "b.bib", agent=PERSON)["added"] == 1
    assert len(_cards(kb)) == 3


PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
       b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")


def test_files_named_in_the_list_become_places_only_by_link_files(kb, store, docs, tmp_path, monkeypatch):
    from amemo import held, places

    monkeypatch.setattr(places, "counts", lambda path: False)
    monkeypatch.setattr(held, "hold_copy", lambda *args: pytest.fail("A list must not copy a file"))
    pdf = tmp_path / "paper.pdf"
    pdf.write_bytes(PDF + b"%import\n")
    text = (f"@article{{a, title={{With a file}}, year=2020, file={{Full Text:{pdf}:application/pdf}}}}\n"
            f"@article{{b, title={{Without a file}}, year=2020, file={{{tmp_path / 'gone.pdf'}}}}}\n")
    seen = exchange.inspect(kb, text.encode(), "f.bib")
    assert (seen["files"], seen["files_found"]) == (2, 1)
    done = exchange.run(kb, store, docs, text.encode(), "f.bib", agent=PERSON)
    assert done["files"] == 2
    assert kb.execute("SELECT count(*) FROM object_place").fetchone()[0] == 0        # nothing read before the press
    assert exchange.link_files(kb, store, done["id"], agent=PERSON) == {"linked": 1, "missing": 1, "count": 2}
    cards_ = _cards(kb)
    assert cards_["With a file"][1]["sources"][0]["object"].startswith("obj:")
    assert not cards_["Without a file"][1].get("sources")
    assert exchange.inspect(kb, text.encode(), "f.bib")["files_found"] == 0  # known cards stay unchanged
    assert exchange.link_files(kb, store, done["id"], agent=PERSON)["linked"] == 0
    assert exchange.undo(kb, done["id"], agent=PERSON)["skipped"] == 0
    assert kb.execute("SELECT count(*) FROM object_place WHERE gone_at IS NULL").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM document_preference WHERE archived").fetchone()[0] == 1
    assert pdf.read_bytes() == PDF + b"%import\n"


@pytest.mark.parametrize("earlier", [True, False])
def test_import_undo_keeps_an_existing_file_or_a_new_attachment(kb, store, docs, tmp_path, earlier):
    from amemo import objects, records

    pdf = tmp_path / "existing.pdf"
    pdf.write_bytes(PDF + b"%existing\n")
    if earlier:
        objects.add_file(kb, store, pdf, agent=PERSON)
    raw = f"@article{{a, title={{Already here}}, year=2020, file={{{pdf}}}}}\n"
    done = exchange.run(kb, store, docs, raw.encode(), "f.bib", agent=PERSON, new_only=True)
    assert exchange.link_files(kb, store, done["id"], agent=PERSON)["linked"] == 1
    [place] = kb.execute("SELECT id FROM object_place WHERE gone_at IS NULL").fetchall()
    if not earlier:
        pin = _cards(kb)["Already here"][1]["sources"][0]
        body = {"kind": "note", "label": {"ru": "Расчёт"}, "attachments": [pin]}
        records.commit(kb, [records.Item("atom", body)], agent=PERSON)
    assert exchange.undo(kb, done["id"], agent=PERSON)["skipped"] == 0
    assert kb.execute("SELECT id FROM object_place WHERE gone_at IS NULL").fetchall() == [place]
    assert not kb.execute("SELECT 1 FROM document_preference WHERE archived").fetchone()


def test_an_import_is_undone_as_one(kb, store, docs):
    from test_service_write import written
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"en": "x"}, "bib": {
        "type": "article-journal", "title": "Thermal bridges in glass facades",
        "DOI": "10.1016/j.example.2019.01.002"}}, agent=PERSON).records[0]["record_id"]
    done = exchange.run(kb, store, docs, (ARTICLE + BOOK).encode(), "list.bib", agent=PERSON)
    assert (done["added"], done["known"]) == (1, 1)
    exchange.undo(kb, done["id"], agent=PERSON)
    assert set(_cards(kb)) == {"Thermal bridges in glass facades"}
    payload = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()[0]
    assert "author" not in payload["bib"]                                        # the filled field went back
    assert kb.execute("SELECT count(*) FROM card_proposal WHERE state = 'open'").fetchone()[0] == 0
    assert exchange.run(kb, store, docs, BOOK.encode(), "list.bib", agent=PERSON)["added"] == 1


def test_the_import_goes_through_the_whole_service_with_its_guard(serve, tmp_path):
    """read-8 import-second-0: the page sends the file as application/octet-stream; the guard lets it through."""
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    bytes_ = {"Content-Type": "application/octet-stream"}
    seen = client.post("/api/v1/references/import/inspect", params={"name": "list.bib"}, content=ARTICLE.encode(),
                       headers=bytes_)
    assert seen.status_code == 200, seen.text
    assert seen.json()["new"] == 1
    done = client.post("/api/v1/references/import", params={"name": "list.bib"}, content=ARTICLE.encode(),
                       headers=bytes_)
    assert done.status_code == 200, done.text
    assert done.json()["added"] == 1
    undone = client.post(f"/api/v1/references/import/{done.json()['id']}/undo")
    assert undone.status_code == 200, undone.text


def test_a_title_too_long_for_an_index_and_a_refused_entry_leave_the_others(kb, store, docs):
    """read-8 import-second-3: заглавие в 9000 знаков ложится в ключ хэшем; запись, которую отказала база, названа."""
    long_ = " ".join(["word"] * 1800)
    text = (f"TY  - JOUR\nTI  - {long_}\nPY  - 2020\nER  - \n\n"
            "TY  - JOUR\nTI  - Second fine work\nPY  - 2020\nER  - \n")
    done = exchange.run(kb, store, docs, text.encode(), "a.ris", agent=PERSON)
    assert done["added"] == 2 and done["unread"] == []


def test_a_second_import_waits_while_the_first_runs(kb, store, docs, dsn):
    """read-8 import-second-4: второй импорт, пока первое идёт, — import_busy, а не двойные карточки."""
    import psycopg
    with psycopg.connect(dsn, autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(%s)", (exchange.LOCK,))
        with pytest.raises(exchange.ExchangeError) as e:
            exchange.run(kb, store, docs, ARTICLE.encode(), "a.bib", agent=PERSON)
        assert e.value.code == "import_busy"
    assert exchange.run(kb, store, docs, ARTICLE.encode(), "a.bib", agent=PERSON)["added"] == 1


@pytest.mark.parametrize("linked", [False, True])
def test_undo_takes_back_two_entries_of_one_work_that_were_joined(kb, store, docs, tmp_path, linked):
    """read-8 import-second-5: две записи одной работы в файле соединились; «Отменить» уводит обе карточки."""
    pdf = tmp_path / "paper.pdf"
    pdf.write_bytes(PDF + b"%joined\n")
    file = f", file={{{pdf}}}" if linked else ""
    text = ("@article{a, title={One work}, doi={10.1000/one}, year=2020" + file + "}\n"
            "@article{b, title={One work}, doi={10.1000/one}, year=2020, pages={1--5}" + file + "}\n")
    # один файл у двух записей — один файл, иначе после загрузки «привязано: 1 из 2»
    assert exchange.inspect(kb, text.encode(), "a.bib")["files_found"] == int(linked)
    done = exchange.run(kb, store, docs, text.encode(), "a.bib", agent=PERSON)
    assert len(_cards(kb)) == 1
    if linked:
        assert exchange.link_files(kb, store, done["id"], agent=PERSON)["linked"] == 1
    assert exchange.undo(kb, done["id"], agent=PERSON)["skipped"] == 0
    assert _cards(kb) == {}
    assert not kb.execute("SELECT 1 FROM object_place WHERE gone_at IS NULL").fetchone()
    assert pdf.read_bytes() == PDF + b"%joined\n"
