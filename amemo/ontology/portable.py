"""One active lock and the exact schema bytes needed by the exported revisions."""

import os
import re
import stat
from pathlib import Path

from . import artifact, registry
from .lock import ARTIFACT_LIMIT, LOCK_LIMIT, check_path, decode, encode, make_lock, parse_lock


def write(conn, root, crystal, atoms):
    state = registry.state(conn, crystal, locked=True)
    (root / "crystal.lock").write_bytes(encode(state["lock"]))
    snapshots = root / "ontology"
    snapshots.mkdir()
    revisions = [rev for item in atoms for rev in [item["revision"], *item.get("history", [])]]
    pins = dict(
        conn.execute(
            "SELECT revision::text,snapshot FROM revision_ontology WHERE revision=ANY(%s::uuid[])",
            ([r["id"] for r in revisions],),
        )
    )
    for r in revisions:
        r["ontology"] = pins.get(r["id"])
    for checksum in sorted(set(pins.values()) | {state["digest"]}):
        (snapshots / f"{checksum}.json").write_bytes(registry.cached(conn, checksum))


def read(root, parts):
    if "crystal.lock" not in parts:
        return None
    with (root / "crystal.lock").open("rb") as stream:
        raw = stream.read(LOCK_LIMIT + 1)
    pin = parse_lock(raw)
    artifacts = {}
    for path in parts:
        if not path.startswith("ontology/"):
            continue
        match = re.fullmatch(r"ontology/([0-9a-f]{64})\.json", path)
        if not match:
            raise ValueError("invalid ontology artifact in bundle")
        checksum = match[1]
        with (root / path).open("rb") as stream:
            body = stream.read(ARTIFACT_LIMIT + 1)
        doc = decode(body, ARTIFACT_LIMIT)
        lock = (
            decode(raw, LOCK_LIMIT)
            if checksum == pin["sha256"]
            else make_lock(doc, body, {"kind": "local", "path": "ontology.json"})
        )
        if lock["ontology"]["sha256"] != checksum:
            raise ValueError("incorrect historical ontology digest")
        artifact.verify(encode(lock), body)
        # an older bundle: built-in bytes of its release are a foreign schema here
        artifacts[checksum] = (artifact.foreign(lock, body), body)
    if pin["sha256"] not in artifacts:
        raise ValueError("the bundle lacks its active ontology")
    return artifacts[pin["sha256"]][0], artifacts


def original_revision(conn, crystal, base, revision):
    """Resolve the preserved original, including its verified schema, entirely offline."""
    from .. import crystals, visibility

    row = conn.execute(
        "SELECT h.record_id::text,h.n,h.content_hash,h.payload,h.recorded_at,h.agent,h.person::text,"
        "h.origin_credit,h.ontology_digest FROM import_history h JOIN atom a ON a.id=h.record_id "
        f"WHERE a.crystal=%s AND h.origin_base=%s AND h.origin_revision=%s AND {visibility.sql('a')}",
        (crystal, crystals.as_id(base), crystals.as_id(revision)),
    ).fetchone()
    if not row:
        raise crystals.CrystalError("no such imported revision", code="not_found")
    atom, n, checksum, payload, at, agent, person, credit, schema = row
    return {
        "record": atom,
        "base": str(base),
        "revision": str(revision),
        "n": n,
        "content_hash": checksum,
        "payload": payload,
        "recorded_at": at.isoformat(),
        "agent": agent,
        "person": person,
        "credit": credit,
        "digest": schema,
        "definitions": registry.document(conn, schema) if schema else None,
    }


def _read_inside(root, parts, limit):
    """A regular file inside root, no link on the way, at most limit bytes; errors never name a server path."""
    if os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"):
        directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        fds = []
        try:
            fd = os.open(root, directory)
            fds.append(fd)
            for part in parts[:-1]:
                fd = os.open(part, directory, dir_fd=fd)
                fds.append(fd)
            fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
                    raise ValueError("not a regular file within the size limit")
                return stream.read(limit + 1)
        finally:
            for fd in fds:
                os.close(fd)
    # Windows: no dir_fd and no O_NOFOLLOW. The folder was just unpacked by bundle.unpack, which refuses links.
    base = Path(root).resolve()
    target = base
    for part in parts:
        target = target / part
        if target.is_symlink():
            raise ValueError("a link is not allowed")
    if not target.resolve().is_relative_to(base):
        raise ValueError("outside the archive")
    info = os.stat(target, follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
        raise ValueError("not a regular file within the size limit")
    with open(target, "rb") as stream:
        return stream.read(limit + 1)


def from_folder(root):
    """crystal.lock and its schema from an unpacked template (its source path) or full copy (ontology/<digest>.json).
    One top folder (a GitHub download, a zipped folder) is unwrapped."""
    from ..migrate import unpacked_root

    root = unpacked_root(Path(root))[0]
    try:
        raw = _read_inside(root, ["crystal.lock"], LOCK_LIMIT)
    except OSError as exc:
        raise ValueError("the archive has no crystal.lock") from exc
    except ValueError as exc:
        raise ValueError(f"crystal.lock: {exc}") from exc
    pin = parse_lock(raw)
    copy = f"ontology/{pin['sha256']}.json"
    path = copy if (root / copy).is_file() else pin["source"].get("path", "ontology.json")
    try:
        body = _read_inside(root, check_path(path), ARTIFACT_LIMIT)
    except OSError as exc:
        raise ValueError("the archive lacks the schema named in crystal.lock") from exc
    return raw.decode("utf-8"), body.decode("utf-8")
