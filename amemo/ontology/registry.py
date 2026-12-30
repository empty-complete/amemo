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


def bodies(doc):
    """Templates by code that act in a crystal with this schema: the ones of the core and its own."""
    out = {t.code: _data(t) for t in artifact.core().templates}
    out.update((t["code"], t) for t in doc["templates"])
    return out


def _names(code, label):
    return {name.strip().casefold() for name in (code, *(label or {}).values()) if isinstance(name, str)}


def missing_box(conn, doc):
    """The kinds out of the box that this schema lacks and nobody else has. A code or a name in use is left to its
    owner, in any case of letters: a kind of the schema, one of the library (own or of a pack) or a live alias."""
    kinds = [c for c in doc["concepts"] if c["scheme"] == "kind"]
    wanted = [c for c in artifact.BOX_KINDS if c not in kinds]
    if not wanted:
        return []
    taken = set().union(*(_names(c["code"], c["label"]) for c in kinds))
    for code, label in conn.execute(
        "SELECT code,data->'label' FROM concept WHERE scheme='kind' AND origin<>'@snapshot' "
        "UNION ALL SELECT alias,label FROM kind_alias WHERE retired_at IS NULL"
    ):
        taken |= _names(code, label)
    return [c for c in wanted if not _names(c["code"], c["label"]) & taken]


def with_box(conn, doc):
    """The schema with the kinds out of the box it can take; the same object when it takes none."""
    added = missing_box(conn, doc)
    return {**doc, "concepts": [*doc["concepts"], *added]} if added else doc


def store(conn, pin, raw, *, origins=None):
    doc = artifact.verify(encode(pin), raw)
    checksum = pin["ontology"]["sha256"]
    core = artifact.core()
    fresh = conn.execute(
        "INSERT INTO ontology_snapshot VALUES (%s,%s,%s) ON CONFLICT DO NOTHING RETURNING digest",
        (checksum, raw, Jsonb(bodies(doc))),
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
            if origin in (None, "ontology") and c in artifact.BOX_KINDS:
                origin = "core"  # out of the box for a person and for a cloud chat, though the schema defines it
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
    doc = with_box(
        conn,
        {
            "format": "amemo.ontology/1",
            "id": "installed",
            "core": version,
            "version": version,
            "concepts": [r[2] for r in rows],
            "templates": templates,
        },
    )
    if not doc["concepts"] and not doc["templates"]:
        pin, raw = artifact.builtin("core")
    else:
        raw = encode(doc)
        pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    return pin, raw, {(s, c): origin for s, c, _, origin in rows}


def prepare(conn):
    if not available(conn):
        return
    if not conn.execute("SELECT 1 FROM meta WHERE key='initial_crystal_lock'").fetchone():
        _first(conn)
    from . import own

    own.upgrade(conn)


def _first(conn):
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


def _meaning(concept):
    return {k: v for k, v in concept.items() if k not in WORDS}


def _demands(template, active):
    """What a template asks of a record. Its version, its words and its form do not count, nor does a rule for the
    text that asks nothing, unless it takes the place of a rule from above."""
    from ..check.templates import body_rule_above

    out = {k: v for k, v in template.items() if k not in ("version", "description", "ui")}
    rules = {
        r["path"]: {k: v for k, v in r.items() if (k, v) != ("required", False)} for r in template.get("fields") or []
    }
    if rules.get("body") == {"path": "body"} and not body_rule_above(active, template["code"]):
        del rules["body"]
    return {**out, "fields": rules}


def covers(now, was):
    """What was checked or packed with the schema `was` holds with `now` too: every definition is still there with the
    same rules, and nothing new acts on its kinds. A changed name or a starting text of a kind is no difference."""
    if now["core"] != was["core"]:
        return False
    concepts, before = ({(c["scheme"], c["code"]): c for c in doc["concepts"]} for doc in (now, was))
    if any(key not in concepts or _meaning(concepts[key]) != _meaning(c) for key, c in before.items()):
        return False
    templates, old = ({t["code"]: t for t in doc["templates"]} for doc in (now, was))
    acts, acted = bodies(now), bodies(was)
    if any(code not in templates or _demands(templates[code], acts) != _demands(t, acted) for code, t in old.items()):
        return False
    added = concepts.keys() - before.keys()
    return all(
        t.get("abstract") or (packs.APPLIES_TO[t["target"]], t.get("applies_to")) in added
        for code, t in templates.items()
        if code not in old
    )


def still_covers(conn, now, was):
    """covers() for two stored schemas, by digest."""
    if now == was:
        return True
    pair = [cached(conn, checksum) for checksum in (now, was)]
    return None not in pair and covers(*(decode(raw, ARTIFACT_LIMIT) for raw in pair))


def covers_since(conn, crystal, generation):
    """still_covers() for the schema the crystal had in this generation. The present one stays until the end of the
    transaction."""
    now = state(conn, crystal, locked=True)
    if now["generation"] == generation:
        return True
    was = conn.execute(
        "SELECT snapshot FROM ontology_history WHERE crystal=%s AND generation=%s", (crystal, generation)
    ).fetchone()
    return was is not None and still_covers(conn, now["digest"], was[0])
