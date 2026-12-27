"""Database-backed verified definitions. No active pointer is inferred from a lock on disk."""

from psycopg.types.json import Jsonb

from .. import packs
from . import artifact
from .lock import decode, ARTIFACT_LIMIT, digest, encode, make_lock


def available(conn):
    return conn.execute("SELECT to_regclass('crystal_ontology')").fetchone()[0] is not None


def state(conn, crystal, *, locked=False):
    lock = " FOR SHARE" if locked else ""
    row = conn.execute(
        "SELECT snapshot,generation,lock FROM crystal_ontology WHERE crystal=coalesce(%s,amemo_main_crystal())" + lock,
        (crystal,),
    ).fetchone()
    if not row:
        raise ValueError("crystal has no verified ontology")
    return {"digest": row[0], "generation": row[1], "lock": row[2]}


def cached(conn, checksum):
    row = conn.execute("SELECT artifact FROM ontology_snapshot WHERE digest=%s", (checksum,)).fetchone()
    return bytes(row[0]) if row else None


def _data(model):
    return model.model_dump(mode="json", exclude_none=True)


def store(conn, pin, raw, *, origins=None):
    doc = artifact.verify(encode(pin), raw)
    checksum = pin["ontology"]["sha256"]
    core = artifact.core()
    templates = {t.code: _data(t) for t in core.templates}
    templates.update((t["code"], t) for t in doc["templates"])
    fresh = conn.execute(
        "INSERT INTO ontology_snapshot VALUES (%s,%s,%s) ON CONFLICT DO NOTHING RETURNING digest",
        (checksum, raw, Jsonb(templates)),
    ).fetchone()
    if fresh:
        shared = [_data(c) for c in [*core.concepts, *packs.service_concepts()]]
        definitions = [(c, c["code"], "schema" if c["scheme"] in packs.SERVICE.values() else "core") for c in shared]
        if origins is None and doc["concepts"]:
            # A preview can outlive a change to the installed library. Attribute a
            # definition to a local pack only when the entire definition matches.
            origins = {
                (scheme, code): origin
                for scheme, code, origin in conn.execute(
                    "SELECT c.scheme,c.code,c.origin FROM jsonb_array_elements(%s::jsonb) d(body) "
                    "JOIN concept c ON c.scheme=d.body->>'scheme' AND c.code=d.body->>'code' AND c.data=d.body",
                    (Jsonb(doc["concepts"]),),
                )
            }
        for c in doc["concepts"]:
            origin = (origins or {}).get((c["scheme"], c["code"]))
            internal = "@snapshot/" + digest(encode(c))
            definitions.append((c, internal, origin or "ontology"))
        with conn.cursor() as cur:
            cur.executemany(
                "INSERT INTO ontology_reference(scheme,internal) VALUES (%s,%s) ON CONFLICT DO NOTHING",
                [(c["scheme"], internal) for c, internal, _ in definitions if c["scheme"] in ("kind", "rel")],
            )
            cur.executemany(
                "INSERT INTO ontology_code VALUES (%s,%s,%s,%s,%s,%s)",
                [(checksum, c["scheme"], c["code"], internal, Jsonb(c), origin) for c, internal, origin in definitions],
            )
    return checksum


def library(conn):
    """Snapshot the installed extensions, including pre-upgrade personal kinds."""
    core, version = artifact.core(), artifact.schema_core()
    rows = conn.execute(
        "SELECT scheme,code,data,origin FROM concept WHERE origin NOT IN ('schema','core','@snapshot') "
        "ORDER BY scheme,code"
    ).fetchall()
    core_templates = {t.code for t in core.templates}
    templates = [
        body
        for code, body in conn.execute(
            "SELECT a.code,t.body FROM template_active a JOIN template t USING(code,version) ORDER BY a.code"
        )
        if code not in core_templates
    ]
    if not rows and not templates:
        pin, raw = artifact.builtin("core")
    else:
        doc = {
            "format": "amemo.ontology/1",
            "id": "installed",
            "core": version,
            "version": version,
            "concepts": [r[2] for r in rows],
            "templates": templates,
        }
        raw = encode(doc)
        pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    return pin, raw, {(s, c): origin for s, c, _, origin in rows}


def prepare(conn):
    if not available(conn):
        return
    if conn.execute("SELECT 1 FROM meta WHERE key='initial_crystal_lock'").fetchone():
        return
    # A previous release could store an incomplete personal definition. Keep its original
    # rows for historical reads and do not claim that an old revision used this new pin.
    pin, raw, origins = library(conn)
    try:
        artifact.verify(encode(pin), raw)
    except ValueError:
        pin, raw = artifact.builtin("core")
        origins = {}
    store(conn, pin, raw, origins=origins)
    conn.execute(
        "INSERT INTO meta(key,value) VALUES ('initial_crystal_lock',%s) ON CONFLICT(key) "
        "DO UPDATE SET value=excluded.value",
        (Jsonb(pin),),
    )
    conn.execute(
        "INSERT INTO crystal_ontology(crystal,snapshot,generation,lock) "
        "SELECT id,%s,1,%s FROM crystal ON CONFLICT DO NOTHING",
        (pin["ontology"]["sha256"], Jsonb(pin)),
    )


def definitions(conn, crystal):
    s = state(conn, crystal)
    (templates,) = conn.execute("SELECT templates FROM ontology_snapshot WHERE digest=%s", (s["digest"],)).fetchone()
    rows = conn.execute(
        "SELECT scheme,code,body,origin FROM ontology_code WHERE snapshot=%s ORDER BY scheme,code", (s["digest"],)
    ).fetchall()
    return s, templates, rows


def concept(conn, crystal, scheme, code):
    return conn.execute(
        "SELECT c.body FROM crystal_ontology o JOIN ontology_code c ON c.snapshot=o.snapshot "
        "WHERE o.crystal=coalesce(%s,amemo_main_crystal()) AND c.scheme=%s AND c.code=%s",
        (crystal, scheme, code),
    ).fetchone()


WORDS = frozenset({"label", "definition", "inverse_label"})


def same_relation(code, one, other):
    """Two crystals mean the same by a relation. A relation of the core may differ in words: a later core says it
    better, and a crystal keeps the words it was pinned with. Any other relation is the same only as a whole."""
    if one == other:
        return True
    if not one or not other or not any(c.scheme == "rel" and c.code == code for c in artifact.core().concepts):
        return False
    return {k: v for k, v in one.items() if k not in WORDS} == {k: v for k, v in other.items() if k not in WORDS}


def document(conn, checksum):
    return decode(cached(conn, checksum), ARTIFACT_LIMIT)
