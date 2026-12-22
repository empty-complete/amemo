"""The one registered OS schedule of the background pass: a systemd user timer on Linux, a Task Scheduler task on
Windows. Both run `amemo maintain run --once --scheduled` daily and catch up after sleep or power-off (Persistent=,
StartWhenAvailable). The schedule only starts the command; whether a pass runs (enabled, paused, lease) is decided
in the database, so installing or removing the schedule never changes the owner's switches.

plan() computes the files and commands without touching anything; apply() performs them with an injected runner
(tests pass a recorder). Files carry a marker line: a file without it is not ours and is never overwritten or
deleted. Installing twice keeps a valid registration; missing registrations are repaired. No secret or DSN goes into the files.
"""
from __future__ import annotations

import csv
import os
import shlex
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID
from xml.sax.saxutils import escape

NAME = "amemo-maintain"
MARKER = "# amemo:managed"
MARKER_XML = "<!-- amemo:managed -->"
ARGS = ["maintain", "run", "--once", "--scheduled"]
COMMAND_TIMEOUT = 60


class ScheduleError(RuntimeError):
    """The schedule cannot be installed or removed as asked."""


def name_for(vault: str | None) -> str:
    """Use the complete vault ID; the first twelve UUIDv7 digits are only a timestamp."""
    if not vault:
        return NAME
    return f"{NAME}-{UUID(vault).hex}"


def _check_config(config: str | None) -> None:
    if config is not None and (not config or any(c in config for c in '"%\n\r') or config != config.strip()):
        raise ScheduleError(f"the config path {config!r} cannot be written into a schedule safely")


@dataclass
class FileChange:
    path: Path
    before: str | None
    after: str | None                   # None — remove
    encoding: str = "utf-8"

    @property
    def action(self) -> str:
        return "create" if self.before is None else "remove" if self.after is None else "modify"


@dataclass
class Report:
    platform: str
    dry_run: bool
    remove: bool
    name: str = NAME
    changes: list[FileChange] = field(default_factory=list)
    commands: list[list[str]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    @property
    def changed(self) -> bool:
        return bool(self.changes or self.commands)

    def to_json(self) -> dict:
        return {"name": self.name, "platform": self.platform, "dry_run": self.dry_run, "remove": self.remove,
                "changed": self.changed, "changes": [{"path": str(c.path), "action": c.action} for c in self.changes],
                "commands": [_show(c) for c in self.commands], "notes": self.notes}

    def lines(self) -> list[str]:
        verb = {"create": "Created", "remove": "Removed", "modify": "Modified"}
        would = {"create": "Would create", "remove": "Would remove", "modify": "Would modify"}
        out = [f"{'Would run' if self.dry_run else 'Ran'}: {_show(c)}" for c in self.commands]
        out += [f"{(would if self.dry_run else verb)[c.action]}: {c.path}" for c in self.changes]
        out += self.notes
        if not self.changed:
            out.append("No changes needed.")
        return out


def _show(argv: list[str]) -> str:
    return subprocess.list2cmdline(argv) if os.name == "nt" else shlex.join(argv)


# --- texts ---

def _systemd_word(word: str) -> str:
    if word and all(c.isalnum() or c in "/._-:+=@," for c in word):
        return word
    return '"' + word.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _arguments(vault: str | None) -> list[str]:
    return [*ARGS, "--vault", str(UUID(vault))] if vault else ARGS


def service_text(amemo: list[str], config: str | None = None, vault: str | None = None) -> str:
    exec_start = " ".join(_systemd_word(w) for w in [*amemo, *_arguments(vault)]).replace("%", "%%")
    environment = f'Environment="AMEMO_CONFIG={config}"\n' if config else ""
    return (f"{MARKER}\n[Unit]\nDescription=amemo background maintenance pass\n\n"
            f"[Service]\nType=oneshot\n{environment}ExecStart={exec_start}\nNice=10\n")


def timer_text() -> str:
    return (f"{MARKER}\n[Unit]\nDescription=Daily amemo background maintenance pass\n\n"
            "[Timer]\nOnCalendar=daily\nPersistent=true\nRandomizedDelaySec=15min\n\n"
            "[Install]\nWantedBy=timers.target\n")


def task_xml(amemo: list[str], config: str | None = None, vault: str | None = None) -> str:
    args = subprocess.list2cmdline([*amemo[1:], *_arguments(vault)])
    if config:                      # Task Scheduler has no environment for an action: set it through cmd.exe
        args = f'/d /c "set "AMEMO_CONFIG={config}" && {subprocess.list2cmdline([amemo[0]])} {args}"'
        amemo = ["cmd.exe", *amemo[1:]]
    return f"""<?xml version="1.0" encoding="UTF-16"?>
{MARKER_XML}
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Daily amemo background maintenance pass</Description>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>2026-01-01T03:30:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay>
        <DaysInterval>1</DaysInterval>
      </ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{escape(amemo[0])}</Command>
      <Arguments>{escape(args)}</Arguments>
    </Exec>
  </Actions>
</Task>
"""


# --- locations ---

def _systemd_dir(env: Mapping[str, str]) -> Path:
    base = env.get("XDG_CONFIG_HOME") or os.path.join(env.get("HOME") or str(Path.home()), ".config")
    return Path(base) / "systemd" / "user"


def _task_file(env: Mapping[str, str], name: str = NAME) -> Path:
    base = env.get("LOCALAPPDATA")
    if not base:
        raise ScheduleError("LOCALAPPDATA is not set: the Task Scheduler definition has nowhere to live")
    return Path(base) / "amemo" / f"{name}.xml"


def _read(path: Path, encoding: str = "utf-8") -> str | None:
    try:
        return path.read_text(encoding=encoding)
    except FileNotFoundError:
        return None
    except UnicodeError:
        return ""                       # unreadable as ours — treated as foreign


def _ours(text: str | None, marker: str) -> bool:
    return text is not None and marker in text.splitlines()[:2]


def _effective_name(env, windows, vault, config):
    """Reuse an existing short-name definition only when its vault or its original config matches."""
    full = name_for(vault)
    if not vault or (windows and not env.get("LOCALAPPDATA")):
        return full
    legacy = f"{NAME}-{UUID(vault).hex[:12]}"
    if windows:
        text = _read(_task_file(env, legacy), "utf-16")
        marker = MARKER_XML
    else:
        text = _read(_systemd_dir(env) / f"{legacy}.service")
        marker = MARKER
    if not _ours(text, marker):
        return full
    # The first update binds an older schedule to the immutable vault ID in its command.
    if "--scheduled --vault " in text:
        return legacy if f"--scheduled --vault {UUID(vault)}" in text else full
    if not config and "AMEMO_CONFIG=" not in text:
        return legacy
    if config:
        bound = (f'"AMEMO_CONFIG={escape(config)}" &amp;&amp;' in text if windows else
                 f'Environment="AMEMO_CONFIG={config}"' in text.splitlines())
        if bound:
            return legacy
    return full


# --- plan / apply ---

def plan(env: Mapping[str, str], *, amemo: list[str], windows: bool, remove: bool = False,
         dry_run: bool = False, vault: str | None = None, config: str | None = None) -> Report:
    if not amemo:
        raise ScheduleError("no amemo command to schedule")
    _check_config(config)
    name = _effective_name(env, windows, vault, config)
    if windows:
        return _plan_windows(env, amemo, remove, dry_run, name, config, vault)
    return _plan_systemd(env, amemo, remove, dry_run, name, config, vault)


def _plan_systemd(env, amemo, remove, dry_run, name=NAME, config=None, vault=None) -> Report:
    report = Report("systemd", dry_run, remove, name)
    folder = _systemd_dir(env)
    wanted = {f"{name}.service": service_text(amemo, config, vault), f"{name}.timer": timer_text()}
    for filename, text in wanted.items():
        path = folder / filename
        before = _read(path)
        if before is not None and not _ours(before, MARKER):
            if remove:
                report.notes.append(f"Kept {path}: it was not written by amemo.")
                continue
            raise ScheduleError(f"{path} exists and was not written by amemo; remove or rename it first")
        if remove:
            if before is not None:
                report.changes.append(FileChange(path, before, None))
        elif before != text:
            report.changes.append(FileChange(path, before, text))
    ours_removed = [c for c in report.changes if c.after is None]
    if remove:
        if any(c.path.name.endswith(".timer") for c in ours_removed):
            report.commands.append(["systemctl", "--user", "disable", "--now", f"{name}.timer"])
        if ours_removed:
            report.commands.append(["systemctl", "--user", "daemon-reload"])
    elif report.changes:
        report.commands = _install_commands(report.platform, name, env)
    return report


def _plan_windows(env, amemo, remove, dry_run, name=NAME, config=None, vault=None) -> Report:
    report = Report("windows", dry_run, remove, name)
    path = _task_file(env, name)
    before = _read(path, "utf-16")
    if before is not None and not _ours(before, MARKER_XML):
        if remove:
            report.notes.append(f"Kept {path}: it was not written by amemo.")
            return report
        raise ScheduleError(f"{path} exists and was not written by amemo; remove or rename it first")
    if remove:
        if before is not None:
            report.commands.append(["schtasks", "/Delete", "/TN", name, "/F"])
            report.changes.append(FileChange(path, before, None, "utf-16"))
        return report
    text = task_xml(amemo, config, vault)
    if before != text:
        report.changes.append(FileChange(path, before, text, "utf-16"))
        report.commands = _install_commands(report.platform, name, env)
    return report


Runner = Callable[[list[str], Mapping[str, str]], None]


def verify_retirement(report, env):
    """The cached managed XML is insufficient when a Windows task was replaced in place."""
    if report.platform != "windows" or not report.commands:
        return
    if registration_absent(env, "windows", report.name):
        report.commands.clear()
        return
    from xml.etree import ElementTree

    def identity(xml):
        task = ElementTree.fromstring(xml)
        actions = task.find("{*}Actions")
        if actions is None or len(actions) != 1 or not actions[0].tag.endswith("}Exec"):
            raise ValueError("unexpected task action")
        return (task.findtext("{*}RegistrationInfo/{*}Description"),
                tuple((child.tag, child.text) for child in actions[0]))

    try:
        result = subprocess.run(["schtasks", "/Query", "/TN", report.name, "/XML"], env=dict(env),
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=5)
        if result.returncode or identity(result.stdout) != identity(report.changes[0].before):
            raise ValueError("different task")
    except (ValueError, ElementTree.ParseError, OSError, subprocess.TimeoutExpired) as exc:
        raise ScheduleError("Could not verify the registered amemo task. It was kept.") from exc


def run_command(argv: list[str], env: Mapping[str, str]) -> None:
    """The real runner: raise ScheduleError with the command's last output line on failure."""
    try:
        done = subprocess.run(argv, env=dict(env), capture_output=True, text=True, errors="replace",
                              timeout=COMMAND_TIMEOUT, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ScheduleError(f"{_show(argv)}: {e}") from None
    if done.returncode != 0:
        tail = (done.stderr or done.stdout or "").strip().splitlines()[-1:] or [""]
        raise ScheduleError(f"{_show(argv)}: exit code {done.returncode} {tail[0]}".rstrip())


def _write(change: FileChange) -> None:
    if change.after is None:
        change.path.unlink(missing_ok=True)
        return
    change.path.parent.mkdir(parents=True, exist_ok=True)
    data = change.after.encode("utf-16") if change.encoding == "utf-16" else change.after.encode("utf-8")
    fd, tmp = tempfile.mkstemp(dir=change.path.parent, prefix=f".{change.path.name}.", suffix=".amemo-tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.replace(tmp, change.path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def registration_present(env: Mapping[str, str], platform: str, name: str) -> bool:
    """Check the scheduler itself. A stray definition does not make the daily job runnable."""
    if platform == "windows":
        commands = [["schtasks", "/Query", "/TN", name]]
    else:
        commands = [["systemctl", "--user", check, "--quiet", f"{name}.timer"]
                    for check in ("is-enabled", "is-active")]
    try:
        for argv in commands:
            result = subprocess.run(argv, env=dict(env), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, timeout=5)
            if result.returncode:
                return False
    except (OSError, subprocess.TimeoutExpired):
        return False
    return True


class Remembered:
    """registration_present() at most once per `ttl` seconds for each scheduler entry: the service's status requests
    ask this instead of starting systemctl or schtasks every time. apply() forgets every answer, so a change made in the
    settings shows at once; a change made outside the service shows within `ttl`."""

    def __init__(self, ttl: float = 60.0, clock: Callable[[], float] = time.monotonic):
        self.ttl, self.clock = ttl, clock
        self._answers: dict[tuple, tuple[float, bool]] = {}
        self._lock = threading.Lock()

    def __call__(self, env: Mapping[str, str], platform: str, name: str) -> bool:
        key = (platform, name, tuple(sorted(env.items())))
        now = self.clock()
        with self._lock:
            known = self._answers.get(key)
            if known is not None and now - known[0] < self.ttl:
                return known[1]
        present = registration_present(env, platform, name)
        with self._lock:
            self._answers[key] = (now, present)
        return present

    def forget(self) -> None:
        with self._lock:
            self._answers.clear()


REMEMBERED = Remembered()


def registration_absent(env: Mapping[str, str], platform: str, name: str) -> bool:
    """Confirm removal; inability to query the scheduler is not evidence that the task is gone."""
    if platform == "windows":
        # Querying one nonexistent task returns the same exit code as an inaccessible scheduler.
        argv = ["schtasks", "/Query", "/FO", "CSV", "/NH"]
    else:
        argv = ["systemctl", "--user", "show", "--property=LoadState,ActiveState,UnitFileState", f"{name}.timer"]
    try:
        result = subprocess.run(argv, env=dict(env), stdin=subprocess.DEVNULL, capture_output=True,
                                text=True, errors="replace", timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return False
    if platform == "windows":
        if result.returncode:
            return False
        return not any(row and row[0].lstrip("\\").casefold() == name.casefold()
                       for row in csv.reader(result.stdout.splitlines()))
    states = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    return (result.returncode in (0, 4) and states.get("ActiveState") in {"inactive", "failed"} and
            states.get("UnitFileState") in {"", "disabled", "masked", "not-found"})


def _install_commands(platform: str, name: str, env: Mapping[str, str]) -> list[list[str]]:
    if platform == "windows":
        return [["schtasks", "/Create", "/TN", name, "/XML", str(_task_file(env, name)), "/F"]]
    return [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", f"{name}.timer"]]


def apply(report: Report, env: Mapping[str, str], *, runner: Runner = run_command) -> Report:
    """Reconcile owned files with the OS registration. Restore changed files if a step fails."""
    if report.dry_run:
        return report
    try:
        return _apply(report, env, runner)
    finally:
        REMEMBERED.forget()


def _apply(report: Report, env: Mapping[str, str], runner: Runner) -> Report:
    if not report.remove and not report.commands and not registration_present(env, report.platform, report.name):
        report.commands = _install_commands(report.platform, report.name, env)
    written = []
    deletes = [c for c in report.changes if c.after is None]

    def write(change):
        _write(change)
        written.append(change)

    try:
        for change in report.changes:
            if change.after is not None:
                write(change)
        for argv in report.commands:
            if report.remove and argv[-1] == "daemon-reload":
                for change in deletes:
                    write(change)
                deletes = []
            try:
                runner(argv, env)
            except ScheduleError:
                # schtasks /Delete fails if Windows already removed the task on a previous attempt.
                if report.platform != "windows" or not report.remove or not registration_absent(env, "windows", report.name):
                    raise
        if not report.remove and report.commands and not registration_present(env, report.platform, report.name):
            raise ScheduleError(f"{report.name}: the OS scheduler did not confirm the registration")
        for change in deletes:
            write(change)
        if report.remove and report.commands and not registration_absent(env, report.platform, report.name):
            raise ScheduleError(f"{report.name}: the OS scheduler did not confirm removal")
    except BaseException:
        for change in reversed(written):
            _write(FileChange(change.path, change.after, change.before, change.encoding))
        raise
    return report


def status(env: Mapping[str, str], *, windows: bool, vault: str | None = None, config: str | None = None,
           present: Callable[[Mapping[str, str], str, str], bool] | None = None) -> dict:
    """Whether amemo owns the definition and the OS scheduler confirms its registration. present — how to ask the
    scheduler: registration_present by default, REMEMBERED in the service."""
    present = present or registration_present
    name = _effective_name(env, windows, vault, config or env.get("AMEMO_CONFIG"))
    if windows:
        try:
            installed = _ours(_read(_task_file(env, name), "utf-16"), MARKER_XML)
        except ScheduleError:
            installed = False
        return {"installed": installed and present(env, "windows", name), "name": name, "platform": "windows"}
    folder = _systemd_dir(env)
    installed = all(_ours(_read(folder / f"{name}.{ext}"), MARKER) for ext in ("service", "timer"))
    return {"installed": installed and present(env, "systemd", name), "name": name, "platform": "systemd"}
