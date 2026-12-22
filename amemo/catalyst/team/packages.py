"""GitHub settings transport. Read immutable blobs, never check out remote files."""

import base64
import http.client
import os
import re
import shutil
import subprocess
import tempfile
from urllib.parse import quote

from ...ontology.lock import check_path, decode, digest, encode
from ..dispatch import Refused
from .portable import LIMIT, REPO, SHA, load_documents, validate_pin
from .registry import validate_role


GH_ENV = (
    "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "GH_CONFIG_DIR", "XDG_CONFIG_HOME",
    "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
)
STATUS = re.compile(rb"HTTP/[0-9.]+ ([0-9]{3})[ \r\n]")
BLANK = re.compile(rb"\r?\n\r?\n")
SIGNED_OUT = 4                       # gh's documented exit code: authentication required


def _gh_env():
    # No GH_TOKEN or GITHUB_TOKEN: gh uses its own sign-in and amemo never sees a token.
    env = {k: os.environ[k] for k in GH_ENV if k in os.environ}
    env.update(GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1", NO_COLOR="1")
    return env


def gh_path(*, windows=None):
    """gh on PATH, or on Windows in its usual install folders: PATH of a running app is not refreshed after an
    install."""
    found = shutil.which("gh")
    if found or not (os.name == "nt" if windows is None else windows):
        return found
    for base, folder in (("ProgramFiles", "GitHub CLI"), ("LOCALAPPDATA", os.path.join("Programs", "GitHub CLI"))):
        if os.environ.get(base):
            candidate = os.path.join(os.environ[base], folder, "gh.exe")
            if os.path.isfile(candidate):
                return candidate
    return None


def gh_status():
    """'missing', 'signed_out', 'unreachable' or 'ready', from the HTTP status of the call amemo makes later
    (GET /user through gh api); the body is not read and no token is ever printed."""
    exe = gh_path()
    if not exe:
        return "missing"
    try:
        done = subprocess.run(
            [exe, "api", "--hostname", "github.com", "--include", "user"],
            env=_gh_env(),
            cwd=tempfile.gettempdir(),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=15,
        )
    except OSError:
        return "missing"
    except subprocess.TimeoutExpired:
        return "unreachable"
    status = STATUS.match(done.stdout)
    if status:
        return {b"200": "ready", b"401": "signed_out"}.get(status[1], "unreachable")
    return "signed_out" if done.returncode == SIGNED_OUT else "unreachable"


class GitHub:
    """Anonymous HTTPS for public reads; with a gh sign-in every call goes through `gh api`."""

    def __init__(self):
        # Checked only on an explicit remote operation.
        self.cli = gh_status()

    def refusal(self):
        return {"missing": "github_cli_missing", "unreachable": "github_unreachable"}.get(
            self.cli, "github_signin_required"
        )

    def request(self, method, path, body=None, *, missing=False):
        status, raw = self._gh(method, path, body) if self.cli == "ready" else self._https(method, path, body)
        if missing and status == 404:
            return None
        if (status in (401, 403) or (status == 404 and not missing)) and self.cli != "ready":
            # a private repository reads as missing without a sign-in
            raise Refused(self.refusal(), 409)
        if status not in (200, 201):
            raise Refused("remote_conflict" if status in (409, 422) else "remote_refused", 409)
        try:
            return decode(raw, 2 * LIMIT)
        except (ValueError, UnicodeDecodeError) as exc:
            raise Refused("remote_unavailable", 503) from exc

    def _https(self, method, path, body):
        headers = {"User-Agent": "amemo-team", "Accept": "application/vnd.github+json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        client = http.client.HTTPSConnection("api.github.com", timeout=12)
        try:
            client.request(method, path, encode(body) if body is not None else None, headers)
            reply = client.getresponse()
            return reply.status, reply.read(2 * LIMIT + 1)
        except (OSError, http.client.HTTPException) as exc:
            raise Refused("remote_unavailable", 503) from exc
        finally:
            client.close()

    def _gh(self, method, path, body):
        if not path.startswith("/") or "{" in path:
            raise Refused("invalid_github_repository")
        command = [gh_path() or "gh", "api", "--method", method, "--include", path.lstrip("/")]
        if body is not None:
            command += ["--input", "-"]
        try:
            done = subprocess.run(
                command,
                env=_gh_env(),
                cwd=tempfile.gettempdir(),
                input=encode(body) if body is not None else b"",
                capture_output=True,
                timeout=30,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise Refused("remote_unavailable", 503) from exc
        # --include prints the status line and headers, a blank line, then the body.
        status, end = STATUS.match(done.stdout), BLANK.search(done.stdout)
        if not status or not end:
            raise Refused("remote_unavailable", 503)
        return int(status[1]), done.stdout[end.end():]


def target(url):
    m = isinstance(url, str) and REPO.fullmatch(url)
    if not m:
        raise Refused("invalid_github_repository")
    return "/repos/" + "/".join(m.groups())


def sha(value):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise Refused("invalid_git_object")
    return value


def listing(remote, base, commit):
    obj = remote.request("GET", f"{base}/git/commits/{sha(commit)}")
    if obj["sha"] != commit:
        raise Refused("invalid_git_object")
    tree_id = sha(obj["tree"]["sha"])
    result = remote.request("GET", f"{base}/git/trees/{tree_id}?recursive=1")
    if result["sha"] != tree_id or result.get("truncated") or len(result["tree"]) > 256:
        raise Refused("invalid_git_tree")
    return result["tree"]


def blob(remote, base, entry):
    if entry.get("mode") != "100644" or entry.get("type") != "blob" or not 0 <= entry["size"] <= LIMIT:
        raise Refused("invalid_git_file")
    blob_id = sha(entry["sha"])
    data = remote.request("GET", f"{base}/git/blobs/{blob_id}")
    if data["encoding"] != "base64" or data["sha"] != blob_id:
        raise Refused("invalid_git_file")
    raw = base64.b64decode(data["content"].replace("\n", ""), validate=True)
    if len(raw) != entry["size"]:
        raise Refused("invalid_git_file")
    return raw


def package(remote, pin):
    validate_pin(pin)
    base = target(pin["url"])
    check_path(pin["path"])
    for entry in listing(remote, base, pin["commit"]):
        if entry["path"] == pin["path"]:
            raw = blob(remote, base, entry)
            role = validate_role(decode(raw, LIMIT))
            if digest(raw) != pin["sha256"]:
                raise Refused("package_digest_mismatch")
            return role, raw.decode("utf-8")
    raise Refused("package_unavailable")


def inspect_remote(remote, url):
    base = target(url)
    meta = remote.request("GET", base, missing=True)
    if meta is None:
        return None
    if meta["full_name"].casefold() != base.removeprefix("/repos/").casefold():
        raise Refused("remote_target_changed", 409)
    branch = meta["default_branch"]
    ref = remote.request("GET", f"{base}/git/ref/heads/{quote(branch, safe='')}")
    head = sha(ref["object"]["sha"])
    entries = listing(remote, base, head)
    visibility = "private" if meta["private"] else "public"
    if len(entries) == 1 and entries[0]["path"] == "README.md":
        # A previous creation may have succeeded before a network interruption.
        # Only the single generated root commit is eligible for this recovery.
        commit = remote.request("GET", f"{base}/git/commits/{head}")
        readme = blob(remote, base, entries[0]).decode("utf-8").strip()
        if commit["parents"] != [] or readme != "# " + meta["full_name"].split("/")[-1]:
            raise Refused("unexpected_settings_files")
        return dict(head=head, branch=branch, visibility=visibility, config=None, initial_readme=readme)
    folders = {e["path"] for e in entries if e.get("mode") == "040000" and e.get("type") == "tree"}
    entries = [e for e in entries if e["path"] not in folders]
    allowed = re.compile(r"agents/[a-z][a-z0-9-]{0,62}/role\.json")
    if (
        any(e["path"] not in ("catalyst.json", "catalyst.lock") and not allowed.fullmatch(e["path"]) for e in entries)
        or sum(e.get("size", LIMIT + 1) for e in entries) > 3 * LIMIT
    ):
        raise Refused("unexpected_settings_files")
    files = {e["path"]: blob(remote, base, e).decode("utf-8") for e in entries}
    return dict(
        head=head, branch=branch, visibility="private" if meta["private"] else "public", config=load_documents(files)
    )


def publish(remote, url, visibility, previous, files):
    base = target(url)
    current = inspect_remote(remote, url)
    if current != previous or (current and current["visibility"] != visibility):
        raise Refused("remote_changed_preview_again", 409)
    if current:
        if visibility == "public" and current["config"] is not None:
            raise Refused("public_export_requires_new_repository", 409)
        parent, branch = current["head"], current["branch"]
    else:
        account = remote.request("GET", "/user")["login"]
        if account.casefold() != base.split("/")[2].casefold():
            raise Refused("remote_owner_mismatch", 403)
        meta = remote.request(
            "POST", "/user/repos", {"name": base.split("/")[-1], "private": visibility == "private", "auto_init": True}
        )
        if meta["full_name"].casefold() != base[7:].casefold() or bool(meta["private"]) != (visibility == "private"):
            raise Refused("remote_target_changed", 409)
        branch = meta["default_branch"]
        parent = sha(remote.request("GET", f"{base}/git/ref/heads/{quote(branch, safe='')}")["object"]["sha"])
        # Creation seeds one GitHub README commit. Refuse concurrent additions before writing.
        seed = remote.request("GET", f"{base}/git/commits/{parent}")
        if seed.get("parents") != [] or [e["path"] for e in listing(remote, base, parent)] != ["README.md"]:
            raise Refused("remote_changed_preview_again", 409)
    tree = remote.request(
        "POST",
        f"{base}/git/trees",
        {"tree": [dict(path=name, mode="100644", type="blob", content=value) for name, value in files.items()]},
    )
    commit = remote.request(
        "POST",
        f"{base}/git/commits",
        {"message": "Save portable Catalyst settings", "tree": sha(tree["sha"]), "parents": [parent]},
    )
    remote.request(
        "PATCH", f"{base}/git/refs/heads/{quote(branch, safe='')}", {"sha": sha(commit["sha"]), "force": False}
    )
    return commit["sha"]
