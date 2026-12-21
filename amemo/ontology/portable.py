"""One active lock and the exact schema bytes needed by the exported revisions."""

import re

from . import artifact, registry
from .lock import ARTIFACT_LIMIT, LOCK_LIMIT, decode, encode, make_lock, parse_lock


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
        artifacts[checksum] = (lock, body)
    if pin["sha256"] not in artifacts:
        raise ValueError("the bundle lacks its active ontology")
    return decode(raw, LOCK_LIMIT), artifacts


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
