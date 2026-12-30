"""The first launch that begins with a backup (amemo/cli/first_restore.py): what a cut leaves is put in order, and why a
copy is not taken — with a false cluster; what of a person a base may hold — with a test base. The round trip with a
real cluster is in test_local_setup.py."""
import errno
import json
from pathlib import Path
from types import SimpleNamespace

import psycopg
import pytest

from amemo import card_step, db, folders, identity, people, settings
from amemo.backup import BackupError
from amemo.cli import first_restore
from amemo.cli.commands import local
from amemo.cli.errors import CliError

RESTORED = "amemo_restore_1a2b3c4d"
OLD, NEW = "0190c3f0-0000-7000-8000-000000000001", "0190c3f0-0000-7000-8000-000000000002"


class Cluster:
    """The names of its bases and the id of the base amemo; the SQL of settle and _switch is understood by its first
    words. busy — somebody is connected to the base that is to go."""

    def __init__(self, monkeypatch, *names: str, base_id: str | None = NEW, busy: bool = False):
        self.names, self.busy = set(names), busy
        monkeypatch.setattr(first_restore, "_connect", lambda dsn: self)
        monkeypatch.setattr(first_restore, "_base_id", lambda dsn: base_id)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, query, values=()):
        if isinstance(query, str):
            assert query.startswith("SELECT 1 FROM pg_database")
            return SimpleNamespace(fetchone=lambda: (1,) if values[0] in self.names else None)
        assert "DROP DATABASE " in repr(query)
        if self.busy:
            raise psycopg.errors.ObjectInUse("1 other session")
        assert f"'{RESTORED}'" in repr(query)
        self.names.remove(RESTORED)


@pytest.fixture
def here(tmp_path):
    """A computer of boris with an empty base, and what a restore of the copy of ann had made when it was cut."""
    config = tmp_path / "amemo.toml"
    local.write_config(config, {"dsn": "postgresql://localhost/amemo", "data": tmp_path / "data" / "objects",
                                "state": tmp_path / "data" / "state"})
    left = tmp_path / "data" / "restore.tmp"
    for name in ("objects/0=ocfl_1.1", "held/sha256-aa"):
        (left / name).parent.mkdir(parents=True, exist_ok=True)
        (left / name).write_bytes(b"1")
    (left / first_restore.PLAN).write_text(json.dumps({
        "restored": RESTORED, "base_id": OLD, "folder": str(tmp_path / "Бэкапы"), "mount": "/",
        "agent": "person:ann"}), encoding="utf-8")

    def loaded():
        return settings.load({"AMEMO_CONFIG": str(config), "HOME": str(tmp_path), "LOGNAME": "boris"})
    return SimpleNamespace(config=config, left=left, data=tmp_path / "data", loaded=loaded,
                           settle=lambda: first_restore.settle("", loaded(), config))


@pytest.mark.parametrize(("names", "base_id", "whole"), [
    ({RESTORED}, NEW, True), ({RESTORED}, OLD, True), ({RESTORED}, NEW, False), (set(), NEW, False)])
def test_a_restore_cut_before_the_switch_leaves_nothing(here, monkeypatch, names, base_id, whole):
    """Also over the emptied base with the same id: while the restored one stands, nothing was decided."""
    cluster = Cluster(monkeypatch, "amemo", *names, base_id=base_id)
    if not whole:                                                        # the copy was still being read
        (here.left / first_restore.PLAN).write_text(json.dumps({"restored": RESTORED}), encoding="utf-8")
    before = here.config.read_bytes()
    assert here.settle() is False
    assert cluster.names == {"amemo"} and here.config.read_bytes() == before and list(here.data.iterdir()) == []


def test_setup_drops_only_the_base_it_made(here, monkeypatch):
    """A base of the person with a name like ours stays, and so does ours, once it is put into amemo.toml by hand."""
    cluster = Cluster(monkeypatch, "amemo", "amemo_restore", RESTORED)
    local.set_config_value(here.config, "dsn", f"postgresql://localhost/{RESTORED}")
    assert here.settle() is False
    assert cluster.names == {"amemo", "amemo_restore", RESTORED} and (here.left / "objects").is_dir()
    local.set_config_value(here.config, "dsn", "postgresql://localhost/amemo_restore")
    assert here.settle() is False
    assert cluster.names == {"amemo", "amemo_restore"} and not here.left.exists()


def test_a_restore_does_not_drop_a_base_it_has_not_looked_at(here, monkeypatch):
    """amemo.toml names another, empty base of the cluster: that says nothing about the records in the base amemo."""
    monkeypatch.setattr(first_restore, "_connect", lambda dsn: pytest.fail(f"opened: {dsn}"))
    local.set_config_value(here.config, "dsn", "postgresql://localhost/empty")
    with pytest.raises(CliError, match="the database empty") as refused:
        first_restore.run(here.data, "", here.loaded(), here.config)
    assert refused.value.code == "restore_base" and here.left.is_dir()


def test_a_busy_base_keeps_its_store_and_is_not_called_taken(here, monkeypatch):
    cluster, root = Cluster(monkeypatch, "amemo", busy=True), here.data / "objects"
    root.mkdir()
    (root / "0=ocfl_1.1").write_text("ocfl_1.1\n", encoding="utf-8")
    with pytest.raises(psycopg.errors.ObjectInUse):
        first_restore._switch("", RESTORED, root)
    assert cluster.names == {"amemo"} and (root / "0=ocfl_1.1").is_file()

    def in_use(*args):
        raise psycopg.errors.ObjectInUse("1 other session")
    monkeypatch.setattr(first_restore, "_copy", in_use)
    with pytest.raises(CliError) as failed:                              # the step is repeated with the same backup
        first_restore.run(here.data, "", here.loaded(), here.config)
    assert failed.value.code == "restore_busy"


def test_what_a_person_can_lose_with_a_base(pg, dsn, tmp_path):
    """A base without records is not empty yet: a name, a folder, the text of the card, the signed Pass Card."""
    db.prepare(pg)
    uid = identity.show(pg, "person:ann")["uid"]
    people.refresh(pg)                                                   # a bare note for everybody with a name
    assert first_restore._empty(dsn)
    identity.rename(pg, "person:ann", "Анна Петрова")
    assert not first_restore._empty(dsn)
    identity.rename(pg, "person:ann", "ann")
    for before, after in (("Проекты", "Дела"), ("Дела", "Проекты")):
        folders.rename(pg, before, after, agent="person:ann")
        assert first_restore._empty(dsn) is (after == "Проекты")
    people.save_draft(pg, uid, {"about": "Инженер"})
    assert not first_restore._empty(dsn)
    people.sign(pg, tmp_path / "state", uid, "ann")
    pg.execute("DELETE FROM people_note")                                # and the key and the card alone
    assert not first_restore._empty(dsn)


@pytest.mark.parametrize("moved", [False, True])
def test_a_restore_cut_after_the_switch_is_finished_by_the_next_setup(here, monkeypatch, moved):
    Cluster(monkeypatch, "amemo", base_id=OLD)
    if moved:                                                            # cut again, between two of its steps
        (here.left / "objects").rename(here.data / "objects")
    assert here.settle() is True
    assert (here.data / "objects" / "0=ocfl_1.1").is_file() and not here.left.exists()
    assert (here.data / "state" / "held" / "sha256-aa").is_file()
    assert here.loaded().agent == "person:ann"                           # and not a second person beside her
    backup = json.loads((here.data / "state" / "autobackup.json").read_text(encoding="utf-8"))
    chosen = str(here.data.parent / "Бэкапы")
    assert {k: backup[k] for k in ("on", "every", "keep", "folder", "path", "last", "base_id")} == {
        "on": True, "every": "day", "keep": 10, "folder": chosen, "path": chosen, "last": None, "base_id": OLD}
    assert card_step.now(here.data / "state", "missing") == "due"
    assert here.settle() is False


def test_a_store_that_is_still_needed_never_goes_with_a_plan_that_cannot_be_read(here, monkeypatch):
    Cluster(monkeypatch, "amemo", base_id=OLD)
    plan = here.left / first_restore.PLAN
    plan.unlink()
    plan.mkdir()                                                         # an antivirus holds it: an OSError as well
    with pytest.raises(OSError):
        here.settle()
    assert (here.left / "objects" / "0=ocfl_1.1").is_file()


def test_why_a_copy_is_not_taken(tmp_path):
    gone, full = tmp_path / "gone", OSError(errno.ENOSPC, "No space left on device")
    code = first_restore._code
    assert code(BackupError("x"), tmp_path) == "check" and code(BackupError("x", code="newer"), tmp_path) == "newer"
    assert code(BackupError("x"), gone) == "away" and code(full, tmp_path) == "full_here"
    # not the copy: the step fails with its own words and can be repeated
    assert [code(e, tmp_path) for e in (BackupError("x", code="tool"), PermissionError(), ValueError())] == [None] * 3


def test_the_copies_of_one_computer_are_named_and_another_folder_has_none(tmp_path):
    def why(source: Path) -> str:
        with pytest.raises((first_restore.Refused, BackupError)) as refused:
            first_restore._copy(source)
        return refused.value.code
    assert (why(tmp_path / "gone"), why(tmp_path)) == ("away", "none")
    for name in ("amemo-DESKTOP-11111111", "amemo-LAPTOP-22222222"):
        (tmp_path / name).mkdir()
        (tmp_path / name / "2026-12-26T18-40-00Z.json").write_text('{"kind": "amemo.auto", "n": 1}', encoding="utf-8")
    assert (why(tmp_path), why(tmp_path / "amemo-LAPTOP-22222222")) == ("several", "check")
