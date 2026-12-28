"""POST /pictures: чей адрес картинки, тот и решает, ждёт ли она нажатия (amemo/pictures.py, by_hand). Сайт здесь —
подмена pictures.fetch: сам он проверен в tests/test_pictures.py. Настоящая база (PostgreSQL 18)."""
import os
import uuid
from types import SimpleNamespace

import pytest

import contract
from amemo import limits, objects, pictures, records, review
from amemo.records import Item
from test_service_write import BOT, PERSON, V1, batch, post_submit, problem, resolve

pytest_plugins = ["test_service_write", "test_team_service"]    # фикстуры kb, start, world, server_

PATH = "/pictures"
PNG = b"\x89PNG\r\n\x1a\n" + b"plan"
MINE = "https://example.org/shore.png"
ASKED = "https://example.org/plan.png?q=%D0%BC%D0%B0%D1%87%D1%82%D0%B0"


@pytest.fixture
def asked(monkeypatch):
    """Адреса, за которыми служба пошла на сайт."""
    seen = []

    def fetch(url, *, context=None):
        seen.append(url)
        if url.endswith("lost.png"):
            raise pictures.PictureError("nobody answers")
        return PNG
    monkeypatch.setattr(pictures, "fetch", fetch)
    return seen


def note(text: str) -> dict:
    return {"kind": "note", "label": {"ru": "Причал"}, "summary_plain": {"ru": "Причал."}, "basis": "author",
            "body": {"ru": text}}


def look(client, *urls, **body) -> list[str]:
    """Состояние каждого адреса, по порядку."""
    body = {"urls": list(urls), **body}
    contract.check_request(body, PATH, "post")
    items = contract.check(client.post(f"{V1}{PATH}", json=body), PATH, "post")["items"]
    assert [x["url"] for x in items] == list(urls) and all((x["state"] == "here") == bool(x["src"]) for x in items)
    return [x["state"] for x in items]


def typed(client, text: str, **over) -> str:
    """Человек записал текст в редакторе; ссылка на запись."""
    body = batch(note(text))
    body["proposals"][0].update(over)
    return contract.check(post_submit(client, body), "/submit", "post")["records"][0]["ref"]


def put(kb, text: str, agent: str = BOT, record_id=None) -> records.Revision:
    return records.commit(kb, [Item("atom", note(text), record_id, status="needs_review")], agent=agent).revisions[0]


def signed_by_the_person(kb, rev: records.Revision) -> None:
    assert kb.execute("INSERT INTO revision_signature (revision, person, role, signed, sig, fits) "
                      "SELECT %s, uid, 'author', 'text', 'sig'::bytea, true FROM person WHERE agent = %s",
                      (rev.revision_id, PERSON)).rowcount == 1


def test_an_address_typed_by_the_person_is_drawn_at_once_and_a_second_reading_asks_nobody(start, asked):
    client = start(person=True)
    ref = typed(client, f"![Берег]({MINE})")
    assert look(client, MINE, ref=ref) == ["here"] and asked == [MINE]
    assert look(client, MINE, ref=ref) == ["here"] and asked == [MINE]
    got = client.get(f"{V1}/pictures/{pictures.name_of(MINE)}")
    assert contract.check(got, "/pictures/{id}") == PNG and got.headers["content-type"] == "image/png"
    assert got.headers["x-content-type-options"] == "nosniff" and got.headers["content-security-policy"] == "sandbox"
    assert "immutable" in got.headers["cache-control"]
    problem(client.get(f"{V1}/pictures/{'0' * 64}"), 404, "not_found", "/pictures/{id}")


def test_an_address_of_a_program_waits_for_a_press_also_in_a_text_the_person_accepted_and_edited(start, kb, asked):
    client = start(person=True)
    rev = put(kb, f"![План]({ASKED})")
    ref = f"atm:{rev.record_id}"
    with kb.transaction():
        item = review.insert_item(kb, "atom", rev.record_id, rev.revision_id, "semantic", changeset_id=None,
                                  details={}, agent=BOT, at=records._now())["id"]
    assert look(client, ASKED, ref=ref) == ["ask"]
    assert resolve(client, item, outcome="confirmed").status_code == 200
    typed(client, f"![План]({ASKED})\n\n![Берег]({MINE})", record_id=str(rev.record_id), base_revision=1)
    assert look(client, ASKED, MINE, ref=ref, typed=[ASKED]) == ["ask", "here"] and asked == [MINE]
    assert look(client, ASKED, ref=ref, load=True) == ["here"] and asked == [MINE, ASKED]
    # копия здесь и есть разрешение: и там, где запись не своя
    assert look(client, ASKED) == ["here"] and asked == [MINE, ASKED]


def test_an_address_of_a_pasted_piece_waits_and_one_typed_beside_it_does_not(start, kb, asked):
    client, piece = start(person=True), f"Из письма.\n![План]({ASKED})"

    def write(before: str):
        """Запись: набранное before, под ним вставленный кусок."""
        body = batch(note(f"{before}\n\n{piece}"), pasted=[[len(before) + 2, len(before) + 2 + len(piece)]])
        made = contract.check(post_submit(client, body), "/submit", "post")["records"][0]
        return made["ref"], SimpleNamespace(revision_id=uuid.UUID(made["revision_id"]))
    ref, rev = write(f"![Берег]({MINE})")
    assert look(client, MINE, ASKED, ref=ref) == ["here", "ask"] and asked == [MINE]
    signed_by_the_person(kb, rev)                               # подпись стоит под всей правкой, и под вставленным
    assert look(client, ASKED, ref=ref) == ["ask"]
    assert look(client, ASKED, ref=write(f"Причал. ![План]({ASKED})")[0]) == ["here"]


def test_a_typed_text_is_drawn_before_it_is_saved_and_nothing_else_is(start, kb, asked):
    client = start(person=True)
    rev = put(kb, f"![]({ASKED}) ![](http://example.org/a.png)", agent=PERSON)    # не рукой: импорт, объединение
    ref = f"atm:{rev.record_id}"
    far, new, plain = "https://example.org/far.png", "https://example.org/new.png", "http://example.org/a.png"
    assert look(client, ASKED, far, new, plain, ref=ref, typed=[new]) == ["ask", "ask", "here", "failed"]
    assert look(client, far, typed=[far]) == ["ask"]                            # записи здесь нет
    assert asked == [new]
    # тот же текст со своей подписью автора: записан на другом компьютере
    signed_by_the_person(kb, rev)
    assert look(client, ASKED, ref=ref) == ["here"]


def test_an_address_waits_when_the_version_before_it_did_not_come(start, kb, asked):
    """Обмен приносит нынешнюю версию, подборка — показанную: своя подпись стоит под всей правкой, а адрес в ней мог
    быть от программы, чьей версии здесь нет."""
    client = start(person=True)
    first = put(kb, "Причал стоит.", agent=PERSON)
    rev = put(kb, f"![]({ASKED})", agent=PERSON, record_id=first.record_id)
    signed_by_the_person(kb, rev)
    for change, state in (("n = 3", "ask"), ("n = 2, parents = ARRAY[gen_random_uuid()]", "ask"),
                          ("parents = NULL", "here")):
        with kb.transaction():
            kb.execute("SET LOCAL session_replication_role = replica")
            kb.execute(f"UPDATE atom_revision SET {change} WHERE id = %s", (rev.revision_id,))
        assert look(client, ASKED, ref=f"atm:{rev.record_id}") == [state], change


def test_a_picture_that_did_not_open_is_asked_again_only_by_a_press(start, asked):
    client = start(person=True)
    lost = "https://example.org/lost.png"
    assert look(client, lost, load=True) == ["failed"]
    assert look(client, lost) == ["ask"] and asked == [lost]
    many = client.post(f"{V1}{PATH}", json={"urls": [lost] * (limits.PICTURES_AT_ONCE + 1)})
    problem(many, 400, "bad_request", PATH, "post")
    program = client.post(f"{V1}{PATH}", json={"urls": [lost], "load": True}, headers={"X-Amemo-Agent": BOT})
    problem(program, 403, "person_required", PATH, "post")


def test_a_copy_that_does_not_open_is_taken_again_by_a_press_and_stands_till_then(start, asked):
    client, lost = start(person=True), "https://example.org/lost.png"

    def press(url, *broken) -> str:
        assert look(client, url, load=True, broken=list(broken)) == ["here"]
        return client.post(f"{V1}{PATH}", json={"urls": [url]}).json()["items"][0]["src"]
    press(MINE)
    os.utime(pictures.file_of(pictures.name_of(MINE))[0], (1, 1))              # взята давно
    first = press(MINE)
    assert press(MINE) == first and asked == [MINE]                             # второе окно: сайт не спрошен
    again = press(MINE, MINE)
    assert again != first and asked == [MINE, MINE]                             # другой адрес: не из памяти браузера
    assert contract.check(client.get(again), "/pictures/{id}") == PNG
    pictures._save(lost, PNG)
    src = press(lost)
    assert press(lost, lost) == src and asked[2:] == [lost]                     # сайт молчит: прежняя копия стоит


def test_a_picture_of_the_own_documents_is_its_current_version(start, kb, docs, asked):
    client = start(person=True)
    for data in (PNG, PNG + b" 2"):
        (docs / "план.png").write_bytes(data)
        plan = objects.ingest(kb, client.app.state.store, docs, "план.png", agent=PERSON)
    text = objects.ingest(kb, client.app.state.store, docs, "Заметки/узел.md", agent=PERSON)
    nowhere = "obj:0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b"
    urls = [plan.ref, text.ref, nowhere, "obj:plan"]
    items = client.post(f"{V1}{PATH}", json={"urls": urls}).json()["items"]
    src = f"{V1}/objects/{plan.object_id}/versions/2/content?now=1"
    assert plan.n == 2 and [(x["state"], x["src"]) for x in items] == [("here", src)] + [("failed", None)] * 3
    assert client.get(src).content == PNG + b" 2" and asked == []


def test_a_reader_of_a_cloud_crystal_presses_and_a_program_does_not(server_, world, kb, asked):
    client, ref = server_(), f"atm:{put(kb, f'![План]({ASKED})').record_id}"
    key = {"Authorization": f"Bearer {world['reader']['token']}"}
    states = [client.post(f"{V1}{PATH}", json={"urls": [ASKED], "ref": ref, "load": load},
                          headers=key).json()["items"][0]["state"] for load in (False, True)]
    assert states == ["ask", "here"] and asked == [ASKED]
    assert client.post(f"{V1}{PATH}", json={"urls": [ASKED]},
                       headers={**key, "X-Amemo-Agent": BOT}).status_code == 403
