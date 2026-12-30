"""Забота о документах (настройки a20, раздел 5): строки, взгляд на диск и работы. Тесты идут только в CI."""
import os
import time
import uuid
from types import SimpleNamespace

import pytest

import contract
from amemo import api, care, care_jobs, cards_fill, check, copies, doc_jobs, document_list, held, moved, objects, \
    page_text, places, scans, sources, visibility
from amemo.check import Proposal
from pace import pace
from samples import make_pdf, make_scanned_pdf
from test_documents_cards import cards_count
from test_duplicates_review import queue
from test_moved_content import DOI, copy_of
from test_service_write import PERSON, V1, fact, written
from versions_support import many

pytest_plugins = ["test_service_write"]
CARE = "/documents/care"


@pytest.fixture(autouse=True)
def _places_count(monkeypatch):
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # папка тестов сама лежит во временной


def report(path, name: str, edition: str = "первая"):
    return make_pdf(path, [f"<p>Отчёт {name} об испытаниях анкеров в бетоне, {edition} редакция.</p>"])


def add(kb, store, file):
    return objects.add_file(kb, store, file, agent=PERSON).version


def quote(kb, store, docs, version, text: str) -> None:
    written(kb, store, docs, fact(f"@{version.object_id.hex[-6:]}", label=text, sources=[{
        "object": f"obj:{version.object_id}", "object_version": version.n, "digest": version.digest,
        "selectors": [{"type": "page", "value": "1"}], "quote": text}]), agent=PERSON)


def view(kb) -> dict:
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        return care.view(kb)


def counted(kb) -> dict:
    return {line["code"]: line["count"] for line in view(kb)["lines"]}


def test_a_pair_is_counted_and_offered_only_while_both_cards_are_in_use(kb):
    cards = many(kb, [{"kind": "document", "label": {"ru": name}, "bib": {"type": "document", "title": name}}
                      for name in ("Отчёт", "Отчёт за год")])
    queue(kb, *cards)

    def counts():
        page = api.review_queue_page(kb, owner=True, reason="duplicate", who="all")
        return counted(kb).get("duplicates", 0), len(page["items"])

    assert counts() == (1, 1)
    for card in cards:
        document_list.remove(kb, [str(card)], agent=PERSON)
        assert counts() == (0, 0)
        document_list.restore(kb, [str(card)], agent=PERSON)
        assert counts() == (1, 1)


def ended(kb, store, job: dict) -> dict:
    """Работа до конца, шагами исполнителя службы; она сама с итогом."""
    ctx = SimpleNamespace(store=store, forbidden=(), state=None)
    for _ in range(300):
        now = next(j for j in doc_jobs.last(kb, list(care.KINDS)) if j["id"] == job["id"])
        if now["state"] != "running":
            return now
        doc_jobs.tick(kb, ctx, budget=0.1)
    raise AssertionError(f"the job does not end: {now}")


def test_a_look_is_a_job_and_the_answer_itself_never_reads_the_disk(kb, store, docs, tmp_path, monkeypatch):
    disk = tmp_path / "disk"
    files = {name: report(disk / f"{name}.pdf", name) for name in ("kept", "gone", "edited")}
    versions = {name: add(kb, store, file) for name, file in files.items()}
    # the next edition has other words here: a quote it still holds would raise no question (same_text)
    quote(kb, store, docs, versions["edited"], "испытаниях анкеров в бетоне, первая редакция")
    first = view(kb)
    assert (first["checked_at"], first["partial"], first["due"]) == (None, False, True)
    assert first["lines"] == [{"code": "no_card", "count": 3}]
    files["gone"].rename(tmp_path / "away.pdf")
    report(files["edited"], "edited", "вторая")
    assert counted(kb) == {"no_card": 3}                                # nobody has looked yet
    # «Стоп» in the middle: never «Всё в порядке»; the next look goes on with the same job
    job = care_jobs.look(kb, agent=PERSON)
    assert care_jobs.look(kb, agent=PERSON)["id"] == job["id"] and view(kb)["due"] is False
    doc_jobs.stop(kb, job["id"])
    assert view(kb)["partial"] is True and view(kb)["checked_at"] is None
    assert care_jobs.look(kb, agent=PERSON)["id"] == job["id"]
    done = ended(kb, store, job)
    assert (done["state"], done["total"], done["done"], done["failed"], done["result"]) == (
        "done", 3, 3, 0, {"changed": 1})
    assert doc_jobs.view(kb) == []                                      # not in the bar: it has its own place

    with monkeypatch.context() as m:
        def touched(*args, **_kw):
            raise AssertionError(f"the answer reads the disk: {args[:1]}")
        for owner, name in ((os, "stat"), (os, "lstat"), (os, "scandir"), (os, "listdir"), (os, "walk"),
                            (places, "reach"), (objects, "_file_digest")):
            m.setattr(owner, name, touched)
        now = view(kb)
    assert now["lines"] == [{"code": "not_found", "count": 1}, {"code": "changed", "count": 1, "records": 1},
                            {"code": "no_card", "count": 3}]
    assert now["checked_at"] and not now["partial"] and not now["due"]
    # the disk comes back: the same place, no new search
    (tmp_path / "away.pdf").rename(files["gone"])
    ended(kb, store, care_jobs.look(kb, agent=PERSON))
    assert "not_found" not in counted(kb)
    assert kb.execute("SELECT count(*) FROM doc_job WHERE kind = 'care_look'").fetchone()[0] == 2


def test_a_disk_that_does_not_answer_is_asked_once_for_all_its_files(kb, store, tmp_path, monkeypatch):
    for name in ("one", "two", "three"):
        add(kb, store, report(tmp_path / "share" / f"{name}.pdf", name))
    asked = []
    monkeypatch.setattr(care_jobs, "_root", lambda path: str(tmp_path / "share"))
    monkeypatch.setattr(care_jobs, "_ROOTS", {})
    monkeypatch.setattr(os.path, "isdir", lambda path: asked.append(path) or False)
    assert ended(kb, store, care_jobs.look(kb, agent=PERSON))["done"] == 3
    assert asked == [str(tmp_path / "share")] and counted(kb)["not_found"] == 3


def test_find_looks_in_known_folders_then_in_the_named_one_and_offers_the_same_work(start, kb, store, docs, tmp_path):
    client = start(person=True)

    def call(method: str, end: str, body=None) -> dict:
        got = client.request(method, f"{V1}{CARE}{end}", json=body)
        assert got.status_code == 200, got.text
        return contract.check(got, CARE + end, method.lower())

    def wait(kind: str) -> dict:
        for _ in range(600):
            job = next(j for j in call("GET", "/jobs")["jobs"] if j["kind"] == kind)
            if job["state"] != "running":
                assert job["state"] == "done", job
                return job["result"]
            time.sleep(0.05)
        raise AssertionError(job)

    moved_ = copy_of(tmp_path / "old" / "moved.pdf", "Snow load on the roof")
    wind = copy_of(tmp_path / "old" / "wind.pdf", "Wind load on the facade", "Downloaded by Ann")
    near = copy_of(tmp_path / "new" / "near.pdf", "Another report of the folder")
    added = client.post(f"{V1}/documents/add", json={"paths": [str(moved_), str(wind), str(near)]}).json()["added"]
    card = added[1]["card"]
    n, payload = kb.execute("SELECT n, payload FROM atom_current WHERE atom_id = %s", (card,)).fetchone()
    payload = {k: v for k, v in payload.items() if k != "bib_by"} | {"bib": {**payload["bib"], "DOI": DOI}}
    assert check.submit(kb, store, docs, [Proposal("atom", payload, uuid.UUID(card), base_revision=n)],
                        agent=PERSON).state == "approved"
    moved_.rename(tmp_path / "new" / "renamed.pdf")
    wind.unlink()
    call("POST", "/look")
    wait("care_look")
    assert call("GET", "")["lines"] == [{"code": "not_found", "count": 2}]
    # one job over all known folders: the folder of another known file has it under another name
    job = call("POST", "/find", {})
    assert wait("care_find") == {"found": 1, "left": 1, "bound": 0, "cut": False, "offers": []}
    assert client.post(f"{V1}/documents/jobs/{job['id']}/undo").status_code == 200
    assert call("GET", "")["lines"] == [{"code": "not_found", "count": 2}]
    assert (tmp_path / "new" / "renamed.pdf").is_file()
    call("POST", "/find", {})
    assert wait("care_find") == {"found": 1, "left": 1, "bound": 0, "cut": False, "offers": []}
    # «Указать папку»: the bytes are nowhere, but a file there names the DOI of the card
    far = tmp_path / "far"
    copy_of(far / "wind-v2.pdf", "Wind load on the facade", f"https://doi.org/{DOI}", "Downloaded by Bob")
    call("POST", "/find", {"paths": [str(far)]})
    [offer] = wait("care_find")["offers"]
    assert (offer["name"], offer["card"]) == ("wind-v2.pdf", card)
    apply = f"{V1}/documents/find/apply"
    assert client.post(apply, json={"no": [offer["id"]]}).json() == {"added": 0, "declined": 1}
    assert next(j for j in call("GET", "/jobs")["jobs"] if j["kind"] == "care_find")["result"]["offers"] == []
    assert client.post(apply, json={"ids": [offer["id"]]}).status_code == 409             # «Нет» is an answer
    call("POST", "/find", {"paths": [str(far)]})
    [offer] = wait("care_find")["offers"]
    assert client.post(apply, json={"ids": [offer["id"]]}).json() == {"added": 1}         # «Это он»
    assert call("GET", "")["lines"] == []                        # the lost file is not looked for any more
    assert client.post(f"{V1}{CARE}/find", json={"paths": [str(near)]}).status_code == 422


def test_find_undo_holds_the_same_bytes_again_before_forgetting_the_place(kb, store, tmp_path, monkeypatch):
    monkeypatch.setattr(held, "_ROOT", [tmp_path / "state"])
    monkeypatch.setattr(held, "_folders", lambda *args, **kwargs: [])
    source = report(tmp_path / "source.pdf", "found")
    content = source.read_bytes()
    held.take(kb, store, source, "report.pdf", source="drop", agent=PERSON)
    folder = tmp_path / "there"
    folder.mkdir()
    original = folder / "found.pdf"
    original.write_bytes(content)
    job = ended(kb, store, care_jobs.find(kb, folder=folder, agent=PERSON))
    assert job["result"]["bound"] == 1
    assert held.waiting(kb)[0] == 0
    doc_jobs.undo(kb, store, job["id"], agent=PERSON)
    assert held.waiting(kb)[0] == 1
    assert held.file_of(held._held(kb)[0][0]).read_bytes() == original.read_bytes() == content


def test_create_makes_every_card_and_leaves_a_lost_file_to_find(kb, store, tmp_path, monkeypatch):
    files = [report(tmp_path / f"{i}.pdf", f"№ {i}") for i in range(3)]
    for file in files:
        add(kb, store, file)
    files[0].unlink()
    monkeypatch.setattr(moved, "relocate", lambda *a, **kw: pytest.fail("a card walks the folders for its file"))
    job = ended(kb, store, care_jobs.cards_(kb, agent=PERSON))
    assert (job["total"], job["done"], job["failed"], cards_count(kb)) == (3, 3, 0, 3)
    assert "no_card" not in counted(kb)
    doc_jobs.undo(kb, store, job["id"], agent=PERSON)
    assert counted(kb)["no_card"] == 3
    with pytest.raises(doc_jobs.JobError):
        doc_jobs.undo(kb, store, job["id"], agent=PERSON)


def test_scans_are_read_page_by_page_and_stay_scans_until_the_last_page(kb, store, tmp_path, monkeypatch):
    monkeypatch.setenv("AMEMO_OCR", "none")
    a, b = (add(kb, store, make_scanned_pdf(tmp_path / f"{name}.pdf", [f"<p>Лист {n} {name}</p>" for n in (1, 2)]))
            for name in ("a", "b"))
    plain = add(kb, store, report(tmp_path / "c.pdf", "c"))
    assert counted(kb)["scans"] == 2
    for only, code in ((None, "ocr_unavailable"), (plain.object_id, "not_found")):
        with pytest.raises(doc_jobs.JobError) as refused:
            care_jobs.read_scans(kb, agent=PERSON, only=only)
        assert refused.value.code == code
    card = cards_fill.from_file(kb, store, a.object_id, a.n, agent=PERSON)
    with visibility.using([r[0] for r in kb.execute("SELECT id FROM crystal")]):
        [file] = document_list.card(kb, store, card)["files"]
        scanned = document_list.rows(kb, store, filter_="scans")["items"]
        assert {r["object"] for r in scanned if r["scan"]} == {str(a.object_id), str(b.object_id)}
    assert (file["path"], file["scan"]) == (str(tmp_path / "a.pdf"), True)      # «Лежит: …», «Это скан, текста нет»
    asked = []

    def page(file, number):
        asked.append((file.name, number))
        return ("Анкер ставят в бетон." if (file.name, number) == ("a.pdf", 2) else ""), "ocr", 2

    monkeypatch.setattr(sources, "ocr_languages", lambda *a, **kw: "rus")
    monkeypatch.setattr(sources, "read_page", page)
    ctx = SimpleNamespace(store=store, forbidden=())
    cursor, ok = care_jobs._scans_step(kb, ctx, {}, {})
    assert ok == (0, 0) and cursor["result"] == {"name": "a.pdf", "page": 1, "pages": 2}
    assert scans.count(kb) == 2                                    # «Стоп» here loses nothing
    for only in (b.object_id, None):                               # from the page of one document, then all the rest
        job = ended(kb, store, care_jobs.read_scans(kb, agent=PERSON, only=only))
        assert (job["total"], job["done"], job["failed"]) == (1, 1, 0)
    assert sorted(asked) == [("a.pdf", 1), ("a.pdf", 2), ("b.pdf", 1), ("b.pdf", 2)]       # no page is read twice
    assert scans.count(kb) == 0                                    # a scan of blank pages has no text to wait for
    text = {name: kb.execute("SELECT t.page, t.text, t.text_source FROM object_text t JOIN object_version v "
                             "ON v.digest = t.digest JOIN object o ON o.id = v.object_id WHERE o.original_name = %s "
                             "ORDER BY t.page", (name,)).fetchall() for name in ("a.pdf", "b.pdf")}
    assert text == {"a.pdf": [(1, "", "ocr"), (2, "Анкер ставят в бетон.", "ocr")], "b.pdf": [(0, "", "none")]}


def test_extra_goes_in_one_step_and_nothing_that_is_the_only_one(kb, store, docs, tmp_path):
    def kept(name: str, origin: str = "before"):
        file = report(tmp_path / "disk" / f"{name}.pdf", name)
        version = add(kb, store, file)
        copies.keep(kb, store, version.object_id, version.n, by=PERSON)
        kb.execute("UPDATE object_copy SET origin = %s WHERE digest = %s", (origin, version.digest))
        return file, version

    twin, pressed, only, edited = kept("twin"), kept("pressed", "press"), kept("only"), kept("edited")
    only[0].unlink()
    ended(kb, store, care_jobs.look(kb, agent=PERSON))
    report(edited[0], "edited", "вторая")                         # after the look: the copy is the only one now
    old, cited = (add(kb, store, report(tmp_path / "disk" / f"{name}.pdf", name)) for name in ("old", "cited"))
    quote(kb, store, docs, cited, "Отчёт cited об испытаниях анкеров в бетоне")
    for name, version in (("old", old), ("cited", cited)):
        moved.new_version(kb, store, version.object_id, report(tmp_path / "disk" / f"{name}.pdf", name, "вторая"),
                          agent=PERSON)
    line = next(x for x in view(kb)["lines"] if x["code"] == "extra")
    assert (line["count"], line["copies"], line["texts"]) == (3, 2, 1)
    assert line["protected"] == 1
    assert line["bytes"] > twin[0].stat().st_size
    with pytest.raises(doc_jobs.JobError) as refused:             # more to remove than the person was shown
        care_jobs.extra(kb, copies_=1, texts=1, agent=PERSON)
    assert refused.value.code == "care_changed"
    job = ended(kb, store, care_jobs.extra(kb, copies_=2, texts=1, agent=PERSON))
    assert (job["total"], job["done"], job["failed"]) == (2, 1, 1)
    assert {k: job["result"][k] for k in ("copies", "texts", "stay")} == {"copies": 1, "texts": 1, "stay": 3}
    states = {name: objects.file_state(kb, store, v.object_id, v.n) for name, (_, v) in (
        ("twin", twin), ("pressed", pressed), ("only", only), ("edited", edited))}
    assert states == {"twin": "in_place", "pressed": "copy", "only": "copy", "edited": "copy"}
    assert twin[0].is_file()                                      # the person's own file
    kept_text = [r[0] for r in kb.execute("SELECT DISTINCT digest FROM object_text")]
    assert old.digest not in kept_text and cited.digest in kept_text
    assert page_text.unused(kb) == (0, 0)


def test_files_in_the_trash_of_zotero_are_kept_and_a_closed_zotero_is_named(kb, store, tmp_path, monkeypatch):
    from amemo.zotero import files as zotero_files
    from amemo.zotero.client import ZoteroError
    kb.execute("INSERT INTO zotero_link (library, enabled) VALUES ('user', true)")
    kb.execute("INSERT INTO zotero_item (library, item_key, attachment_key, link_mode, seen_at, trashed_at) VALUES "
               "('user', 'AAAA2222', 'BBBB2222', 'imported_file', now(), now()), "
               "('user', 'AAAA3333', 'BBBB3333', 'imported_file', now(), NULL), "
               "('user', 'AAAA4444', 'BBBB4444', 'linked_file', now(), now())")
    assert counted(kb) == {"zotero_trash": 1}                     # a linked file is the person's own: it stays

    def closed(*_args, **_kw):
        raise ZoteroError("closed")
    monkeypatch.setattr(zotero_files, "take", closed)
    job = ended(kb, store, care_jobs.keep(kb, agent=PERSON))
    assert (job["done"], job["failed"], job["result"]) == (0, 1, {"code": "zotero_closed"})

    def take(conn, store, library, item, key, *, agent, forbidden):
        version = add(conn, store, report(tmp_path / "storage" / "a.pdf", "a"))
        conn.execute("UPDATE object_place SET gone_at = now() WHERE object_id = %s", (version.object_id,))
        conn.execute("UPDATE zotero_item SET object_id = %s, n = %s WHERE attachment_key = %s",
                     (version.object_id, version.n, key))
        return version.object_id, version.n
    monkeypatch.setattr(zotero_files, "take", take)
    monkeypatch.setattr(objects, "_find", lambda *a, **kw: (tmp_path / "storage" / "a.pdf", "zotero"))
    job = ended(kb, store, care_jobs.keep(kb, agent=PERSON))
    assert (job["done"], job["failed"], job["result"]) == (1, 0, {})
    assert "zotero_trash" not in counted(kb) and copies.counts(kb)["files"] == 1
    # Корзина — не надёжное место. Последняя копия остаётся и после «Отменить».
    with pytest.raises(doc_jobs.JobError, match="not found anywhere else"):
        doc_jobs.undo(kb, store, job["id"], agent=PERSON)
    assert copies.counts(kb)["files"] == 1


@pytest.mark.scale(reason="a bound on time: by hand before a tag")
def test_care_answers_quickly_on_sixty_thousand_records_and_twenty_thousand_files(kb):
    files = 20_000
    kb.execute("INSERT INTO object (id, kind, original_name, created_at) SELECT uuidv7(), 'file', "
               "'Отчёт ' || i || '.pdf', now() FROM generate_series(1, %s) i", (files,))
    kb.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) SELECT id, 'file', 1, "
               "'sha256:' || encode(sha256(id::text::bytea), 'hex'), 100000, now() FROM object")
    kb.execute("INSERT INTO object_place (id, object_id, n, kind, host, value, key, size, mtime_ns, added_at, seen_at) "
               "SELECT uuidv7(), object_id, 1, 'path', 'posix', '/files/' || object_id, '/files/' || object_id, size, "
               "1, now(), CASE WHEN hashtext(object_id::text) % 100 <> 0 THEN now() END FROM object_version")
    kb.execute("INSERT INTO object_copy (digest, layout, origin, kept_at) SELECT digest, 'digest', 'before', now() "
               "FROM object_version WHERE hashtext(digest) % 2 = 0")
    kb.execute("INSERT INTO object_text (digest, page, text, text_source) SELECT v.digest, p, repeat('анкер ', 300), "
               "'layer' FROM object_version v, generate_series(1, 5) p")
    held = kb.execute("SELECT object_id, digest FROM object_version ORDER BY object_id LIMIT %s",
                      (files - 1000,)).fetchall()
    many(kb, [{"kind": "document", "label": {"ru": f"Отчёт {i}"}, "bib": {"type": "document", "title": f"Отчёт {i}"},
               "sources": [{"object": f"obj:{o}", "object_version": 1, "digest": d}]}
              for i, (o, d) in enumerate(held)])
    many(kb, [{"kind": "note", "label": {"ru": f"Запись {i}"}, "summary_plain": {"ru": f"Текст записи {i}"},
               "basis": "author"} for i in range(40_000)])
    kb.execute("ANALYZE")
    took = []
    for _ in range(3):
        start = time.perf_counter()
        got = view(kb)
        took.append(time.perf_counter() - start)
    print(f"care: {min(took):.2f} s, {[(line['code'], line['count']) for line in got['lines']]}")
    assert min(took) < 2.0 * pace(kb)
