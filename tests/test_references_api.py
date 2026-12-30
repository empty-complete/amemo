"""Список литературы: служба и инструмент (литература 8.4, lit-23b; П8.29, П8.30, П11.7). Тесты идут только в CI."""
from pathlib import Path

import pytest

from amemo import exchange, folders, merges, objects, reference_list
from amemo.cite import styles as cite_styles
from amemo.ids import uuid7
from amemo.service import http_references
from test_mcp import call, connect, sync
from test_service_write import MD, PERSON, QUOTE, fact, ref_of, written

pytest_plugins = ["test_service_write", "test_cli"]

V1 = "/api/v1"
ARTICLE = {"type": "article-journal", "language": "en", "title": "Molecular structure of nucleic acids",
           "author": [{"family": "Watson", "given": "J. D."}], "container-title": "Nature", "volume": "171",
           "page": "737-738", "issued": {"date-parts": [[1953]]}}
STANDARD = {"type": "standard", "language": "ru", "number": "СП 20.13330.2016", "title": "Нагрузки и воздействия",
            "issued": {"date-parts": [[2018]]}}


def setup(kb, store, docs):
    """Карточка с файлом и заметка с цитатой из него; вторая карточка без файла. (заметка, карточка, стандарт)"""
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"ru": "x"}, "bib": ARTICLE,
                                     "sources": [own]}, agent=PERSON)
    standard = written(kb, store, docs, {"ref": "@s", "kind": "document", "label": {"ru": "x"}, "bib": STANDARD},
                       agent=PERSON)
    note = written(kb, store, docs, fact(sources=[{**own, "selectors": [{"type": "heading", "value": "Кронштейн"}],
                                                   "quote": QUOTE}], tags=["узлы"]), agent=PERSON)
    ids = [f"atm:{r.records[0]['record_id']}" for r in (note, card, standard)]
    folders.move(kb, ids[0], "Статья", agent=PERSON)
    return ids


def note_without_a_card(kb, store, docs) -> str:
    """Заметка с цитатой из файла other.md, у которого нет карточки."""
    (docs / "other.md").write_text((docs / MD).read_text(encoding="utf-8") + "\nКонец.\n", encoding="utf-8")
    file = objects.ingest(kb, store, docs, "other.md", agent=PERSON)
    return ref_of(written(kb, store, docs, fact(label="Кронштейн из другого файла", sources=[
        {"object": file.ref, "object_version": file.n, "digest": file.digest, "quote": QUOTE,
         "selectors": [{"type": "heading", "value": "Кронштейн"}]}]), agent=PERSON))


class _Counted:
    """A connection that counts its questions."""

    def __init__(self, conn):
        self.conn, self.n = conn, 0

    def execute(self, *a, **kw):
        self.n += 1
        return self.conn.execute(*a, **kw)


def test_a_long_choice_goes_whole_and_one_over_the_limit_is_refused_before_the_base():
    refs = [f"atm:r{n}" for n in range(6000)]
    assert exchange._source({"refs": refs}) == {"refs": refs}
    with pytest.raises(reference_list.ListError) as e:
        http_references.run(None, {"refs": ["atm:a"] * (reference_list.MAX_ASKED + 1)})
    assert e.value.code == "too_large" and http_references._refuse(e.value).status == 413

    class Base:                                 # 6 000 records, and it keeps to the LIMIT of a question
        def execute(self, sql, _params=None):
            return [(n,) for n in range(10 if "LIMIT" in sql else 6000)]

    assert len(reference_list._in_folder(Base(), "Статья")) == len(reference_list._with_tag(Base(), "узлы")) == 6000


def test_a_long_list_asks_as_often_as_a_short_one_and_the_newest_work_is_in_it(kb, store, docs):
    """The cards of a record were looked for one record at a time, and a limit of 5 000 dropped the newest ones."""
    note, card, _ = setup(kb, store, docs)

    def asked(**source):
        conn = _Counted(kb)
        return [c["id"] for c in reference_list.collect(conn, **source)], conn.n
    short = {name: asked(**source) for name, source in (
        ("refs", {"refs": [note]}), ("folder", {"folder": "Статья"}), ("tag", {"tag": "узлы"}))}
    assert {name: ids for name, (ids, _) in short.items()} == {name: [card] for name in short}
    more = written(kb, store, docs, *[fact(ref=f"@n{i}", label=f"Кронштейн номер {i}", tags=["узлы"])
                                      for i in range(12)], agent=PERSON)
    late = written(kb, store, docs, {"ref": "@l", "kind": "document", "label": {"ru": "x"}, "tags": ["узлы"],
                                     "bib": {"type": "book", "title": "Snow on roofs"}}, agent=PERSON)
    more, late = [f"atm:{r['record_id']}" for r in more.records], f"atm:{late.records[0]['record_id']}"
    folders.move_many(kb, [*more, late], "Статья", agent=PERSON)
    for name, source, want in (("refs", {"refs": [late, *more, note, late]}, [late, card]),
                               ("folder", {"folder": "Статья"}, [card, late]), ("tag", {"tag": "узлы"}, [card, late])):
        ids, n = asked(**source)
        assert ids == want and n <= short[name][1] + 2, (name, n, short[name][1])
    gone = f"atm:{uuid7()}"
    with pytest.raises(reference_list.ListError) as e:
        reference_list.collect(kb, refs=[note, gone])
    assert (e.value.code, e.value.details) == ("not_found", {"ref": gone})


def test_p8_30_a_list_from_records_a_folder_and_a_tag_has_the_cards_of_their_sources(start, kb, store, docs):
    note, card, standard = setup(kb, store, docs)
    client = start(person=True)
    for body in ({"refs": [note, standard]}, {"folder": "Статья"}, {"tag": "узлы"}):
        got = client.post(f"{V1}/references/list", json=body)
        assert got.status_code == 200, got.text
        lines = got.json()["lines"]
        assert lines[0]["id"] == card and lines[0]["text"].startswith("[1] J.D. Watson, Molecular structure")
    every = client.post(f"{V1}/references/list", json={"all": True}).json()          # «Список» under «Ещё»
    assert [line["id"] for line in every["lines"]] == [card, standard]
    assert client.post(f"{V1}/references/list", json={"all": False}).status_code == 400
    both = client.post(f"{V1}/references/list", json={"refs": [note, standard], "style": "gost-2018"}).json()
    assert [line["id"] for line in both["lines"]] == [card, standard]
    styles = client.get(f"{V1}/references/styles").json()
    assert styles["last"] == "gost-2018" and len(styles["styles"]) == 9


def test_settings_choose_the_style_and_one_list_can_use_another(start, kb, store, docs):
    _, card, _ = setup(kb, store, docs)
    client = start(person=True)
    path = f"{V1}/references/styles"
    assert client.post(f"{path}/ieee/use").json()["last"] == "ieee"
    assert client.post(f"{path}/absent/use").status_code == 404
    body = {"refs": [card], "style": "gost-2018", "remember": False}
    assert client.post(f"{V1}/references/list", json=body).json()["style"] == "gost-2018"
    table = client.get(path, params={"examples": "ru"}).json()
    assert table["last"] == "ieee"
    assert all("2020" in row["example"] for row in table["styles"])


def test_p8_29_p11_7_the_tool_gives_the_list_of_the_window_and_refuses_a_removed_style(start, kb, store, docs, env):
    note, card, _ = setup(kb, store, docs)
    lone = note_without_a_card(kb, store, docs)
    window = start(person=True).post(f"{V1}/references/list", json={"refs": [note], "style": "apa"}).json()
    cite_styles.add(kb, (Path(__file__).parent / "fixtures" / "csl" / "nature.csl").read_bytes())
    cite_styles.remove(kb, "nature")

    async def main():
        async with connect(env) as client:
            error, same = await call(client, "amemo_references", refs=[note], style="apa")
            assert not error and same["lines"] == window["lines"] and same["text"] == window["text"]
            error, refused = await call(client, "amemo_references", refs=[note], style="nature")
            assert error and refused["code"] == "style_unknown" and "nature" not in refused["styles"]
            # a file of the cards names what is not in it, as the list does
            error, file = await call(client, "amemo_references", refs=[note, lone], format="bibtex")
            assert not error and (file["count"], file["missing"], file["left"]) == (1, [], ["other.md"])
    sync(main)


def test_a_card_with_its_label_only_in_cite_key_prints_that_label(kb, store, docs):
    # lists-1: a received body has no citation-key; \bibitem takes the main row of cite_key, not a newly made name
    from amemo import reference_list
    note, card, _ = setup(kb, store, docs)
    kb.execute("UPDATE cite_key SET key = 'watson1953a' WHERE atom_id = %s AND main", (card[4:],))
    with kb.transaction():          # a body received so: stored revisions are not changed otherwise
        kb.execute("SET LOCAL session_replication_role = replica")
        kb.execute("UPDATE atom_revision SET payload = payload #- '{bib,citation-key}' WHERE atom_id = %s",
                   (card[4:],))
    got = reference_list.make(kb, style="gost-2018", refs=[note])
    assert "\\bibitem{watson1953a}" in got["latex"]


def test_a_card_of_a_file_without_a_title_is_printed_under_the_file_name(kb, store, docs):
    # lists-4: {type: document} of a scan prints the file name, not «[Без названия]»
    from amemo import reference_list
    version = objects.ingest(kb, store, docs, MD, agent=PERSON)
    own = {"object": version.ref, "object_version": version.n, "digest": version.digest}
    card = written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"ru": "x"},
                                     "bib": {"type": "document"}, "sources": [own]}, agent=PERSON)
    ref = f"atm:{card.records[0]['record_id']}"
    name = kb.execute("SELECT original_name FROM object WHERE id = %s", (version.ref[4:],)).fetchone()[0]
    line = reference_list.make(kb, style="gost-2018", refs=[ref])["lines"][0]["text"]
    assert name.rsplit(".", 1)[0] in line and "Без названия" not in line


def test_a_record_that_quotes_a_joined_card_lists_the_card_that_stays(kb, store, docs):
    stays = written(kb, store, docs, {"ref": "@s", "kind": "document", "label": {"ru": "x"},
                                      "bib": {**ARTICLE, "DOI": "10.1038/171737a0"}}, agent=PERSON)
    stays = stays.records[0]["record_id"]
    note, card, _ = setup(kb, store, docs)
    card = card.removeprefix("atm:")
    assert kb.execute("SELECT status FROM atom WHERE id = %s", (card,)).fetchone()[0] != "superseded"
    merges.merge(kb, stays, card, agent=PERSON)
    assert [str(c) for c in reference_list.cards_of_records(kb, [note.removeprefix("atm:")])] == [str(stays)]
