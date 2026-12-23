"""Write only validated data into an owner-specific bare Git object store."""

import hashlib
import os
import subprocess
from pathlib import Path

from ..dispatch import Refused
from .portable import LIMIT, SHA, documents, load_documents


def repository(root, owner):
    return Path(root) / "catalyst-team" / hashlib.sha256(owner.encode()).hexdigest() / "settings.git"


def git(path, *args, data=None, strip=True):
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR", "TMP", "TEMP") if k in os.environ}
    env.update(
        GIT_CEILING_DIRECTORIES=str(path.parent.resolve()),
        GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=os.devnull,
        GIT_TERMINAL_PROMPT="0",
        GIT_AUTHOR_NAME="amemo",
        GIT_COMMITTER_NAME="amemo",
        GIT_AUTHOR_EMAIL="team@amemo.invalid",
        GIT_COMMITTER_EMAIL="team@amemo.invalid",
        GIT_NO_REPLACE_OBJECTS="1",
        LC_ALL="C",
    )
    try:
        p = subprocess.run(
            ["git", "-c", f"core.hooksPath={os.devnull}", "-c", "commit.gpgsign=false", *args],
            cwd=path,
            env=env,
            input=data,
            capture_output=True,
            timeout=15,
            check=True,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise Refused("settings_history_unavailable", 409) from exc
    output = p.stdout.decode("utf-8")
    return output.rstrip("\n") if strip else output


def save(repo, config, parent, summary):
    contents = documents(config)
    repo.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not (repo / "HEAD").exists():
        git(repo, "init", "--bare", "--template=", "--initial-branch=team", ".")
    tree = {}

    def write_tree(entries):
        lines = []
        for name, value in entries.items():
            entry = "040000 tree " + write_tree(value) if isinstance(value, dict) else "100644 blob " + value
            lines.append(f"{entry}\t{name}\n")
        return git(repo, "mktree", data="".join(lines).encode())

    for name, value in contents.items():
        sha = git(repo, "hash-object", "-w", "--stdin", data=value.encode())
        directory = tree
        *parts, filename = name.split("/")
        for part in parts:
            directory = directory.setdefault(part, {})
        directory[filename] = sha
    root = write_tree(tree)
    commit = git(repo, "commit-tree", root, *(("-p", parent) if parent else ()), "-m", summary)
    # The DB selects the active snapshot transactionally. A failed DB commit leaves
    # at most an unselected snapshot. No accepted commit can be garbage-collected.
    git(repo, "update-ref", "refs/heads/snapshots/" + commit, commit)
    git(repo, "symbolic-ref", "HEAD", "refs/heads/snapshots/" + commit)
    return commit


def dates(repo, shas):
    """Commit times (Unix seconds) of known commits; none when the store or a commit cannot be read."""
    shas = [s for s in shas if isinstance(s, str) and SHA.fullmatch(s)]
    if not shas or not (repo / "HEAD").exists():
        return {}
    try:
        out = git(repo, "show", "-s", "--format=%H %ct", *shas)
    except Refused:
        return {}
    pairs = (line.split(" ", 1) for line in out.splitlines() if " " in line)
    return {sha: int(at) for sha, at in pairs if at.isdigit()}


def read(repo, sha):
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise Refused("invalid_commit")
    files = {}
    total = 0
    for line in git(repo, "ls-tree", "-r", "-l", sha).splitlines():
        meta, name = line.split("\t", 1)
        mode, kind, oid, size = meta.split()
        if mode != "100644" or kind != "blob" or not SHA.fullmatch(oid):
            raise Refused("invalid_git_file")
        if not size.isdecimal() or int(size) > LIMIT or len(files) >= 66:
            raise Refused("invalid_git_file")
        total += int(size)
        if total > 3 * LIMIT:
            raise Refused("invalid_git_file")
        files[name] = git(repo, "cat-file", "blob", oid, strip=False)
    return load_documents(files)
