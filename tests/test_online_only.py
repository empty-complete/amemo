"""Файл облачного диска, который есть только в сети (литература, раздел 3, «Не скачан»; глава 13): amemo его не
читает и так не начинает скачивание, пока человек не нажал «Открыть». Признак — атрибуты файла Windows; здесь его
заменяет список имён, а каждое открытие такого файла записывается."""
import builtins
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from amemo import api, copies, moved, objects, places
from test_doc_jobs import ADD, _pdf, _person, _wait


@pytest.fixture
def cloud(monkeypatch):
    """names — files that the drive keeps only online; opened — such files that amemo opened all the same."""
    names, opened, real = set(), [], builtins.open

    def reading(file, *args, **kwargs):
        if isinstance(file, (str, os.PathLike)) and Path(file).name in names:
            opened.append(Path(file).name)
        return real(file, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", reading)
    monkeypatch.setattr(places, "online_only", lambda file, st=None: Path(file).name in names)
    monkeypatch.setattr(places, "TEMP_ROOTS", ())            # the folder of the tests itself is a temporary one
    return SimpleNamespace(names=names, opened=opened)


@pytest.mark.parametrize("attributes, only", [
    (0x1000, True), (0x40000, True), (0x400000, True),      # OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS
    (0x20, False), (0x80020, False),                         # an ordinary file; one that is always kept here
])
def test_the_sign_is_an_attribute_of_the_file(attributes, only):
    assert places.online_only(Path("a.pdf"), SimpleNamespace(st_file_attributes=attributes)) is only


def test_a_file_only_online_is_refused_by_name_and_counted_in_a_folder(serve, pg, store, docs, tmp_path, cloud):
    folder = tmp_path / "OneDrive"
    _pdf(folder / "here.pdf", 1, "here")
    _pdf(folder / "online.pdf", 1, "online")
    cloud.names.add("online.pdf")
    client = _person(serve, tmp_path)
    got = client.post(ADD, json={"paths": [str(folder / "online.pdf")]})
    assert got.status_code == 422 and got.json()["code"] == "not_downloaded"
    got = client.post(ADD, json={"paths": [str(folder / "here.pdf"), str(folder / "online.pdf")]}).json()
    assert [a["name"] for a in got["added"]] == ["here.pdf"]
    assert got["refused"] == [{"name": "online.pdf", "code": "not_downloaded"}]
    job = _wait(client, client.post(ADD, json={"paths": [str(folder)]}).json()["job"])
    assert (job["total"], job["done"], job["failed"]) == (2, 1, 1)
    # a program that cites a file of the documents folder does not start the download either
    _pdf(docs / "отчёт.pdf", 1, "report")
    cloud.names.add("отчёт.pdf")
    with pytest.raises(objects.ObjectError) as e:
        objects.ingest(pg, store, docs, "отчёт.pdf", agent="model:helper")
    assert e.value.code == "not_downloaded"
    assert cloud.opened == []


def test_a_known_file_freed_by_the_drive_is_read_only_when_the_person_opens_it(serve, pg, store, tmp_path, cloud):
    file = tmp_path / "OneDrive" / "review.pdf"
    _pdf(file, 1, "review")
    client = _person(serve, tmp_path)
    oid = client.post(ADD, json={"paths": [str(file)]}).json()["added"][0]["id"]
    cloud.names.add("review.pdf")
    last = client.get(f"/api/v1/objects/{oid}").json()["versions"][-1]
    assert last["state"] == "not_downloaded"
    with pytest.raises(objects.NotHere):
        objects.locate(pg, store, oid, 1)
    with pytest.raises((api.CopyMissing, api.StoreUnavailable)):
        api.object_content(pg, store, oid, 1)
    assert copies.elsewhere(pg, store, last["digest"]) is None        # it is not a place that lets a copy go
    # changed on another computer: another time, and the bytes are still only online
    st = file.stat()
    os.utime(file, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    assert objects.file_state(pg, store, oid, 1) == "not_downloaded"
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 0, "changed": 0}
    assert cloud.opened == []
    got = client.get(f"/api/v1/objects/{oid}/versions/1/content")     # «Открыть» of the person
    assert got.status_code == 200 and got.content == file.read_bytes()


def test_a_file_changed_elsewhere_to_another_size_is_not_found_not_waiting(serve, pg, store, tmp_path, cloud):
    """It said «Не скачан» for good: «Открыть» answered 404, and neither «Указать» nor «Найти» was offered."""
    file = tmp_path / "OneDrive" / "review.pdf"
    _pdf(file, 1, "review")
    client = _person(serve, tmp_path)
    oid = client.post(ADD, json={"paths": [str(file)]}).json()["added"][0]["id"]
    file.write_bytes(file.read_bytes() + b"% changed on another computer")
    cloud.names.add("review.pdf")
    assert objects.file_state(pg, store, oid, 1) == "not_found"
    assert moved.check_all(pg, store, agent="person:ann") == {"not_found": 1, "changed": 0}
    assert cloud.opened == []
