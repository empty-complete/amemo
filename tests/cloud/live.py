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
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(os.environ.get("CLOUD_REPO", Path(__file__).resolve().parents[2]))
WORK = Path(os.environ.get("CLOUD_WORK", "/tmp/amemo-cloud"))
DOMAIN = os.environ.get("CLOUD_DOMAIN", "team.amemo.test")
URL = f"https://{DOMAIN}"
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

class Server:
    """The team server of docs/team-server.md in ROOT (or another checkout: the upgrade path). Every command is the
    documented one with one more compose file: tests/cloud/compose.ci.yml gives Caddy a certificate of its own
    authority for the test domain; the shipped compose file and Caddyfile are used as an operator gets them."""

    def __init__(self, repo: Path = ROOT):
        self.repo = Path(repo)
        self.override = WORK / "compose.ci.yml"
        self.ca = WORK / "ca.pem"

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
        return sh(*self.compose, *args, input=input, check_=check_, cwd=self.repo, quiet=quiet)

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

    def invite(self, role: str | None = None, member: str | None = None) -> str:
        """docs, Invitations: amemo team invite --role ROLE (or --member UID) — the link it prints."""
        args = ["team", "invite"] + (["--role", role] if role else ["--member", member])
        out = self.amemo(*args).stdout
        found = LINK.search(out)
        check(found, f"amemo {' '.join(args)} printed no invitation link", out)
        return found.group(0)

    def stats(self) -> list[dict]:
        out = sh("docker", "stats", "--no-stream", "--format", "{{json .}}", quiet=True).stdout
        return [json.loads(line) for line in out.splitlines() if line.strip()]

    def logs(self) -> None:
        log(self.run("logs", "--no-color", "--tail", "300", check_=False, quiet=True).stdout)

    def down(self) -> None:
        self.run("down", "-v", check_=False)


def health() -> bool:
    with urllib.request.urlopen(f"{URL}/health", timeout=10) as r:      # SSL_CERT_FILE: the test authority only
        return r.read() == b"ok"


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

    @property
    def env(self) -> dict:
        h = self.home
        return {"HOME": str(h / "home"), "AMEMO_DSN": self.dsn, "AMEMO_STATE": str(h / "state"),
                "AMEMO_DATA": str(h / "objects"), "AMEMO_DOCS": str(h / "docs"), "AMEMO_BACKUPS": str(h / "backups"),
                "AMEMO_PORT": str(self.port), "AMEMO_HOST": "127.0.0.1", "AMEMO_AGENT": f"person:{self.key}",
                "AMEMO_BACKEND": "none", "AMEMO_AUTO_UPDATE": "false", "SSL_CERT_FILE": os.environ.get(
                    "SSL_CERT_FILE", ""), "PATH": f"{self.venv / 'bin'}:{os.environ['PATH']}"}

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
                content_type: str | None = None, ok=(200, 201, 204)):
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
        made = self.request("POST", "/api/v1/remotes", {"url": url, "code": code, "label": label or seen.get("label")})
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

class World:
    def __init__(self, server: Server, venvs: dict[str, Path]):
        self.server, self.venvs = server, venvs
        self.members: dict[str, Member] = {}
        self.notes: dict = {}                    # what a scenario hands to the next one (refs, links)
        self.report: list[str] = []              # lines for the job summary

    def member(self, key: str, name: str | None = None, *, venv: str = "branch") -> Member:
        if key not in self.members:
            m = Member(key, name or key.capitalize(), self.venvs[venv])
            m.create_database()
            m.start()
            self.members[key] = m
        return self.members[key]

    def close(self) -> None:
        for m in self.members.values():
            m.stop()


def main(scenarios: list[str], *, setup, teardown=None) -> int:
    """Run scenario modules in order; the first failure stops the run (later ones depend on its state)."""
    sys.path.insert(0, str(Path(__file__).parent))
    world = setup()
    failed = None
    try:
        for name in scenarios:
            module = __import__(name)
            log(f"=== {name}: {(module.__doc__ or '').strip().splitlines()[0]}")
            try:
                module.run(world)
            except Exception as e:                                  # noqa: BLE001 — reported, the run stops
                failed = name
                log(f"::error title={name}::{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ''}")
                log(str(e))
                for m in world.members.values():
                    log(f"--- the service log of {m.name}\n{m.tail()}")
                world.server.logs()
                break
    finally:
        for line in world.report:
            log(f"report: {line}")
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary and world.report:
            with open(summary, "a") as f:
                f.write("\n".join(world.report) + "\n")
        if teardown:
            teardown(world)
        world.close()
    return 1 if failed else 0
