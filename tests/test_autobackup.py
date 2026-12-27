"""The autobackup (amemo/autobackup.py): the clock, the names and the surplus as pure functions; runs at a folder of the
test with a false near half (Source) and a disk that breaks on order (Place); and a few round trips with a real base.
Only those need the PostgreSQL 18 client (AMEMO_PG_BIN or PATH)."""
import errno
import hashlib
import io
import json
import os
import shutil
import sys
import threading
import time
from datetime import date, datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import psycopg
import pytest

from amemo import autobackup, backup, db, objects, places, records
from amemo.autobackup import (SPARE, Autobackup, Copy, Cut, Disk, Failed, Near, Refused, Run, State, due, failure, need,
                              next_date, path_here, sound, surplus, whole)
from amemo.backup import BackupError
from amemo.ocfl_store import ObjectStore
from amemo.records import Item
from ocfl_check import validate
from test_backup import AGENT, PDF, fill

NOW = datetime(2026, 12, 27, 15, 5, 11, tzinfo=timezone.utc)
MSK = timezone(timedelta(hours=3))
BASE = "0190c3f0-0000-7000-8000-000000000001"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# The clock


def state(**over) -> dict:
    return {**sound({}, BASE), "on": True, "folder": "/b", "path": "/b", "mount": "/", **over}


def last(*at) -> dict:
    return {"last": {"at": datetime(*at, tzinfo=MSK).isoformat(), "name": "x", "size": 1}}


@pytest.mark.parametrize(("over", "now", "expected"), [
    ({"path": None, "want": True}, (2026, 12, 27, 18), False),
    ({"on": False}, (2026, 12, 27, 18), False),
    ({"on": False, "want": True}, (2026, 12, 27, 18), True),                                 # pressed
    ({}, (2026, 12, 27, 18), True),                                                         # none was made
    (last(2026, 12, 27, 10), (2026, 12, 27, 23, 59), False),
    (last(2026, 12, 27, 10), (2026, 12, 28, 0, 1), True),                                   # by the date of the wall
    (last(2026, 12, 27, 23, 50), (2026, 12, 28, 0, 10), False),                             # two in twenty minutes
    (last(2026, 12, 27, 23, 50), (2026, 12, 28, 5, 51), True),
    ({"every": "week", **last(2026, 12, 20, 15)}, (2026, 12, 26, 23), False),
    ({"every": "week", **last(2026, 12, 20, 15)}, (2026, 12, 27, 0, 1), True),
    ({"every": "month", **last(2027, 1, 31, 9)}, (2027, 2, 27, 23), False),
    ({"every": "month", **last(2027, 1, 31, 9)}, (2027, 2, 28, 0, 1), True),
    (last(2027, 6, 1, 9), (2026, 12, 27, 18), True),                                        # the clock went back
    (last(2026, 12, 27, 20), (2026, 12, 27, 18), False),
    ({"fail": {"next": "2026-12-27T19:00:00+03:00"}}, (2026, 12, 27, 18), False),
    ({"fail": {"next": "2026-12-27T19:00:00+03:00"}}, (2026, 12, 27, 19), True),
    ({"fail": {"next": "2027-06-01T19:00:00+03:00"}}, (2026, 12, 27, 18), True),            # the clock went back
    ({"fail": {"next": None}}, (2026, 12, 27, 18), True),
])
def test_when_a_copy_is_due(over, now, expected):
    assert due(state(**over), datetime(*now, tzinfo=MSK).astimezone(timezone.utc), MSK) is expected


def test_the_day_of_the_next_copy():
    assert next_date(date(2026, 12, 31), "day") == date(2027, 1, 1)
    assert next_date(date(2026, 12, 27), "week") == date(2027, 1, 3)
    assert next_date(date(2026, 12, 31), "month") == date(2027, 1, 31)
    assert next_date(date(2028, 1, 31), "month") == date(2028, 2, 29)


def test_a_folder_that_is_away_waits_quietly_and_anything_else_is_said_at_once():
    def tries(reason: str, times: int, pressed: bool = False) -> tuple[list[int], list[bool], dict]:
        data, at, pauses, shown = state(), NOW, [], []
        for _ in range(times):
            data["fail"] = failure(data, reason, None, at, pressed=pressed)
            then = datetime.fromisoformat(data["fail"]["next"])
            pauses.append(int((then - at).total_seconds() // 60))
            shown.append(need(data) is not None)
            at = then
        return pauses, shown, data

    assert tries("away", 6)[:2] == ([1, 5, 15, 60, 15, 15], [False] * 4 + [True] * 2)
    assert tries("away", 1, pressed=True)[:2] == ([15], [True])
    pauses, shown, data = tries("full", 3)
    assert (pauses, shown) == ([60, 360, 360], [True] * 3)
    row = need({**data, **last(2026, 12, 20, 15)})                       # one row, however often it failed
    assert (row["key"], row["at"]) == ("backup", NOW.isoformat())
    assert row["values"] == {"reason": "full", "name": None, "last": "2026-12-20T15:00:00+03:00"}
    assert need({**data, "on": False}) is None and need(state()) is None


# The surplus


def one(n: int, *files: str, ours: bool = True) -> Copy:
    return Copy(f"c{n}", n, ours, None, 10, "", dict.fromkeys(files, 1))


def test_only_whole_copies_are_counted_and_the_newest_always_stays():
    copies = [one(1, "a"), one(2, "a"), one(3, "lost"), one(4, "b"), one(5, "b"), one(9, "b", ours=False)]
    names, stock = {f"{c.name}.dump": 10 for c in copies}, {"a": 1, "b": 1}

    def gone(keep: int, newest: str | None = None) -> list[str]:
        return [c.name for c in surplus(copies, names, stock, keep, newest)]

    assert [c.n for c in whole(copies, names, stock)] == [1, 2, 4, 5]
    assert gone(3) == ["c1"]                                            # c3 is no copy, but newer than c2: it stays
    assert gone(2) == ["c1", "c2", "c3"]
    assert gone(3, "c1") == []
    names["c5.dump"] = 9                                                # the dump was cut: not a copy either
    assert gone(3) == []
    assert surplus([one(1, "lost")], names, stock, 3) == []


# A run at a folder of the test


class Clock:
    def __init__(self):
        self.at = NOW

    def __call__(self) -> datetime:
        return self.at

    def on(self, **by) -> None:
        self.at += timedelta(**by)


class Place(Disk):
    """The disk of the test. ask(step, file) comes before every call and may raise or hold it; at — the mount point;
    room() and near — what is free at the place and near the base; spoil — other bytes are read back."""

    def __init__(self, own: Path):
        self.own, self.near, self.room, self.at, self.spoil = own, 1 << 40, lambda: 1 << 40, "/", False
        self.ask, self.written = lambda step, file: None, []

    def mount(self, folder):
        self.ask("mount", folder)
        return self.at if folder.is_dir() else None

    def free(self, folder):
        return self.near if folder.is_relative_to(self.own) else self.room()

    def make(self, folder):
        self.ask("make", folder)
        super().make(folder)

    def scan(self, folder):
        self.ask("scan", folder)
        return super().scan(folder)

    def write(self, file):
        self.ask("write", file)
        self.written.append(file.name)
        return super().write(file)

    def read(self, file):
        self.ask("read", file)
        return io.BytesIO(b"other bytes") if self.spoil and file.name.endswith(".tmp") else super().read(file)

    def sync(self, f):
        self.ask("sync", None)
        super().sync(f)

    def take(self, tmp, name):
        self.ask("take", name)
        super().take(tmp, name)


class Source:
    """The near half of a run without a base: the files of a store, held bytes and a dump of a few bytes. then(run) is
    called at the end of it."""

    def __init__(self, folder: Path):
        folder.mkdir()
        self.folder, self.files, self.held, self.runs = folder, {}, {}, 0
        self.then = lambda run: None

    def put(self, name: str, data: bytes, *, held: bool = False) -> str:
        (self.folder / sha256(data)).write_bytes(data)
        (self.held if held else self.files)[name] = sha256(data)
        return sha256(data)

    def item(self, sha: str) -> dict:
        return {"size": (self.folder / sha).stat().st_size, "sha256": sha}

    def __call__(self, run, work, name, created_at) -> Near:
        self.runs += 1
        body, dump = b"dump of " + name.encode(), work / f"{name}.dump"
        dump.write_bytes(body)
        near = Near(dump, {
            "format": 1, "base_id": run.state.base_id, "created_at": created_at, "file": dump.name, "size": len(body),
            "sha256": sha256(body), "migrations": [],
            "objects": {"files": [{"path": path, **self.item(sha)} for path, sha in self.files.items()],
                        "file_versions": [], "outside": [], "missing": None, "carried": [], "outside_files": 0},
            "held": [{"file": f"sha256-{sha}", **self.item(sha)} for sha in self.held.values()]},
                    {sha: self.folder / sha for sha in [*self.files.values(), *self.held.values()]},
                    {sha: name for name, sha in [*self.files.items(), *self.held.items()]})
        self.then(run)
        return near


class Bed:
    def __init__(self, tmp: Path, place: Path, name: str = "state"):
        self.place, self.clock = place, Clock()
        self.settings = SimpleNamespace(state=tmp / name, data=tmp / "objects", backups=tmp / "backups", pg_data=None,
                                        config_file=None)
        self.settings.state.mkdir(exist_ok=True)
        self.disk, self.source = Place(self.settings.state), Source(tmp / f"{name}-source")
        self.anew()

    def anew(self, base_id: str = BASE, **given) -> None:
        """The service starts again."""
        self.service = Autobackup(lambda: self.settings, base_id, now=self.clock, zone=MSK, disk=self.disk,
                                  dump=self.source, **given)

    def state(self) -> dict:
        return self.service.state.read()

    def look(self) -> dict:
        """One look at the clock, and the run it began to its end."""
        self.service.look()
        if self.service.run is not None:
            self.service.run.thread.join(20)
            assert not self.service.run.alive()
        return self.service.view()

    def choose(self, **what) -> dict:
        self.service.save(**{"on": True, "folder": str(self.place), **what})
        return self.look()

    def press(self) -> dict:
        self.clock.on(seconds=1)
        self.service.press()
        return self.look()

    def wait(self, minutes: int) -> dict:
        """Minutes of a computer that is awake: a look in each."""
        for _ in range(minutes):
            self.clock.on(minutes=1)
            view = self.look()
        return view

    def later(self, **by) -> dict:
        """The computer slept, woke up and settled."""
        self.clock.on(**by)
        self.look()
        return self.wait(5)


@pytest.fixture
def bed(tmp_path, monkeypatch) -> Bed:
    monkeypatch.setattr(Run, "wait", lambda run, seconds: (run.stopping.wait(min(seconds, 0.01)), run.tick()))
    monkeypatch.setattr(autobackup, "HELD", 0.05)
    monkeypatch.setattr(autobackup.os, "fsync", lambda fd: None)         # hundreds of runs
    place = tmp_path / "Бэкапы amemo"
    place.mkdir()
    return Bed(tmp_path, place)


def lists(place: Path) -> list[Path]:
    return sorted(place.glob("amemo-*/*.json"))


def check(manifest: Path) -> dict:
    """Every byte the list names stands beside it."""
    data = json.loads(manifest.read_text(encoding="utf-8"))
    dump = manifest.with_suffix(".dump").read_bytes()
    assert (len(dump), sha256(dump)) == (data["size"], data["sha256"])
    for item in [*data["objects"]["files"], *data["held"]]:
        body = (manifest.parent / "files" / item["sha256"][:2] / item["sha256"]).read_bytes()
        assert (len(body), sha256(body)) == (item["size"], item["sha256"])
    return data


def kept(place: Path) -> set[str]:
    return {p.name for p in place.glob("amemo-*/files/*/*")}


def numbers(place: Path) -> list[int]:
    return [check(manifest)["n"] for manifest in lists(place)]


def test_the_next_copy_carries_only_what_is_new_and_a_file_goes_with_its_last_copy(bed):
    old = bed.source.put("a/СП 99.pdf", b"%PDF 99")
    held = bed.source.put("drop.pdf", b"%PDF held", held=True)
    assert bed.choose() == {"on": True, "folder": str(bed.place), "every": "day", "keep": 10, "last": NOW.isoformat(),
                            "state": "idle", "reason": None, "name": None}
    [own] = bed.place.iterdir()
    assert places.in_backup(str(own / "files"))                          # amemo never takes these for documents
    data = check(lists(bed.place)[0])
    assert (data["kind"], data["n"], data["objects"]["missing"]) == (backup.AUTO, 1, None)

    bed.disk.written.clear()
    new = bed.source.put("b/ГОСТ.pdf", b"%PDF new")
    assert bed.later(days=1)["last"] > NOW.isoformat()
    second = lists(bed.place)[1].stem
    assert bed.disk.written == [f"{new}.tmp", f"{second}.dump.tmp", f"{second}.json.tmp"]

    del bed.source.files["a/СП 99.pdf"]
    bed.service.save(keep=3)
    for _ in range(2):
        bed.press()
    assert numbers(bed.place) == [2, 3, 4] and kept(bed.place) == {old, held, new}
    bed.press()
    assert numbers(bed.place) == [3, 4, 5] and kept(bed.place) == {held, new}


def test_a_clock_that_went_back_takes_no_name_twice(bed):
    bed.choose()
    bed.clock.on(seconds=-1)
    bed.press()
    assert [manifest.stem for manifest in lists(bed.place)] == ["2026-12-27T15-05-11Z", "2026-12-27T15-05-12Z"]
    assert numbers(bed.place) == [1, 2]


def test_a_run_cut_at_any_step_leaves_whole_copies_and_the_next_one_goes_on(bed, monkeypatch):
    bed.source.put("old.pdf", b"old")
    bed.choose(keep=3)
    real, step = Run.tick, 0
    while True:
        step, seen = step + 1, 0
        assert step < 2000

        def tick(run):
            nonlocal seen
            seen += 1
            if seen == step:
                raise Cut("the end")
            real(run)

        paper = bed.source.put("paper.pdf", f"edition {step}".encode())
        monkeypatch.setattr(Run, "tick", tick)
        bed.press()
        monkeypatch.setattr(Run, "tick", real)
        numbers(bed.place)                                               # each list there is whole
        assert bed.state()["last"]["name"] in {manifest.stem for manifest in lists(bed.place)}
        if seen < step:                                                  # the run came to its end
            break
        assert bed.press()["state"] == "idle"
        [own] = bed.place.iterdir()
        found = [check(manifest) for manifest in lists(bed.place)]
        assert 2 <= len(found) <= 3 and paper in {item["sha256"] for item in found[-1]["objects"]["files"]}
        named = {item["sha256"] for data in found for item in data["objects"]["files"]}
        assert kept(bed.place) == named                                  # no .tmp, nothing nobody names
        assert {p.name for p in own.iterdir()} == {"files", *(m.name for m in lists(bed.place)),
                                                   *(m.with_suffix(".dump").name for m in lists(bed.place))}
    assert step > 50


@pytest.mark.parametrize(("step", "error", "reason"), [
    ("make", errno.EACCES, "no_right"), ("write", errno.ENOSPC, "full"), ("sync", errno.ENOSPC, "full"),
    ("take", errno.EACCES, "no_right"), ("read", errno.EIO, "not_written"), ("scan", errno.EIO, "not_written")])
def test_a_fault_of_the_place_is_said_and_costs_no_copy(bed, step, error, reason):
    bed.source.put("old.pdf", b"old")
    bed.choose()
    bed.source.put("new.pdf", b"new")

    def fault(asked, file):
        if asked == step:
            raise OSError(error, os.strerror(error))

    bed.disk.ask = fault
    view = bed.press()
    assert (view["state"], view["reason"], view["last"]) == ("failed", reason, NOW.isoformat())
    assert need(bed.state())["values"]["reason"] == reason and numbers(bed.place) == [1]
    bed.disk.ask = lambda step, file: None
    assert bed.press()["state"] == "idle" and numbers(bed.place) == [1, 2]
    assert not list(bed.place.rglob("*.tmp"))


def test_an_antivirus_that_holds_a_new_file_for_a_moment_is_waited_for(bed, monkeypatch):
    monkeypatch.setattr(autobackup, "HELD", 20)
    held = [True, True]

    def hold(step, file):
        if step == "take" and held:
            held.pop()
            raise PermissionError(errno.EACCES, "held")

    bed.disk.ask = hold
    assert bed.choose()["state"] == "idle" and numbers(bed.place) == [1]


def test_other_bytes_read_back_are_no_copy(bed):
    bed.disk.spoil = True
    assert bed.choose()["reason"] == "check" and not lists(bed.place)


def test_a_folder_that_is_away_is_not_filled_and_is_said_after_quiet_tries(bed):
    bed.disk.at = "/mnt/nas"
    bed.choose()
    [own] = bed.place.iterdir()
    shutil.move(own, bed.settings.state)                                 # unmounted: an empty folder is left
    bed.disk.at = "/"
    assert bed.later(days=1)["state"] == "idle" and need(bed.state()) is None
    assert bed.state()["fail"]["reason"] == "away"
    view = bed.wait(90)
    assert (view["state"], view["reason"], view["last"]) == ("failed", "away", NOW.isoformat())
    assert not list(bed.place.iterdir())

    shutil.move(bed.settings.state / own.name, bed.place)
    bed.disk.at = "/mnt/nas"
    assert bed.wait(16)["state"] == "idle" and numbers(bed.place) == [1, 2]

    def unplugged(step, file):
        if step == "write":
            bed.disk.at = "/"
            raise OSError(errno.EIO, "unplugged")

    bed.disk.ask = unplugged
    assert bed.press()["reason"] == "away"                               # pressed: said at the first try


def test_a_full_disk_is_seen_before_the_first_byte(bed):
    bed.choose()
    bed.disk.written.clear()
    bed.source.put("a.pdf", b"a" * 1000)
    bed.disk.near = autobackup.NEAR
    assert bed.press()["reason"] == "full_here" and bed.source.runs == 1
    bed.disk.near, bed.disk.room = 1 << 40, lambda: SPARE + 1000
    assert bed.press()["reason"] == "full" and bed.disk.written == []


def test_a_lowered_number_frees_a_full_place_after_the_newest_copy_was_read(bed):
    for n in range(5):                                                   # every copy has an edition of its own
        bed.source.put("paper.pdf", bytes([n]) * 1000)
        if n:
            bed.press()
        else:
            bed.choose()

    def used() -> int:
        return sum(p.stat().st_size for p in bed.place.rglob("*") if p.is_file())

    whole_place = used() + SPARE + 500
    bed.disk.room = lambda: whole_place - used()
    bed.source.put("paper.pdf", b"x" * 1000)
    assert bed.press()["reason"] == "full" and numbers(bed.place) == [1, 2, 3, 4, 5]
    dump = lists(bed.place)[-1].with_suffix(".dump")
    good = dump.read_bytes()
    dump.write_bytes(bytes(len(good)))
    bed.service.save(keep=3)
    assert bed.press()["reason"] == "full" and len(lists(bed.place)) == 5
    dump.write_bytes(good)
    assert bed.press()["state"] == "idle" and numbers(bed.place) == [4, 5, 6]


def test_the_rotation_touches_only_copies_of_this_computer(bed):
    first = bed.source.put("a.pdf", b"first")
    bed.choose(keep=3)
    [manifest] = lists(bed.place)
    own = manifest.parent
    twin, hand = own / f"{manifest.stem} (1).json", own / "2020-01-01T00-00-00Z.json"
    twin.write_bytes(manifest.read_bytes())                              # a cloud program made it of a conflict
    hand.write_text('{"kind": "amemo.pg_dump"}', encoding="utf-8")       # made by hand and put here
    hand.with_suffix(".dump").write_bytes(b"dump")
    bed.source.put("a.pdf", b"second")

    def ours() -> list[int]:
        return [check(m)["n"] for m in lists(bed.place) if m not in (twin, hand, own / "2019-01-01T00-00-00Z.json")]

    for _ in range(4):
        bed.press()
    assert ours() == [3, 4, 5] and twin.exists() and hand.with_suffix(".dump").exists()
    assert first in kept(bed.place)                                      # the other list names it
    bad = own / "2019-01-01T00-00-00Z.json"
    bad.write_text("{", encoding="utf-8")                                # what does it name? nothing may go
    for _ in range(2):
        bed.press()
    assert ours() == [3, 4, 5, 6, 7]
    bad.unlink()
    twin.unlink()
    bed.press()
    assert ours() == [6, 7, 8] and first not in kept(bed.place)


def test_two_computers_share_a_folder_and_a_copied_state_gets_a_folder_of_its_own(bed, tmp_path):
    bed.source.put("a.pdf", b"a")
    bed.choose()
    shutil.copytree(bed.settings.state, tmp_path / "twin")               # the disk was cloned
    twin = Bed(tmp_path, bed.place, "twin")
    bed.press()
    before = {p: p.read_bytes() for p in bed.place.rglob("*") if p.is_file()}
    assert twin.press()["state"] == "idle" and twin.press()["state"] == "idle"
    assert len(list(bed.place.iterdir())) == 2
    assert all(p.read_bytes() == data for p, data in before.items())
    assert bed.press()["state"] == "idle" and len(list(bed.place.iterdir())) == 2
    with pytest.raises(BackupError, match="several computers"):
        backup.auto(bed.place)


def test_damage_at_the_place_is_healed(bed):
    sha = bed.source.put("a.pdf", b"good")
    bed.choose(every="month")
    [own] = bed.place.iterdir()
    file = own / "files" / sha[:2] / sha
    file.write_bytes(b"evil")
    bed.press()
    bed.press()                                                          # a month: a half of the files at every run
    assert file.read_bytes() == b"good"
    shutil.rmtree(own)
    assert bed.press()["state"] == "idle" and numbers(bed.place) == [4]


def test_a_damaged_document_is_named_and_one_that_left_is_not_a_failure(bed):
    sha = bed.source.put("СП 99.pdf", b"good")
    (bed.source.folder / sha).write_bytes(b"evil")
    view = bed.choose()
    assert (view["reason"], view["name"]) == ("store", "СП 99.pdf") and not lists(bed.place)
    assert need(bed.state())["values"]["name"] == "СП 99.pdf"
    (bed.source.folder / sha).write_bytes(b"good")
    left = bed.source.put("b.pdf", b"b")

    def leave(run):
        bed.source.then = lambda run: None
        (bed.source.folder / left).unlink()
        del bed.source.files["b.pdf"]

    bed.source.then, bed.source.runs = leave, 0
    assert bed.press()["state"] == "idle" and bed.source.runs == 2 and kept(bed.place) == {sha}


# The service


def test_off_until_turned_on_and_a_choice_that_is_refused_changes_nothing(bed, tmp_path):
    nothing = {"on": False, "folder": None, "every": "day", "keep": 10, "last": None, "state": "idle", "reason": None,
               "name": None}
    assert bed.service.view() == nothing

    def refused(code: str, ask) -> None:
        with pytest.raises(Refused) as e:
            ask()
        assert e.value.code == code and bed.service.view() == nothing

    def no_right(step, file):
        if step == "write":
            raise PermissionError(errno.EACCES, "no")

    refused("folder_needed", bed.service.press)
    refused("folder_needed", partial(bed.service.save, on=True))
    refused("path", partial(bed.service.save, folder="Бэкапы"))
    refused("no_folder", partial(bed.service.save, folder=str(tmp_path / "нет")))
    refused("folder_taken", partial(bed.service.save, folder=str(bed.settings.state)))
    bed.disk.ask = no_right
    refused("no_right", partial(bed.service.save, folder=str(bed.place)))
    bed.disk.ask = lambda step, file: None
    assert not list(bed.place.iterdir())

    bed.service.save(folder=str(bed.place))
    assert bed.later(days=1)["last"] is None and bed.source.runs == 0
    view = bed.press()                                                   # a press makes one with the switch off too
    assert view["last"] and not view["on"] and numbers(bed.place) == [1]
    [own] = bed.place.iterdir()                                          # picked because the copies are seen there
    bed.clock.on(seconds=1)
    assert bed.choose(folder=f"{own}/")["folder"] == str(bed.place) and numbers(bed.place) == [1, 2]
    plain = tmp_path / "amemo-notes-20261227"                            # a folder of the person with such a name
    plain.mkdir()
    assert bed.choose(folder=str(plain))["folder"] == str(plain) and numbers(plain) == [3]
    assert path_here("D:\\Бэкапы", side="wsl") == Path("/mnt/d/Бэкапы")


def hold(begun: threading.Event, run: Run) -> None:
    begun.set()
    while True:
        run.wait(0.01)


def test_a_new_folder_ends_the_run_into_the_old_one(bed, tmp_path):
    begun, other = threading.Event(), tmp_path / "другая"
    other.mkdir()
    bed.source.then = partial(hold, begun)
    bed.service.save(on=True, folder=str(bed.place))
    bed.service.look()
    assert begun.wait(10) and bed.service.busy() and bed.service.view()["state"] == "running"
    old, bed.source.then = bed.service.run, lambda run: None
    bed.service.look()
    assert bed.service.run is old                                        # one at a time
    bed.service.save(folder=str(other))
    old.thread.join(10)
    assert bed.look()["state"] == "idle" and numbers(other) == [1] and not lists(bed.place)


@pytest.mark.parametrize(("what", "expected"), [(".dump", [1]), (".json", [1, 2])])
def test_a_disk_that_hangs_is_given_up_and_a_late_list_does_no_harm(bed, monkeypatch, what, expected):
    monkeypatch.setattr(autobackup, "SILENT", 0.05)
    hung, free = threading.Event(), threading.Event()

    def hang(step, file):
        if step == "take" and file.suffix == what:
            hung.set()
            free.wait(20)

    bed.service.save(on=True, folder=str(bed.place))
    bed.disk.ask = hang
    bed.service.look()
    run = bed.service.run
    assert hung.wait(10)
    time.sleep(0.2)
    bed.service.look()
    assert (bed.service.view()["state"], bed.service.view()["reason"]) == ("failed", "away")
    assert run.alive() and not bed.service.busy()
    assert bed.service.press()["reason"] == "away" and bed.service.run is run        # no second thread goes after it
    bed.disk.ask = lambda step, file: None
    free.set()
    run.thread.join(10)
    assert bed.service.view()["state"] == "failed" and len(lists(bed.place)) == len(expected) - 1
    assert bed.press()["state"] == "idle" and numbers(bed.place) == expected


def test_the_end_of_the_service_ends_a_run_and_the_next_start_makes_the_copy(bed):
    begun = threading.Event()
    bed.source.then = partial(hold, begun)
    bed.service.start()
    bed.service.save(on=True, folder=str(bed.place))
    assert begun.wait(10)
    at, run = time.monotonic(), bed.service.run
    bed.service.close()
    assert time.monotonic() - at < 3 and not run.alive() and not bed.service.thread.is_alive()
    data = bed.state()
    assert data["want"] and data["begun"]["runs"] == 1 and data["fail"] is None
    bed.source.then = lambda run: None
    bed.anew()
    assert bed.look()["last"] is None                                    # the computer has just been switched on
    bed.clock.on(minutes=4)
    assert bed.look()["last"] and numbers(bed.place) == [1]


def test_three_runs_cut_in_a_row_are_a_failure(bed):
    def end(run):
        raise Cut("switched off")

    bed.source.then = end
    view = bed.choose()
    for _ in range(2):
        assert view["state"] == "running" and need(bed.state()) is None  # it is still due
        bed.clock.on(minutes=4)
        view = bed.look()
    assert (view["state"], view["reason"], bed.source.runs) == ("failed", "not_written", 3)

    seen = []                                                            # a killed process writes no failure down:
    killed = {"name": None, "runs": 3}                                   # the next run does it
    bed.service.state.change(lambda d: d.update(fail=None, begun=killed))
    bed.source.then = lambda run: seen.append(bed.state()["fail"]["reason"])
    assert bed.press()["state"] == "idle" and seen == ["not_written"]


def test_a_last_copy_that_is_gone_is_made_again(bed):
    bed.choose(every="month")
    [manifest] = lists(bed.place)
    bed.later(days=1)
    assert bed.source.runs == 1
    manifest.unlink()
    bed.disk.at = "/other"                                               # its disk is away: nothing is known
    bed.later(days=1)
    assert bed.state()["last"] and bed.source.runs == 1
    bed.disk.at = "/"
    bed.later(days=1)
    assert bed.source.runs == 2 and numbers(bed.place) == [2]


def test_a_state_that_is_not_readable_is_never_a_silent_off(bed, monkeypatch):
    def held(op, *args, **kwargs):
        raise PermissionError(errno.EACCES, "held")

    bed.choose()
    with monkeypatch.context() as patch:
        patch.setattr(autobackup.portable, "shared", held)
        with pytest.raises(PermissionError):
            bed.service.view()
    assert bed.service.view()["on"]
    file = bed.settings.state / "autobackup.json"
    file.write_text("{", encoding="utf-8")
    view = bed.service.view()
    assert (view["on"], view["state"], view["reason"]) == (False, "failed", "not_written")
    assert need(bed.state()) and file.with_name("autobackup.json.bad").read_text(encoding="utf-8") == "{"
    assert bed.choose()["state"] == "idle" and need(bed.state()) is None


def test_a_state_that_is_not_written_is_kept_in_memory(bed, monkeypatch):
    def full(state, data):
        raise OSError(errno.ENOSPC, "full")

    def failed() -> dict | None:
        return json.loads((bed.settings.state / "autobackup.json").read_text(encoding="utf-8"))["fail"]

    bed.choose()
    with monkeypatch.context() as patch:
        patch.setattr(State, "_write", full)
        with pytest.raises(OSError):
            bed.service.save(keep=3)                                     # what the person chose is saved or refused
        view = bed.press()
        assert (view["state"], view["reason"], view["keep"], failed()) == ("failed", "full_here", 10, None)
    bed.look()
    assert failed()["reason"] == "full_here"


def test_another_base_has_copies_of_its_own_and_an_update_holds_a_copy_back(bed):
    bed.choose()
    updating = [True]
    bed.anew("0190c3f0-0000-7000-8000-000000000002", held_back=lambda: updating[0])
    assert bed.service.view()["last"] is None and bed.service.view()["folder"] == str(bed.place)
    assert bed.press()["state"] == "running" and bed.source.runs == 1
    updating[0] = False
    assert bed.look()["state"] == "idle" and bed.source.runs == 2 and len(list(bed.place.iterdir())) == 2


def test_pg_dump_ends_with_the_run_and_does_not_stand_for_ever(bed, monkeypatch):
    run = Run(bed.service.state, state(path=str(bed.place)), disk=bed.disk, now=bed.clock, dump=bed.source)

    def ask(code: str) -> None:
        autobackup.pg_dump(run, bed.settings.state / "x.dump.tmp", [sys.executable, "-c", code], dict(os.environ),
                           "Pw-1", "pg_dump")

    ask("pass")
    with pytest.raises(BackupError, match=r"pg_dump: exited with code 1: wrong \*\*\*"):
        ask("import sys; sys.exit('wrong Pw-1')")
    threading.Timer(0.3, run.stopping.set).start()
    at = time.monotonic()
    with pytest.raises(Cut):
        ask("import time; time.sleep(60)")
    assert time.monotonic() - at < 3
    run.stopping.clear()
    monkeypatch.setattr(autobackup, "STANDS", 0.3)
    with pytest.raises(BackupError, match="stands still"):
        ask("import time; time.sleep(60)")
    bed.disk.near = 0
    with pytest.raises(Failed, match="full_here"):
        ask("import time; time.sleep(60)")


# What amemo backup restore and verify take


def test_the_last_whole_copy_of_a_folder_is_taken(bed):
    sha = bed.source.put("a.pdf", b"a")
    bed.choose()
    new = bed.source.put("b.pdf", b"b")
    bed.press()
    first, second = lists(bed.place)
    own = first.parent
    for source in (bed.place, own, second, second.with_suffix(".dump")):
        assert backup.auto(source) == second and backup.whole(source)
    assert backup.auto(first) == first
    (own / "files" / new[:2] / new).unlink()
    assert backup.auto(bed.place) == first
    (own / "files" / sha[:2] / sha).unlink()
    with pytest.raises(BackupError, match="none of the backups is whole"):
        backup.auto(bed.place)
    assert backup.auto(bed.source.folder) is None


# A real base


def real(dsn: str, base_id: str, tmp_path: Path, docs: Path, disk: Disk | None = None) -> tuple[Autobackup, Path]:
    """The backup of a filled base (tests/test_backup.py, fill) into a folder with a space and Cyrillic letters."""
    chosen = tmp_path / "Бэкапы amemo"
    chosen.mkdir()
    settings = SimpleNamespace(dsn=dsn, data=tmp_path / "objects", docs=docs, state=tmp_path / "state",
                               backups=tmp_path / "backups", pg_data=None, config_file=None, agent="person:ann")
    service = Autobackup(lambda: settings, base_id, disk=disk)
    service.save(folder=str(chosen))
    return service, chosen


def make(service: Autobackup) -> dict:
    service.press()
    service.look()
    service.run.thread.join(300)
    return service.view()


def note(dsn: str, key: str, label: str) -> None:
    with db.connect(dsn) as conn:
        records.commit(conn, [Item("atom", {"ref": "@new", "kind": "lesson", "key": key, "label": {"ru": label},
                                            "summary_plain": {"ru": f"{label}: после копии"}})], [], agent=AGENT)


def tree(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): sha256(p.read_bytes()) for p in root.rglob("*") if p.is_file()}


def test_a_copy_of_a_real_base_comes_back_whole(pgdb, tmp_path, docs, monkeypatch):
    src, dst, old = pgdb(), pgdb(), pgdb()
    filled = fill(src, tmp_path / "objects", docs)
    held = tmp_path / "state" / "held" / f"sha256-{sha256(b'%PDF held')}"
    held.parent.mkdir(parents=True)
    held.write_bytes(b"%PDF held")                                       # bytes without a place: amemo/held.py
    service, chosen = real(src, filled["base_id"], tmp_path, docs)
    assert (make(service)["state"], service.view()["reason"]) == ("idle", None)
    with db.connect(src) as conn:
        store = ObjectStore(tmp_path / "objects")
        more = tmp_path / "ГОСТ.pdf"
        more.write_bytes(b"%PDF-1.4 more")
        objects.store_file(conn, store, more, "ГОСТ.pdf", agent=AGENT)
    note(src, "new", "Новое")
    assert make(service)["state"] == "idle"
    first, second = lists(chosen)
    data = check(second)
    assert data["agent"] == "person:ann"                                 # whose copy it is: amemo/cli/first_restore.py

    report = backup.restore(chosen, dst, objects_root=tmp_path / "back" / "objects", held=tmp_path / "back" / "state")

    json.dumps(report)
    assert (report["copy"], report["base_id"], report["counts"]) == (str(second), filled["base_id"], data["counts"])
    assert (report["counts"]["atom"], report["held"], report["objects"]["file_versions"]) == (4, 1, 2)
    assert report["objects"]["missing"] is None                          # nobody looked for them
    assert tree(tmp_path / "back" / "objects") == tree(tmp_path / "objects")
    assert (tmp_path / "back" / "state" / "held" / held.name).read_bytes() == b"%PDF held"
    ok, log = validate(tmp_path / "back" / "objects")
    assert ok, log
    assert backup.restore(first, old, objects_root=tmp_path / "old" / "objects")["counts"]["atom"] == 3
    real_restore = backup.restore

    def meanwhile(*args, **kwargs) -> dict:                              # the service makes a newer copy
        done = real_restore(*args, **kwargs)
        note(src, "late", "Позднее")
        assert make(service)["state"] == "idle"
        return done

    monkeypatch.setattr(backup, "restore", meanwhile)
    done = backup.verify(chosen, src)
    assert (done["copy"], done["search"]["probe"]["query"], len(lists(chosen))) == (str(second), "Новое", 3)


def test_a_copy_that_is_not_whole_or_not_known_is_not_restored(pgdb, tmp_path, docs):
    src, dst = pgdb(), pgdb()
    service, chosen = real(src, fill(src, tmp_path / "objects", docs)["base_id"], tmp_path, docs)
    make(service)
    [manifest] = lists(chosen)
    raw, root = manifest.read_text(encoding="utf-8"), tmp_path / "back"
    data = json.loads(raw)
    data["migrations"].append({"name": "9999_later.sql", "sha256": "0" * 64})
    manifest.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(BackupError, match="made by a newer amemo"):
        backup.restore(manifest, dst, objects_root=root)
    manifest.write_text(raw, encoding="utf-8")
    sha = sha256((docs / PDF).read_bytes())
    file = manifest.parent / "files" / sha[:2] / sha
    file.write_bytes(bytes(file.stat().st_size))
    with pytest.raises(BackupError, match=f"the file {sha} does not match the list"):
        backup.restore(manifest, dst, objects_root=root)
    assert not root.exists()


def test_what_the_near_half_says_when_it_cannot_be_read(pgdb, tmp_path, docs, monkeypatch):
    src = pgdb()
    service, chosen = real(src, fill(src, tmp_path / "objects", docs)["base_id"], tmp_path, docs)

    def said() -> tuple[str, str, str | None]:
        view = make(service)
        return view["state"], view["reason"], view["name"]

    def no_tool(name):
        raise BackupError(f"{name}: not found")

    with monkeypatch.context() as patch:
        patch.setattr(backup, "_tool", no_tool)
        assert said() == ("failed", "no_tool", None)
    settings = service.settings()
    settings.dsn = "postgresql://test:test@127.0.0.1:1/none"
    assert said() == ("failed", "database", None)
    settings.dsn = src
    data = (docs / PDF).read_bytes()
    [kept_copy] = [p for p in (tmp_path / "objects").rglob("*") if p.is_file() and p.read_bytes() == data]
    kept_copy.unlink()
    assert said() == ("failed", "store", "СП 99.pdf")                    # restore would refuse such a copy
    assert not lists(chosen)


def test_a_run_of_fifty_megabytes_by_numbers(pgdb, tmp_path, docs):
    """Prints what a run costs. The lock of the store is free while the bytes go: nobody waits for a slow folder."""
    src, free = pgdb(), []
    filled = fill(src, tmp_path / "objects", docs)
    with db.connect(src) as conn:
        for n in range(5):
            big = tmp_path / f"{n}.pdf"
            big.write_bytes(os.urandom(10 << 20))
            objects.store_file(conn, ObjectStore(tmp_path / "objects"), big, big.name, agent=AGENT)

    class Watched(Disk):
        def write(self, file):
            with psycopg.connect(src) as conn:                           # closing it gives the lock back
                free.append(conn.execute("SELECT pg_try_advisory_lock(%s)", (objects.OBJECTS_LOCK,)).fetchone()[0])
            return super().write(file)

    service, chosen = real(src, filled["base_id"], tmp_path, docs, Watched())
    took = []
    for _ in range(2):
        at = time.monotonic()
        assert make(service)["state"] == "idle"
        took.append(time.monotonic() - at)
    print(f"\nautobackup of 50 MB: the first copy {took[0]:.1f} s, the second {took[1]:.1f} s, "
          f"the list {lists(chosen)[-1].stat().st_size} bytes")
    assert len(free) > 5 and all(free)
