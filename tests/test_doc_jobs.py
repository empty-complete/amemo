"""Папка и работа со счётом (литература, lit-7; спецификация, разделы 6.1 и 6.2): П2.3 (работа), П6.6, П6.7, П6.34.

Список файлов папки — без базы; работа — на службе: её шаги делает исполнитель службы, тест ждёт счёт."""
import socket
import time
from types import SimpleNamespace

import psycopg
import pymupdf
from psycopg.conninfo import make_conninfo

from amemo import db, doc_jobs, objects, places, sources

ADD = "/api/v1/documents/add"
JOBS = "/api/v1/documents/jobs"


def _pdf(path, pages: int, tag: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for i in range(pages):
        doc.new_page().insert_text((72, 72), f"{tag}: page {i + 1} of the field journal, readings of station MS-1.")
    doc.save(path)
    doc.close()


def _person(serve, tmp_path):
    client = serve({"AMEMO_DOCS": str(tmp_path / "docs"), "AMEMO_STATE": str(tmp_path / "state")})
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"}).raise_for_status()
    return client


def _wait(client, job_id, state="done", seconds=60):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        job = next(j for j in client.get(JOBS).json()["items"] if j["id"] == job_id)
        if job["state"] == state:
            return job
        time.sleep(0.1)
    raise AssertionError(f"the job is {job['state']}, not {state}: {job}")


def test_the_files_of_a_folder_skip_dot_folders_the_folders_of_amemo_and_other_types(tmp_path):
    _pdf(tmp_path / "b" / "2.pdf", 1, "b")
    _pdf(tmp_path / "a.pdf", 1, "a")
    _pdf(tmp_path / ".cache" / "x.pdf", 1, "x")
    _pdf(tmp_path / "state" / "held.pdf", 1, "held")
    (tmp_path / "notes.txt").write_text("text")
    got = doc_jobs.folder_files(tmp_path, forbidden=(tmp_path / "state",))
    assert got == [str(tmp_path / "a.pdf"), str(tmp_path / "b" / "2.pdf")]


def test_p6_6_p2_3_forty_files_by_one_folder_path_are_all_in_place_and_ask_no_network(serve, pg, tmp_path, monkeypatch):
    calls = []
    real = socket.socket.connect

    def connect(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6) and address[0] not in ("127.0.0.1", "::1", "localhost"):
            calls.append(address)
        return real(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # the folder of the tests itself is a temporary one
    folder = tmp_path / "Статьи"
    for i in range(40):
        _pdf(folder / f"{i:02}.pdf", 1, f"article {i}")
    client = _person(serve, tmp_path)
    got = client.post(ADD, json={"paths": [str(folder)]})
    assert got.status_code == 200, got.text
    job = _wait(client, got.json()["job"])
    assert (job["total"], job["done"], job["failed"], job["folder"]) == (40, 40, 0, folder.name)
    assert job["added"] == 40
    again = _wait(client, client.post(ADD, json={"paths": [str(folder)]}).json()["job"])
    assert (again["done"], again["added"]) == (40, 0)
    assert pg.execute("SELECT cursor FROM doc_job WHERE id = %s", (job["id"],)).fetchone()[0] == 40
    states = [d["state"] for d in client.get("/api/v1/documents").json()["items"]]
    assert len(states) >= 30 and set(states) == {"in_place"}        # the first page of the list
    assert pg.execute("SELECT count(DISTINCT object_id) FROM object_place WHERE gone_at IS NULL").fetchone()[0] == 40
    assert calls == []
    undo = client.post(f"/api/v1/documents/jobs/{job['id']}/undo")
    assert undo.status_code == 200, undo.text
    assert client.get("/api/v1/documents").json()["items"] == []
    assert len(list(folder.glob("*.pdf"))) == 40


def test_folder_skips_a_broken_file_and_counts_only_new_cards(pg, store, tmp_path, monkeypatch):
    db.prepare(pg)
    folder = tmp_path / "folder"
    for i in range(3):
        _pdf(folder / f"{i}.pdf", 1, f"page {i}")
    real = objects.add_file

    def add(conn, store, file, **kwargs):
        if file.name == "1.pdf":
            raise RuntimeError("broken")
        return real(conn, store, file, **kwargs)

    monkeypatch.setattr(objects, "add_file", add)
    ctx = SimpleNamespace(store=store, forbidden=())
    params = {"files": doc_jobs.folder_files(folder), "agent": "person:ann"}
    job = doc_jobs.start(pg, "folder", params=params, total=3, by="person:ann")
    while (done := doc_jobs.view(pg)[0])["state"] == "running":
        doc_jobs.tick(pg, ctx, budget=0.5)
    assert (done["state"], done["done"], done["failed"], done["added"]) == ("done", 2, 1, 2)
    doc_jobs.undo(pg, store, job["id"], agent="person:ann")
    assert doc_jobs.view(pg)[0]["added"] == 0


def test_p6_7_a_folder_with_subfolders_continues_after_interruption(pg, store, tmp_path):
    db.prepare(pg)                                  # every added file gets its card: the kinds of the packs
    folder = tmp_path / "Архив"
    for i in range(30):
        _pdf(folder / f"год-{i % 3}" / f"{i:02}.pdf", 1, f"report {i}")
    ctx = SimpleNamespace(store=store, forbidden=())
    files = doc_jobs.folder_files(folder)
    job = doc_jobs.start(pg, "folder", params={"files": files, "agent": "person:ann"}, total=len(files),
                         by="person:ann")
    while (now := doc_jobs.view(pg)[0])["done"] < 5:
        assert now["state"] == "running" and not now["failed"], now       # an ended job would turn here for ever
        doc_jobs.tick(pg, ctx, budget=0.01)
    # another service on the same base is at a step: this one takes no file, so no file is counted twice
    with psycopg.connect(make_conninfo(pg.info.dsn, password=pg.info.password), autocommit=True) as other:
        other.execute("SELECT pg_advisory_lock(%s)", (doc_jobs.JOBS_LOCK,))
        assert doc_jobs.tick(pg, ctx, budget=0.2) is False
    assert doc_jobs.interrupted(pg) == 1
    middle = doc_jobs.view(pg)[0]
    assert doc_jobs.tick(pg, ctx, budget=0.2) is False                 # nothing goes on after «Стоп»
    assert doc_jobs.view(pg)[0]["done"] == middle["done"] < 30
    assert middle["finished_at"] is None
    assert doc_jobs.resume(pg, job["id"])["state"] == "running"
    while doc_jobs.view(pg)[0]["state"] == "running":
        doc_jobs.tick(pg, ctx, budget=0.5)
    done = doc_jobs.view(pg)[0]
    assert (done["state"], done["total"], done["done"], done["failed"]) == ("done", 30, 30, 0)
    assert pg.execute("SELECT count(DISTINCT object_id) FROM object_place WHERE gone_at IS NULL").fetchone()[0] == 30


def test_stopping_a_folder_finishes_it_with_an_undo(pg, store, tmp_path, monkeypatch):
    db.prepare(pg)
    for i in range(2):
        _pdf(tmp_path / f"{i}.pdf", 1, f"page {i}")
    params = {"files": doc_jobs.folder_files(tmp_path), "agent": "person:ann"}
    job = doc_jobs.start(pg, "folder", params=params, total=2, by="person:ann")
    ticks = iter([0.0, 2.0])
    monkeypatch.setattr(doc_jobs, "time", SimpleNamespace(monotonic=lambda: next(ticks, 2.0)))
    doc_jobs._steps(pg, SimpleNamespace(store=store, forbidden=()), deadline=1.0)
    assert doc_jobs.stop(pg, job["id"])["finished_at"]
    assert doc_jobs.view(pg)[0]["added"] == 1
    assert doc_jobs.resume(pg, job["id"])["state"] == "stopped"
    doc_jobs.undo(pg, store, job["id"], agent="person:ann")
    assert doc_jobs.view(pg)[0]["added"] == 0


def test_p6_34_a_quote_on_page_5_of_a_pdf_added_by_folder_is_ok_with_page_5(serve, pg, store, tmp_path):
    folder = tmp_path / "Отчёты"
    _pdf(folder / "отчёт.pdf", 10, "report")
    client = _person(serve, tmp_path)
    _wait(client, client.post(ADD, json={"paths": [str(folder)]}).json()["job"])
    oid, digest = pg.execute("SELECT v.object_id, v.digest FROM object_version v JOIN object o ON o.id = v.object_id "
                             "WHERE o.original_name = 'отчёт.pdf'").fetchone()
    read = [r[0] for r in pg.execute("SELECT page FROM object_text WHERE digest = %s ORDER BY page", (digest,))]
    assert read == [1, 2, 10]                                         # the folder read three pages
    assert pg.execute("SELECT pages FROM object_facts WHERE digest = %s", (digest,)).fetchone()[0] == 10
    got = objects.extraction(pg, store, oid, 1)                        # a quote needs the text: the rest is read
    assert len(got.pages) == 10 and got.numbers is None
    verdict = sources.judge(sources.DocText.of(got.pages), "report: page 5 of the field journal", page=5)
    assert verdict.verdict == "ok" and verdict.page == 5
    assert [r[0] for r in pg.execute("SELECT page FROM object_text WHERE digest = %s ORDER BY page",
                                     (digest,))] == list(range(1, 11))


def test_a_reading_of_zotero_in_its_own_thread_is_not_ended_stopped_or_listed_by_the_runner(pg, store):
    """zotero-0: «Прочитать» Zotero is a doc_job row without a step; the runner used to mark it failed at its first
    tick, so the page lost the count and a second press read the whole library again."""
    from amemo.zotero import read
    job = read._start_job(pg, "person:ann")
    ctx = SimpleNamespace(store=store, forbidden=())
    doc_jobs.tick(pg, ctx, budget=0.2)
    assert pg.execute("SELECT state FROM doc_job WHERE id = %s", (job,)).fetchone()[0] == "running"
    assert doc_jobs.stop(pg, job)["state"] == "running"
    assert all(j["kind"] != "zotero" for j in doc_jobs.view(pg))


def test_a_step_whose_place_the_base_refuses_fails_the_job_and_frees_the_runner(pg):
    # text-lookup-5: a NUL in the cursor made the UPDATE raise outside the step; the job stayed running and its step
    # was asked again for ever, ahead of every later job
    asked = []

    def bad(conn, ctx, params, cursor):
        asked.append(cursor)
        return {"answer": "a\x00b"}, True

    doc_jobs.register("test_nul", bad)
    try:
        job = doc_jobs.start(pg, "test_nul", params={}, total=2, by=None)
        doc_jobs.tick(pg, SimpleNamespace(), budget=0.5)
        assert doc_jobs._row(pg, doc_jobs._uuid(job["id"]))["state"] == "failed"
        assert asked == [0]
    finally:
        doc_jobs.STEPS.pop("test_nul", None)


def test_running_jobs_are_stepped_in_turn_so_a_young_list_job_is_not_starved(monkeypatch):
    # lists-6: an older folder job used to take every step of a tick; a list started later got none
    import time
    import uuid as _uuid

    from amemo import doc_jobs as jobs

    old, young = _uuid.uuid4(), _uuid.uuid4()
    calls: list[str] = []

    class Rows:
        def __init__(self, row):
            self.row = row

        def fetchone(self):
            return self.row

    class Conn:
        def execute(self, sql, params=()):
            if sql.startswith("SELECT id, kind"):
                skip = set(params[1])
                for job_id, kind in ((old, "fake-folder"), (young, "fake-list")):
                    if job_id not in skip:
                        return Rows((job_id, kind, 0, {}))
                return Rows(None)
            return Rows(None)

    def step(name):
        def run(conn, ctx, params, cursor):
            calls.append(name)
            return cursor + 1, True
        return run
    monkeypatch.setattr(jobs, "STEPS", {"fake-folder": step("folder"), "fake-list": step("list")})
    ticks = iter([0.0] * 4 + [10.0] * 10)
    monkeypatch.setattr(time, "monotonic", lambda: next(ticks))
    jobs._steps(Conn(), None, deadline=1.0)
    assert calls[:2] == ["folder", "list"] and calls.count("list") >= 1


def test_a_step_may_count_several_files_and_one_that_always_falls_ends_its_job(monkeypatch):
    """A step whose place is a dictionary was asked again for ever when it fell: the job never ended."""
    job, asked = {"state": "running", "cursor": {}, "done": 0, "failed": 0}, []

    class Conn:
        def execute(self, sql, params=()):
            row = None
            if sql.startswith("SELECT id, kind") and job["state"] == "running" and "a" not in params[1]:
                row = ("a", "fake", dict(job["cursor"]), {})
            elif "SET state" in sql:
                job["state"] = "failed" if "'failed'" in sql else "done"
            elif "SET cursor" in sql:
                job.update(cursor=params[0].obj, done=job["done"] + params[1], failed=job["failed"] + params[2])
            return SimpleNamespace(fetchone=lambda: row)

    def step(conn, ctx, params, cursor):
        asked.append(cursor)
        if len(asked) != 2 and cursor.get("i") != 2:
            return {"i": cursor.get("i", 0) + 1}, (3, 1)
        raise ValueError("a broken step")
    monkeypatch.setattr(doc_jobs, "STEPS", {"fake": step})
    doc_jobs._steps(Conn(), None, deadline=time.monotonic() + 5)
    # the second call falls once and the same place is asked again; at place 2 every call falls
    assert asked == [{}, {"i": 1}, {"i": 1}, {"i": 2}, {"i": 2}, {"i": 2}]
    assert (job["state"], job["done"], job["failed"]) == ("failed", 6, 2)


def test_a_list_job_takes_its_step_before_an_older_folder_job(monkeypatch):
    # styles-3: a list in an added style waits for its own process; it starts that process before any folder step
    import time
    import uuid as _uuid

    from amemo import doc_jobs as jobs

    folder, listing = _uuid.uuid4(), _uuid.uuid4()
    calls: list[str] = []

    class Rows:
        def __init__(self, row):
            self.row = row

        def fetchone(self):
            return self.row

    class Conn:
        def execute(self, sql, params=()):
            if sql.startswith("SELECT id, kind"):
                order = [(folder, "fake-folder"), (listing, "list")]       # by started_at: the folder is older
                if "(kind = 'list') DESC" in sql:
                    order.sort(key=lambda job: job[1] != "list")
                for job_id, kind in order:
                    if job_id not in set(params[1]):
                        return Rows((job_id, kind, 0, {}))
                return Rows(None)
            return Rows(None)

    def step(name):
        def run(conn, ctx, params, cursor):
            calls.append(name)
            return cursor, jobs.WAIT if name == "list" else True
        return run
    monkeypatch.setattr(jobs, "STEPS", {"fake-folder": step("folder"), "list": step("list")})
    ticks = iter([0.0] * 3 + [10.0] * 10)
    monkeypatch.setattr(time, "monotonic", lambda: next(ticks))
    jobs._steps(Conn(), None, deadline=1.0)
    assert calls[0] == "list"
