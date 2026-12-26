"""Loose Git objects (blob, tree, commit) and refs in a bare repository, without the git program.

amemo writes its histories as loose objects and never packs them, so these few calls read and write the same
repositories the git program made before, and git can still open what they write."""

import hashlib
import os
import re
import tempfile
import zlib
from pathlib import Path

SHA = re.compile(r"[0-9a-f]{40}")
TREE = "040000"
FILE = "100644"


class GitError(OSError):
    """The repository is missing, damaged or holds an object this module cannot read (a packed one)."""


def _atomic(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def init(repo, branch="master"):
    """A bare repository like `git init --bare --template=`; an existing one is left as it is."""
    repo = Path(repo)
    if (repo / "HEAD").exists():
        return
    for folder in ("objects", "refs/heads", "refs/tags"):
        (repo / folder).mkdir(parents=True, exist_ok=True)
    _atomic(repo / "config", b"[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n")
    _atomic(repo / "HEAD", f"ref: refs/heads/{branch}\n".encode())


def write(repo, kind, data: bytes) -> str:
    raw = f"{kind} {len(data)}".encode() + b"\0" + data
    sha = hashlib.sha1(raw).hexdigest()
    path = Path(repo) / "objects" / sha[:2] / sha[2:]
    if not path.exists():
        _atomic(path, zlib.compress(raw))
    return sha


def read(repo, sha) -> tuple[str, bytes]:
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise GitError("invalid object id")
    path = Path(repo) / "objects" / sha[:2] / sha[2:]
    try:
        raw = zlib.decompress(path.read_bytes())
    except (OSError, zlib.error) as exc:
        raise GitError("object unavailable") from exc
    header, _, data = raw.partition(b"\0")
    kind, _, size = header.decode("ascii", "replace").partition(" ")
    if not size.isdecimal() or int(size) != len(data) or hashlib.sha1(raw).hexdigest() != sha:
        raise GitError("damaged object")
    return kind, data


def blob(repo, data: bytes) -> str:
    return write(repo, "blob", data)


def tree(repo, entries) -> str:
    """entries: (mode, name, sha) with mode FILE or TREE, in any order; sorted as git sorts them."""

    def key(entry):
        mode, name, _ = entry
        return name.encode() + (b"/" if mode == TREE else b"")

    body = b"".join(
        f"{mode.lstrip('0')} {name}".encode() + b"\0" + bytes.fromhex(sha) for mode, name, sha in sorted(entries, key=key)
    )
    return write(repo, "tree", body)


def commit(repo, tree_sha, parents, message, *, name, email, when, offset="+0000") -> str:
    """Like `git commit-tree -m message`; when is Unix seconds."""
    lines = [f"tree {tree_sha}", *(f"parent {p}" for p in parents)]
    signature = f"{name} <{email}> {int(when)} {offset}"
    lines += [f"author {signature}", f"committer {signature}"]
    return write(repo, "commit", ("\n".join(lines) + "\n\n" + message.rstrip("\n") + "\n").encode())


def entries(repo, sha):
    """(mode, name, sha) of one tree."""
    kind, data = read(repo, sha)
    if kind != "tree":
        raise GitError("not a tree")
    out, at = [], 0
    while at < len(data):
        space, zero = data.index(b" ", at), data.index(b"\0", at)
        mode, name = data[at:space].decode(), data[space + 1 : zero].decode("utf-8")
        out.append((mode.rjust(6, "0"), name, data[zero + 1 : zero + 21].hex()))
        at = zero + 21
    return out


def files(repo, tree_sha, prefix=""):
    """{path: (mode, sha)} of every file below a tree, like `git ls-tree -r`."""
    out = {}
    for mode, name, sha in entries(repo, tree_sha):
        if mode == TREE:
            out.update(files(repo, sha, prefix + name + "/"))
        else:
            out[prefix + name] = (mode, sha)
    return out


def commit_fields(repo, sha):
    kind, data = read(repo, sha)
    if kind != "commit":
        raise GitError("not a commit")
    head = data.split(b"\n\n", 1)[0].decode("utf-8", "replace")
    fields = {}
    for line in head.splitlines():
        key, _, value = line.partition(" ")
        fields.setdefault(key, value)
    return fields


def commit_time(repo, sha) -> int:
    parts = commit_fields(repo, sha).get("committer", "").rsplit(" ", 2)
    if len(parts) != 3 or not parts[1].lstrip("-").isdecimal():
        raise GitError("damaged commit")
    return int(parts[1])


def update_ref(repo, ref, sha):
    if not ref.startswith("refs/") or ".." in ref or not SHA.fullmatch(sha):
        raise GitError("invalid ref")
    _atomic(Path(repo) / ref, sha.encode() + b"\n")


def symbolic_ref(repo, name, ref):
    if not ref.startswith("refs/") or ".." in ref:
        raise GitError("invalid ref")
    _atomic(Path(repo) / name, f"ref: {ref}\n".encode())
