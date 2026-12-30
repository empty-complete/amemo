"""Публичный адрес для облачных чатов одной кнопкой: помощник amemo-gate (gate/main.go, Tailscale Funnel через
tsnet) под управлением службы.

Помощник ставится колесом amemo-gate (amemo[web]) и запускается только после нажатия человека (POST
/cloud-access/start, session.person_only) — или при старте службы, если человек включил доступ раньше и адрес дал
помощник. Перед запуском файл копируется в AMEMO_STATE/gate/bin и его SHA-256 сверяется с закреплённым в
amemo/service/gate.sha256.json: не совпал — не запускается. Состояние узла Tailscale — в AMEMO_STATE/gate/node.
Помощник ведёт только на облачный порт 127.0.0.1 (порт службы он отказывается открывать сам).

Состояния (как в GET /cloud-access): idle — не запущен; starting — и снова, когда человек своё сделал; needs_sign_in
и needs_approval — со ссылкой для человека; ready — адрес готов; failed — причина одной фразой (английская, перевод —
в интерфейсе по ключу). У ожидания detail — что его держит (правила Tailscale, нет связи); прежний помощник его не
называет и не повторяет starting — тогда состояние просто ждёт ready.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import platform
import shutil
import subprocess
import sys
import sysconfig
import threading
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path

log = logging.getLogger("amemo.service")

HOSTNAME = "amemo"                       # имя узла в сети человека: нейтральное, без имени человека
STOP_WAIT = 5.0                          # с на чистую остановку после закрытия stdin; затем terminate, kill
LINE_LIMIT = 4096
# причины отказа — короткие фразы; интерфейс переводит их по словам (features/cloud/api.ts, detailKey)
NOT_SHIPPED = "the public address helper is not installed with this amemo"
DAMAGED = "the public address helper is damaged: reinstall amemo"
STOPPED = "the public address helper stopped"
LOST = "the public address stopped working: amemo is trying again"
# слова помощника о правилах Tailscale (gate/main.go, notCovered): догадка, человек мог просто ещё не разрешить
POLICY_GUESS = "the Tailscale policy may not cover it"


PREPARE = "the public address helper could not be prepared"


class GateError(RuntimeError):
    """Помощник нельзя запустить: нет файла под эту платформу или он не совпал с закреплённой суммой. retry —
    причина может пройти сама (ошибка файловой системы, запуск процесса): служба пробует снова, а не выключает
    доступ."""

    def __init__(self, reason: str, *, retry: bool = False):
        super().__init__(reason)
        self.retry = retry


def platform_key(system: str | None = None, machine: str | None = None) -> str | None:
    """linux-amd64, darwin-arm64, windows-amd64 …; None — платформа без помощника. На Windows — архитектура самого
    Python, а не машины: x64-Python на Windows для ARM ставит колесо win_amd64, а platform.machine() там говорит
    ARM64 (ревью R14, R27)."""
    system = (system or sys.platform).lower()
    if machine is None and system == "win32":
        machine = {"win-amd64": "amd64", "win-arm64": "arm64"}.get(sysconfig.get_platform(), "")
    machine = (machine or platform.machine()).lower()
    goos = {"linux": "linux", "darwin": "darwin", "win32": "windows"}.get(system)
    goarch = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(machine)
    return f"{goos}-{goarch}" if goos and goarch else None


def pinned_digest(key: str | None = None) -> str | None:
    """Закреплённая сумма помощника этой платформы (из пакета amemo, а не из колеса помощника)."""
    key = key or platform_key()
    data = json.loads((resources.files("amemo.service") / "gate.sha256.json").read_text(encoding="utf-8"))
    return data.get(key) if key else None


def shipped_target() -> str | None:
    """Платформа, под которую собран файл в установленном колесе amemo-gate (windows-amd64 …): его сумму и надо
    сверять. None — колесо без отметки или его нет."""
    try:
        import amemo_gate
    except ImportError:
        return None
    target = getattr(amemo_gate, "target", None)
    return target() if callable(target) else None


def shipped_binary() -> Path | None:
    """Файл из колеса amemo-gate; None — колеса нет (установка из исходников, неподдержанная платформа)."""
    try:
        import amemo_gate
    except ImportError:
        return None
    return amemo_gate.binary()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


# окружение помощника: только то, что нужно процессу и сети (прокси, сертификаты, временная папка). Пароль базы
# (AMEMO_DSN), ключи провайдеров и прочее окружение службы помощник, обращённый в интернет, не получает (R34);
# ключи и серверы Tailscale (TS_AUTHKEY, TS_CONTROL_URL …) — тоже: узел входит только по ссылке человеку
ENV_KEEP = {"PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "TEMP", "TMP",
            "TMPDIR", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "HTTP_PROXY",
            "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "XDG_CACHE_HOME",
            "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR"}


def helper_env(environ) -> dict[str, str]:
    env = {k: v for k, v in environ.items() if k.upper() in ENV_KEEP}
    env["TS_NO_LOGS_NO_SUPPORT"] = "true"
    return env


@dataclass
class Status:
    state: str = "idle"                  # idle | starting | needs_sign_in | needs_approval | ready | stopped | failed
    url: str | None = None               # ссылка для человека (вход, разрешение)
    address: str | None = None           # https://amemo.<tailnet>.ts.net — когда ready
    detail: str | None = None            # причина failed; у ожидания — что его держит
    kind: str | None = None              # failed: error — помощник назвал отказ; lost — адрес работал и пропал;
    #                                      exit — закончился молча до ready (служба: error и exit — откат, lost — снова)


@dataclass
class Gate:
    """Один помощник на службу. binary и digest задаются в тестах (поддельный помощник); по умолчанию — колесо
    amemo-gate и сумма из gate.sha256.json."""
    state_dir: Path
    binary: Path | None = None
    digest: str | None = None
    status: Status = field(default_factory=Status)
    _proc: subprocess.Popen | None = field(default=None, repr=False)
    _was_ready: bool = field(default=False, repr=False)      # этот процесс помощника уже давал адрес
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    def __post_init__(self) -> None:
        # помощник принимает только абсолютную папку узла: относительный AMEMO_STATE иначе ломал бы кнопку (R22, R35)
        self.state_dir = Path(self.state_dir).absolute()

    @classmethod
    def default(cls, state_dir: Path) -> Gate:
        return cls(state_dir=state_dir, binary=shipped_binary(),
                   digest=pinned_digest(shipped_target() or platform_key()))

    @property
    def shipped(self) -> bool:
        """Есть ли помощник у этой установки (иначе кнопки нет — остаётся «Свой адрес»)."""
        return self.binary is not None and self.digest is not None

    @property
    def running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    @property
    def known_address(self) -> str | None:
        """Адрес, который помощник дал в прошлый раз (хранится у узла): так служба отличает его от своего адреса
        человека."""
        try:
            return json.loads((self.state_dir / "address.json").read_text(encoding="utf-8")).get("address")
        except (OSError, ValueError, AttributeError):
            return None

    def _remember(self, address: str) -> None:
        # через временный файл: обрыв питания не оставляет обрезанный address.json (recheck M3)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        part = self.state_dir / "address.json.part"
        part.write_text(json.dumps({"address": address}), encoding="utf-8")
        os.replace(part, self.state_dir / "address.json")

    def verified(self) -> Path:
        """Копия помощника в AMEMO_STATE/gate/bin, сверенная с закреплённой суммой; иначе GateError."""
        if not self.shipped:
            raise GateError(NOT_SHIPPED)
        source = Path(self.binary)
        if not source.is_file() or sha256(source) != self.digest:
            raise GateError(DAMAGED)
        target = self.state_dir / "bin" / source.name
        if not target.is_file() or sha256(target) != self.digest:
            target.parent.mkdir(parents=True, exist_ok=True)
            os.chmod(target.parent, 0o700)
            part = target.with_name(target.name + ".part")
            shutil.copyfile(source, part)
            os.chmod(part, 0o700)
            os.replace(part, target)
        if sha256(target) != self.digest:            # копию сверяем ещё раз: запускается именно она
            raise GateError(DAMAGED)
        return target

    def start(self, cloud_port: int, service_port: int) -> None:
        """Запустить помощник на облачный порт. Уже запущен — ничего. Ошибка запуска — GateError."""
        if cloud_port == service_port:
            raise GateError("the cloud port must differ from the service port")
        with self._lock:
            if self.running:
                return
            try:
                binary = self.verified()
                node = self.state_dir / "node"
                node.mkdir(parents=True, exist_ok=True)
                os.chmod(node, 0o700)
            except OSError as e:               # диск, права, антивирус, старый .exe ещё занят: не роняет службу
                raise GateError(f"{PREPARE}: {e.strerror or type(e).__name__}", retry=True) from None
            env = helper_env(os.environ)
            # своя группа процессов: Ctrl+C в терминале `amemo serve` достаётся службе, а не помощнику — его
            # останавливает служба (закрытием stdin) и он не переживает её: stdin закрывается и при её гибели
            windows = sys.platform == "win32"
            flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP if windows else 0
            try:
                proc = subprocess.Popen([str(binary), "--dir", str(node), "--port", str(cloud_port),
                                         "--hostname", HOSTNAME],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        env=env, creationflags=flags, start_new_session=not windows)
            except OSError as e:
                raise GateError(f"the public address helper did not start: {e.strerror or e}", retry=True) from None
            self._proc = proc
            self._was_ready = False
            self.status = Status(state="starting")
        threading.Thread(target=self._read, args=(proc,), name="amemo-gate", daemon=True).start()

    def _read(self, proc: subprocess.Popen) -> None:
        """Строки JSON помощника → status. Конец вывода после stopped — idle (остановка, не отказ), иначе failed."""
        for raw in proc.stdout:
            try:
                event = json.loads(raw[:LINE_LIMIT].decode("utf-8", "replace"))
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            with self._lock:
                if self._proc is not proc:
                    return
                self._apply(event)
        proc.wait()
        with self._lock:
            if self._proc is not proc:
                return
            self._proc = None
            if self.status.state == "stopped":       # остановился чисто (сигнал системы): это не отказ
                self.status = Status()
            elif self.status.state not in ("failed", "idle"):
                self.status = (Status(state="failed", detail=LOST, kind="lost") if self._was_ready
                               else Status(state="failed", detail=STOPPED, kind="exit"))

    def _apply(self, event: dict) -> None:
        state = event.get("state")
        text = lambda key: event[key][:2000] if isinstance(event.get(key), str) else None  # noqa: E731
        if state in ("needs_sign_in", "needs_approval"):
            url = text("url")
            if url and url.startswith("https://"):
                self.status = Status(state=state, url=url, detail=(text("detail") or "")[:300] or None)
        elif state == "ready":
            address = text("address")
            if address and address.startswith("https://"):
                self.status = Status(state="ready", address=address)
                self._was_ready = True
                self._remember(address)
        elif state == "error":
            self.status = Status(state="failed", detail=(text("detail") or STOPPED)[:300], kind="error")
        elif state == "lost":
            log.warning("public address lost: %s", (text("detail") or "")[:300])
            self.status = Status(state="failed", detail=LOST, kind="lost")
        elif state == "starting":
            self.status = Status(state="starting", detail=(text("detail") or "")[:300] or None)
        elif state == "stopped":
            self.status = Status(state="stopped")

    def stop(self) -> None:
        """Остановить: закрыть stdin (помощник закрывает узел сам), подождать, затем terminate и kill."""
        with self._lock:
            proc, self._proc = self._proc, None
            self.status = Status()
        if proc is None:
            return
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(STOP_WAIT)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(STOP_WAIT)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        log.info("public address helper stopped")

    def forget_failure(self) -> Status | None:
        """Последний отказ — один раз (служба выключает доступ с причиной или, если адрес пропал, пробует снова)."""
        with self._lock:
            if self.status.state != "failed":
                return None
            failure, self.status = self.status, Status()
            return failure
