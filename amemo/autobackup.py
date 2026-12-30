"""The autobackup: one folder of the person, a whole copy of the base and of the store in it every day, week or month
(a20). Off until it is turned on; it belongs to the person's own service, a team server has none.

What lies in the chosen folder:

  <chosen>/amemo-<computer>-<8 hex>/       the own folder of this computer and this base (places.in_backup)
      files/ab/<sha256>                    every file of the store and every held file, once for all copies
      2026-12-27T15-05-11Z.dump            pg_dump of one snapshot of the base
      2026-12-27T15-05-11Z.json            the list: what the copy holds, whose base it is (agent) and where it was
                                           made. It is written last: a copy is its list

A run (Run.copy): the place answers and is the same disk → the snapshot of the base and of the store and pg_dump go
into <state>/autobackup/work, near the base (Base) → the files the place does not have, each read back → the dump →
a look at everything the list names → the list → the state → the surplus goes. A cut at any moment leaves no list
that is not whole; what was carried stays in files/, and the next run goes on from there.

The clock (Autobackup) looks once a minute and never touches the chosen folder: a dead network disk holds a call for
ever, so everything there is done by the thread of a run, and the clock declares a silent run lost.

The state is <state>/autobackup.json (State). amemo backup restore and verify read such a copy (amemo/backup.py)."""
from __future__ import annotations

import calendar
import contextlib
import copy
import errno
import hashlib
import json
import logging
import os
import posixpath
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone, tzinfo
from functools import partial
from pathlib import Path
from time import monotonic

import psycopg

from . import __version__, backup, objects, places, portable
from .backup import AUTO, CHUNK, NAME, SHA, BackupError
from .ocfl_store import INNER_DEPOSIT, ObjectStore, layout_path, ocfl_id

log = logging.getLogger("amemo.service")

EVERY = ("day", "week", "month")
KEEP = (3, 5, 10, 30)

LOOK = 60                                   # seconds between two looks at the clock
AWAKE = timedelta(minutes=5)                # looks further apart: the computer slept
HOLD = timedelta(minutes=3)                 # after the start and after sleep the clock lets the computer settle
GAP = timedelta(hours=6)                    # two copies by the clock are never closer
QUIET = tuple(timedelta(minutes=m) for m in (1, 5, 15, 60))     # tries of a folder that is away, before a word
AWAY = timedelta(minutes=15)                # and between the tries after it
AGAIN = (timedelta(hours=1), timedelta(hours=6))                # after another failure: the first pause, the others
CUTS = 3                                    # runs in a row cut before their end: from here on it is a failure
ROUNDS = 3                                  # snapshots of one run while files leave the store under its hands

TRY = 20                                    # seconds a chosen folder has to answer
SILENT = 600                                # seconds without one piece at the place: the run is lost
STORE = 600                                 # seconds to wait for the lock of the store
STANDS = 1800                               # seconds a dump may stand still
HELD = 30                                   # seconds another program (an antivirus) may hold a new file
NEAR = 1 << 30                              # bytes free near the base above the size of the last dump
LOW = 512 << 20                             # and while pg_dump writes
SPARE = 64 << 20                            # bytes left free at the place
PARTS = {"day": 32, "week": 8, "month": 2}  # a run reads back one part of the old files

FULL = {errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)}
FULL_WINDOWS = {39, 112, 1295}              # ERROR_HANDLE_DISK_FULL, ERROR_DISK_FULL, ERROR_DISK_QUOTA_EXCEEDED
NO_FSYNC = {errno.EINVAL, getattr(errno, "ENOTSUP", errno.EINVAL), errno.ENOSYS}     # some network disks


class Refused(Exception):
    """A choice that is not taken; code: path, no_folder, no_right, folder_taken, away, folder_needed."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Failed(Exception):
    """A run that failed; reason: away, full, no_right, check, full_here, store, database, no_tool, not_written.
    name: the damaged file, only with store."""

    def __init__(self, reason: str, name: str | None = None):
        super().__init__(reason)
        self.reason, self.name = reason, name


class Cut(Exception):
    """A run ended before its time: an update, the end of the program, another folder. Not a failure by itself."""


class Lost(Cut):
    """The run was silent for SILENT and counts for nothing any more."""


class Vanished(Exception):
    """A file left the store after the snapshot: the person removed a copy."""


class Damaged(Exception):
    """A file of this computer does not hold the bytes its name says."""


# The clock: pure functions of the state and the time


def _time(text) -> datetime | None:
    try:
        at = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    return at if at.tzinfo is not None else None


def next_date(day: date, every: str) -> date:
    """The day of the next copy; a month from 31 January is 28 February."""
    if every == "day":
        return day + timedelta(days=1)
    if every == "week":
        return day + timedelta(days=7)
    year, month = (day.year + 1, 1) if day.month == 12 else (day.year, day.month + 1)
    return date(year, month, min(day.day, calendar.monthrange(year, month)[1]))


def due(data: dict, now: datetime, zone: tzinfo | None = None) -> bool:
    """A copy is to be made now. Dates are those of the wall clock (zone: None — of this computer)."""
    if not data["path"]:
        return False
    if data["want"]:
        return True
    if not data["on"]:
        return False
    if data["fail"]:                         # the pause after a failure; one past a day: the clock went back
        again = _time(data["fail"].get("next"))
        return again is None or now >= again or again - now > timedelta(days=1)
    last = _time((data["last"] or {}).get("at"))
    if last is None or last - now > timedelta(days=1):
        return True
    return now - last >= GAP and now.astimezone(zone).date() >= next_date(last.astimezone(zone).date(), data["every"])


def failure(data: dict, reason: str, name: str | None, now: datetime, *, pressed: bool) -> dict:
    """fail of the state after a run that failed. since — from when it is shown: a folder that is away is tried
    quietly four times, unless the person pressed; everything else is shown at once."""
    old = data["fail"] or {}
    since = old.get("since")
    tries = old.get("tries", 0) + 1 if old.get("reason") == reason else 1
    if reason == "away":
        if since is None and (pressed or tries > len(QUIET)):
            since = now.isoformat()
        pause = AWAY if since else QUIET[tries - 1]
    else:
        since = since or now.isoformat()
        pause = AGAIN[0] if tries == 1 else AGAIN[1]
    return {"reason": reason, "name": name, "at": now.isoformat(), "tries": tries, "since": since,
            "next": (now + pause).isoformat()}


def need(data: dict) -> dict | None:
    """The row of «Новое»: a backup that failed, one however often it did. A press with the switch off gives none; a
    damaged state does (State): the person had a backup and has none, and there is no folder in it."""
    fail = data["fail"]
    if not fail or not fail.get("since") or (not data["on"] and data["folder"]):
        return None
    return {"key": "backup", "kind": "backup", "at": fail["since"], "who": None, "refs": [],
            "values": {"reason": fail["reason"], "name": fail.get("name"), "last": (data["last"] or {}).get("at")},
            "n": 1, "late": False}


# Names and the surplus: pure as well


def own_name(host: str, computer: str, base_id: str) -> str:
    """The name of the own folder: places.in_backup knows it by its form."""
    plain = re.sub(r"[^A-Za-z0-9-]+", "", host)[:24].strip("-") or "computer"
    return f"amemo-{plain}-{hashlib.sha256((computer + base_id).encode()).hexdigest()[:8]}"


@dataclass(frozen=True)
class Copy:
    """A list at the place, as the rotation sees it. ours — made by this computer from this base."""
    name: str
    n: int
    ours: bool
    at: str | None
    size: int                                # of the dump
    sha: str
    files: dict[str, int]                    # sha256 → size of everything it names


def parse(file: str, raw: bytes, computer: str, base_id: str, seen: dict | None = None) -> Copy:
    """The list raw of the file with that name; ValueError — not to be read, and then nothing is deleted. seen — the
    names of files of the other lists: thirty lists hold one string for one file."""
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("not a list of a copy")
    seen = {} if seen is None else seen
    files: dict[str, int] = {}
    objects_ = data.get("objects") or {}
    for item in [*(objects_.get("files") or []), *(data.get("held") or [])] if isinstance(objects_, dict) else [None]:
        sha, size = (item.get("sha256"), item.get("size")) if isinstance(item, dict) else (None, None)
        if not isinstance(sha, str) or not SHA.fullmatch(sha) or not isinstance(size, int):
            raise ValueError("a file of the list is not readable")
        files[seen.setdefault(sha, sha)] = size
    name, n, size = file[:-len(".json")], data.get("n"), data.get("size")
    ours = (NAME.fullmatch(name) is not None and data.get("kind") == AUTO and data.get("computer") == computer
            and data.get("base_id") == base_id and data.get("file") == f"{name}.dump" and isinstance(n, int)
            and isinstance(size, int) and isinstance(data.get("sha256"), str))
    return Copy(name, n if ours else 0, ours, data.get("created_at"), size if ours else 0, data.get("sha256") or "",
                files)


def whole(copies: Iterable[Copy], names: dict[str, int | None], stock: dict[str, int]) -> list[Copy]:
    """Our copies with a dump and every file in place, the oldest first. names and stock — what lies in the own
    folder and in its files/, with the sizes."""
    return sorted((c for c in copies if c.ours and names.get(f"{c.name}.dump") == c.size
                   and all(stock.get(sha) == size for sha, size in c.files.items())), key=lambda c: c.n)


def surplus(copies: list[Copy], names: dict[str, int | None], stock: dict[str, int], keep: int,
            newest: str | None = None) -> list[Copy]:
    """What goes, the oldest first: whole copies above the last keep, and lists that are not whole and older than the
    oldest one that stays. The copy called newest always stays."""
    good = whole(copies, names, stock)
    stay = good[-keep:]
    if not stay:
        return []
    safe, ready = {c.name for c in stay} | {newest}, {c.name for c in good}
    return sorted((c for c in copies if c.ours and c.name not in safe and (c.name in ready or c.n < stay[0].n)),
                  key=lambda c: c.n)


def again(sha: str, n: int, every: str) -> bool:
    """The run n reads this old file back: each is read about once a month or two."""
    return int(sha[:2], 16) % PARTS[every] == n % PARTS[every]


# The state


def _blank() -> dict:
    return {"v": 1, "computer": secrets.token_hex(16), "on": False, "every": "day", "keep": 10, "folder": None,
            "path": None, "mount": None, "sub": None, "base_id": None, "n": 0, "want": False, "last": None,
            "begun": {"name": None, "runs": 0}, "fail": None}


def sound(data: dict, base_id: str) -> dict:
    """The state with every key it must have; keys of a later version stay. The copies of another base are not of
    this one: its last, begun, n and fail are dropped, and the own folder is another."""
    out = {**_blank(), **data}
    if out["every"] not in EVERY:
        out["every"] = "day"
    if out["keep"] not in KEEP:
        out["keep"] = 10
    if out["base_id"] != base_id:
        if out["base_id"] is not None:
            out.update(last=None, begun={"name": None, "runs": 0}, n=0, fail=None)
        out.update(base_id=base_id, sub=None)
    return out


class State:
    """<state>/autobackup.json. A file that cannot be opened (an antivirus holds it) is an OSError, never «off»; one
    that is not JSON is put aside, and that is a failure to be shown. A change that cannot be written stays in memory
    and is read from there."""

    def __init__(self, folder: Path, base_id: str, now: Callable[[], datetime]):
        self.root, self.file = Path(folder) / "autobackup", Path(folder) / "autobackup.json"
        self.base_id, self.now = base_id, now
        self.lock = threading.RLock()
        self.memory: dict | None = None         # a state the disk did not take
        self.known: dict | None = None          # the last one read or written

    def read(self) -> dict:
        with self.lock:
            self.known = self._load()
            return copy.deepcopy(self.known)

    def change(self, edit: Callable[[dict], None], *, strict: bool = False) -> dict:
        """edit(data) under the lock of the file; its exception saves nothing. strict — a state that cannot be written
        is an OSError, not kept in memory. edit may be called twice, each time with a state of its own."""
        with self.lock:
            try:
                self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
                with portable.file_lock(self.root / "state.lock"):
                    data = self._load()
                    edit(data)
                    self._write(data)
                self.memory = None
            except OSError as e:
                if strict or self.known is None:
                    raise
                log.warning("autobackup: the state is not written: %s", e)
                data = copy.deepcopy(self.memory or self.known)
                edit(data)
                self.memory = data
            self.known = data
            return copy.deepcopy(data)

    def _load(self) -> dict:
        if self.memory is not None:
            return copy.deepcopy(self.memory)
        try:
            data = json.loads(portable.shared(self.file.read_bytes))
            if not isinstance(data, dict):
                raise ValueError("not a JSON object")
            return sound(data, self.base_id)
        except FileNotFoundError:
            return sound({}, self.base_id)
        except (ValueError, TypeError) as e:
            log.warning("autobackup: %s is not readable (%s): it is put aside, the backup is off", self.file, e)
        data = sound({}, self.base_id)
        data["fail"] = failure(data, "not_written", None, self.now(), pressed=True)
        portable.shared(os.replace, self.file, self.file.with_name("autobackup.json.bad"))
        try:
            self._write(data)
        except OSError:
            self.memory = data
        return data

    def _write(self, data: dict) -> None:
        tmp = self.file.with_name(f".{self.file.name}.{os.getpid()}.tmp")
        with _new(tmp) as f:
            f.write(json.dumps(data, ensure_ascii=False, indent=1).encode())
            f.flush()
            os.fsync(f.fileno())
        portable.shared(os.replace, tmp, self.file)          # the page reads it without the lock
        with contextlib.suppress(OSError):
            portable.fsync_dir(self.file.parent)


# The disk


def _new(path: Path):
    return os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | portable.O_BINARY, 0o600), "wb")


class Disk:
    """What a run asks of a disk. A test gives its own: full, slow, silent, gone."""

    def mount(self, folder: Path) -> str | None:
        """The mount point the folder lies on; None — there is no such folder. An unmounted /mnt/nas is an empty folder
        of the local disk: it must not be filled in place of the network one."""
        if not os.path.isdir(folder):
            return None
        at = os.path.realpath(folder)
        while not os.path.ismount(at) and os.path.dirname(at) != at:
            at = os.path.dirname(at)
        return at

    def free(self, folder: Path) -> int:
        return shutil.disk_usage(folder).free

    def make(self, folder: Path) -> None:
        with contextlib.suppress(FileExistsError):
            os.mkdir(folder, 0o700)

    def scan(self, folder: Path) -> dict[str, int | None]:
        """Name → size of a plain file, None for anything else."""
        with os.scandir(folder) as found:
            return {e.name: e.stat(follow_symlinks=False).st_size if e.is_file(follow_symlinks=False) else None
                    for e in found}

    def size(self, file: Path) -> int | None:
        return file.stat().st_size if file.is_file() else None

    def write(self, file: Path):
        return _new(file)

    def read(self, file: Path):
        return open(file, "rb")

    def sync(self, f) -> None:
        f.flush()
        try:
            os.fsync(f.fileno())
        except OSError as e:
            if e.errno not in NO_FSYNC:          # the file is read back all the same
                raise

    def sync_folder(self, folder: Path) -> None:
        with contextlib.suppress(OSError):
            portable.fsync_dir(folder)

    def take(self, tmp: Path, name: Path) -> None:
        portable.shared(os.replace, tmp, name)

    def remove(self, file: Path) -> None:
        portable.shared(os.unlink, file)


def reason(e: OSError, *, near: bool = False) -> str:
    if e.errno in FULL or getattr(e, "winerror", None) in FULL_WINDOWS:
        return "full_here" if near else "full"
    if not near and e.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
        return "no_right"
    return "not_written"


# The choice of the folder


def path_here(text: str, *, side: str | None = None) -> Path:
    """The typed path as this process opens it; D:\\Бэкапы is /mnt/d/Бэкапы inside WSL."""
    side, text = side or places.this_side(), text.strip()
    if "\0" in text:
        raise Refused("path")
    if side != "win" and text.startswith("/"):
        return Path(posixpath.normpath(text))
    if side == "wsl" and text.startswith("\\\\"):            # a share is not seen from inside WSL
        raise Refused("no_folder")
    try:
        found = places.form(text, side=side)
    except ValueError:
        raise Refused("path") from None
    path = places.path_of(found.host, found.value, side=side)
    if path is None:
        raise Refused("path")
    return Path(portable.shown(path))


def _plain(path: Path) -> Path:
    return Path(os.path.normcase(portable.shown(Path(path).resolve())))


def taken(folder: Path, settings) -> bool:
    """The folder is, or lies inside, the store, the state, the base or the settings of amemo. The folder of the
    hand-made backups is allowed wherever it lies."""
    here = _plain(folder)
    if here.is_relative_to(_plain(settings.backups)):
        return False
    roots = [settings.data, settings.state, settings.pg_data]
    if settings.config_file is not None:
        roots.append(Path(settings.config_file).parent)
    return any(here.is_relative_to(_plain(root)) for root in roots if root is not None)


def choose(text: str, settings, disk: Disk, *, side: str | None = None) -> tuple[str, Path, str]:
    """A folder that can hold the backup: its name for the person, its path and mount point; or Refused. A full disk is
    not a refusal: the first copy says it. An own folder, picked because the copies are seen there, stands for the one
    it lies in: a restore would find its old lists before the new ones one level deeper (backup.auto)."""
    folder = path_here(text, side=side)
    mount = disk.mount(folder)
    if mount is None:
        raise Refused("no_folder")
    if places.in_backup(folder.name) and disk.mount(folder / "files") is not None:
        return choose(str(folder.parent), settings, disk, side=side)
    if taken(folder, settings):
        raise Refused("folder_taken")
    trial = folder / f"amemo-{secrets.token_hex(4)}.tmp"
    try:
        try:
            with disk.write(trial) as f:
                f.write(b"1")
            with disk.read(trial) as f:
                f.read()
        finally:
            with contextlib.suppress(FileNotFoundError):
                disk.remove(trial)
    except OSError as e:
        if disk.mount(folder) is None:
            raise Refused("away") from e
        if reason(e) != "full":
            raise Refused("no_right") from e
    return text.strip(), folder, mount


# A run


@dataclass
class Near:
    """What a run holds on this computer: the dump, the list and where the bytes of every file lie."""
    dump: Path
    data: dict                                                   # the list as it will stand at the place
    sources: dict[str, Path] = field(default_factory=dict)      # sha256 → a file with these bytes
    titles: dict[str, str] = field(default_factory=dict)        # sha256 → the name the person knows

    def items(self) -> list[dict]:
        return [*self.data["objects"]["files"], *self.data["held"]]


class Run:
    """One thread at the chosen folder. dump(run, work, name, created_at) → Near; disk and now are those of a test
    where there is no base and no real disk."""

    def __init__(self, state: State, data: dict, *, disk: Disk, now: Callable[[], datetime], dump: Callable,
                 pressed: bool = False):
        self.state, self.disk, self.now, self.dump, self.pressed = state, disk, now, dump, pressed
        self.data = data                         # the state this run works with
        self.path, self.mount = data["path"], data["mount"]
        self.folder = portable.long_path(Path(data["path"]))
        self.every, self.keep = data["every"], data["keep"]
        self.stopping = threading.Event()
        self.lost = self.copying = False
        self.thread: threading.Thread | None = None
        self.guard = None                        # the lock of the state folder: one run of all services on it
        self.since: float | None = None          # when the call at the place began that has not come back

    # what the clock sees

    def alive(self) -> bool:
        return self.thread is not None and self.thread.is_alive()

    def silent(self) -> float:
        since = self.since
        return 0.0 if since is None else monotonic() - since

    def tick(self) -> None:
        """Between two pieces and before every step: goes on, or ends the run."""
        if self.lost:
            raise Lost("the folder did not answer")
        if self.stopping.is_set():
            raise Cut("asked to end")

    def wait(self, seconds: float) -> None:
        self.stopping.wait(seconds)
        self.tick()

    @contextlib.contextmanager
    def _timed(self) -> Iterator[None]:
        self.since = monotonic()
        try:
            yield
        finally:
            self.since = None

    @contextlib.contextmanager
    def there(self) -> Iterator[None]:
        """Every call at the chosen folder goes through here: the clock counts how long it is silent."""
        self.tick()
        with self._timed():
            yield
        self.tick()

    @contextlib.contextmanager
    def _opened(self, open_: Callable, file: Path) -> Iterator:
        self.tick()
        with self._timed():
            f = open_(file)
        try:
            self.tick()
            yield f
        finally:
            with self._timed():
                f.close()

    # pieces

    def _write(self, source: Path, tmp: Path, sha: str) -> int:
        """source → tmp at the place, piece by piece with a rest half as long as the piece took; bytes written."""
        h, size = hashlib.sha256(), 0
        with self._opened(self.disk.write, tmp) as out:
            for chunk in _pieces(source):
                begun = monotonic()
                with self.there():
                    out.write(chunk)
                h.update(chunk)
                size += len(chunk)
                self.wait((monotonic() - begun) / 2)
            with self.there():
                self.disk.sync(out)
        if h.hexdigest() != sha:
            raise Damaged(str(source))
        return size

    def _same(self, file: Path, sha: str) -> bool:
        """The file at the place, read to its end, holds these bytes."""
        h = hashlib.sha256()
        with self._opened(self.disk.read, file) as f:
            while True:
                begun = monotonic()
                with self.there():
                    chunk = f.read(CHUNK)
                if not chunk:
                    return h.hexdigest() == sha
                h.update(chunk)
                self.wait((monotonic() - begun) / 2)

    def _put(self, source: Path, target: Path, sha: str, *, new: bool = False) -> int:
        """source stands at the place under the name target, read back; twice other bytes — check. new — the name must
        be free: a dump and a list are never written over, a damaged file of files/ is."""
        tmp = target.with_name(target.name + ".tmp")
        try:
            for _ in range(2):
                size = self._write(source, tmp, sha)
                if self._same(tmp, sha):
                    self._take(tmp, target, new)
                    return size
            raise Failed("check")
        except BaseException:
            with contextlib.suppress(OSError), self._timed():
                self.disk.remove(tmp)                    # a full disk gets its space back at once
            raise

    def _take(self, tmp: Path, target: Path, new: bool) -> None:
        end = monotonic() + HELD
        while True:
            with self.there():
                if new and target.exists():
                    raise Failed("not_written")
                try:
                    self.disk.take(tmp, target)
                    return
                except PermissionError:                   # an antivirus or a cloud program holds the new file
                    if monotonic() >= end:
                        raise
            self.wait(1)

    def _stock(self, own: Path) -> dict[str, int]:
        """sha256 → size of what files/ holds; the .tmp of a run that was cut go."""
        with self.there():
            parts = [part for part, size in self.disk.scan(own / "files").items() if size is None and len(part) == 2]
        found: dict[str, int] = {}
        for part in parts:
            folder = own / "files" / part
            with self.there():
                names = self.disk.scan(folder)
            for name, size in names.items():
                if size is not None and SHA.fullmatch(name) and name[:2] == part:
                    found[name] = size
                elif size is not None and name.endswith(".tmp") and SHA.fullmatch(name[:-len(".tmp")]):
                    with self.there():
                        self.disk.remove(folder / name)
        return found

    def _copies(self, own: Path, names: dict[str, int | None]) -> tuple[list[Copy], bool]:
        """The lists of the own folder; False — one of them cannot be read, and nothing may be deleted."""
        out: list[Copy] = []
        readable, seen = True, {}
        for name in sorted(n for n in names if n.lower().endswith(".json")):
            try:
                with self._opened(self.disk.read, own / name) as f:
                    with self.there():
                        raw = f.read()
                out.append(parse(name, raw, self.data["computer"], self.data["base_id"], seen))
            except (OSError, ValueError, TypeError, AttributeError) as e:
                log.warning("autobackup: the list %s is not readable: %s", name, e)
                readable = False
        return out, readable

    # the steps

    def copy(self) -> None:
        """A whole copy at the place, or Failed, Cut, Lost. Nothing of an earlier copy is touched before the new list
        stands, but the surplus of a full place (_let_go)."""
        try:
            own, name, created_at = self._place()
            work = self.state.root / "work"
            shutil.rmtree(portable.long_path(work), ignore_errors=True)
            work /= secrets.token_hex(4)                 # its own: a lost run may still clear up after itself
            try:
                near = self._carried(own, work, name, created_at)
                self._list(own, work, near, name)
            finally:
                shutil.rmtree(portable.long_path(work), ignore_errors=True)
        except OSError as e:                             # those of this computer are Failed already (_here)
            why = reason(e)
            if why != "full" and self._away():
                why = "away"
            raise Failed(why) from e
        self._done(near, name, created_at)
        try:
            self._rotate(own, name)
        except Cut:
            raise
        except Exception as e:  # noqa: BLE001 — the copy stands; what could not go is tried after the next one
            log.warning("autobackup: the old copies are not cleared: %s", e)

    def _away(self) -> bool:
        with self.there():
            mount = self.disk.mount(Path(self.path))
        return mount is None or os.path.normcase(mount) != os.path.normcase(self.mount or "")

    @contextlib.contextmanager
    def _here(self) -> Iterator[None]:
        """Steps on this computer: their OSError is not one of the place."""
        self.tick()
        try:
            yield
        except OSError as e:
            raise Failed(reason(e, near=True)) from e
        self.tick()

    def _place(self) -> tuple[Path, str, str]:
        """Step 1: the folder answers and is on its disk; the own folder is ours alone; the run is written down."""
        if self._away():
            raise Failed("away")
        with self._here():
            data = self.data = self.state.read()
        own = self._own(data["sub"] or own_name(socket.gethostname(), data["computer"], data["base_id"]))
        with self.there():
            names = self.disk.scan(own)
        copies, _ = self._copies(own, names)
        begun, last = data["begun"], data["last"] or {}
        placed = next((c for c in copies if c.ours and c.name == begun["name"] and c.n == data["n"] + 1), None)
        top = max((c for c in copies if c.ours), key=lambda c: c.n, default=None)
        fresh: dict = {}
        if placed is not None:                           # cut between the list and the state: that copy is whole
            fresh = {"last": {"at": placed.at, "name": placed.name, "size": placed.size}, "n": placed.n}
            begun = {"name": None, "runs": 0}
        elif top is not None and (top.n > data["n"] or top.n == data["n"] and top.name != last.get("name")):
            # another computer with a copy of this state writes here, or this state is old: it gets a folder of its
            # own, and nothing is deleted in this one
            log.warning("autobackup: %s is written by another computer: a new folder is begun", own.name)
            fresh = {"computer": secrets.token_hex(16), "last": None, "n": 0}
            begun = {"name": None, "runs": 0}
            own = self._own(own_name(socket.gethostname(), fresh["computer"], data["base_id"]))
            with self.there():
                names = self.disk.scan(own)
        at = self.now()
        while True:                                      # a clock that went back never meets a name that is taken
            name, created_at = backup._stamp(at.replace(microsecond=0))
            if not any(f"{name}{end}" in names for end in (".json", ".dump")):
                break
            at += timedelta(seconds=1)

        def write(d: dict) -> None:
            d.update(fresh, sub=own.name, begun={"name": name, "runs": begun["runs"] + 1})
            if begun["runs"] >= CUTS and not (d["fail"] or {}).get("since"):
                d["fail"] = failure(d, "not_written", None, self.now(), pressed=True)

        with self._here():
            self.data = self.state.change(write, strict=True)
        for left, size in names.items():
            if size is not None and (left.endswith(".tmp") or left.endswith(".dump") and NAME.fullmatch(left[:-5])
                                     and f"{left[:-5]}.json" not in names):
                with self.there():
                    self.disk.remove(own / left)
        self.copying = True
        return own, name, created_at

    def _own(self, sub: str) -> Path:
        own = self.folder / sub
        with self.there():
            self.disk.make(own)
            self.disk.make(own / "files")
        return own

    def _carried(self, own: Path, work: Path, name: str, created_at: str) -> Near:
        """Steps 2–7: everything the list names stands at the place."""
        for _ in range(ROUNDS):
            with self._here():
                shutil.rmtree(portable.long_path(work), ignore_errors=True)
                work.mkdir(parents=True, mode=0o700)
                if self.disk.free(work) < ((self.data["last"] or {}).get("size") or 0) + NEAR:
                    raise Failed("full_here")
                near = self.dump(self, work, name, created_at)
            near.data.update(kind=AUTO, computer=self.data["computer"], host=socket.gethostname(),
                             n=self.data["n"] + 1, amemo=__version__)
            try:
                sizes = self._files(own, near)
            except Vanished as e:
                log.info("autobackup: %s left the store: the copy begins again", e)
                continue
            self._put(near.dump, own / near.data["file"], near.data["sha256"], new=True)
            self._look(own, near, sizes)
            return near
        raise Cut("files keep leaving the store")

    def _files(self, own: Path, near: Near) -> dict[str, int]:
        """Step 5: the files the place does not have, and a part of the old ones read back; sha256 → size."""
        sizes = {item["sha256"]: item["size"] for item in near.items()}
        stock = self._room(own, sizes, near.data["size"])
        carried = {sha for sha, size in sizes.items() if stock.get(sha) != size}
        for sha in carried:
            sizes[sha] = self._carry(own, near, sha, stock)
        for part in {sha[:2] for sha in carried}:
            with self.there():
                self.disk.sync_folder(own / "files" / part)
        for sha in stock:
            if sha not in carried and again(sha, near.data["n"], self.every):
                self._read_back(own, near, sha, sha in sizes)
        return sizes

    def _carry(self, own: Path, near: Near, sha: str, stock: dict[str, int]) -> int:
        """One file into files/; its size. The one of this computer is damaged — a good one may stand there already."""
        target = own / "files" / sha[:2] / sha
        with self.there():
            self.disk.make(target.parent)
        try:
            return self._put(near.sources[sha], target, sha)
        except Damaged as e:
            if sha in stock and self._same(target, sha):
                log.warning("autobackup: the file %s of the store is damaged, the backup holds the good one", e)
                return stock[sha]
            raise Failed("store", near.titles.get(sha)) from e

    def _read_back(self, own: Path, near: Near, sha: str, needed: bool) -> None:
        """An old file is one for all copies: a bad one is written anew from the store, if it is still there."""
        file = own / "files" / sha[:2] / sha
        with self.there():
            online = places.online_only(file)
        if online:                                       # reading would make the cloud drive download it
            return
        try:
            if self._same(file, sha):
                return
        except OSError:
            if self._away():
                raise
        log.warning("autobackup: the file %s of the backup is damaged", sha)
        if needed:
            self._carry(own, near, sha, {})

    def _room(self, own: Path, needed: dict[str, int], dump: int) -> dict[str, int]:
        """What files/ holds, when the place has room for the rest; else full, before the first byte."""
        for tried in (False, True):
            stock = self._stock(own)
            missing = sum(size for sha, size in needed.items() if stock.get(sha) != size)
            with self.there():
                free = self.disk.free(own)
            if free >= missing + dump + SPARE:
                return stock
            if tried or not self._let_go(own, stock, set(needed)):
                break
        raise Failed("full")

    def _let_go(self, own: Path, stock: dict[str, int], needed: set[str]) -> bool:
        """The person lowered «Хранить» on a full disk: the copies above it go before the new one, but only after the
        newest one was read back whole."""
        with self.there():
            names = self.disk.scan(own)
        copies, readable = self._copies(own, names)
        good = whole(copies, names, stock)
        if not readable or len(good) <= self.keep:
            return False
        newest = good[-1]
        if not self._same(own / f"{newest.name}.dump", newest.sha) \
                or not all(self._same(own / "files" / sha[:2] / sha, sha) for sha in newest.files):
            return False
        self._delete(own, copies, surplus(copies, names, stock, self.keep), stock, needed)
        return True

    def _look(self, own: Path, near: Near, sizes: dict[str, int]) -> None:
        """Step 7: every file of the list stands there. Its size is that of the good bytes, also where the file of the
        store is damaged."""
        stock = self._stock(own)
        for item in near.items():
            sha = item["sha256"]
            item["size"] = sizes[sha]
            if stock.get(sha) != sizes[sha]:             # a share may show an old listing: asked by its name
                with self.there():
                    seen = self.disk.size(own / "files" / sha[:2] / sha)
                if seen != sizes[sha]:
                    raise Failed("check")

    def _list(self, own: Path, work: Path, near: Near, name: str) -> None:
        """Step 8, the last: from here on it is a copy."""
        raw = (json.dumps(near.data, ensure_ascii=False, sort_keys=True) + "\n").encode()
        with self._here():
            (work / "list.json").write_bytes(raw)
        self._put(work / "list.json", own / f"{name}.json", hashlib.sha256(raw).hexdigest(), new=True)
        with self.there():
            self.disk.sync_folder(own)

    def _done(self, near: Near, name: str, created_at: str) -> None:
        def write(d: dict) -> None:
            if self.mine(d):
                d.update(last={"at": created_at, "name": name, "size": near.data["size"]}, n=near.data["n"],
                         want=False, begun={"name": None, "runs": 0}, fail=None)

        self.state.change(write)

    def mine(self, data: dict) -> bool:
        """The run still works for the folder the person chose."""
        return data["path"] == self.path and data["mount"] == self.mount

    def _rotate(self, own: Path, newest: str) -> None:
        """Step 10: the last «Хранить» copies stay."""
        stock = self._stock(own)
        with self.there():
            names = self.disk.scan(own)
        copies, readable = self._copies(own, names)
        if readable and any(c.name == newest for c in copies):
            self._delete(own, copies, surplus(copies, names, stock, self.keep, newest), stock, set())

    def _delete(self, own: Path, copies: list[Copy], gone: list[Copy], stock: dict[str, int], needed: set[str]) -> None:
        """First the list, then its dump, then the files no list names any more. A file that cannot go is left for the
        next time; its list keeps its files."""
        names = {c.name for c in gone}
        left = [c for c in copies if c.name not in names]
        for one in gone:
            if self._remove(own / f"{one.name}.json"):
                self._remove(own / f"{one.name}.dump")
            else:
                left.append(one)
        named = needed.union(*(c.files for c in left))
        for sha in stock:
            if sha not in named:
                self._remove(own / "files" / sha[:2] / sha)

    def _remove(self, file: Path) -> bool:
        with self.there():
            try:
                self.disk.remove(file)
            except FileNotFoundError:
                pass
            except OSError as e:
                log.warning("autobackup: %s is not removed: %s", file.name, e)
                return False
        return True

    def look(self) -> None:
        """Once a day: the list of the last copy is still there. Gone with its folder or its disk — the copy is due."""
        last = self.data["last"]["name"]
        if self._away():
            return
        with self.there():
            found = os.path.lexists(self.folder / (self.data["sub"] or "") / f"{last}.json")
        if not found and not self._away():
            log.warning("autobackup: the copy %s is no longer in its folder", last)
            self.state.change(lambda d: d.update(last=None) if (d["last"] or {}).get("name") == last else None)


def _pieces(source: Path) -> Iterator[bytes]:
    """The bytes of a file of this computer; gone — Vanished, not to be read — Damaged."""
    try:
        with open(source, "rb") as f:
            while chunk := f.read(CHUNK):
                yield chunk
    except FileNotFoundError:
        raise Vanished(str(source)) from None
    except OSError as e:
        raise Damaged(str(source)) from e


# The near half: the snapshot of the base and of the store, and pg_dump


class Base:
    """Steps 3 and 4 on the real base. The lock of the objects is held only while the store is walked: no big file is
    read under it, and pg_dump reads the same snapshot after it."""

    def __init__(self, settings: Callable):
        self.settings = settings                     # the documents folder changes without a restart

    def __call__(self, run: Run, work: Path, name: str, created_at: str) -> Near:
        settings = self.settings()
        try:
            backup._tool("pg_dump")
        except BackupError as e:
            raise Failed("no_tool") from e
        near = Near(work / "pg" / f"{name}.dump", {})
        kept: dict = {}
        try:
            with psycopg.connect(settings.dsn, autocommit=True) as lock:
                lock.execute("SET idle_session_timeout = 0")
                end = monotonic() + STORE
                while not lock.execute("SELECT pg_try_advisory_lock(%s)", (objects.OBJECTS_LOCK,)).fetchone()[0]:
                    if monotonic() >= end:
                        raise Cut("the store is not free")
                    run.wait(1)                      # a plain wait for the lock would not see the end of the program

                def during(conn) -> None:
                    kept.update(self._objects(conn, settings, near, work, run))
                    lock.execute("SELECT pg_advisory_unlock(%s)", (objects.OBJECTS_LOCK,))

                made = backup._dump(settings.dsn, work / "pg", name, created_at, during=during,
                                    run=partial(pg_dump, run, work / "pg" / f"{name}.dump.tmp"))
        except (psycopg.Error, BackupError) as e:
            raise Failed("database") from e
        near.data.update({k: v for k, v in made.items() if k not in ("dump", "manifest")}, **kept, agent=settings.agent)
        return near

    def _objects(self, conn, settings, near: Near, work: Path, run: Run) -> dict:
        root = Path(settings.data)
        rooted = (root / "0=ocfl_1.1").is_file()
        if not rooted and objects.volume_away(conn, ObjectStore(root, settings.docs)):
            log.warning("autobackup: %s: no store root, but the base has copies: the volume is not connected", root)
            raise Failed("not_written")
        store = ObjectStore(root) if rooted else None
        versions, outside, _ = backup._split_versions(conn, store, backup._file_versions(conn), look=False)
        versions, outside = backup._required(conn, store, versions, outside)
        small = work / "files"
        small.mkdir()
        files: list[dict] = []
        inventories: dict[str, dict] = {}
        if store is not None:
            try:
                with store._locked():
                    files = walk(root, near, small, inventories, run.tick)
            except BackupError as e:                 # a link or a device in the store
                raise Failed("not_written") from e
        paths = {item["path"]: item["sha256"] for item in files}
        lost = next((v for v in versions if not holds(v, inventories, paths)), None)
        if lost is not None:                         # a restore would refuse such a copy
            row = conn.execute("SELECT original_name FROM object WHERE id = %s", (lost["object"],)).fetchone()
            raise Failed("store", row[0] if row else None)
        return {"objects": {"files": files, "file_versions": versions, "outside": outside, "missing": None,
                            "carried": [], "outside_files": backup._outside_files(outside, [])},
                "held": self._held(conn, settings, near)}

    def _held(self, conn, settings, near: Near) -> list[dict]:
        """Bytes without a place (amemo/held.py): the state folder is their only home."""
        titles, out = dict(conn.execute("SELECT digest, name FROM object_held").fetchall()), []
        folder = Path(settings.state) / "held"
        for file in sorted(folder.iterdir()) if folder.is_dir() else ():
            sha = file.name.removeprefix("sha256-")
            if SHA.fullmatch(sha) and file.is_file() and not file.is_symlink():
                near.sources.setdefault(sha, file)
                near.titles.setdefault(sha, titles.get(f"sha256:{sha}") or file.name)
                out.append({"file": file.name, "size": file.stat().st_size, "sha256": sha})
        return out


def walk(root: Path, near: Near, small: Path, inventories: dict[str, dict], tick: Callable[[], None]) -> list[dict]:
    """The files of the store: [{path, size, sha256}]. A file of a version never changes in place, so its sha256 is
    taken from the inventory and the bytes are read later, without a lock; everything else (inventories, marks, a file
    no inventory names) is copied into small now. inventories: the path of an object → its inventory."""
    src, out = portable.long_path(Path(root)), []
    known: dict[str, str] = {}                       # path in the store → sha256, of the object being walked
    for folder, dirs, names in os.walk(src, followlinks=False):
        tick()
        folder = Path(folder)
        if folder == src and INNER_DEPOSIT in dirs:  # the trace of a writing that was cut
            dirs.remove(INNER_DEPOSIT)
        backup._check_entries(folder, sorted(dirs + names))
        dirs.sort()
        rel = folder.relative_to(src).as_posix()
        if "0=ocfl_object_1.1" in names:
            inventories[rel] = found = _inventory(folder / "inventory.json")
            known = {f"{rel}/{path}": sha for sha, paths in found["manifest"].items() for path in paths}
            near.titles.update({sha: title[0] for version in found["versions"].values()
                                for sha, title in version["state"].items()})
        for name in sorted(names):
            file, path = folder / name, name if rel == "." else f"{rel}/{name}"
            sha, size = known.get(path), file.stat().st_size
            if sha is None:
                sha, size = _keep(file, small)
                near.sources.setdefault(sha, small / sha)
            else:
                near.sources.setdefault(sha, file)
            out.append({"path": path, "size": size, "sha256": sha})
    return out


def _inventory(file: Path) -> dict:
    """manifest and versions of an object; one that cannot be read names nothing, and holds() finds that out."""
    empty = {"manifest": {}, "versions": {}}
    try:
        data = json.loads(file.read_bytes())
        found = {"manifest": {sha: list(paths) for sha, paths in data["manifest"].items() if SHA.fullmatch(sha)},
                 "versions": {n: {"state": {sha: list(t) for sha, t in v["state"].items() if t}}
                              for n, v in data["versions"].items()}}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return empty
    return found


def _keep(file: Path, small: Path) -> tuple[str, int]:
    h, size, tmp = hashlib.sha256(), 0, small / "new.tmp"
    with open(file, "rb") as fin, open(tmp, "wb") as fout:
        for chunk in iter(lambda: fin.read(CHUNK), b""):
            h.update(chunk)
            size += len(chunk)
            fout.write(chunk)
    os.replace(tmp, small / h.hexdigest())
    return h.hexdigest(), size


def holds(version: dict, inventories: dict[str, dict], paths: dict[str, str]) -> bool:
    """The store holds the bytes of this version, by its inventories (what backup._check_store asks of a copy).
    paths: path in the store → sha256."""
    sha = version["digest"].removeprefix("sha256:")
    for key, n in ((version["object"], version["n"]), (version["digest"], 1)):
        rel = layout_path(ocfl_id(key))
        found = inventories.get(rel) or {"manifest": {}, "versions": {}}
        state = (found["versions"].get(f"v{n}") or {}).get("state") or {}
        content = found["manifest"].get(sha, [])[:1]
        if list(state) == [sha] and any(paths.get(f"{rel}/{path}") == sha for path in content):
            return True
    return False


def pg_dump(run: Run, file: Path, argv: list[str], env: dict, password: str | None, stage: str) -> None:
    """backup._run for a service at work: a low priority, an end within a second when the run is ended, and no waiting
    for ever: a dump that waits for a lock would hold every update back."""
    flags = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    with tempfile.TemporaryFile() as err:
        try:
            process = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=err,
                                       creationflags=flags)
        except OSError as e:
            raise BackupError(f"{stage}: {argv[0]} does not start: {e}") from None
        try:
            if not portable.WINDOWS:
                with contextlib.suppress(OSError):
                    os.setpriority(os.PRIO_PROCESS, process.pid, 10)
            size, since = -1, monotonic()
            while True:
                with contextlib.suppress(subprocess.TimeoutExpired):
                    process.wait(0.2)
                    break
                run.tick()
                grown = file.stat().st_size if file.exists() else 0
                if grown != size:
                    size, since = grown, monotonic()
                elif monotonic() - since > STANDS:
                    raise BackupError(f"{stage}: it stands still for {STANDS} s")
                if run.disk.free(file.parent) < LOW:
                    raise Failed("full_here")
        except BaseException:
            process.kill()
            process.wait()
            raise
        if process.returncode != 0:
            if run.disk.free(file.parent) < LOW:
                raise Failed("full_here")
            err.seek(0)
            detail = err.read().decode("utf-8", "replace").strip()[-2000:]
            if password:
                detail = detail.replace(password, "***")
            raise BackupError(f"{stage}: exited with code {process.returncode}: {detail}")


# The service


class Autobackup:
    """The clock of the service and what its page asks. settings() — those of now; held_back() — an update is being
    installed or notes are being moved: a copy waits. now, zone, disk and dump are given by tests."""

    def __init__(self, settings: Callable, base_id: str, *, held_back: Callable[[], bool] = lambda: False,
                 now: Callable[[], datetime] = lambda: datetime.now(timezone.utc), zone: tzinfo | None = None,
                 disk: Disk | None = None, dump: Callable | None = None):
        self.settings, self.held_back, self.now, self.zone = settings, held_back, now, zone
        self.disk, self.dump = disk or Disk(), dump or Base(settings)
        self.state = State(settings().state, str(base_id), now)
        self.lock = threading.RLock()                # the four below
        self.run: Run | None = None
        self.pressed = False                         # a press of this session: it does not wait for HOLD
        self.seen: datetime | None = None
        self.looked: date | None = None
        self.hold = now()
        self.wake, self.stopping = threading.Event(), threading.Event()
        self.thread = threading.Thread(target=self._loop, name="amemo-autobackup", daemon=True)

    # for the service

    def start(self) -> None:
        self.thread.start()

    def close(self, timeout: float = 3) -> None:
        """End the clock and a run; the desktop app waits 8 s for the whole service."""
        self.stopping.set()
        self.wake.set()
        with self.lock:                              # no run begins after this
            run = self.run
        if run is not None:
            run.stopping.set()
        end = monotonic() + timeout
        for thread in (run.thread if run is not None else None, self.thread):
            if thread is not None and thread.is_alive():
                thread.join(max(0.0, end - monotonic()))

    def busy(self) -> bool:
        """A copy is being made: an update waits for it."""
        run = self.run
        return run is not None and run.copying and not run.lost and run.alive()

    # for the page

    def view(self) -> dict:
        data = self.state.read()
        running = self.busy() or data["want"]
        fail = data["fail"] or {}
        shown = not running and bool(fail.get("since"))
        return {"on": data["on"], "folder": data["folder"], "every": data["every"], "keep": data["keep"],
                "last": (data["last"] or {}).get("at"),
                "state": "running" if running else "failed" if shown else "idle",
                "reason": fail["reason"] if shown else None, "name": fail.get("name") if shown else None}

    def press(self) -> dict:
        """[Сделать сейчас] and [Повторить]; also with the switch off."""
        with self.lock:
            data, run = self.state.read(), self.run
            if not data["path"]:
                raise Refused("folder_needed")
            if self._stuck(data):                    # the old thread still hangs in this dead disk
                self._fail(run, "away", None, pressed=True)
            elif not self.busy():
                self.state.change(lambda d: d.update(want=True))
                self.pressed = True
                self.wake.set()
        return self.view()

    def save(self, *, on: bool | None = None, folder: str | None = None, every: str | None = None,
             keep: int | None = None) -> dict:
        """What the person chose. A folder is tried first; Refused or OSError changes nothing."""
        found = self._try(folder) if folder is not None else None
        was: dict = {}

        def edit(d: dict) -> None:
            was.update(on=d["on"])
            if on is not None or found is not None:
                d.update(begun={**d["begun"], "runs": 0}, fail=None)
            if found is not None:
                d.update(folder=found[0], path=str(found[1]), mount=found[2])
            if on is not None:
                d["on"] = on
            if every is not None:
                d["every"] = every
            if keep is not None:
                d["keep"] = keep
            if d["on"] and not d["path"]:
                raise Refused("folder_needed")
            if found is not None and d["on"]:
                d["want"] = True                     # the first copy into a new folder begins at once
            elif was["on"] and not d["on"]:
                d["want"] = False

        with self.lock:
            data = self.state.change(edit, strict=True)
            self.pressed = self.pressed or data["want"]
            if found is not None or on:
                self.looked = None                   # is the last copy in this folder at all
            run = self.run
            if run is not None and (not run.mine(data) or was["on"] and not data["on"]):
                run.stopping.set()                   # its result counts for nothing
            self.wake.set()
        return self.view()

    def _try(self, folder: str) -> tuple[str, Path, str]:
        got: list = []

        def go() -> None:
            try:
                got.append(choose(folder, self.settings(), self.disk))
            except Refused as e:
                got.append(e)
            except Exception as e:  # noqa: BLE001 — a disk that breaks while it is looked at
                log.warning("autobackup: the folder cannot be tried: %s", e)
                got.append(Refused("away"))

        thread = threading.Thread(target=go, name="amemo-autobackup-folder", daemon=True)
        thread.start()
        thread.join(TRY)
        one = got[0] if got else Refused("away")
        if isinstance(one, Refused):
            raise one
        return one

    # the clock

    def _loop(self) -> None:
        while not self.stopping.is_set():
            self.wake.clear()
            try:
                self.look()
            except Exception as e:  # noqa: BLE001 — the clock never ends with an exception
                log.warning("autobackup: the look at the clock failed: %s", e)
            self.stopping.wait(0.5)                  # whatever wakes it: never a loop without a rest
            if not self.stopping.is_set():
                self.wake.wait(LOOK)

    def _stuck(self, data: dict) -> bool:
        """A lost run still hangs in the folder of now: no second thread goes after it."""
        run = self.run
        return run is not None and run.lost and run.alive() and run.mine(data)

    def look(self) -> None:
        """One look: a silent run is lost, a copy that is due begins."""
        now = self.now()
        with self.lock:
            if self.seen is None or abs(now - self.seen) > AWAKE:
                self.hold = now + HOLD
            self.seen = now
            run = self.run
            if run is not None and run.alive() and not run.lost:
                if run.silent() > SILENT:
                    run.lost = True
                    self._fail(run, "away", None)
                    self._release(run)
                return
            data = self.state.read()
            if self.state.memory is not None:        # the disk may take it now
                data = self.state.change(lambda d: None)
            wanted, today = due(data, now, self.zone), now.astimezone(self.zone).date()
            check = not wanted and data["on"] and data["last"] and not data["fail"] and self.looked != today
            if self.stopping.is_set() or not (wanted or check) or not self.pressed and now < self.hold:
                return
            if self._stuck(data):
                if wanted:
                    self._fail(run, "away", None)
                return
            if wanted and self.held_back():
                return
            self._begin(data, now, today, bool(check))

    def _begin(self, data: dict, now: datetime, today: date, check: bool) -> None:
        run = Run(self.state, data, disk=self.disk, now=self.now, dump=self.dump, pressed=data["want"])
        try:
            self.state.root.mkdir(parents=True, exist_ok=True, mode=0o700)
            guard = portable.try_file_lock(self.state.root / "run.lock")
            free = guard.__enter__()
        except OSError as e:
            log.warning("autobackup: the state folder: %s", e)
            self._fail(run, reason(e, near=True), None)
            return
        run.guard = guard
        # another service on this state makes a copy now: a look a minute later; and it may just have made one
        if not free or not check and not due(self.state.read(), now, self.zone):
            self._release(run)
            return
        self.pressed = False
        if check:
            self.looked = today
        self.run = run
        run.thread = threading.Thread(target=self._go, args=(run, run.look if check else run.copy),
                                      name="amemo-autobackup-run", daemon=True)
        run.thread.start()

    def _release(self, run: Run) -> None:
        with self.lock:
            guard, run.guard = run.guard, None
        if guard is not None:
            guard.__exit__(None, None, None)

    def _go(self, run: Run, work: Callable[[], None]) -> None:
        try:
            work()
        except Cut as e:
            log.info("autobackup: the run is cut: %s", e)
            self._cut(run)
        except Failed as e:
            log.warning("autobackup: %s: %s", e.reason, e.__cause__ or e.name or "")
            self._fail(run, e.reason, e.name)
        except Exception:  # noqa: BLE001 — whatever it was, there is no backup, and the person must know
            log.warning("autobackup: the run failed", exc_info=True)
            self._fail(run, "not_written", None)
        finally:
            run.copying = False
            self._release(run)
            self.wake.set()

    def _fail(self, run: Run, why: str, name: str | None, *, pressed: bool = False) -> None:
        """Write the failure down, if the run still works for the person's folder. A lost one was written down by the
        clock when it was declared so."""
        if run.lost and run.thread is threading.current_thread():
            return

        def write(d: dict) -> None:
            asked = pressed or run.pressed or d["want"]
            if run.mine(d) and (d["on"] or asked):       # the name stays: a slow disk may still bring that list
                d.update(fail=failure(d, why, name, self.now(), pressed=asked), want=False,
                         begun={**d["begun"], "runs": 0})

        self.state.change(write)

    def _cut(self, run: Run) -> None:
        """Not a failure, and still due. But a computer that is always switched off too early would stay without a
        backup and without a word: the third run in a row is one."""
        def write(d: dict) -> None:
            if run.mine(d) and d["begun"]["runs"] >= CUTS:
                d.update(fail=failure(d, "not_written", None, self.now(), pressed=True), want=False)

        if not run.lost:
            self.state.change(write)
