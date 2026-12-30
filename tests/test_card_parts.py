"""Несколько работ в одном файле и несколько файлов одной работы (литература 6.10, lit-19): П5.21, П6.23 и «Ещё файл»
через службу. Тесты идут только в CI."""
import pymupdf

from amemo import cards, check, moved, places
from amemo.check import Proposal
from amemo.ids import uuid7
from test_service_write import PERSON, V1
from versions_support import cloud_crystal

pytest_plugins = ["test_service_write"]

# Latin letters: the built-in font of insert_text has no Cyrillic, such a page reads back as dots
TEXT = "A report on the wind load on the facade, file page {n}."


def collection(path, pages=10, title="Proceedings of the facade conference", other=None):
    """The title in the properties and in large letters on page 1: step 1 takes the largest text of the first page.
    other — {page: its text} for pages that say something else."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for n in range(1, pages + 1):
        page = doc.new_page()
        if n == 1:
            page.insert_text((72, 40), title, fontsize=16)
        page.insert_text((72, 72), (other or {}).get(n, TEXT.format(n=n)))
    doc.set_metadata({"title": title})
    doc.save(path)
    doc.close()
    return path


def test_p6_23_and_p5_21_another_document_makes_a_card_of_pages_and_a_quote_inside_gets_it(start, kb, store, docs,
                                                                                           tmp_path):
    client = start(person=True)
    added = client.post(f"{V1}/documents/add", json={"paths": [str(collection(tmp_path / "in" / "proc.pdf"))]})
    assert added.status_code == 200, added.text
    whole = added.json()["added"][0]["card"]
    made = client.post(f"{V1}/documents/{whole}/parts", json={"pages": "3-5"})
    assert made.status_code == 200, made.text
    part = made.json()["card"]
    card = client.get(f"{V1}/documents/{part}").json()
    assert card["bib"]["container-title"] == "Proceedings of the facade conference" and card["bib"]["type"] == "chapter"
    assert card["label"] == "proc, 3–5"
    row = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (part,)).fetchone()[0]
    assert row["sources"][0]["selectors"] == [{"type": "part", "value": "3-5"}]
    # тот же диапазон — та же карточка; диапазон за концом файла — отказ
    assert client.post(f"{V1}/documents/{whole}/parts", json={"pages": "3-5"}).json()["card"] == part
    assert client.post(f"{V1}/documents/{whole}/parts", json={"pages": "9-12"}).status_code == 422
    # П5.21: цитата внутри диапазона — карточка диапазона, вне — карточка файла
    src = row["sources"][0]
    notes = [{"ref": f"@n{p}", "kind": "note", "label": {"ru": f"Заметка {p}"},
              "summary_plain": {"ru": f"Доклад, страница {p}."},
              "sources": [{"object": src["object"], "object_version": src["object_version"], "digest": src["digest"],
                           "selectors": [{"type": "page", "value": str(p)}], "quote": TEXT.format(n=p)}]}
             for p in (4, 8)]
    result = check.submit(kb, store, docs, [Proposal("atom", n) for n in notes], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    held = [kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (r["record_id"],)).fetchone()[0]
            ["sources"][0].get("edition") for r in result.records]
    assert held == [f"atm:{part}", f"atm:{whole}"]
    # на блоке файла — «Страницы» каждой карточки
    obj = client.get(f"{V1}/objects/{src['object'][4:]}").json()
    assert {c["id"]: c["part"] for c in obj["cards"]} == {f"atm:{whole}": None, f"atm:{part}": "3-5"}


def test_a_card_made_from_a_doi_receives_its_file_later(start, tmp_path):
    """6.10, «Ещё файл» of a card without a file: the file joins it, and the card the machine made for the file goes."""
    client = start(person=True)
    card = client.post(f"{V1}/documents/add", json={"identifier": "10.1234/facade.7"}).json()["cards"][0]
    assert client.get(f"{V1}/documents/{card}").json()["files"] == []
    paths = {"paths": [str(collection(tmp_path / "in" / "late.pdf"))]}
    file = client.post(f"{V1}/documents/add", json=paths).json()["added"][0]
    got = client.post(f"{V1}/documents/{card}/files", json={"object": file["id"], "version": file["version"]})
    assert got.status_code == 200 and got.json() == {"added": True}, got.text
    view = client.get(f"{V1}/documents/{card}").json()
    assert [f["object"] for f in view["files"]] == [file["id"]] and view["bib"]["DOI"] == "10.1234/facade.7"
    rows = client.get(f"{V1}/documents").json()["items"]
    assert [r["card"] for r in rows if r["object"] == file["id"]] == [card]


def test_two_whole_cards_of_one_file_get_pages_of_their_own_and_the_list_names_the_file_left_out(
        start, kb, store, docs, tmp_path):
    """6.10: two entries of a list of references with one PDF. No holder is guessed, the list says what is absent from
    it, and «Страницы» of a card gives that card its range."""
    client = start(person=True)
    added = client.post(f"{V1}/documents/add", json={"paths": [str(collection(tmp_path / "in" / "proc.pdf"))]})
    first = added.json()["added"][0]["card"]
    src = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (first,)).fetchone()[0]["sources"][0]
    own = {k: src[k] for k in ("object", "object_version", "digest")}
    paper = {"ref": "@c", "kind": "document", "label": {"en": "x"}, "sources": [own],
             "bib": {"type": "paper-conference", "title": "Second paper"}}
    quoted = {"ref": "@n", "kind": "note", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Доклад, страница 4."},
              "sources": [{**own, "selectors": [{"type": "page", "value": "4"}], "quote": TEXT.format(n=4)}]}
    ids = []
    for body in (paper, quoted):
        result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON)
        assert result.state == "approved", result.report["issues"]
        ids.append(str(result.records[0]["record_id"]))
    second, note = ids
    held = "SELECT payload FROM atom_current WHERE atom_id = %s"
    assert kb.execute(held, (note,)).fetchone()[0]["sources"][0].get("edition") is None
    listed = client.post(f"{V1}/references/list", json={"refs": [f"atm:{note}"]}).json()
    assert listed["lines"] == [] and listed["left"] == ["proc.pdf"]

    # the range is the card's own: no new card, the other one keeps the rest of the file
    url = f"{V1}/documents/{second}/parts"
    assert client.post(url, json={"pages": "9-12", "object": src["object"], "own": True}).status_code == 422
    assert client.post(url, json={"pages": "3-5", "object": src["object"], "own": "yes"}).status_code == 422
    made = client.post(url, json={"pages": "3-5", "object": src["object"], "own": True})
    assert made.status_code == 200 and made.json() == {"card": second}, made.text
    assert kb.execute(held, (second,)).fetchone()[0]["bib"]["title"] == "Second paper"
    obj = client.get(f"{V1}/objects/{src['object'][4:]}").json()
    assert {c["id"]: c["part"] for c in obj["cards"]} == {f"atm:{first}": None, f"atm:{second}": "3-5"}
    # a card of pages gives no part of itself
    assert client.post(url, json={"pages": "3-4", "object": src["object"], "own": True}).status_code == 422
    assert cards.holder(kb, src["object"][4:], src["object_version"], 4) == f"atm:{second}"
    assert cards.holder(kb, src["object"][4:], src["object_version"], 8) == f"atm:{first}"

    # a card of a cloud crystal is marked: the page showed it buttons that ended in 404
    assert not [c for c in obj["cards"] if "cloud" in c]
    lab = cloud_crystal(kb)
    kb.execute("UPDATE atom SET crystal = %s WHERE id = %s", (lab, first))
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role) VALUES (%s, 'lab', 'https://team.example', "
               "'amt_x', %s, 'member')", (uuid7(), lab))
    obj = client.get(f"{V1}/objects/{src['object'][4:]}").json()
    assert {c["id"]: c.get("cloud") for c in obj["cards"]} == {f"atm:{first}": True, f"atm:{second}": None}
    assert client.post(f"{V1}/documents/{first}/parts", json={"pages": "3-5"}).status_code == 404


def test_another_file_adds_a_known_file_to_the_card_once(start, tmp_path):
    client = start(person=True)
    first = client.post(f"{V1}/documents/add", json={"paths": [str(collection(tmp_path / "in" / "scan.pdf"))]})
    card = first.json()["added"][0]["card"]
    other = collection(tmp_path / "in" / "text.pdf", pages=9, title="Text PDF")
    object_id = client.post(f"{V1}/documents/add", json={"paths": [str(other)]}).json()["added"][0]["id"]
    added = client.post(f"{V1}/documents/{card}/files", json={"object": object_id})
    assert added.status_code == 200 and added.json() == {"added": True}, added.text
    assert len(client.get(f"{V1}/documents/{card}").json()["files"]) == 2
    assert client.post(f"{V1}/documents/{card}/files", json={"object": object_id}).json() == {"added": False}
    assert client.post(f"{V1}/documents/{card}/files", json={"path": str(other)}).status_code == 422
    # read-5 pages-1: two files — a range without the file is refused; with it, the range is of that file
    assert client.post(f"{V1}/documents/{card}/parts", json={"pages": "2-3"}).status_code == 422
    made = client.post(f"{V1}/documents/{card}/parts", json={"pages": "2-3", "object": object_id})
    assert made.status_code == 200, made.text
    files = client.get(f"{V1}/documents/{made.json()['card']}").json()["files"]
    assert [f["object"].removeprefix("obj:") for f in files] == [object_id.removeprefix("obj:")]


def test_a_card_goes_on_with_its_file_changed_at_its_place(start, kb, store, docs, tmp_path, monkeypatch):
    """The card kept the fingerprint of the file it was made from: after an edit of the PDF the list said «Не найден»
    and «Страницы» counted the pages of the old one. The file of a card is the file at its place now; only a record
    that quotes the file is asked about the change."""
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # the folder of the tests itself is a temporary one
    client = start(person=True)
    file = collection(tmp_path / "in" / "proc.pdf")
    first = file.read_bytes()
    card = client.post(f"{V1}/documents/add", json={"paths": [str(file)]}).json()["added"][0]["card"]
    payload = "SELECT payload FROM atom_current WHERE atom_id = %s"
    src = kb.execute(payload, (card,)).fetchone()[0]["sources"][0]

    def note(page, **source):
        return {"ref": f"@n{page}", "kind": "note", "label": {"ru": f"Заметка {page}"},
                "summary_plain": {"ru": f"Доклад, страница {page}."},
                "sources": [{**source, "selectors": [{"type": "page", "value": str(page)}],
                             "quote": TEXT.format(n=page)}]}
    quoted = note(4, **{k: src[k] for k in ("object", "object_version", "digest")})
    result = check.submit(kb, store, docs, [Proposal("atom", quoted)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]

    def shown():
        [row] = [r for r in client.get(f"{V1}/documents").json()["items"] if r["card"] == card]
        [own] = client.get(f"{V1}/documents/{card}").json()["files"]
        assert (own["version"], own["size"], own["state"]) == (row["version"], row["size"], row["state"])
        return row["version"], row["size"], row["state"]
    collection(file, pages=12, other={4: "The quoted page was written anew."})
    assert moved.check_all(kb, store, agent=PERSON) == {"not_found": 0, "changed": 1}
    assert shown() == (2, file.stat().st_size, "in_place")
    asked = kb.execute("SELECT r.atom_id::text FROM review_item i JOIN atom_revision r ON r.id = i.atom_revision_id "
                       "WHERE i.reason = 'source_changed'").fetchall()
    assert asked == [(str(result.records[0]["record_id"]),)]
    # pages that only the file of now has, and a new quote by the label of the card
    made = client.post(f"{V1}/documents/{card}/parts", json={"pages": "11-12"})
    assert made.status_code == 200, made.text
    part = kb.execute(payload, (made.json()["card"],)).fetchone()[0]["sources"][0]
    assert part["object_version"] == 2 and part["digest"] != src["digest"]
    key = kb.execute("SELECT key FROM cite_key WHERE atom_id = %s AND main", (card,)).fetchone()[0]
    result = check.submit(kb, store, docs, [Proposal("atom", note(12, identifier=f"bib:{key}"))], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    assert kb.execute(payload, (result.records[0]["record_id"],)).fetchone()[0]["sources"][0]["object_version"] == 2
    # the file is gone: the list says so; the earlier bytes put back are the file again
    file.unlink()
    assert shown()[2] == "not_found"
    file.write_bytes(first)
    assert moved.check_all(kb, store, agent=PERSON) == {"not_found": 0, "changed": 0}
    assert shown() == (1, len(first), "in_place")
    collection(file, pages=11)
    assert moved.check_all(kb, store, agent=PERSON) == {"not_found": 0, "changed": 1}
    remote = uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'team', 'https://team.example', 'amt_x')",
               (remote,))
    # an own file that was published still goes on; a file of a cloud crystal stays the version its card names
    kb.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'local')",
               (src["object"][4:], remote))
    assert cards.present(kb, src["object"][4:], 1)[0] == 3
    kb.execute("UPDATE sync_object SET origin = 'pulled'")
    assert cards.present(kb, src["object"][4:], 1) == (1, src["digest"])
