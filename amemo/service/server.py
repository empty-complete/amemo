"""Запуск службы (спецификация подпроекта 4, разд. 2 и 10): uvicorn на адресе из настроек, по умолчанию
127.0.0.1:8767.

serve(settings, no_auth=…) — то, что зовёт `amemo serve` (CLI, часть 4b) и `python -m amemo.service` (main). Перед
запуском — проверка открытости: адрес не loopback (0.0.0.0, адрес сети, имя) без AMEMO_TOKENS — отказ (Exposed,
CLI отвечает кодом 2): локальная служба доверяет любому запросу без cookie как модели с правом записи, и в сети это
запись для всех. Явный --no-auth снимает отказ (сеть закрыта, например внутри compose) и печатает громкое
предупреждение. Host проверяется всегда: при --host 0.0.0.0 имя службы в сети задаёт AMEMO_ALLOWED_HOSTS.

Сервер команды (amemo team init): вход — по токенам участников всегда, поэтому --no-auth и AMEMO_TOKENS ничего не
меняют (предупреждение), а адрес не loopback требует https в AMEMO_PUBLIC_URL (team_exposure): токены и коды
приглашений по сети ходят только через TLS (обратный прокси). Режим serve узнаёт из базы до запуска (team_mode).
"""
from __future__ import annotations

import argparse
import ipaddress
import logging
import sys
from collections.abc import Callable, Mapping, Sequence

from .. import settings as settings_
from ..settings import Settings, SettingsError

LOOPBACK_NAMES = frozenset({"localhost"})
log = logging.getLogger("amemo.service")


class Exposed(SettingsError):
    """Служба открылась бы в сеть без входа: адрес не loopback, нет AMEMO_TOKENS и нет --no-auth."""


def loopback(host: str) -> bool:
    """Адрес только этой машины: 127.0.0.0/8, ::1 или localhost. Прочие имена и 0.0.0.0 — нет."""
    if host.strip().lower() in LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(host.strip().strip("[]")).is_loopback
    except ValueError:
        return False


WEAK_PASSWORDS = frozenset({"change-me", "changeme", "amemo", "postgres", "password", "secret"})


def team_exposure(settings: Settings) -> None:
    """Сервер команды на адресе не loopback — только с https в public_url и не с паролем базы из образца или
    по умолчанию (WEAK_PASSWORDS), иначе Exposed."""
    if loopback(settings.host):
        return
    from psycopg.conninfo import conninfo_to_dict

    try:
        password = conninfo_to_dict(settings.dsn or "").get("password")
    except Exception:                         # noqa: BLE001 — неверную строку соединения покажет сама база
        password = None
    if password is not None and password.strip().lower() in WEAK_PASSWORDS:
        raise Exposed("team mode: the database password in AMEMO_DSN is a sample or default value — set a long "
                      "random AMEMO_PG_PASSWORD before the first start (docs/team-server.md)")
    if not (settings.public_url or "").startswith("https://"):
        raise Exposed(f"team mode: the service on {settings.host}:{settings.port} is reachable from the network, so "
                      f"AMEMO_PUBLIC_URL must be an https:// address of the reverse proxy (tokens and invitation codes "
                      f"travel only over TLS); now it is {settings.public_url or 'not set'}")


def team_mode(settings: Settings) -> bool:
    """Включён ли режим команды в базе (amemo team init); база недоступна — ошибку покажет запуск службы."""
    import psycopg

    from .. import team

    try:
        with psycopg.connect(settings.dsn, autocommit=True, connect_timeout=10) as conn:
            return team.initialised(conn)
    except psycopg.Error:
        return False


def exposure(settings: Settings, *, no_auth: bool = False, team: bool = False) -> str | None:
    """Проверка открытости перед запуском: текст предупреждения или None; открыта без входа и без --no-auth —
    Exposed. В режиме команды (team) — team_exposure."""
    if team:
        team_exposure(settings)
        notes = []
        if no_auth:
            notes.append("--no-auth has no effect: team mode — members sign in with tokens")
        if settings.tokens is not None:
            notes.append(f"team mode: the tokens file {settings.tokens} is not read")
        return "; ".join(notes) or None
    if settings.tokens is not None:
        if no_auth:
            return "--no-auth has no effect: AMEMO_TOKENS is set — sign-in is by tokens"
        return None
    if loopback(settings.host):
        if no_auth:
            return (f"--no-auth: the service on {settings.host} needs no sign-in anyway — it is reachable only from "
                    f"this machine")
        return None
    if not no_auth:
        raise Exposed(f"the service on {settings.host}:{settings.port} would be reachable from the network without "
                      f"sign-in: any request without a cookie writes as a model. Set AMEMO_TOKENS (the tokens file: "
                      f"amemo token create) or, "
                      f"if the network is closed (for example inside compose), start with --no-auth")
    return (f"WARNING: the service listens on {settings.host}:{settings.port} WITHOUT SIGN-IN (--no-auth). Anyone who "
            f"reaches the port reads the crystal and writes to it as the model {settings.model_agent}. Keep the port "
            f"closed (compose: only 127.0.0.1 outside) or set AMEMO_TOKENS")


def serve(settings: Settings, *, no_auth: bool = False, provider=None, log_level: str = "info",
          runner: Callable | None = None, warn: Callable[[str], None] | None = None) -> None:
    """Проверить открытость и запустить службу до остановки (Ctrl+C). runner — замена uvicorn.run (тесты),
    warn — куда писать предупреждение (по умолчанию stderr и журнал службы)."""
    team = app_team(settings)
    warning = exposure(settings, no_auth=no_auth, team=team)
    from .app import create_app            # после проверки: отказ не открывает пул и не трогает базу

    app = create_app(settings, provider=provider)
    if warning:
        (warn or _warn)(warning)
    extra = {}
    if cloud_listener(settings, team=team):
        extra["cloud_port"] = settings.cloud_port
    (runner or listen)(app, host=settings.host, port=settings.port, log_level=log_level, server_header=False, **extra)


def app_team(settings: Settings) -> bool:
    return bool(settings.dsn) and team_mode(settings)


def cloud_listener(settings: Settings, *, team: bool) -> bool:
    """Слушать ли облачный порт: только личная служба на этой машине (адрес loopback, без файла токенов, не сервер
    команды). Сам порт ничего не отдаёт, пока доступ из облака выключен (session.Guard)."""
    return settings.cloud_port is not None and not team and settings.tokens is None and loopback(settings.host)


def listen(app, *, host: str, port: int, log_level: str, server_header: bool, cloud_port: int | None = None) -> None:
    """uvicorn на порту службы. cloud_port — облачный порт: его слушает CloudListener, и только пока доступ из облака
    включён (порт не занят зря и не спорит с другой службой на соседнем порту)."""
    import uvicorn

    if cloud_port is not None:
        app.state.cloud_listener = CloudListener(app, cloud_port, log_level)
    uvicorn.run(app, host=host, port=port, log_level=log_level, server_header=server_header)


class CloudListener:
    """Облачный порт 127.0.0.1:port — второй сервер uvicorn в том же цикле событий и с тем же приложением, без своего
    lifespan и без разбора заголовков посредника (scope["server"] — сокет, на нём решение session.Guard). ensure()
    поднимает его (задачи — в группе lifespan службы, task_group). Выключение доступа порт не освобождает: он занят
    до остановки службы и отвечает 404, чтобы туннель, который ещё ведёт сюда, не отдал наружу чужую программу на
    этом порту. Порт занят — listening = False."""

    START_WAIT = 5.0

    def __init__(self, app, port: int, log_level: str) -> None:
        self.app, self.port, self.log_level = app, port, log_level
        self.task_group = None                        # lifespan службы
        self.server = None
        self.listening: bool | None = None

    async def ensure(self) -> None:
        import socket

        import anyio
        import uvicorn

        if self.task_group is None or (self.server is not None and not self.server.should_exit):
            return
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.bind(("127.0.0.1", self.port))
        except OSError as e:
            sock.close()
            self.listening = False
            log.warning("the cloud port 127.0.0.1:%d is not available (%s): apps on the internet cannot connect",
                        self.port, e)
            return
        sock.set_inheritable(False)
        config = uvicorn.Config(self.app, host="127.0.0.1", port=self.port, lifespan="off", proxy_headers=False,
                                log_level=self.log_level, server_header=False)
        server = _QuietServer(config)
        self.server = server
        self.task_group.start_soon(self._run, server, sock)
        with anyio.move_on_after(self.START_WAIT):
            while not server.started and self.server is server:
                await anyio.sleep(0.05)
        self.listening = bool(server.started)
        if self.listening:
            log.info("cloud port: 127.0.0.1:%d", self.port)

    async def _run(self, server, sock) -> None:
        try:
            await server.serve(sockets=[sock])
        finally:
            sock.close()
            if self.server is server:
                self.server = None

    async def stop(self) -> None:
        if self.server is not None:
            self.server.should_exit = True
            self.server = None
        self.listening = None


def _quiet_server_class():
    import contextlib

    import uvicorn

    class Quiet(uvicorn.Server):
        """Сигналы остановки ловит основной сервер службы; второй их не перехватывает."""

        @contextlib.contextmanager
        def capture_signals(self):
            yield

    return Quiet


def _QuietServer(config):
    return _quiet_server_class()(config)


def _warn(text: str) -> None:
    line = "!" * 72
    print(f"{line}\n{text}\n{line}", file=sys.stderr, flush=True)
    log.warning("%s", text)


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="python -m amemo.service", description="Serve the amemo HTTP v1 API and web UI.")
    ap.add_argument("--host", help=f"Address to bind (AMEMO_HOST, default {settings_.DEFAULT_HOST}).")
    ap.add_argument("--port", type=int, help=f"Port to listen on (AMEMO_PORT, default {settings_.DEFAULT_PORT}).")
    ap.add_argument("--no-auth", action="store_true",
                    help="Allow a non-loopback address without AMEMO_TOKENS on a private network.")
    ap.add_argument("--check", action="store_true",
                    help="Check imports, the app, the web UI and database migrations before upgrading. "
                         "Roll back the test migrations, print the result as JSON and exit.")
    return ap


def main(argv: Sequence[str] | None = None, *, env: Mapping[str, str] | None = None, **kw) -> int:
    """Вход `python -m amemo.service`: код 0 после остановки, 2 — неверная настройка или открытость без входа.
    --check — проверка версии перед обновлением (amemo/updates.py: run_check): 0 — прошла, 1 — нет, 3 — база
    недоступна или занята (повторить позже)."""
    args = parser().parse_args(argv)
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        settings = settings_.load(env, host=args.host, port=args.port)
        if args.check:
            if not settings.dsn:
                raise SettingsError("the database is not set: set AMEMO_DSN (or dsn in amemo.toml)")
            from .. import updates

            return updates.run_check(settings)
        serve(settings, no_auth=args.no_auth, **kw)
    except SettingsError as e:
        print(f"amemo: {e}", file=sys.stderr)
        return 2
    return 0
