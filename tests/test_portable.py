"""amemo/portable.py: замок файла между процессами, сброс на диск, домашняя папка."""
import hashlib
import subprocess
import sys
import time
import uuid
from pathlib import Path

import pytest

from amemo import portable

OID = uuid.UUID("0193b7c2-5e1a-7d40-9f2e-0000000000a1")

HOLDER = """
import sys, time
from amemo import portable
with portable.file_lock(sys.argv[1]):
    print("locked", flush=True)
    time.sleep(float(sys.argv[2]))
"""


@pytest.mark.serial(reason="measures time")
def test_file_lock_waits_for_another_process(tmp_path):
    lock = tmp_path / "x.lock"
    holder = subprocess.Popen([sys.executable, "-c", HOLDER, str(lock), "0.6"], stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline().strip() == "locked"
        started = time.monotonic()
        with portable.file_lock(lock):                  # держатель спит 0,6 с под замком — ждём его
            waited = time.monotonic() - started
        assert waited > 0.3
    finally:
        holder.wait(timeout=10)
    with portable.file_lock(lock):                      # снят — берётся снова сразу
        pass


def test_fsync_path_accepts_files_and_folders(tmp_path):
    path = tmp_path / "a.txt"
    path.write_bytes(b"x")
    portable.fsync_path(path)
    portable.fsync_path(tmp_path)
    portable.fsync_dir(tmp_path)


def test_home_prefers_userprofile_only_on_windows(monkeypatch, tmp_path):
    env = {"USERPROFILE": str(tmp_path / "profile"), "HOME": str(tmp_path / "home")}
    monkeypatch.setattr(portable, "WINDOWS", False)
    assert portable.home(env) == tmp_path / "home"
    monkeypatch.setattr(portable, "WINDOWS", True)
    assert portable.home(env) == tmp_path / "profile"
    assert portable.home({"HOME": str(tmp_path / "home")}) == tmp_path / "home"


def test_long_path_is_the_extended_windows_form():
    assert portable.long_path(None, windows=True) is None
    plain = Path("C:/data/a")
    assert portable.long_path(plain, windows=False) is plain
    assert str(portable.long_path(Path(r"C:\data\..\docs"), windows=True)) == r"\\?\C:\docs"
    assert str(portable.long_path(Path(r"\\server\share\docs"), windows=True)) == r"\\?\UNC\server\share\docs"
    assert str(portable.long_path(Path(r"\\?\C:\docs"), windows=True)) == r"\\?\C:\docs"


def test_shown_paths_have_no_extended_prefix():
    assert portable.shown(None) is None
    assert portable.shown(r"\\?\C:\Users\Ivan\Documents") == r"C:\Users\Ivan\Documents"
    assert portable.shown(Path(r"\\?\UNC\server\share\docs")) == r"\\server\share\docs"
    assert portable.shown(r"C:\docs") == r"C:\docs" and portable.shown("/home/ivan/docs") == "/home/ivan/docs"
    for path in (r"C:\docs", r"\\server\share\docs"):
        assert portable.shown(portable.long_path(Path(path), windows=True)) == path


@pytest.mark.skipif(not portable.WINDOWS, reason="MAX_PATH is a Windows limit")
def test_documents_and_store_copies_past_260_characters(tmp_path):
    from amemo import objects, settings
    from amemo.ocfl_store import ObjectStore

    deep = tmp_path.joinpath(*["папка-с-длинным-именем-" + str(n) for n in range(8)])
    rel = "Отчёты/" + "очень-длинное-имя-документа-" * 4 + ".txt"
    assert len(str(deep / "docs" / rel)) > 300
    conf = settings.load({"HOME": str(tmp_path), "USERPROFILE": str(tmp_path),
                          "AMEMO_DATA": str(deep / "data"), "AMEMO_DOCS": str(deep / "docs")})
    document = conf.docs / rel
    document.parent.mkdir(parents=True)
    document.write_bytes(b"long path")
    found = objects._locate(conf.docs.resolve(), rel)
    assert found is not None and found.read_bytes() == b"long path"
    store = ObjectStore(conf.data)
    store.init(create=True)
    digest = "sha256:" + hashlib.sha256(b"long path").hexdigest()
    store.add_version(OID, 1, found, found.name, digest, user="person:ann", message="long path")
    assert store.content(OID, 1).read_bytes() == b"long path"


@pytest.mark.skipif(not portable.WINDOWS, reason="MAX_PATH is a Windows limit")
def test_a_snapshot_and_restore_copy_store_files_past_260_characters(pgdb, tmp_path):
    """The store accepts a long document name thanks to long_path; its copy in a snapshot is longer still."""
    from datetime import datetime, timezone

    from amemo import backup, db, objects, settings
    from amemo.ocfl_store import ObjectStore

    rel = "очень-длинное-имя-документа-" * 5 + ".txt"
    conf = settings.load({"HOME": str(tmp_path), "USERPROFILE": str(tmp_path),
                          "AMEMO_DATA": str(tmp_path / "data" / "objects"), "AMEMO_DOCS": str(tmp_path / "docs")})
    conf.docs.mkdir(parents=True)
    (conf.docs / rel).write_bytes(b"long path")
    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        # a copy (an attachment): a file of the documents folder is no longer copied (lit-1)
        version = objects.store_file(conn, ObjectStore(conf.data), conf.docs / rel, rel, agent="person:ann")
    snap = backup.snapshot(src, conf.data, tmp_path / "snap", now=datetime(2026, 12, 22, tzinfo=timezone.utc))
    copies = [p for p in portable.long_path(Path(snap["path"])).rglob("*.txt")]
    assert [c.read_bytes() for c in copies] == [b"long path"] and len(portable.shown(copies[0])) > 260
    report = backup.restore(snap["path"], dst, objects_root=tmp_path / "restored" / "objects")
    assert report["objects"]["file_versions"] == 1
    restored = ObjectStore(portable.long_path(tmp_path / "restored" / "objects"))
    assert restored.content(version.object_id, 1).read_bytes() == b"long path"
