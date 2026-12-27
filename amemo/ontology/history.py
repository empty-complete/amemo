"""Reproduce the local schema branch from the committed database journal."""

import logging
import os
import tempfile
from pathlib import Path

from .. import crystals, gitobjects
from . import registry
from .lock import encode


AUTHOR = {"name": "amemo", "email": "ontology@amemo.invalid", "when": 946684800}  # 2000-01-01T00:00:00Z


def _history(conn, repo, crystal):
    """The commit chain of the schema branch, the same objects `git commit-tree` wrote before."""
    gitobjects.init(repo)
    parent = None
    for generation, pin, raw in conn.execute(
        "SELECT h.generation,h.lock,s.artifact FROM ontology_history h JOIN ontology_snapshot s "
        "ON s.digest=h.snapshot WHERE h.crystal=%s ORDER BY generation",
        (crystal,),
    ):
        source = pin["ontology"]["source"]
        parts = source.get("path", "ontology.json").split("/")
        entry = (gitobjects.FILE, parts[-1], gitobjects.blob(repo, bytes(raw)))
        for name in reversed(parts[:-1]):
            entry = (gitobjects.TREE, name, gitobjects.tree(repo, [entry]))
        lock_blob = gitobjects.blob(repo, encode(pin))
        tree = gitobjects.tree(repo, [entry, (gitobjects.FILE, "crystal.lock", lock_blob)])
        parent = gitobjects.commit(
            repo, tree, [parent] if parent else [], f"Pin ontology generation {generation}", **AUTHOR
        )
    if parent:
        gitobjects.update_ref(repo, "refs/heads/" + str(crystal), parent)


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
        destination = root / current["lock"]["ontology"]["source"].get("path", "ontology.json")
        folder = root
        for part in destination.relative_to(root).parts[:-1]:
            folder = folder / part
            if folder.is_symlink():
                raise OSError("unsafe ontology materialization directory")
            folder.mkdir(exist_ok=True)
        _write(destination, registry.cached(conn, current["digest"]))
        _write(root / "crystal.lock", encode(current["lock"]))
        # ontology.json and crystal.lock above do not depend on the history; a failure here leaves them written
        try:
            _history(conn, root / "ontology.git", crystal)
        except OSError:
            logging.getLogger(__name__).exception("could not write the schema history")
    return root
