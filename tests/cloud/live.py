"""Helpers of the live cloud check (tests/cloud/README.md): the team server started by the commands of
docs/team-server.md, and members as separate installations of the built amemo, driven through the routes the app
uses. Standard library only: the members' venvs hold the wheel under test, this file runs with any python3.

A scenario is a file sNN_name.py with a function run(world). It uses world.server, world.member(name) and check();
every check carries a plain message that names what a person would see go wrong.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
import zlib
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(os.environ.get("CLOUD_REPO", Path(__file__).resolve().parents[2]))
WORK = Path(os.environ.get("CLOUD_WORK", "/tmp/amemo-cloud"))
DOMAIN = os.environ.get("CLOUD_DOMAIN", "team.amemo.test")
URL = f"https://{DOMAIN}"
# the second server of the stand (SecondServer, the network of crystals): its own name on its own loopback address
SECOND_DOMAIN = os.environ.get("CLOUD_SECOND_DOMAIN", "team2.amemo.test")
SECOND_ADDRESS = os.environ.get("CLOUD_SECOND_ADDRESS", "127.0.0.5")
PG = os.environ.get("CLOUD_MEMBERS_PG", "postgresql://members:members@127.0.0.1:5434")
LINK = re.compile(r"(https?://[^/\s#?]+)/join/?#(\S+)")       # web/src/features/team/ConnectDialog.tsx, LINK


class Failure(AssertionError):
    pass


def check(condition, message: str, detail=None) -> None:
    """A plain assertion: message says what is wrong in words a person would use; detail is printed below it."""
    if not condition:
        if detail is not None:
            message += "\n" + (detail if isinstance(detail, str) else json.dumps(detail, ensure_ascii=False,
                                                                                   indent=1, default=str)[:4000])
        raise Failure(message)


def log(line: str) -> None:
    print(line, flush=True)


@contextmanager
def step(title: str):
    log(f"--- {title}")
    started = time.monotonic()
    try:
        yield
    except Failure as e:
        log(f"::error title={title}::{str(e).splitlines()[0]}")
        log(str(e))
        raise
    log(f"    ok ({time.monotonic() - started:.1f} s)")


def wait(what: str, probe, *, timeout: float = 60.0, every: float = 1.0):
    """probe() until it returns something true; its last value or error in the failure message."""
    deadline, last = time.monotonic() + timeout, None
    while True:
        try:
            last = probe()
            if last:
                return last
        except Exception as e:                              # noqa: BLE001 — the last error goes into the message
            last = f"{type(e).__name__}: {e}"
        if time.monotonic() > deadline:
            raise Failure(f"{what}: not within {timeout:.0f} s; last: {str(last)[:2000]}")
        time.sleep(every)


def sh(*args, input: str | None = None, check_: bool = True, cwd: Path | None = None, env=None,
       quiet: bool = False) -> subprocess.CompletedProcess:
    if not quiet:
        log("$ " + " ".join(str(a) for a in args))
    done = subprocess.run([str(a) for a in args], input=input, text=True, capture_output=True, cwd=cwd or ROOT,
                          env={**os.environ, **(env or {})})
    if check_ and done.returncode != 0:
        raise Failure(f"the command failed ({done.returncode}): {' '.join(map(str, args))}\n{done.stdout[-3000:]}\n"
                      f"{done.stderr[-3000:]}")
    return done


# --- the server ---

RECREATES = {"restart", "stop", "rm", "up", "down", "kill"}


class Server:
    """The team server of docs/team-server.md in ROOT (or another checkout: the upgrade path). Every command is the
    documented one with one more compose file: tests/cloud/compose.ci.yml gives Caddy a certificate of its own
    authority for the test domain; the shipped compose file and Caddyfile are used as an operator gets them."""

    def __init__(self, repo: Path = ROOT):
        self.repo = Path(repo)
        self.override = WORK / "compose.ci.yml"
        self.ca = WORK / "ca.pem"
        self.peaks: dict[str, dict[str, int]] = {}  # the greatest memory of each container (peak())
        self._watching: threading.Event | None = None

    @property
    def compose(self) -> list[str]:
        return ["docker", "compose", "-f", "docker-compose.team.yml", "-f", str(self.override), "--env-file", ".env.team"]

    def prepare(self, *, keep_env: bool = False) -> None:
        """.env.team from the sample as the documentation says (cp, then the domain and openssl rand -hex 24), and
        the test-only Caddyfile: the shipped one with local_certs added to its global options (nothing else
        differs). keep_env — an update: .env.team stays as the operator wrote it."""
        WORK.mkdir(parents=True, exist_ok=True)
        if not keep_env:
            env = (self.repo / ".env.team.example").read_text()
            env = re.sub(r"(?m)^AMEMO_DOMAIN=.*$", f"AMEMO_DOMAIN={DOMAIN}", env)
            env = re.sub(r"(?m)^AMEMO_PG_PASSWORD=.*$", f"AMEMO_PG_PASSWORD={secrets.token_hex(24)}", env)
            (self.repo / ".env.team").write_text(env)
        shipped = (self.repo / "deploy/team/Caddyfile").read_text().splitlines(keepends=True)
        first = next(i for i, line in enumerate(shipped) if line.strip() == "{")
        test = shipped[:first + 1] + ["\tlocal_certs\n"] + shipped[first + 1:]
        (WORK / "Caddyfile").write_text("".join(test))
        shutil.copy(Path(__file__).with_name("compose.ci.yml"), self.override)
        os.environ["CLOUD_CADDYFILE"] = str(WORK / "Caddyfile")

    def run(self, *args, input: str | None = None, check_: bool = True, quiet: bool = False):
        if args and args[0] in RECREATES:            # Docker forgets a kill once it starts the container anew
            self.peak()                              # and a new container starts its memory.peak from zero
            self.check_memory(f"before docker compose {args[0]}")
        return sh(*self.compose, *args, input=input, check_=check_, cwd=self.repo, quiet=quiet)

    def peak(self) -> dict[str, dict[str, int]]:
        """The greatest memory each container of the server has used so far: memory.peak (it counts files the system
        gives back by itself), and anon and shmem of memory.stat (shmem — the shared memory of PostgreSQL), the
        greatest of every reading. Read every few seconds while watch() runs, before every step that recreates a
        container and at the end; peak_report() writes them for the job summary."""
        ids = sh(*self.compose, "ps", "-q", cwd=self.repo, quiet=True, check_=False).stdout.split()
        if not ids:
            return self.peaks
        names = sh("docker", "inspect", "--format", "{{.Name}}", *ids, quiet=True, check_=False).stdout.split()
        for name in (n.lstrip("/") for n in names):
            read = sh("docker", "exec", name, "cat", "/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory.stat",
                      quiet=True, check_=False)
            if read.returncode != 0:
                continue
            lines = read.stdout.splitlines()
            stat = dict(row.split() for row in lines[1:] if len(row.split()) == 2)
            now = {"peak": int(lines[0]) if lines and lines[0].isdigit() else 0,
                   "anon": int(stat.get("anon", 0)), "shmem": int(stat.get("shmem", 0))}
            was = self.peaks.setdefault(name, {"peak": 0, "anon": 0, "shmem": 0})
            for k, v in now.items():
                was[k] = max(was[k], v)
        return self.peaks

    def watch(self, every: float = 5.0) -> None:
        """Read peak() every few seconds in the background until unwatch()."""
        if self._watching:
            return
        stop = self._watching = threading.Event()

        def loop():
            while not stop.wait(every):
                try:
                    self.peak()
                except Exception as e:                       # noqa: BLE001 — a missed reading, the next one comes
                    log(f"(memory not read: {e})")
        threading.Thread(target=loop, daemon=True, name="memory-peak").start()

    def unwatch(self) -> None:
        if self._watching:
            self._watching.set()
            self._watching = None

    def peak_report(self, anon_limit: int | None = None) -> tuple[list[str], bool]:
        """Lines of the greatest memory for the job summary, and whether the sum of the greatest anon of the server
        stays within anon_limit (800 MiB in cloud-small: on a real server of 1 GB the system takes its part)."""
        rows = ["\n| container | memory.peak | anon | shmem |\n|---|---|---|---|"]
        for name, p in sorted(self.peaks.items()):
            rows.append(f"| {name} | {p['peak'] >> 20} MiB | {p['anon'] >> 20} MiB | {p['shmem'] >> 20} MiB |")
        anon = sum(p["anon"] for p in self.peaks.values())
        ok = anon_limit is None or anon <= anon_limit
        rows.append(f"- the greatest anon of the server together: {anon >> 20} MiB"
                    + (f" (allowed {anon_limit >> 20} MiB)" if anon_limit else ""))
        return rows, ok

    def check_memory(self, when: str) -> None:
        """No container of the server was killed for memory: State.OOMKilled false, RestartCount 0 (restart:
        unless-stopped would hide a kill) and oom_kill 0 in the container's memory.events, which also counts a killed
        PostgreSQL backend. Called at the end of the run and before every step that stops or recreates them."""
        ids = sh(*self.compose, "ps", "-q", "-a", cwd=self.repo, quiet=True).stdout.split()
        if not ids:
            return
        out = sh("docker", "inspect", "--format", "{{.Name}} {{.State.OOMKilled}} {{.RestartCount}} {{.State.Running}}",
                 *ids, quiet=True).stdout
        for line in out.splitlines():
            name, oom, restarts, running = line.split()
            name = name.lstrip("/")
            check(oom == "false", f"{when}: the container {name} was killed for memory (OOMKilled)", line)
            check(restarts == "0", f"{when}: Docker restarted the container {name} {restarts} times", line)
            if running != "true":
                continue
            events = sh("docker", "exec", name, "cat", "/sys/fs/cgroup/memory.events", check_=False, quiet=True)
            if events.returncode != 0:
                continue
            kills = dict(row.split() for row in events.stdout.splitlines() if len(row.split()) == 2).get("oom_kill")
            check(kills in (None, "0"), f"{when}: a process in the container {name} was killed for memory "
                                        f"(oom_kill {kills} in memory.events)", events.stdout)

    def amemo(self, *args, input: str | None = None, check_: bool = True) -> subprocess.CompletedProcess:
        """docker compose -f docker-compose.team.yml exec amemo amemo … (docs: Invitations, Backups)."""
        return self.run("exec", "-T", "amemo", "amemo", *args, input=input, check_=check_)

    def sql(self, query: str) -> str:
        return self.run("exec", "-T", "db", "psql", "-U", "amemo", "-d", "amemo", "-At", "-c", query,
                        quiet=True).stdout

    def dump_text(self) -> str:
        """The whole database as SQL text: what a personal record must never be part of."""
        return self.run("exec", "-T", "db", "pg_dump", "-U", "amemo", "-d", "amemo", "--data-only", quiet=True).stdout

    def build(self) -> None:
        self.run("build")

    def init(self) -> str:
        """docs, Start: amemo init && amemo team init — the invitation link of the first administrator."""
        out = self.run("run", "--rm", "amemo", "sh", "-c", "amemo init && amemo team init").stdout
        found = LINK.search(out)
        check(found, "amemo team init printed no invitation link https://<domain>/join#<code>", out)
        check(found.group(1) == URL, f"the invitation link names {found.group(1)}, not the domain {URL}", out)
        return found.group(0)

    def up(self) -> None:
        self.run("up", "-d", "--wait", "--wait-timeout", "240")
        self.trust()
        wait("the server answers over HTTPS with the test authority", lambda: health(), timeout=90)

    def trust(self) -> None:
        """The root certificate of Caddy's own authority: the clients check the server against it (SSL_CERT_FILE)."""
        def root():
            done = self.run("exec", "-T", "caddy", "cat", "/data/caddy/pki/authorities/local/root.crt",
                            check_=False, quiet=True)
            return done.stdout if done.returncode == 0 and "BEGIN CERTIFICATE" in done.stdout else None
        self.ca.write_text(wait("Caddy made its local authority", root, timeout=60))
        os.environ["SSL_CERT_FILE"] = str(self.ca)

    def invite(self, role: str | None = None, member: str | None = None, author: str | None = None) -> str:
        """docs, Invitations: amemo team invite --role ROLE (or --member UID; --author UID with a role) — the link it
        prints."""
        args = ["team", "invite"] + (["--role", role] if role else ["--member", member]) + \
            (["--author", author] if author else [])
        out = self.amemo(*args).stdout
        found = LINK.search(out)
        check(found, f"amemo {' '.join(args)} printed no invitation link", out)
        return found.group(0)

    def snapshot(self) -> str:
        """docs, Backups: amemo backup create --snapshot — the path of the copy, as the restore command it prints."""
        printed = self.amemo("backup", "create", "--snapshot").stdout
        found = re.search(r"amemo backup restore (\S+)", printed)
        check(found, "amemo backup create --snapshot printed no restore command", printed)
        return found.group(1)

    def restore(self, path: str) -> None:
        """docs, Backups: the server restored from a copy on an empty database and file store, then started."""
        self.run("stop", "amemo", "caddy")
        self.run("rm", "-f", "amemo")
        sh("docker", "volume", "rm", "amemo-team-objects")
        self.run("exec", "-T", "db", "dropdb", "-U", "amemo", "amemo")
        self.run("exec", "-T", "db", "createdb", "-U", "amemo", "amemo")
        self.run("run", "--rm", "amemo", "amemo", "backup", "restore", path)
        self.up()

    def limits(self) -> dict[str, int]:
        """The memory limit of each running container of the server (compose.ci.yml): 1 GB for all together."""
        ids = self.run("ps", "-q", quiet=True).stdout.split()
        check(ids, "no container of the server is running")
        out = sh("docker", "inspect", "--format", "{{.Name}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}", *ids,
                 quiet=True).stdout
        limits = {}
        for line in out.splitlines():
            name, memory, swap = line.split()
            check(int(memory) > 0 and int(swap) == int(memory),
                  f"the container {name} runs without a memory limit (or with swap on top)", line)
            limits[name.lstrip("/")] = int(memory)
        check(len(limits) == 3, "the server does not run its three containers", limits)
        check(sum(limits.values()) <= 1 << 30, "the containers of the server may use more than 1 GB together", limits)
        return limits

    def stats(self) -> list[dict]:
        out = sh("docker", "stats", "--no-stream", "--format", "{{json .}}", quiet=True).stdout
        return [json.loads(line) for line in out.splitlines() if line.strip()]

    def logs(self) -> None:
        log(self.run("logs", "--no-color", "--tail", "300", check_=False, quiet=True).stdout)

    def down(self) -> None:
        sh(*self.compose, "down", "-v", check_=False, cwd=self.repo)


def health(url: str = URL) -> bool:
    # SSL_CERT_FILE: the test authorities only. A context of its own for each call: urllib keeps the first one it made,
    # and the file changes when the second server starts.
    context = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE") or None)
    with urllib.request.urlopen(f"{url}/health", timeout=10, context=context) as r:
        return r.read() == b"ok"


SECOND_COMPOSE = f"""# The second team server of the stand (tests/cloud/live.py, SecondServer): the shipped compose file has fixed
# names, a fixed network and ports 80 and 443; here they are its own, beside the first server.
services:
  amemo:
    environment:
      AMEMO_TRUSTED_PROXIES: 172.31.0.2
    networks: !override
      team: {{ipv4_address: 172.31.0.3}}
  db:
    networks: !override
      team: {{ipv4_address: 172.31.0.4}}
  caddy:
    ports: !override
      - "{SECOND_ADDRESS}:80:80"
      - "{SECOND_ADDRESS}:443:443"
      - "{SECOND_ADDRESS}:443:443/udp"
    networks: !override
      team: {{ipv4_address: 172.31.0.2}}
networks:
  team:
    ipam: !override
      config:
        - subnet: 172.31.0.0/24
volumes:
  team-pg: {{name: amemo-team2-pg}}
  team-objects: {{name: amemo-team2-objects}}
  team-state: {{name: amemo-team2-state}}
  team-backups: {{name: amemo-team2-backups}}
  team-docs: {{name: amemo-team2-docs}}
  team-caddy-data: {{name: amemo-team2-caddy-data}}
  team-caddy-config: {{name: amemo-team2-caddy-config}}
"""


class SecondServer(Server):
    """A second team server of the same image beside the first (the network of crystals): its own compose project,
    network, volumes, domain (SECOND_DOMAIN on SECOND_ADDRESS, /etc/hosts) and Caddy authority. The clients trust both
    authorities: SSL_CERT_FILE becomes one file with both roots. The two servers know nothing of each other."""

    def __init__(self, first: Server):
        super().__init__(first.repo)
        self.first = first
        self.domain, self.url = SECOND_DOMAIN, f"https://{SECOND_DOMAIN}"
        self.work = WORK / "second"
        self.override = self.work / "compose.ci.yml"
        self.own = self.work / "compose.second.yml"
        self.env_file = self.work / ".env.team"
        self.ca = self.work / "ca.pem"

    @property
    def compose(self) -> list[str]:
        return ["docker", "compose", "-p", "amemo-team2", "-f", "docker-compose.team.yml", "-f", str(self.override),
                "-f", str(self.own), "--env-file", str(self.env_file)]

    def prepare(self, *, keep_env: bool = False) -> None:
        self.work.mkdir(parents=True, exist_ok=True)
        env = (self.repo / ".env.team.example").read_text()
        env = re.sub(r"(?m)^AMEMO_DOMAIN=.*$", f"AMEMO_DOMAIN={self.domain}", env)
        env = re.sub(r"(?m)^AMEMO_PG_PASSWORD=.*$", f"AMEMO_PG_PASSWORD={secrets.token_hex(24)}", env)
        self.env_file.write_text(env)
        shutil.copy(Path(__file__).with_name("compose.ci.yml"), self.override)
        self.own.write_text(SECOND_COMPOSE)
        check(os.environ.get("CLOUD_CADDYFILE"), "the first server was not prepared: no test Caddyfile")

    def init(self) -> str:
        out = self.run("run", "--rm", "amemo", "sh", "-c", "amemo init && amemo team init").stdout
        found = LINK.search(out)
        check(found and found.group(1) == self.url, f"the second server printed no invitation link of {self.url}",
              out)
        return found.group(0)

    def up(self) -> None:
        self.run("up", "-d", "--wait", "--wait-timeout", "240")
        self.trust()
        wait("the second server answers over HTTPS", lambda: health(self.url), timeout=90)

    def trust(self) -> None:
        def root():
            done = self.run("exec", "-T", "caddy", "cat", "/data/caddy/pki/authorities/local/root.crt",
                            check_=False, quiet=True)
            return done.stdout if done.returncode == 0 and "BEGIN CERTIFICATE" in done.stdout else None
        self.ca.write_text(wait("Caddy of the second server made its authority", root, timeout=60))
        both = WORK / "both-ca.pem"
        both.write_text(self.first.ca.read_text() + "\n" + self.ca.read_text())
        os.environ["SSL_CERT_FILE"] = str(both)

    def check_memory(self, when: str) -> None:       # the limits of the stand count the first server only
        return None

    def down(self) -> None:
        sh(*self.compose, "down", "-v", check_=False, cwd=self.repo)
        os.environ["SSL_CERT_FILE"] = str(self.first.ca)


# --- the members ---

class HTTPError(Exception):
    def __init__(self, status: int, body: dict | str, method: str, path: str):
        self.status, self.body = status, body
        self.code = body.get("code") if isinstance(body, dict) else None
        super().__init__(f"{method} {path} → {status} {body if isinstance(body, str) else json.dumps(body)[:600]}")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Member:
    """One person's own amemo: its own venv (VENV), database, state folder and port; the requests are the app's own
    page (Sec-Fetch-Site: same-origin, then the session cookie of the person)."""

    def __init__(self, key: str, name: str, venv: Path):
        self.key, self.name, self.venv = key, name, Path(venv)
        self.home = WORK / f"member-{key}"
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.dsn = f"{PG}/{key}"
        self.cookie: str | None = None
        self.process: subprocess.Popen | None = None
        self.log_file = self.home / "service.log"
        self.uid: str | None = None
        self.team_id: str | None = None          # the id of the connected cloud crystal
        self.personal: str | None = None         # the id of the main (personal) crystal
        self.calls: list[dict] = []              # every request of the app's page to this amemo (request())
        self.wire: Wire | None = None            # the member's own traffic with the server (World.member(wire=True))
        self.delay = None                        # a slow network in front of it (World.member(delay=ms), delay.py)

    @property
    def env(self) -> dict:
        h = self.home
        return {"HOME": str(h / "home"), "AMEMO_DSN": self.dsn, "AMEMO_STATE": str(h / "state"),
                "AMEMO_DATA": str(h / "objects"), "AMEMO_DOCS": str(h / "docs"), "AMEMO_BACKUPS": str(h / "backups"),
                "AMEMO_PORT": str(self.port), "AMEMO_HOST": "127.0.0.1", "AMEMO_AGENT": f"person:{self.key}",
                "AMEMO_BACKEND": "none", "AMEMO_AUTO_UPDATE": "false", "AMEMO_TEST": "1",
                **({"AMEMO_LIVE_TIMES": os.environ["AMEMO_LIVE_TIMES"]} if os.environ.get("AMEMO_LIVE_TIMES") else {}),
                # the test domain points at 127.0.0.1: remote.outside() may ask it only by name
                "AMEMO_OUTSIDE_PRIVATE": f"{DOMAIN},{SECOND_DOMAIN}", "SSL_CERT_FILE": os.environ.get(
                    "SSL_CERT_FILE", ""), "PATH": f"{self.venv / 'bin'}:{os.environ['PATH']}",
                **(self.wire.env() if self.wire else {}), **self._delay_env()}

    def _delay_env(self) -> dict:
        """The slow network sits in front of the Wire (or of the server): the member's proxy is the delay."""
        if not self.delay:
            return {}
        proxy = f"http://127.0.0.1:{self.delay.port}"
        return {"https_proxy": proxy, "HTTPS_PROXY": proxy, "no_proxy": "127.0.0.1,localhost",
                "NO_PROXY": "127.0.0.1,localhost"}

    def cli(self, *args, input: str | None = None, check_: bool = True) -> subprocess.CompletedProcess:
        return sh(self.venv / "bin" / "amemo", *args, input=input, check_=check_, env=self.env)

    def create_database(self) -> None:
        sh("psql", f"{PG}/postgres", "-qc", f"CREATE DATABASE {self.key}", quiet=True)

    def start(self) -> None:
        for d in ("home", "state", "objects", "docs", "backups"):
            (self.home / d).mkdir(parents=True, exist_ok=True)
        self.cli("init")
        out = open(self.log_file, "a")
        self.process = subprocess.Popen([str(self.venv / "bin" / "amemo"), "serve"], env={**os.environ, **self.env},
                                        stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        wait(f"the amemo of {self.name} starts", self._healthy, timeout=90)
        self.cookie = None
        self.session()

    def _healthy(self) -> bool:
        if self.process and self.process.poll() is not None:
            raise Failure(f"the amemo of {self.name} exited ({self.process.returncode}):\n{self.tail()}")
        with urllib.request.urlopen(f"{self.base}/health", timeout=5) as r:
            return r.read() == b"ok"

    def stop(self) -> None:
        if self.process and self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGTERM)
            try:
                self.process.wait(20)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
        self.process = None

    def tail(self, lines: int = 80) -> str:
        try:
            return "\n".join(self.log_file.read_text(errors="replace").splitlines()[-lines:])
        except OSError:
            return ""

    # HTTP of the app's page

    def request(self, method: str, path: str, body=None, *, params: dict | None = None, raw: bytes | None = None,
                content_type: str | None = None, ok=(200, 201, 204), extra: dict | None = None):
        url = self.base + path
        if params:
            from urllib.parse import urlencode
            url += "?" + urlencode(params)
        headers = {"Accept": "application/json", "Sec-Fetch-Site": "same-origin"}
        if method not in ("GET", "HEAD"):
            headers["Origin"] = self.base
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        elif content_type:
            headers["Content-Type"] = content_type
        if self.cookie:
            headers["Cookie"] = self.cookie
        headers.update(extra or {})
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                status, payload, cookie = r.status, r.read(), r.headers.get("Set-Cookie")
        except urllib.error.HTTPError as e:
            status, payload, cookie = e.code, e.read(), None
        if cookie and not self.cookie:
            self.cookie = cookie.split(";", 1)[0]
        try:
            parsed = json.loads(payload) if payload else None
        except ValueError:
            parsed = payload.decode(errors="replace")
        self.calls.append({"at": time.time(), "method": method, "path": path, "params": params, "body": body,
                           "status": status, "answer": parsed})
        if status not in ok:
            raise HTTPError(status, parsed if parsed is not None else "", method, path)
        return parsed

    def get(self, path, **params):
        return self.request("GET", path, params=params or None)

    def post(self, path, body=None):
        return self.request("POST", path, {} if body is None else body)

    def session(self) -> dict:
        s = self.get("/api/v1/session")
        check(self.cookie, f"the amemo of {self.name} gave its own page no session cookie", s)
        me = self.request("PATCH", "/api/v1/identity", {"name": self.name})
        self.uid = me["uid"]
        crystals = self.get("/api/v1/crystals")["crystals"]
        self.personal = next(c["id"] for c in crystals if c["main"])
        return s

    # crystals and the exchange

    def crystals(self) -> dict:
        return self.get("/api/v1/crystals")

    def team(self) -> dict | None:
        return next((c for c in self.crystals()["crystals"] if c.get("remote") and
                     (self.team_id is None or c["id"] == self.team_id)), None)

    def remote(self) -> dict:
        crystal = self.team()
        check(crystal, f"{self.name} has no connected cloud crystal", self.crystals())
        return crystal["remote"]

    def connect(self, link: str, label: str | None = None) -> dict:
        """«Connect a crystal»: the link pasted into the dialog → the address and the code; preview, then connect;
        wait for the first exchange."""
        found = LINK.fullmatch(link.strip())
        check(found, f"the invitation link {link!r} is not https://<domain>/join#<code>")
        url, code = found.group(1), found.group(2)
        seen = self.post("/api/v1/remotes/preview", {"url": url, "code": code})
        # «Имя» stands in the dialog: the name there for a device invitation, otherwise the own one
        name = (seen.get("member") or {}).get("name") or self.name
        made = self.request("POST", "/api/v1/remotes", {"url": url, "code": code, "label": label or seen.get("label"),
                                                        "name": name, "member": (seen.get("member") or {}).get("uid")})
        self.team_id = made["crystal"]["id"]
        self.idle()
        return {"preview": seen, "made": made}

    def idle(self, timeout: float = 120.0) -> dict:
        return wait(f"the exchange of {self.name} finishes", lambda: (r := self.remote()) and not r.get("busy") and r,
                    timeout=timeout)

    def exchange(self, *, ok=(200,)) -> dict:
        self.idle()
        out = self.request("POST", f"/api/v1/crystals/{self.team_id}/sync", {"action": "now"}, ok=ok)
        self.idle()
        return out

    def write(self, label: str, *, crystal: str | None = None, ref: str | None = None, links=None, kind="document",
              sources=None, **extra) -> str:
        """A new record (POST /submit, as the capture of the app): into the cloud crystal unless crystal is given."""
        payload = {"kind": kind, "label": {"ru": label}, **extra}
        if ref:
            payload["ref"] = ref
        if sources:
            payload["sources"] = sources
        made = self.post("/api/v1/submit", {"proposals": [{"target": "atom", "payload": payload}],
                                            "links": links or [], "crystal": crystal or self.team_id})
        return f"atm:{made['records'][0]['record_id']}"

    def write_many(self, proposals: list[dict], links: list[dict], crystal: str) -> list[str]:
        made = self.post("/api/v1/submit", {"proposals": proposals, "links": links, "crystal": crystal})
        return [f"atm:{r['record_id']}" for r in made["records"]]

    def edit(self, ref: str, base: int, label: str) -> dict:
        view = self.record(ref)
        payload = {**view["payload"], "label": {"ru": label}}
        return self.post("/api/v1/submit", {"proposals": [{"target": "atom", "record_id": ref.removeprefix("atm:"),
                                                           "base_revision": base, "payload": payload}]})

    def record(self, ref: str, **params) -> dict:
        return self.get(f"/api/v1/records/{ref}", **params)

    def has(self, ref: str) -> bool:
        try:
            self.record(ref)
            return True
        except HTTPError as e:
            if e.status == 404:
                return False
            raise

    def count(self, label: str, crystal: str | None = None) -> int:
        """Records of a crystal (the cloud one by default) that carry this label in any revision, from the member's
        own database: a record that arrived twice counts twice."""
        crystal = crystal or self.team_id
        q = label.replace("'", "''")
        where = "" if crystal == "*" else f"a.crystal = '{crystal}' AND "
        return int(self.sql(f"SELECT count(DISTINCT a.id) FROM atom a JOIN atom_revision r ON r.atom_id = a.id "
                            f"WHERE {where}r.payload->'label'->>'ru' = '{q}'").strip() or 0)

    def upload(self, path: str, data: bytes) -> dict:
        boundary = uuid.uuid4().hex
        name = path.rsplit("/", 1)[-1]
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{path}\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
                f"Content-Type: application/octet-stream\r\n\r\n").encode() + data + f"\r\n--{boundary}--\r\n".encode()
        return self.request("POST", "/api/v1/objects", raw=body, content_type=f"multipart/form-data; boundary={boundary}")

    def sql(self, query: str) -> str:
        return sh("psql", self.dsn, "-At", "-c", query, quiet=True).stdout

    # what the person is asked, and what of their own may never change

    def questions(self) -> dict:
        """Everything that waits for this person's answer, by kind, and the total: open review items by reason
        (GET /review/items) and, per connected crystal, divergences, refused and lost records (GET /crystals).
        QUESTION_PROBES adds kinds a newer amemo shows (the versions of a record): each is f(member) -> {kind: n}."""
        found: dict[str, int] = {}
        for state in ("queued", "claimed"):
            for item in self.get("/api/v1/review/items", state=state, limit=500) or []:
                key = f"review:{item.get('reason')}"
                found[key] = found.get(key, 0) + 1
        for c in self.crystals()["crystals"]:
            remote = c.get("remote") or {}
            for field in ("diverged", "rejected", "lost"):
                if remote.get(field):
                    found[f"crystal:{field}"] = found.get(f"crystal:{field}", 0) + int(remote[field])
        for probe in QUESTION_PROBES:
            for key, n in probe(self).items():
                found[key] = found.get(key, 0) + n
        return {"total": sum(found.values()), "by_kind": found}

    def own_rows(self) -> dict[str, dict[str, str]]:
        """Every row of the person's own crystals (not a copy of a cloud crystal), by table and id, as JSON text:
        records, their revisions, links between them, status and folder history, sources and file versions."""
        own = "(SELECT id FROM crystal WHERE id NOT IN (SELECT crystal FROM remote WHERE crystal IS NOT NULL))"
        atoms = f"(SELECT id FROM atom WHERE crystal IN {own})"
        queries = {
            "atom": f"SELECT id, to_jsonb(t) FROM atom t WHERE crystal IN {own}",
            "atom_revision": f"SELECT id, to_jsonb(t) FROM atom_revision t WHERE atom_id IN {atoms}",
            "link": f"SELECT id, to_jsonb(t) FROM link t WHERE src_atom IN {atoms} OR dst_atom IN {atoms}",
            "source": f"SELECT id, to_jsonb(t) FROM source t WHERE atom_revision_id IN "
                      f"(SELECT id FROM atom_revision WHERE atom_id IN {atoms})",
            "object_version": "SELECT object_id || ':' || n, to_jsonb(t) FROM object_version t",
        }
        rows: dict[str, dict[str, str]] = {}
        for table, query in queries.items():
            done = sh("psql", self.dsn, "-At", "-F", "\t", "-c", query, quiet=True, check_=False)
            if done.returncode != 0:                          # a table this amemo does not have (older schema)
                rows[table] = {}
                continue
            rows[table] = dict(line.split("\t", 1) for line in done.stdout.splitlines() if "\t" in line)
        return rows


QUESTION_PROBES: list = []               # f(member) -> {kind: count}: questions of a newer amemo (record versions)


def rows_changed(before: dict[str, dict[str, str]], after: dict[str, dict[str, str]]) -> dict:
    """What happened to the own rows between two Member.own_rows(): per table the ids lost, the ids changed and the
    number added. Nothing lost and nothing changed is the promise of every exchange; added is a new own version."""
    out = {}
    for table in sorted(set(before) | set(after)):
        b, a = before.get(table, {}), after.get(table, {})
        lost = sorted(set(b) - set(a))
        changed = sorted(k for k in set(b) & set(a) if json.loads(b[k]) != json.loads(a[k]))
        if lost or changed or len(set(a) - set(b)):
            out[table] = {"lost": lost, "changed": changed, "added": len(set(a) - set(b))}
    return out


def check_own_rows_kept(before: dict, after: dict, what: str, *, may_add: bool = True) -> None:
    diff = rows_changed(before, after)
    bad = {t: d for t, d in diff.items() if d["lost"] or d["changed"] or (d["added"] and not may_add)}
    check(not bad, f"{what}: own rows were lost or changed", bad)


# --- the traffic of one member with the server ---

class Wire:
    """A recording proxy between one member's amemo and the server (https_proxy of that amemo only): the member
    opens a tunnel (CONNECT), the proxy ends its TLS with a certificate of its own authority for the domain (added
    to the member's SSL_CERT_FILE) and opens its own TLS to the real server, checked against Caddy's authority. Both
    directions are kept as bytes: what left the computer and what came back, in the order it happened."""

    def __init__(self, key: str, server_ca: Path):
        self.dir = WORK / f"wire-{key}"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.server_ca = Path(server_ca)
        self.port = free_port()
        # {"at", "sent": bytearray, "received": bytearray, "messages": {"sent": [...], "received": [...]}}
        self.streams: list[dict] = []
        self.offline = False                     # no connection: every tunnel is refused (502)
        self._lock = threading.Lock()
        self._drops: list[str | None] = []              # paths whose next answer is lost on the way back (drop())
        self.dropped: list[str] = []
        self._certificates()
        self._listener = socket.create_server(("127.0.0.1", self.port))
        threading.Thread(target=self._accept, daemon=True).start()

    def _certificates(self) -> None:
        d = self.dir
        if not (d / "leaf.pem").exists():
            sh("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=amemo wire",
               "-keyout", d / "ca.key", "-out", d / "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE",
               "-addext", "keyUsage=critical,keyCertSign", quiet=True)
            sh("openssl", "req", "-newkey", "rsa:2048", "-nodes", "-subj", f"/CN={DOMAIN}", "-keyout", d / "leaf.key",
               "-out", d / "leaf.csr", quiet=True)
            (d / "ext.cnf").write_text(f"subjectAltName=DNS:{DOMAIN}\nextendedKeyUsage=serverAuth\n")
            sh("openssl", "x509", "-req", "-in", d / "leaf.csr", "-CA", d / "ca.pem", "-CAkey", d / "ca.key",
               "-CAcreateserial", "-days", "2", "-extfile", d / "ext.cnf", "-out", d / "leaf.pem", quiet=True)
        self.serving = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        self.serving.load_cert_chain(d / "leaf.pem", d / "leaf.key")

    def env(self) -> dict:
        """The member trusts the proxy's authority as well as the server's, and reaches the server through it."""
        bundle = self.dir / "trust.pem"
        bundle.write_text(self.server_ca.read_text() + (self.dir / "ca.pem").read_text())
        proxy = f"http://127.0.0.1:{self.port}"
        return {"SSL_CERT_FILE": str(bundle), "https_proxy": proxy, "HTTPS_PROXY": proxy,
                "no_proxy": "127.0.0.1,localhost", "NO_PROXY": "127.0.0.1,localhost"}

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:
                return
            threading.Thread(target=self._tunnel, args=(client,), daemon=True).start()

    def _tunnel(self, client: socket.socket) -> None:
        """One tunnel of the member: only the test domain is opened (anything else, an update check to GitHub for
        example, gets 403 and never leaves); inside it, each request is read whole, sent, and its whole answer read
        and passed back, one after the other on this thread (a TLS socket is not shared between threads)."""
        upstream = inner = None
        try:
            head = _read_head(client)
            if head is None:
                return
            target = head.split(b" ", 2)[1].decode()          # CONNECT team.amemo.test:443 HTTP/1.1
            host, _, port = target.rpartition(":")
            if host != DOMAIN:
                client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                return
            if self.offline:
                client.sendall(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                return
            client.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            inner = self.serving.wrap_socket(client, server_side=True)
            upstream_ctx = ssl.create_default_context(cafile=str(self.server_ca))
            upstream = upstream_ctx.wrap_socket(socket.create_connection((host, int(port or 443)), timeout=300),
                                                server_hostname=host)
            stream = {"at": time.time(), "sent": bytearray(), "received": bytearray(),
                      "messages": {"sent": [], "received": []}}
            with self._lock:
                self.streams.append(stream)
            while True:
                request = _read_message(inner, response=False)
                if not request:
                    break
                stream["sent"].extend(request)
                stream["messages"]["sent"].append(request)
                upstream.sendall(request)
                answer = _read_message(upstream, response=True)
                stream["received"].extend(answer)
                stream["messages"]["received"].append(answer)
                path = request.split(b" ", 2)[1].decode(errors="replace") if b" " in request else ""
                with self._lock:
                    lost = next((p for p in self._drops if p is None or path.split("?", 1)[0] == p), "")
                    if lost != "":
                        self._drops.remove(lost)
                        self.dropped.append(path)
                if lost != "":                       # the server answered; the member never hears it
                    stream["lost"] = stream.get("lost", 0) + 1
                    break
                inner.sendall(answer)
                if not answer or b"\r\nconnection: close" in answer.split(b"\r\n\r\n", 1)[0].lower() + b"\r\n" \
                        or b"\r\nconnection: close" in request.split(b"\r\n\r\n", 1)[0].lower():
                    break
        except (OSError, ssl.SSLError, ValueError, IndexError) as e:
            log(f"wire: a tunnel failed: {type(e).__name__}: {e}")
        finally:
            for sock in (inner, upstream, client):
                try:
                    if sock is not None:
                        sock.close()
                except OSError:
                    pass

    def drop(self, path: str | None = None) -> None:
        """The next answer to a request for exactly this path (the query aside: /api/v1/join is not
        /api/v1/join/preview), or with no path the next answer of any request, reaches the server's side only:
        the proxy reads it and closes the tunnel, as a connection that broke after the server accepted."""
        with self._lock:
            self._drops.append(path)

    def undrop(self) -> None:
        """Forget the answers drop() still waits to lose."""
        with self._lock:
            self._drops.clear()

    def mark(self) -> int:
        """A position in the recording: pass it to requests() or contains() for what happened after it."""
        with self._lock:
            return len(self.streams)

    def requests(self, since: int = 0) -> list[tuple[str, str]]:
        """(method, path) of every request the member's amemo sent to the server, in order."""
        with self._lock:
            sent = [bytes(s["sent"]) for s in self.streams[since:]]
        found = []
        for data in sent:
            found += [(m.group(1).decode(), m.group(2).decode()) for m in
                      re.finditer(rb"(?m)^(GET|POST|PUT|PATCH|DELETE|HEAD) (\S+) HTTP/1\.[01]\r$", data)]
        return found

    def responses(self) -> list[tuple[str, str, int]]:
        """Method, path without the query and HTTP status, paired on each connection. Leave tokens out."""
        with self._lock:
            pairs = [(sent, got) for s in self.streams
                     for sent, got in zip(s["messages"]["sent"], s["messages"]["received"]) if got]
        out = []
        for sent, got in pairs:
            method, path, _ = sent.split(b" ", 2)
            out.append((method.decode(), path.decode().split("?", 1)[0], int(got.split(b" ", 2)[1])))
        return out

    def contains(self, text: str, *, since: int = 0, direction: str = "sent") -> bool:
        """Did this text cross the wire (sent: from the member to the server; received; both)? Looked up as UTF-8 and
        as a JSON string with \\u escapes, the two forms the exchange writes, in each message with its body unpacked:
        the answers come gzip-compressed, and a packed body would make «it was not on the wire» true always."""
        forms = {text.encode(), json.dumps(text)[1:-1].encode(), json.dumps(text, ensure_ascii=False)[1:-1].encode()}
        with self._lock:
            parts = [bytes(m) for s in self.streams[since:]
                     for d in (("sent", "received") if direction == "both" else (direction,))
                     for m in s["messages"][d]]
        return any(f in plain_message(p) for p in parts for f in forms)

    def packed(self, *, since: int = 0) -> int:
        """How many answers came with Content-Encoding: gzip."""
        with self._lock:
            answers = [bytes(m) for s in self.streams[since:] for m in s["messages"]["received"]]
        return sum(1 for a in answers if _fields(a.split(b"\r\n\r\n", 1)[0]).get(b"content-encoding") == b"gzip")

    def close(self) -> None:
        try:
            self._listener.close()
        except OSError:
            pass


def _read_head(sock) -> bytes | None:
    """Bytes up to and including the blank line after the headers; None when the peer closed first."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(1)
        if not chunk:
            return None if not data else data
        data += chunk
    return data


def _fields(head: bytes) -> dict[bytes, bytes]:
    fields = {}
    for line in head.split(b"\r\n")[1:]:
        name, _, value = line.partition(b":")
        fields[name.strip().lower()] = value.strip().lower() if name.strip().lower() in (
            b"content-encoding", b"transfer-encoding") else value.strip()
    return fields


def _unchunk(body: bytes) -> bytes:
    out, rest = bytearray(), body
    while rest:
        size, _, rest = rest.partition(b"\r\n")
        n = int(size.split(b";")[0] or b"0", 16)
        if n == 0:
            break
        out += rest[:n]
        rest = rest[n + 2:]
    return bytes(out)


def plain_message(message: bytes) -> bytes:
    """One recorded HTTP message with its body as the program reads it: chunks joined, gzip unpacked. A body that
    does not unpack stays as it came."""
    head, sep, body = message.partition(b"\r\n\r\n")
    fields = _fields(head)
    if fields.get(b"transfer-encoding") == b"chunked":
        body = _unchunk(body)
    if fields.get(b"content-encoding") == b"gzip":
        try:
            body = zlib.decompress(body, 16 + zlib.MAX_WBITS)
        except zlib.error:
            pass
    return head + sep + body


def _read_message(sock, *, response: bool) -> bytes:
    """One whole HTTP/1.1 message: headers, then a body by Content-Length, chunked, or (an answer without either)
    up to the end of the connection. Empty when the peer closed before a new message."""
    head = _read_head(sock)
    if not head:
        return b""
    fields = {}
    for line in head.split(b"\r\n")[1:]:
        name, _, value = line.partition(b":")
        fields[name.strip().lower()] = value.strip()
    status = head.split(b" ", 2)[1] if response else b""
    body = bytearray()
    if response and (status in (b"204", b"304") or status.startswith(b"1")):
        return head
    if b"content-length" in fields:
        want = int(fields[b"content-length"])
        while len(body) < want:
            chunk = sock.recv(min(65536, want - len(body)))
            if not chunk:
                break
            body.extend(chunk)
    elif fields.get(b"transfer-encoding", b"").lower() == b"chunked":
        while not (body == b"0\r\n\r\n" or body.endswith(b"\r\n0\r\n\r\n")):
            chunk = sock.recv(65536)
            if not chunk:
                break
            body.extend(chunk)
    elif response:
        while chunk := sock.recv(65536):
            body.extend(chunk)
    return head + bytes(body)


def label_of(item: dict) -> str | None:
    label = item.get("label")
    if isinstance(label, dict):
        return label.get("ru") or label.get("en")
    if label is None and isinstance(item.get("payload"), dict):
        return label_of(item["payload"])
    return label


def unique(text: str) -> str:
    return f"{text} {uuid.uuid4().hex[:8]}"


# --- the world of one run ---

class Light:
    """A light client for loads (l*.py): no installation of its own, only a Python thread, http.client and the token
    of one invitation. join() spends the code of a link (POST /api/v1/join) and keeps the token; call() sends one
    request to the server with it, through the delay proxy when one is given (CONNECT, as a member's)."""

    def __init__(self, name: str, *, server: str = DOMAIN, ca: Path | None = None,
                 proxy: tuple[str, int] | None = None):
        import http.client
        self._http = http.client
        self.name, self.server, self.proxy = name, server, proxy
        self.context = ssl.create_default_context(cafile=str(ca) if ca else os.environ.get("SSL_CERT_FILE") or None)
        self.token: str | None = None
        self.times: list[float] = []             # seconds each call() took
        self._conn = None

    def _connection(self):
        if self._conn is None:
            if self.proxy:
                self._conn = self._http.HTTPSConnection(*self.proxy, context=self.context, timeout=60)
                self._conn.set_tunnel(self.server, 443)
            else:
                self._conn = self._http.HTTPSConnection(self.server, 443, context=self.context, timeout=60)
        return self._conn

    def call(self, method: str, path: str, body: dict | None = None, *, ok: tuple[int, ...] = (200, 201, 202)):
        """One request; JSON in and out. An answer outside ok fails with its status and text."""
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        started = time.monotonic()
        for attempt in (1, 2):                   # a kept connection the server closed: one new one
            try:
                conn = self._connection()
                conn.request(method, path, body=data, headers=headers)
                answer = conn.getresponse()
                raw = answer.read()
                break
            except (ConnectionError, self._http.RemoteDisconnected, self._http.CannotSendRequest):
                self.close()
                if attempt == 2:
                    raise
        self.times.append(time.monotonic() - started)
        check(answer.status in ok, f"{self.name}: {method} {path} answered {answer.status}", raw[:500])
        return json.loads(raw) if raw else None

    def join(self, link: str) -> dict:
        found = LINK.search(link)
        check(found, f"{self.name}: not an invitation link", link)
        made = self.call("POST", "/api/v1/join", {"code": found.group(2), "name": self.name, "device": "light"})
        self.token = made["token"]
        return made

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None


class World:
    def __init__(self, server: Server, venvs: dict[str, Path]):
        self.server, self.venvs = server, venvs
        self.members: dict[str, Member] = {}
        self.notes: dict = {}                    # what a scenario hands to the next one (refs, links)
        self.report: list[str] = []              # lines for the job summary

    def member(self, key: str, name: str | None = None, *, venv: str = "branch", wire: bool = False,
               delay: float | None = None) -> Member:
        """A member started on first use; wire — its traffic with the server is recorded (Member.wire); delay —
        milliseconds there and back on its way to the server (tests/cloud/delay.py, in front of the Wire)."""
        if key not in self.members:
            m = Member(key, name or key.capitalize(), self.venvs[venv])
            if wire:
                m.wire = Wire(key, self.server.ca)
            if delay:
                from delay import Delay
                m.delay = Delay(delay, allowed={DOMAIN}, upstream=("127.0.0.1", m.wire.port) if m.wire else None)
            m.create_database()
            m.start()
            self.members[key] = m
        return self.members[key]

    def team(self, *names: str, readers: tuple[str, ...] = (), wire: bool = False,
             delay: float | None = None) -> "Team":
        """A ready team of its own for one scenario: an administrator and members (and readers) with new keys and the
        names given, each connected to the server with an invitation of its role. Scenarios that take their people
        here do not depend on one another (s10–s29, l*)."""
        self._teams = getattr(self, "_teams", 0) + 1
        tag = f"t{self._teams}"

        def person(i: int, name: str, role: str) -> Member:
            m = self.member(f"{tag}p{i}", name, wire=wire, delay=delay)
            m.connect(self.server.invite(role=role))
            return m
        admin = person(0, f"Администратор {tag}", "admin")
        people = [person(i + 1, n, "member") for i, n in enumerate(names)]
        reading = [person(len(names) + i + 1, n, "reader") for i, n in enumerate(readers)]
        return Team(admin, people, reading)

    def second(self) -> SecondServer:
        """The second team server, started on first use and stopped by close(): init, up, its first administrator
        invitation in notes["second_admin_link"]."""
        if getattr(self, "_second", None) is None:
            second = SecondServer(self.server)
            second.prepare()
            with step("a second team server beside the first: init, up, its own authority"):
                try:
                    self.notes["second_admin_link"] = second.init()
                    second.up()
                except BaseException:       # its containers hold the addresses the next scenario needs
                    second.down()
                    raise
            self._second = second
        return self._second

    def close(self) -> None:
        if getattr(self, "_second", None) is not None:
            self._second.down()
            self._second = None
        for m in self.members.values():
            m.stop()
            if m.wire:
                m.wire.close()
            if m.delay:
                m.delay.close()


class Team:
    """World.team(): the administrator, the members and the readers of one scenario."""

    def __init__(self, admin: Member, members: list[Member], readers: list[Member]):
        self.admin, self.members, self.readers = admin, members, readers

    def __iter__(self):
        return iter([self.admin, *self.members, *self.readers])


def main(scenarios: list[str], *, setup, teardown=None, go_on: bool = False, chains: tuple[str, ...] = ()) -> int:
    """Run scenario modules in order. By default the first failure stops the run (later ones depend on its state,
    s01–s09). go_on — independent scenarios (s10–s35, l*, each with its own World.team()): a failure is reported, the
    members the scenario started are stopped, the next one runs, and the end names every scenario that failed.
    chains — with go_on, the beginnings of names that depend on one another (s0, v): their members stay, and a failure
    leaves out only the rest of that chain."""
    sys.path.insert(0, str(Path(__file__).parent))
    world = setup()
    if hasattr(world.server, "watch"):
        world.server.watch()
    failed: list[str] = []
    try:
        broken: set[str] = set()
        for name in scenarios:
            chain = next((c for c in chains if name.startswith(c)), None)
            if chain in broken:
                failed.append(name)
                log(f"=== {name}: not run, it goes on from a scenario that failed")
                continue
            module = __import__(name)
            log(f"=== {name}: {(module.__doc__ or '').strip().splitlines()[0]}")
            before = set(world.members)
            try:
                module.run(world)
            except Exception as e:                                  # noqa: BLE001 — reported
                failed.append(name)
                log(f"::error title={name}::{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}")
                log(str(e))
                for m in world.members.values():
                    if m.process:
                        log(f"--- the service log of {m.name}\n{m.tail()}")
                world.server.logs()
                if not go_on:
                    break
                if chain:
                    broken.add(chain)
            if go_on and not chain:
                for key in set(world.members) - before:                 # its people are its own: stopped
                    world.members[key].stop()
        if go_on and failed:
            log(f"::error title=scenarios::{len(failed)} of {len(scenarios)} failed: {', '.join(failed)}")
            world.report.append(f"- failed: {', '.join(failed)}")
        if (go_on or not failed) and hasattr(world.server, "check_memory"):
            try:
                with step("no container of the server was killed for memory or restarted by Docker"):
                    world.server.peak()
                    world.server.check_memory("at the end of the run")
            except Exception as e:                                  # noqa: BLE001 — reported, the run fails
                failed.append("memory")
                log(f"::error title=memory::{str(e).splitlines()[0] if str(e) else type(e).__name__}")
    finally:
        extra = 0
        if teardown:
            try:
                extra = teardown(world) or 0
            except Exception as e:                                  # noqa: BLE001 — reported, the run fails
                log(f"::error title=teardown::{type(e).__name__}: {e}")
                extra = 1
        for line in world.report:
            log(f"report: {line}")
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary and world.report:
            with open(summary, "a") as f:
                f.write("\n".join(world.report) + "\n")
        if hasattr(world.server, "unwatch"):
            world.server.unwatch()
        world.close()
    return 1 if failed or extra else 0
