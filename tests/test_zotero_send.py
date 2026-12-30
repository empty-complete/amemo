"""«Отправить» в Zotero (литература, lit-37; спецификация 9.6): правило «Уже есть» и П2.4 — без базы; П9.10,
П9.20–П9.22, П9.25, П9.28 против поддельного Zotero — тесты с базой идут только в CI."""
import ast
import hashlib
from pathlib import Path

import pytest

import fake_zotero
from amemo import check, held, objects
from amemo.check import Proposal
from amemo.zotero import client, read, send
from amemo.zotero.client import WriteError
from amemo.zotero.read import ReadError
from test_service_write import PERSON

pytest_plugins = ["test_service_write", "test_zotero_files"]

ROOT = Path(__file__).resolve().parents[1]
CHAPTER = {"type": "chapter", "ISBN": "978-0-00-000000-2", "container-title": "Сборник условных статей",
           "language": "ru"}


# --- без базы ---

def test_p9_10_two_chapters_of_one_isbn_are_not_the_same_work_and_a_book_is():
    one, two = {**CHAPTER, "title": "Глава о кронштейнах"}, {**CHAPTER, "title": "Глава об анкерах"}
    assert not send.there(one, two)
    book = {"type": "book", "ISBN": "978-0-00-000000-2", "title": "Сборник"}
    assert send.there(book, {**book, "ISBN": "0-00-000000-2", "title": "Сборник условных статей"})
    assert send.there({"type": "article-journal", "DOI": "10.1/A"}, {"type": "document", "DOI": "10.1/a"})
    same = {"title": "Ветер", "issued": {"date-parts": [[2020]]}, "author": [{"family": "Иванов"}]}
    assert send.there({**same, "type": "report"}, {**same, "type": "thesis"})       # название, год, первая фамилия
    assert not send.there({**same, "type": "report"}, {**same, "type": "thesis", "author": [{"family": "Петров"}]})


def test_p2_4_only_send_writes_to_zotero_and_never_with_put_patch_or_delete():
    callers = set()
    for path in (ROOT / "amemo").rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute) and node.attr in ("authorize", "create", "upload") and \
                    isinstance(node.value, ast.Name) and node.value.id == "client":
                callers.add(path.relative_to(ROOT).as_posix())
            if isinstance(node, ast.Constant) and node.value in ("PUT", "PATCH", "DELETE") and \
                    "zotero" in path.parts:
                pytest.fail(f"{path}: {node.value} to Zotero")
    assert callers == {"amemo/zotero/send.py"}


def test_the_window_of_permission_is_asked_as_documented_and_waited_for(tmp_path):
    """together-send-7: the request had an empty body, no Zotero-Server-ID and the common 10 seconds, though its
    answer comes only after the person presses in Zotero's window."""
    with fake_zotero.serve(tmp_path) as zotero, zotero.sending():
        grant = client.authorize(server_id=zotero.server_id, base=zotero.base)
        assert len(grant.key) == 32
        asked = zotero.seen("POST", "/api/local/authorize")[-1]
        assert asked.headers["zotero-server-id"] == zotero.server_id
        assert b'"appName"' in asked.body
    assert client.WINDOW >= 120


def test_a_spent_one_time_key_answers_401_and_reads_as_a_spent_key(tmp_path):
    """The local API page: a write with a spent or unknown key gets 401, and the client must authorize again;
    amemo knew only 403, so a spent key ended «Отправить» instead of opening the window again."""
    with fake_zotero.serve(tmp_path) as zotero, zotero.sending():
        grant = client.authorize(server_id=zotero.server_id, base=zotero.base)
        item = {"key": "Z2Z3Z4Z5", "itemType": "book", "title": "Probe"}
        client.create([item], grant=grant, server_id=zotero.server_id, version=zotero.version, base=zotero.base)
        with pytest.raises(WriteError) as spent:
            client.create([{**item, "key": "Z6Z7Z8Z9"}], grant=grant, server_id=zotero.server_id,
                          version=zotero.version, base=zotero.base)
    assert (spent.value.kind, spent.value.status) == ("key", 401)


def test_zotero_10_0_5_is_too_old_to_send():
    assert not send._version_ok("10.0.5") and send._version_ok("10.0.6") and send._version_ok("11.0")
    assert not send._version_ok(None)


# --- с базой ---

def ready(kb, store, docs, zotero):
    read.set_settings(kb, {"enabled": True, "whole": True})
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)


def card(kb, store, docs, bib, *, file: Path | None = None):
    body = {"ref": "@c", "kind": "document", "label": {"ru": bib.get("title", "Документ")}, "bib": bib}
    if file is not None:
        version = objects.add_file(kb, store, file, agent=PERSON).version
        body["sources"] = [{"object": version.ref, "object_version": version.n, "digest": version.digest}]
    result = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON)
    assert result.state == "approved", result.report["issues"]
    return result.records[0]["record_id"]


def pdf(docs, name, text) -> Path:
    path = docs / name
    fake_zotero._pdf(path, [text])
    return path


def created(zotero, title) -> list:
    return [i for i in zotero.library["items"] if i["data"].get("title") == title]


def posts(zotero, tail) -> int:
    return sum(1 for r in zotero.requests if r.method == "POST" and r.path.endswith(tail))


def test_p9_10_send_creates_skips_what_is_there_and_two_chapters_stay_apart(kb, store, docs, zotero):
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "article-journal", "title": "Ветровая нагрузка на витраж", "language": "ru"})
    card(kb, store, docs, {**CHAPTER, "title": "Глава о кронштейнах"})
    card(kb, store, docs, {**CHAPTER, "title": "Глава об анкерах"})
    card(kb, store, docs, {"type": "book", "title": "Stone and Glass: A Field Guide", "language": "en"})
    zotero.requests.clear()
    got = send.preview(kb, store, base=zotero.base)
    assert (got["create"], got["there"]) == (3, 5)                     # 4 карточки из Zotero и та же книга
    assert posts(zotero, "/items") == 0
    zotero.window = "allow"
    with zotero.sending():
        result = send.send(kb, store, files="none", base=zotero.base)
    assert (result["created"], result["there"]) == (3, 5)
    one, two = created(zotero, "Глава о кронштейнах"), created(zotero, "Глава об анкерах")
    assert len(one) == len(two) == 1 and one[0]["data"]["itemType"] == "bookSection"
    assert not one[0]["data"].get("relations") and not two[0]["data"].get("relations")
    with zotero.sending():
        again = send.send(kb, store, files="none", base=zotero.base)
    assert (again["created"], again["there"]) == (0, 8)
    assert zotero.violations == []


def test_p9_20_with_files_the_file_lies_in_zotero_and_the_document_gets_a_zotero_place(kb, store, docs, zotero):
    ready(kb, store, docs, zotero)
    path = pdf(docs, "own report.pdf", "Own report of the facade test.")
    before = path.read_bytes()
    card(kb, store, docs, {"type": "report", "title": "Own report of the facade test"}, file=path)
    zotero.window = "always"
    with zotero.sending():
        result = send.send(kb, store, files="stored", base=zotero.base)
    assert (result["created"], result["not_sent"], result["remember"]) == (1, 0, True)
    [parent] = created(zotero, "Own report of the facade test")
    [attachment] = [i for i in zotero.library["items"] if i["data"].get("parentItem") == parent["key"]]
    stored = zotero.root / "storage" / attachment["key"] / "own report.pdf"
    assert stored.read_bytes() == before and attachment["data"]["md5"] == hashlib.md5(before).hexdigest()
    assert kb.execute("SELECT 1 FROM object_place WHERE kind = 'zotero' AND value = %s AND gone_at IS NULL",
                      (f"user/{attachment['key']}",)).fetchone()
    assert path.read_bytes() == before                                   # исходный файл не тронут


def test_p9_21_a_one_time_permission_creates_only_items_and_send_files_writes_nothing(kb, store, docs, zotero):
    ready(kb, store, docs, zotero)
    path = pdf(docs, "once.pdf", "A file for a one time permission.")
    card(kb, store, docs, {"type": "report", "title": "A file for a one time permission"}, file=path)
    zotero.window = "allow"
    with zotero.sending():
        result = send.send(kb, store, files="stored", base=zotero.base)
    assert (result["created"], result["not_sent"], result["remember"]) == (1, 1, False)
    [parent] = created(zotero, "A file for a one time permission")
    assert not [i for i in zotero.library["items"] if i["data"].get("parentItem") == parent["key"]]   # пустых нет
    zotero.requests.clear()
    with zotero.sending():
        again = send.files(kb, store, mode="stored", base=zotero.base)
    assert (again["not_sent"], again["remember"]) == (1, False)
    assert send.preview(kb, store, base=zotero.base)["remember"] is False   # окно снова: «Передать файлы» нет
    assert posts(zotero, "/items") == 0 and posts(zotero, "/file") == 0      # с ключом на один раз — ничего
    zotero.window = "always"
    with zotero.sending():
        done = send.files(kb, store, mode="stored", base=zotero.base)
    assert (done["not_sent"], done["remember"]) == (0, True)
    assert [i for i in zotero.library["items"] if i["data"].get("parentItem") == parent["key"]]


def test_p9_22_a_broken_connection_after_creation_creates_nothing_twice(kb, store, docs, zotero):
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "Report sent over a bad line"})
    zotero.window, zotero.break_after_create = "always", True
    with pytest.raises(client.ZoteroError):
        with zotero.sending():
            send.send(kb, store, files="none", base=zotero.base)
    zotero.break_after_create = False
    zotero.requests.clear()
    with zotero.sending():
        send.send(kb, store, files="none", base=zotero.base)
    assert len(created(zotero, "Report sent over a bad line")) == 1
    assert posts(zotero, "/items") == 0


def test_p9_25_zotero_10_0_5_reads_but_does_not_send(kb, store, docs, zotero):
    ready(kb, store, docs, zotero)
    zotero.zotero_version = "10.0.5"
    with pytest.raises(ReadError) as e:
        send.preview(kb, store, base=zotero.base)
    assert e.value.code == "zotero_update"


def test_p9_28_refusals_of_zotero(kb, store, docs, zotero, monkeypatch):
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "Report for the refusals"})
    zotero.window = "always"
    real = client.create
    calls = []

    def changed_once(objects_, **kw):                     # 412 с прежним id — указатель заново, потом запись
        calls.append(1)
        if len(calls) == 1:
            raise WriteError("changed", status=412)
        return real(objects_, **kw)
    monkeypatch.setattr(client, "create", changed_once)
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] == 1
    card(kb, store, docs, {"type": "report", "title": "Report for another Zotero"})

    def other(objects_, **kw):
        raise WriteError("other_zotero", status=412, server_id="another")
    monkeypatch.setattr(client, "create", other)
    with pytest.raises(ReadError) as e:
        with zotero.sending():
            send.send(kb, store, files="none", base=zotero.base)
    assert e.value.code == "zotero_other"
    monkeypatch.setattr(client, "create", real)
    zotero.windows_per_minute = 0
    zotero.requests.clear()
    with pytest.raises(ReadError) as e:
        with zotero.sending():
            send.send(kb, store, files="none", base=zotero.base)
    assert e.value.code == "zotero_wait" and posts(zotero, "local/authorize") == 1     # без повтора
    zotero.windows_per_minute = 5
    spent = []

    def spent_once(objects_, **kw):                       # ключ погас — новый запрос разрешения
        spent.append(1)
        if len(spent) == 1:
            raise WriteError("key", status=403)
        return real(objects_, **kw)
    monkeypatch.setattr(client, "create", spent_once)
    zotero._windows.clear()
    zotero.requests.clear()
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] == 1
    assert posts(zotero, "local/authorize") == 2


def test_a_retired_card_is_not_sent(kb, store, docs, zotero):
    """together-send-6: «Отправить» read every card, also those the person had removed (deprecated)."""
    ready(kb, store, docs, zotero)
    gone = card(kb, store, docs, {"type": "report", "title": "A card the person removed"})
    kb.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (gone,))
    assert all(str(atom) != str(gone) for atom, _ in send._cards(kb, None))


def test_a_file_chosen_as_a_link_is_not_uploaded_by_send_files_later(kb, store, docs, zotero):
    """together-send-6: a file whose link could not be made stayed «asked», and a later «Передать файлы» uploaded it
    although «Ссылками» was chosen."""
    ready(kb, store, docs, zotero)
    atom = card(kb, store, docs, {"type": "report", "title": "A file meant as a link"},
                file=pdf(docs, "link.pdf", "A file meant as a link."))
    zotero.window = "always"
    with zotero.sending():
        result = send.send(kb, store, files="linked", base=zotero.base)
    assert result["not_linked"] == 1                                      # no Windows path here
    assert kb.execute("SELECT file FROM zotero_sent WHERE atom_id = %s", (atom,)).fetchone()[0] == "none"


def test_a_file_that_is_not_here_is_counted_as_not_sent_and_the_items_are_created(kb, store, docs, zotero):
    """r8 web-service: objects.locate raised NotHere for a card whose file was gone, and «Создать» answered 500."""
    ready(kb, store, docs, zotero)
    path = pdf(docs, "gone.pdf", "A file that left its folder.")
    card(kb, store, docs, {"type": "report", "title": "A file that left its folder"}, file=path)
    path.unlink()
    zotero.window = "always"
    with zotero.sending():
        result = send.send(kb, store, files="stored", base=zotero.base)
    assert (result["created"], result["not_sent"]) == (1, 1)
    with zotero.sending():
        assert send.files(kb, store, mode="stored", base=zotero.base)["not_sent"] == 1


def test_send_files_uploads_again_into_the_attachment_that_is_there(kb, store, docs, zotero):
    """together-send-6: after a failed upload «Передать файлы» created the same attachment key again, Zotero
    refused it, and the file could never go."""
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "A file whose upload failed"},
         file=pdf(docs, "failed.pdf", "A file whose upload failed."))
    zotero.window, zotero.wrong_md5 = "always", True
    with zotero.sending():
        assert send.send(kb, store, files="stored", base=zotero.base)["not_sent"] == 1
    zotero.wrong_md5 = False
    with zotero.sending():
        assert send.files(kb, store, mode="stored", base=zotero.base)["not_sent"] == 0


def test_p9_24_held_bytes_are_let_go_only_after_the_md5_of_zotero_matches(kb, store, docs, zotero, tmp_path,
                                                                          monkeypatch):
    """A file dragged into the window has no place: its bytes are held «Без места». Once Zotero has the same bytes, the
    file has a place, and «Где лежат файлы?» no longer asks about it."""
    monkeypatch.setattr(held, "_ROOT", [tmp_path / "state"])
    ready(kb, store, docs, zotero)
    part = tmp_path / "dropped.part"
    fake_zotero._pdf(part, ["A report dragged into the window."])
    data = part.read_bytes()
    got = held.take(kb, store, part, "dragged report.pdf", source="drop", agent=PERSON)
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    assert got["state"] == "no_place" and held.waiting(kb) == (1, len(data))
    body = {"ref": "@c", "kind": "document", "label": {"en": "A report dragged into the window"},
            "bib": {"type": "report", "title": "A report dragged into the window"},
            "sources": [{"object": f"obj:{got['id']}", "object_version": got["version"], "digest": digest}]}
    made = check.submit(kb, store, docs, [Proposal("atom", body)], agent=PERSON)
    assert made.state == "approved", made.report["issues"]
    zotero.window, zotero.wrong_md5 = "always", True
    with zotero.sending():
        assert send.send(kb, store, files="stored", base=zotero.base)["not_sent"] == 1
    assert held.waiting(kb) == (1, len(data)) and held.file_of(digest).read_bytes() == data      # another md5: kept
    zotero.wrong_md5 = False
    with zotero.sending():
        assert send.files(kb, store, mode="stored", base=zotero.base)["not_sent"] == 0
    assert held.waiting(kb) == (0, 0) and held.file_of(digest) is None
    assert objects.locate(kb, store, got["id"], got["version"]).read_bytes() == data              # read in Zotero


def test_a_second_sending_while_one_waits_for_the_window_is_refused(kb, store, docs, zotero):
    """repairs-docs-0: the window of permission waits up to 5 minutes; a second «Создать» from another page made every
    item twice. While one sending runs, another is refused with zotero_sending and writes nothing."""
    import psycopg

    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "A card sent once"})
    with psycopg.connect(kb.info.dsn, password=kb.info.password, autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(%s)", (send.SEND_LOCK,))     # the first sending waits for its window
        zotero.requests.clear()
        for run in (lambda: send.send(kb, store, files="none", base=zotero.base),
                    lambda: send.files(kb, store, mode="stored", base=zotero.base)):
            with pytest.raises(ReadError) as busy:
                run()
            assert busy.value.code == "zotero_sending"
        assert posts(zotero, "/authorize") == 0 and posts(zotero, "/items") == 0
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] == 1
    assert len(created(zotero, "A card sent once")) == 1


def test_files_cut_off_after_their_attachments_were_made_still_go(kb, store, docs, zotero):
    """repairs-docs-3: after an interrupted sending the rows stay «asked» with attachments that exist; «Передать
    файлы» posted the same keys again, Zotero refused them, and the files could never go. The preview counts them."""
    ready(kb, store, docs, zotero)
    atom = card(kb, store, docs, {"type": "report", "title": "A file cut off on its way"},
                file=pdf(docs, "cut.pdf", "A file cut off on its way."))
    zotero.window, zotero.wrong_md5 = "always", True
    with zotero.sending():
        assert send.send(kb, store, files="stored", base=zotero.base)["not_sent"] == 1
    kb.execute("UPDATE zotero_sent SET file = 'asked' WHERE atom_id = %s", (atom,))      # the service stopped here
    seen = send.preview(kb, store, base=zotero.base)
    assert (seen["waiting"], seen["remember"]) == (1, True)     # the window opened again has «Передать файлы»
    zotero.wrong_md5 = False
    with zotero.sending():
        assert send.files(kb, store, mode="stored", base=zotero.base)["not_sent"] == 0
    assert kb.execute("SELECT file FROM zotero_sent WHERE atom_id = %s", (atom,)).fetchone()[0] == "stored"
    # the permission of another Zotero says nothing about this one
    kb.execute("UPDATE meta SET value = '\"another\"' WHERE key = %s", (send.GRANT,))
    assert send.preview(kb, store, base=zotero.base)["remember"] is False


def test_cards_zotero_1_a_refresh_after_send_knows_the_items_amemo_made(kb, store, docs, zotero):
    """design 9.6: «Обновить» knows an item amemo created by zotero_sent; it made a second card for each one."""
    ready(kb, store, docs, zotero)
    card(kb, store, docs, {"type": "report", "title": "A report amemo sent to Zotero"})
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] == 1
    assert read.read(kb, store, docs, agent=PERSON, base=zotero.base)["new"] == 0
    assert kb.execute("SELECT count(*) FROM atom a JOIN atom_current c ON c.atom_id = a.id WHERE a.kind = 'document' "
                      "AND c.payload->'bib'->>'title' = %s", ("A report amemo sent to Zotero",)).fetchone()[0] == 1


def test_cards_programs_0_a_sent_cloud_card_does_not_stop_later_readings(kb, store, docs, zotero):
    """A colleague's cloud card without an own pair went to Zotero; «Обновить» took that cloud card as the item's card,
    and after a change in Zotero the write was refused by the sync guard: every later reading failed at that item."""
    from amemo.ids import uuid7
    from versions_support import SERVER, cloud_crystal, write
    ready(kb, store, docs, zotero)
    lab = cloud_crystal(kb)
    cloud = write(kb, {"ref": "@c", "kind": "document", "label": {"en": "A colleague's report"},
                       "bib": {"type": "report", "title": "A colleague's report"}}, crystal=lab, agent=SERVER)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, role) VALUES (%s, 'lab', 'https://team.example', "
               "'amt_x', %s, 'member')", (uuid7(), lab))
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] >= 1
    key = kb.execute("SELECT item_key FROM zotero_sent WHERE atom_id = %s", (cloud,)).fetchone()[0]

    def reading() -> dict:
        got = read.read(kb, store, docs, agent=PERSON, base=zotero.base)
        assert kb.execute("SELECT state FROM doc_job WHERE kind = 'zotero' ORDER BY started_at DESC LIMIT 1"
                          ).fetchone()[0] == "done"
        return got
    reading()
    own = kb.execute("SELECT atom_id FROM zotero_item WHERE item_key = %s AND attachment_key = ''", (key,)).fetchone()[0]
    assert own != cloud                                     # the item became an own card, as before the sent rows
    zotero.change(key, abstractNote="Filled in Zotero.")
    reading()
    assert kb.execute("SELECT payload->'bib'->>'abstract' FROM atom_current WHERE atom_id = %s",
                      (own,)).fetchone()[0] == "Filled in Zotero."
    # a row an older version left on the cloud card: the refused write is counted and the reading goes on
    kb.execute("UPDATE zotero_item SET atom_id = %s WHERE item_key = %s", (cloud, key))
    zotero.change(key, abstractNote="Changed again.")
    assert reading()["failed"] == 1
    assert reading()["failed"] == 0                         # the link version moved on


def test_cards_programs_5_changes_made_in_zotero_before_the_first_refresh_reach_the_card(kb, store, docs, zotero):
    """A sent item changed in Zotero before the first «Обновить» was taken as read: its version was stored and the
    card kept its empty fields. Only what differs from what amemo sent reaches the card, so a type the round trip
    loses (speech comes back as document) changes nothing."""
    ready(kb, store, docs, zotero)
    article = card(kb, store, docs, {"type": "article-journal", "title": "Glass fins under wind", "language": "en"})
    talk = card(kb, store, docs, {"type": "speech", "title": "A talk on anchors", "language": "en"})
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] >= 2
    key = kb.execute("SELECT item_key FROM zotero_sent WHERE atom_id = %s", (article,)).fetchone()[0]
    zotero.change(key, DOI="10.1234/fins.2021", abstractNote="Filled in Zotero.", title="Glass fins under wind load")
    before = {a: kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (a,)).fetchone()[0]
              for a in (article, talk)}
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    bib = kb.execute("SELECT payload->'bib' FROM atom_current WHERE atom_id = %s", (article,)).fetchone()[0]
    assert (bib["DOI"], bib["abstract"], bib["title"]) == ("10.1234/fins.2021", "Filled in Zotero.",
                                                           "Glass fins under wind")
    offered = [r[0] for r in kb.execute("SELECT fields FROM card_proposal WHERE atom_id = %s", (article,))]
    assert offered == [{"title": {"value": "Glass fins under wind load", "origin": "zotero"}}]
    assert kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (talk,)).fetchone()[0] == before[talk]
    assert kb.execute("SELECT count(*) FROM card_proposal WHERE atom_id = %s", (talk,)).fetchone()[0] == 0


def test_keys_cards_1_a_field_removed_in_amemo_after_sending_does_not_come_back(kb, store, docs, zotero):
    """The first «Обновить» after «Отправить» compared the unchanged item with the card as it is now, so a DOI the
    person removed after sending came back from Zotero."""
    import uuid
    from amemo import records
    ready(kb, store, docs, zotero)
    article = uuid.UUID(str(card(kb, store, docs, {"type": "article-journal", "title": "Brackets in the wind",
                                                   "language": "en", "DOI": "10.1234/wrong.1"})))
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="none", base=zotero.base)["created"] >= 1
    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (article,)).fetchone()[0]
    records.commit(kb, [records.Item("atom", {**body, "bib": {k: v for k, v in body["bib"].items() if k != "DOI"}},
                                     article)], agent=PERSON)
    n = kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (article,)).fetchone()[0]
    read.read(kb, store, docs, agent=PERSON, base=zotero.base)
    assert kb.execute("SELECT n, payload->'bib' ? 'DOI' FROM atom_current WHERE atom_id = %s",
                      (article,)).fetchone() == (n, False)
    assert kb.execute("SELECT count(*) FROM card_proposal WHERE atom_id = %s", (article,)).fetchone()[0] == 0


def test_cards_zotero_2_the_published_copy_of_a_card_does_not_go_as_a_second_item(kb, store, docs, zotero):
    """Publishing makes a second card in the cloud crystal; both went to Zotero, each with the file."""
    import uuid
    from versions_support import cloud_crystal, twin
    mine = uuid.UUID(str(card(kb, store, docs, {"type": "report", "title": "A report published to the cloud"})))
    copy = twin(kb, mine, cloud_crystal(kb))
    assert [a for a, _ in send._cards(kb, None) if a in (mine, copy)] == [mine]
    assert [a for a, _ in send._cards(kb, [copy])] == [mine]


def test_cards_zotero_4_the_window_of_one_card_acts_only_on_its_own_waiting_file(kb, store, docs, zotero):
    """«Без файлов» in the window of one card set every waiting file of the library to none."""
    ready(kb, store, docs, zotero)
    one = card(kb, store, docs, {"type": "report", "title": "The first waiting file"},
               file=pdf(docs, "first.pdf", "The first waiting file."))
    two = card(kb, store, docs, {"type": "report", "title": "The second waiting file"},
               file=pdf(docs, "second.pdf", "The second waiting file."))
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="stored", base=zotero.base)["not_sent"] == 2
    assert send.preview(kb, store, records=[one], base=zotero.base)["waiting"] == 1
    send.files(kb, store, mode="none", records=[one], base=zotero.base)
    assert dict(kb.execute("SELECT atom_id::text, file FROM zotero_sent").fetchall()) == {
        str(one): "none", str(two): "asked"}


def test_files_that_went_are_counted_in_every_mode(kb, store, docs, zotero, monkeypatch):
    """The window said nothing when every waiting file went, and a card that lost its file was counted nowhere. The
    link needs a place of Windows: its host is written «win», and no link was ever made."""
    ready(kb, store, docs, zotero)
    one, two, three = (
        card(kb, store, docs, {"type": "report", "title": f"Waiting report of the {n} tower"},
             file=pdf(docs, f"{n}.pdf", f"Waiting report of the {n} tower.")) for n in ("north", "south", "east"))
    zotero.window = "allow"
    with zotero.sending():
        assert send.send(kb, store, files="stored", base=zotero.base)["not_sent"] == 3
    zotero.window = "always"
    kb.execute("UPDATE object_place SET host = 'win', value = 'C:/Docs/south.pdf', key = 'c:/docs/south.pdf' "
               "WHERE value LIKE %s", ("%south.pdf",))
    with zotero.sending():
        got = send.files(kb, store, mode="stored", records=[one], base=zotero.base)
        assert (got["files"], got["not_sent"]) == (1, 0)
        got = send.files(kb, store, mode="linked", records=[two], base=zotero.base)
        assert (got["files"], got["not_linked"]) == (1, 0)
        monkeypatch.setattr(send, "_own_file", lambda conn, atom: None)
        got = send.files(kb, store, mode="stored", records=[three], base=zotero.base)
        assert (got["files"], got["not_sent"]) == (0, 1)
    [link] = [i["data"] for i in zotero.library["items"] if i["data"].get("linkMode") == "linked_file"]
    assert link["path"] == "C:\\Docs\\south.pdf"
    assert send.files(kb, store, mode="none", base=zotero.base)["files"] == 1
