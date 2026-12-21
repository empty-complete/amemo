"""Reproduce the local schema branch from the committed database journal."""

import os
import subprocess
import tempfile
from pathlib import Path

from .. import crystals
from . import registry
from .lock import encode


def _git(repo, *args, data=None, date=None):
    env = {
        "PATH": os.defpath,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_AUTHOR_NAME": "amemo",
        "GIT_AUTHOR_EMAIL": "ontology@amemo.invalid",
        "GIT_COMMITTER_NAME": "amemo",
        "GIT_COMMITTER_EMAIL": "ontology@amemo.invalid",
        "GIT_AUTHOR_DATE": date or "2000-01-01T00:00:00Z",
        "GIT_COMMITTER_DATE": date or "2000-01-01T00:00:00Z",
    }
    return subprocess.run(
        ["git", "-c", "core.hooksPath=" + os.devnull, *args],
        cwd=repo,
        input=data,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
        timeout=15,
    ).stdout.strip()


def _write(path, raw):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        tmp = Path(file.name)
        try:
            file.write(raw)
            file.flush()
            os.fsync(file.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def materialize(conn, directory, crystal):
    crystal = crystals.as_id(crystal)
    root = Path(directory) / "crystals" / str(crystal)
    with conn.transaction():
        current = registry.state(conn, crystal, locked=True)
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,51))", (str(crystal),))
        root.mkdir(parents=True, exist_ok=True)
        repo = root / "ontology.git"
        if not (repo / "HEAD").exists():
            repo.mkdir(exist_ok=True)
            _git(repo, "init", "--bare", "--template=")
        parent = None
        for generation, pin, raw in conn.execute(
            "SELECT h.generation,h.lock,s.artifact FROM ontology_history h JOIN ontology_snapshot s "
            "ON s.digest=h.snapshot WHERE h.crystal=%s ORDER BY generation",
            (crystal,),
        ):
            source = pin["ontology"]["source"]
            parts = source.get("path", "ontology.json").split("/")
            blob = _git(repo, "hash-object", "-w", "--stdin", data=bytes(raw))
            entry = b"100644 blob " + blob + b"\t" + parts[-1].encode() + b"\n"
            for name in reversed(parts[:-1]):
                tree_id = _git(repo, "mktree", data=entry)
                entry = b"040000 tree " + tree_id + b"\t" + name.encode() + b"\n"
            lock_blob = _git(repo, "hash-object", "-w", "--stdin", data=encode(pin))
            tree = _git(repo, "mktree", data=entry + b"100644 blob " + lock_blob + b"\tcrystal.lock\n").decode()
            args = ["-p", parent] if parent else []
            parent = _git(repo, "commit-tree", tree, *args, "-m", f"Pin ontology generation {generation}").decode()
        _git(repo, "update-ref", "refs/heads/" + str(crystal), parent)
        destination = root / current["lock"]["ontology"]["source"].get("path", "ontology.json")
        for parent in destination.relative_to(root).parts[:-1]:
            root = root / parent
            if root.is_symlink():
                raise OSError("unsafe ontology materialization directory")
            root.mkdir(exist_ok=True)
        _write(destination, registry.cached(conn, current["digest"]))
        root = repo.parent
        _write(root / "crystal.lock", encode(current["lock"]))
    return root
