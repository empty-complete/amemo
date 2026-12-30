"""Offline, closed schema packages for the authoritative team state and portable copies."""

from psycopg.types.json import Jsonb
from .. import packs
from . import artifact, registry
from .lock import ARTIFACT_LIMIT, decode, encode, make_lock


# The schema 0.1.0a19 gave a crystal together with its team pack 1.0.0, which has other words in one message: as it was,
# and with the two kinds out of the box that a later amemo adds. A team server keeps the first one after an update.
A19_PINS = frozenset(
    {
        "1dd719c7a39b02c26f59131a4dfa7ed971085230a498f5c462120d49895a2ebb",
        "ccb1a8f67f8586a926dea7dcf3bddff763acb158b1fdf69d23e1be4b19db285c",
    }
)


def transfer(local_digest, server_digest, legacy_compatible):
    if server_digest is None:
        return "legacy" if legacy_compatible else "blocked"
    return "ready" if server_digest == local_digest else "verify_snapshot"


def _legacy_pins():
    """Digests of the schemas a side that names none is taken to have: the core, and the core with the team pack, each
    without and with the two kinds out of the box. An a19 client names no schema when it sends a lost version again."""
    core, _ = artifact.builtin("core")
    team = packs.load_pack(packs.TEAM_PACK)
    concepts = [
        c.model_dump(mode="json", exclude_none=True) for c in sorted(team.concepts, key=lambda c: (c.scheme, c.code))
    ]
    templates = [t.model_dump(mode="json", exclude_none=True) for t in sorted(team.templates, key=lambda t: t.code)]
    box = list(artifact.BOX_KINDS)
    pins = {core["ontology"]["sha256"], *A19_PINS}
    for own, forms in (([], []), (concepts, templates)):
        for kinds in (own, own + box):
            if kinds:
                # as registry.library writes it
                doc = {
                    "format": "amemo.ontology/1",
                    "id": "installed",
                    "core": artifact.schema_core(),
                    "version": artifact.schema_core(),
                    "concepts": kinds,
                    "templates": forms,
                }
                pins.add(make_lock(doc, encode(doc), {"kind": "local", "path": "ontology.json"})["ontology"]["sha256"])
    return pins


def package(conn, crystal, *, history=True):
    state = registry.state(conn, crystal)
    wanted = {state["digest"]}
    if history:
        wanted.update(
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT ro.snapshot FROM revision_ontology ro JOIN atom_revision r ON r.id=ro.revision "
                "JOIN atom a ON a.id=r.atom_id WHERE a.crystal=%s",
                (crystal,),
            )
        )
    return {
        **state,
        "format": "amemo.schema-exchange/1",
        "artifacts": {s: registry.cached(conn, s).decode() for s in sorted(wanted)},
    }


def verify_package(conn, pkg):
    if (
        not isinstance(pkg, dict)
        or set(pkg) != {"format", "digest", "generation", "lock", "artifacts"}
        or pkg["format"] != "amemo.schema-exchange/1"
        or type(pkg["generation"]) is not int
        or pkg["generation"] < 1
        or not isinstance(pkg["artifacts"], dict)
        or pkg["digest"] not in pkg["artifacts"]
    ):
        raise ValueError("invalid ontology exchange")
    for checksum, data in pkg["artifacts"].items():
        if not isinstance(data, str):
            raise ValueError("missing ontology artifact")
        raw = data.encode()
        doc = decode(raw, ARTIFACT_LIMIT)
        pin = (
            pkg["lock"]
            if checksum == pkg["digest"]
            else make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
        )
        if registry.store(conn, pin, raw) != checksum:
            raise ValueError("ontology checksum mismatch")


def _needs_update(pkg):
    """A schema of the package is written for a later core: the server is newer than this amemo."""
    try:
        return any(
            artifact.later_core(decode(raw.encode(), ARTIFACT_LIMIT).get("core")) for raw in pkg["artifacts"].values()
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def receive(conn, remote, pkg, *, adopt=False):
    """Take the server's schema. With offline changes it stops (state ontology_changed) unless the owner chose to
    adopt it: the changes keep their own pin and the server checks them when they are sent."""
    from ..sync import SyncError

    with conn.transaction():
        local = registry.state(conn, remote.crystal, locked=True)
        if pkg is None:
            if local["digest"] not in _legacy_pins():
                raise SyncError("the server cannot verify this ontology", code="ontology_changed")
            return
        try:
            verify_package(conn, pkg)
        except (ValueError, KeyError, TypeError) as exc:
            if _needs_update(pkg):
                raise SyncError(
                    "the ontology of the server is written for a newer amemo: update amemo",
                    state="format_newer",
                    code="format_newer",
                ) from exc
            raise SyncError("invalid ontology package", code="ontology_changed") from exc
        if pkg["digest"] == local["digest"] and pkg["lock"] == local["lock"]:
            return
        # Offline revisions retain their original pin and remain available for reconciliation.
        pending = conn.execute(
            "SELECT 1 FROM atom_revision r JOIN atom a ON a.id=r.atom_id WHERE a.crystal=%s "
            "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.remote=%s AND k.ref=r.id) LIMIT 1",
            (remote.crystal, remote.id),
        ).fetchone()
        if pending and not adopt:
            raise SyncError(
                "the server's ontology changed while this device has unsent changes",
                state="ontology_changed",
                code="ontology_changed",
            )
        conn.execute(
            "UPDATE crystal_ontology SET snapshot=%s,lock=%s,generation=generation+1 WHERE crystal=%s",
            (pkg["digest"], Jsonb(pkg["lock"]), remote.crystal),
        )


def require_match(conn, crystal, expected):
    from ..sync_docs import SyncError

    current = registry.state(conn, crystal, locked=True)
    if expected is None and current["digest"] in _legacy_pins():
        return
    if expected != {"digest": current["digest"], "generation": current["generation"]}:
        raise SyncError("the authoritative ontology changed", code="ontology_changed", status=409)
