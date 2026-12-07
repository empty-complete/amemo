"""Свой PostgreSQL amemo в папке пользователя (amemo setup, amemo pg): кластер без службы ОС и без прав администратора.

Кластер — каталог pg_data, программы — каталог pg_bin (initdb, pg_ctl, postgres; PostgreSQL 18+ с расширением vector в
его share). Сервер слушает только 127.0.0.1 на своём порту (по умолчанию первый свободный начиная с PORT_FROM), вход —
scram-sha-256. Суперпользователь кластера — роль amemo: кластер принадлежит одному человеку и служит одной базе amemo,
отдельная роль-владелец ничего не защищала бы. Пароль задаёт вызывающий (initdb читает его из временного файла с
правами 0600, файл удаляется сразу после initdb) и хранит в строке подключения amemo.toml.

Запуск и остановка — pg_ctl (-w: ждать готовности); журнал сервера — <pg_data>/log/postgresql.log. На Windows pg_ctl
запускает сервер через «cmd /c postgres …» и отвязывает его от вызвавшего процесса: сервер живёт и после его выхода.
pg_ctl start идёт со своей скрытой консолью (CREATE_NO_WINDOW), а не без консоли (DETACHED_PROCESS): иначе cmd.exe
открывал своё окно, и закрытие этого окна останавливало PostgreSQL вместе со службой amemo.
"""
from __future__ import annotations

import os
import re
import socket
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .portable import WINDOWS

PG_MIN = 18                        # amemo работает с PostgreSQL 18 и новее: на младших версиях не проверяется
PORT_FROM = 5436                   # 5432 часто занят чужим PostgreSQL, 5435 — базой compose; дальше — по порядку
PORT_TRIES = 64
ROLE = "amemo"
DATABASE = "amemo"
EXTENSIONS = ("vector", "btree_gist")
START_TIMEOUT = 90                 # с; первый старт на медленном диске Windows бывает долгим
TOOLS = ("initdb", "pg_ctl", "postgres")
CREATE_NO_WINDOW = 0x0800_0000         # subprocess.CREATE_NO_WINDOW есть только в Python для Windows


def conf_lines(port: int) -> dict[str, str]:
    """Что setup дописывает в postgresql.conf нового кластера (последняя строка параметра побеждает): только TCP на
    127.0.0.1 — без unix-сокета, потому что каталог сокетов сборок Debian (/var/run/postgresql) обычному пользователю
    закрыт, а amemo подключается по TCP; журнал пишет pg_ctl -l."""
    return {"listen_addresses": "'127.0.0.1'", "port": str(port), "unix_socket_directories": "''",
            "logging_collector": "off"}


class LocalPgError(RuntimeError):
    """Кластер нельзя создать, запустить или подготовить; сообщение говорит, что проверить."""


def free_port(start: int = PORT_FROM, host: str = "127.0.0.1", tries: int = PORT_TRIES) -> int:
    """Первый порт от start, который сейчас можно занять на host."""
    for port in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind((host, port))
            except OSError:
                continue
            return port
    raise LocalPgError(f"no free port in {start}–{start + tries - 1} on {host}")


def _major(text: str) -> int:
    found = re.search(r"\b(\d+)(?:\.\d+)?", text)
    if not found:
        raise LocalPgError(f"cannot read the PostgreSQL version: {text.strip()!r}")
    return int(found.group(1))


def _ansi(text: str) -> bool:
    try:
        text.encode("mbcs", "strict")         # кодовая страница ANSI системы; символ вне её — ошибка, а не «?»
    except UnicodeEncodeError:
        return False
    return True


def _short(text: str) -> str | None:
    import ctypes

    size = ctypes.windll.kernel32.GetShortPathNameW(text, None, 0)
    if not size:
        return None
    buffer = ctypes.create_unicode_buffer(size)
    return buffer.value if ctypes.windll.kernel32.GetShortPathNameW(text, buffer, size) else None


def native(path: Path) -> str:
    """Путь для программ PostgreSQL. В Windows они открывают файлы и ищут себя ANSI-функциями: символ вне кодовой
    страницы ANSI системы (кириллица в английской Windows) становится «?», и initdb не находит даже себя («invalid
    binary»). Такой путь (он должен существовать) заменяется коротким именем 8.3, если том их хранит; иначе — отказ
    с подсказкой."""
    text = str(path)
    if not WINDOWS or _ansi(text):
        return text
    short = _short(text)
    if short and _ansi(short):
        return short
    raise LocalPgError(f"{text}: the path has characters missing from the Windows code page, and the volume has no 8.3 short "
                       f"names — PostgreSQL will not open such a path; choose a folder with Latin letters, "
                       f"for example C:\\amemo-data")


@dataclass(frozen=True)
class Cluster:
    bin: Path
    data: Path

    def tool(self, name: str) -> Path:
        path = self.bin / (f"{name}.exe" if WINDOWS else name)
        if not path.is_file():
            raise LocalPgError(f"no {path}: pg_bin needs {', '.join(TOOLS)} of PostgreSQL {PG_MIN}+")
        return path

    def exe(self, name: str) -> str:
        return native(self.tool(name))

    def check(self) -> int:
        """Программы на месте и версии не ниже PG_MIN; мажорная версия."""
        for name in TOOLS:
            self.tool(name)
        done = self._run([self.exe("pg_ctl"), "--version"], "pg_ctl --version")
        major = _major(done.stdout)
        if major < PG_MIN:
            raise LocalPgError(f"PostgreSQL {major} in {self.bin}: {PG_MIN} or newer is required")
        return major

    @property
    def exists(self) -> bool:
        return (self.data / "PG_VERSION").is_file()

    @property
    def log(self) -> Path:
        return self.data / "log" / "postgresql.log"

    def port(self) -> int:
        """Порт из postgresql.conf кластера (его записал initdb -c port=…)."""
        conf = self.data / "postgresql.conf"
        try:
            text = conf.read_text(encoding="utf-8", errors="replace")
        except OSError as e:
            raise LocalPgError(f"{conf}: {e}") from None
        found = re.findall(r"^\s*port\s*=\s*(\d+)", text, flags=re.MULTILINE)
        if not found:
            raise LocalPgError(f"{conf}: the port is not set")
        return int(found[-1])

    def init(self, password: str, port: int) -> None:
        """Новый кластер: роль amemo с паролем, UTF8 без локали, только localhost и scram-sha-256."""
        if self.exists:
            raise LocalPgError(f"{self.data}: the cluster already exists")
        if self.data.exists() and any(self.data.iterdir()):
            raise LocalPgError(f"{self.data}: the folder is not empty and is not a PostgreSQL cluster — choose another")
        self.data.parent.mkdir(parents=True, exist_ok=True)   # папку кластера создаёт initdb: короткое имя — у родителя
        # файл пароля — рядом с кластером, а не во временной папке профиля: её путь бывает не в кодовой странице ANSI
        fd, pwfile = tempfile.mkstemp(prefix="amemo-pw-", dir=self.data.parent, text=True)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                out.write(password + "\n")
            self._run([self.exe("initdb"), "-D", native(self.data.parent) + os.sep + self.data.name, "-U", ROLE, "--pwfile", native(Path(pwfile)),
                       "-A", "scram-sha-256", "-E", "UTF8", "--no-locale"], "initdb")
        finally:
            Path(pwfile).unlink(missing_ok=True)
        with open(self.data / "postgresql.conf", "a", encoding="utf-8", newline="\n") as conf:
            conf.write("\n# amemo setup\n" + "".join(f"{k} = {v}\n" for k, v in conf_lines(port).items()))

    def running(self) -> bool:
        if not self.exists:
            return False
        done = subprocess.run([self.exe("pg_ctl"), "-D", native(self.data), "status"], capture_output=True,
                              text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
        return done.returncode == 0

    def start(self) -> bool:
        """Запустить, если не запущен; True — запустили сейчас."""
        if not self.exists:
            raise LocalPgError(f"{self.data}: no cluster — run amemo setup first")
        if self.running():
            return False
        self.log.parent.mkdir(parents=True, exist_ok=True)
        log = native(self.log.parent) + os.sep + self.log.name
        self._run([self.exe("pg_ctl"), "-D", native(self.data), "-l", log, "-w", "-t",
                   str(START_TIMEOUT), "start"], "pg_ctl start", detach=True)
        return True

    def stop(self) -> bool:
        """Остановить, если запущен; True — остановили сейчас."""
        if not self.running():
            return False
        self._run([self.exe("pg_ctl"), "-D", native(self.data), "-m", "fast", "-w", "stop"], "pg_ctl stop")
        return True

    def _run(self, argv: list, what: str, *, detach: bool = False) -> subprocess.CompletedProcess:
        kw = {}
        if detach and WINDOWS:
            # сервер не должен умереть вместе с консолью вызвавшего и не должен открывать свою: своя скрытая
            # консоль (её наследуют cmd.exe и postgres, которых запускает pg_ctl) и своя группа — без Ctrl+C
            kw["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW
        try:
            # stdout сервера при start уходит в журнал (-l), поэтому вывод можно ждать без зависания
            done = subprocess.run([str(a) for a in argv], capture_output=not detach, text=True, encoding="utf-8",
                                  errors="replace", stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL if detach else None,
                                  stderr=subprocess.DEVNULL if detach else None, **kw)
        except OSError as e:
            raise LocalPgError(f"{what}: {e}") from None
        if done.returncode != 0:
            # stderr — последним: причина ошибки там, а stdout initdb длинный
            tail = ((done.stdout or "") + "\n" + (done.stderr or "")).strip().splitlines()[-3:] if not detach else []
            where = f"; the log is {self.log}" if what.startswith("pg_ctl start") else ""
            raise LocalPgError(f"{what}: exit code {done.returncode}" + (f": {' / '.join(tail)}" if tail else "") + where)
        return done


def dsn(password: str, port: int, database: str = DATABASE) -> str:
    from urllib.parse import quote

    return f"postgresql://{ROLE}:{quote(password, safe='')}@127.0.0.1:{port}/{database}"


def ensure_database(admin_dsn: str) -> list[str]:
    """База amemo и расширения vector, btree_gist в ней и в template1 (backup verify создаёт пробную базу из него).
    Возвращает, что создано сейчас."""
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import make_conninfo

    made = []
    try:
        with psycopg.connect(admin_dsn, autocommit=True, connect_timeout=10) as conn:
            if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DATABASE,)).fetchone() is None:
                conn.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(sql.Identifier(DATABASE),
                                                                          sql.Identifier(ROLE)))
                made.append(f"Created database {DATABASE}")
        for name in (DATABASE, "template1"):
            with psycopg.connect(make_conninfo(admin_dsn, dbname=name), autocommit=True, connect_timeout=10) as conn:
                for ext in EXTENSIONS:
                    if conn.execute("SELECT 1 FROM pg_extension WHERE extname = %s", (ext,)).fetchone() is None:
                        conn.execute(sql.SQL("CREATE EXTENSION {}").format(sql.Identifier(ext)))
                        made.append(f"Created extension {ext} in {name}")
    except psycopg.Error as e:
        hint = (" — pg_bin has no pgvector: PostgreSQL with the vector extension built in is required"
                if "vector" in str(e) and "control" in str(e) else "")
        raise LocalPgError(f"preparing the database: {e}".strip() + hint) from None
    return made
