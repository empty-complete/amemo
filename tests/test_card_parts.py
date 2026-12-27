"""Несколько работ в одном файле и несколько файлов одной работы (литература 6.10, lit-19): П5.21, П6.23 и «Ещё файл»
через службу. Тесты идут только в CI."""
import pymupdf

from amemo import check
from amemo.check import Proposal
from test_service_write import PERSON, V1

pytest_plugins = ["test_service_write"]

# Latin letters: the built-in font of insert_text has no Cyrillic, such a page reads back as dots
TEXT = "A report on the wind load on the facade, file page {n}."


def collection(path, pages=10, title="Proceedings of the facade conference"):
    """The title in the properties and in large letters on page 1: step 1 takes the largest text of the first page."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for n in range(1, pages + 1):
        page = doc.new_page()
        if n == 1:
            page.insert_text((72, 40), title, fontsize=16)
        page.insert_text((72, 72), TEXT.format(n=n))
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
