"""Own kinds in own crystals: what a person saves in the settings works in every crystal of theirs at once.

An own crystal is one of this computer that copies no server (versions.store.PERSONAL_CRYSTAL). A crystal is left as it
is when its schema is pinned to a Git commit (a saved kind goes into the main one even so, or it would work nowhere)
and when the code of the kind means something else there. The first schema, which new crystals are made from, goes
along. A team server keeps its own kinds in the library only: a changed schema stops members with unsent changes.

Every change of a schema writes a snapshot and the next generation; the history is written by the trigger of the table.
"""

import logging
from contextlib import contextmanager
from dataclasses import dataclass, field

import psycopg
from psycopg.types.json import Jsonb

from .. import db, forms, packs, search, vocab
from . import artifact, registry
from .lock import ARTIFACT_LIMIT, encode, make_lock

log = logging.getLogger(__name__)
LOCK_WAIT = "5s"  # a writer of records holds the schema of its crystal for as long as it writes
FILE = {"kind": "local", "path": "ontology.json"}
# SQL: the kind c of a crystal was an own one in an earlier schema of it. Any other change of a schema (changes.apply)
# gives an own kind the origin «ontology» when the library is ahead of it by then; the same definition is the same kind.
OWN_BEFORE = (
    "(c.scheme='kind' AND c.origin='ontology' AND EXISTS (SELECT 1 FROM ontology_history h "
    "JOIN ontology_code p ON p.snapshot=h.snapshot WHERE h.crystal={} "
    "AND p.scheme='kind' AND p.code=c.code AND p.origin='mine' AND p.body=c.body))"
)


@dataclass(frozen=True)
class Kind:
    concept: dict
    template: dict | None = None  # None: a kind out of the box
    properties: tuple[dict, ...] = ()  # definitions of the properties its template names
    origins: dict = field(default_factory=dict)  # and where each of them comes from


@dataclass(frozen=True)
class _Schema:
    crystal: object  # None: the first schema
    digest: str
    git: bool = False
    main: bool = False


def _refuse(message, code):
    from ..mine import MineError

    return MineError(message, code=code)


@contextmanager
def short_wait(conn):
    """Locks inside are waited for LOCK_WAIT at most. After a refusal the transaction goes back, and the setting too."""
    (before,) = conn.execute("SELECT current_setting('lock_timeout')").fetchone()
    conn.execute("SELECT set_config('lock_timeout',%s,true)", (LOCK_WAIT,))
    try:
        yield
    except (psycopg.errors.LockNotAvailable, psycopg.errors.DeadlockDetected) as exc:
        raise _refuse("records are being written in a crystal of yours: try again", "ontology_changed") from exc
    conn.execute("SELECT set_config('lock_timeout',%s,true)", (before,))


def _key(concept):
    return concept["scheme"], concept["code"]


def _find(doc, code):
    """Definition and template of the kind in a schema, None for what is not there."""
    concept = next((c for c in doc["concepts"] if _key(c) == ("kind", code)), None)
    return concept, next((t for t in doc["templates"] if concept and t["code"] == code), None)


def _ui_fields(template):
    return (template.get("ui") or {}).get("fields") or []


def _named(template):
    """Codes of the properties a template names."""
    paths = (packs.UI_PROPERTY.fullmatch(f["path"]) for f in _ui_fields(template))
    return {m[2] for m in paths if m} | {p["property"] for p in template.get("parameters") or []}


# --- where ---


def homes(conn):
    """Own crystals by id. None on a team server: its crystals match the same condition."""
    from .. import team
    from ..versions.store import PERSONAL_CRYSTAL

    if team.initialised(conn):
        return []
    return [row[0] for row in conn.execute(f"SELECT cr.id FROM crystal cr WHERE {PERSONAL_CRYSTAL} ORDER BY cr.id")]


def _schemas(conn, crystals, *, locked=False):
    """The schemas of these crystals, then the first one. Everybody locks them in this order."""
    rows = conn.execute(
        "SELECT crystal,snapshot,lock->'ontology'->'source'->>'kind'='git',crystal=amemo_main_crystal() "
        "FROM crystal_ontology WHERE crystal=ANY(%s) ORDER BY crystal" + (" FOR UPDATE" if locked else ""),
        (crystals,),
    ).fetchall()
    first = conn.execute("SELECT value->'ontology'->>'sha256' FROM meta WHERE key='initial_crystal_lock'").fetchall()
    return [*(_Schema(*row) for row in rows), *(_Schema(None, checksum) for (checksum,) in first)]


def _origins(conn, schema):
    """Where each definition of a schema comes from; an own kind stays «mine» whatever else was changed since."""
    rows = conn.execute(
        f"SELECT c.scheme,c.code,CASE WHEN {OWN_BEFORE.format('%s')} THEN 'mine' ELSE c.origin END "
        "FROM ontology_code c WHERE c.snapshot=%s",
        (schema.crystal, schema.digest),
    )
    return {(scheme, code): origin for scheme, code, origin in rows}


def taken(conn, concept, crystals=None):
    """The code of a new own kind already means something else in one of these crystals (by default in any own one)."""
    row = conn.execute(
        "SELECT 1 FROM crystal_ontology o JOIN ontology_code c ON c.snapshot=o.snapshot WHERE o.crystal=ANY(%s) "
        "AND c.scheme='kind' AND c.code=%s AND c.origin<>'mine' AND c.body<>%s "
        f"AND NOT {OWN_BEFORE.format('o.crystal')} LIMIT 1",
        (homes(conn) if crystals is None else crystals, concept["code"], Jsonb(concept)),
    ).fetchone()
    return row is not None


# --- what ---


def kinds(conn, code=None):
    """Own kinds of the library by code; with a code, that one only."""
    rows = conn.execute(
        "SELECT c.code,c.data,t.body FROM concept c JOIN template_active a ON a.code=c.code "
        "JOIN template t ON t.code=a.code AND t.version=a.version WHERE c.scheme='kind' AND c.origin='mine' "
        "AND (%s::text IS NULL OR c.code=%s::text) ORDER BY c.code",
        (code, code),
    ).fetchall()
    if not rows:
        return {}
    properties = conn.execute("SELECT data,origin FROM concept WHERE scheme='property' ORDER BY code").fetchall()
    out = {}
    for name, concept, template in rows:
        named = [(p, origin) for p, origin in properties if p["code"] in _named(template)]
        out[name] = Kind(concept, template, tuple(p for p, _ in named), {_key(p): origin for p, origin in named})
    return out


def _with(doc, kind, concept, template):
    """The schema with this definition and template of the kind, and with the properties the template names."""
    here, theirs = _find(doc, concept["code"])
    concepts = [concept if c is here else c for c in doc["concepts"]]
    templates = [template if t is theirs else t for t in doc["templates"]]
    if here is None:
        concepts.append(concept)
    if theirs is None and template is not None:
        templates.append(template)
    known = {_key(c) for c in concepts} | {(c.scheme, c.code) for c in artifact.core().concepts}
    named = _named(template) if template else set()
    concepts += [p for p in kind.properties if p["code"] in named and _key(p) not in known]
    return {**doc, "concepts": concepts, "templates": templates}


def _laid(doc, origins, was, now):
    """The schema with the saved kind. A crystal whose template is not the one the library had before the save keeps
    its rules: only what the page of a kind changes goes there. A kind of another origin under this code stays. An own
    kind that only the crystal has was deleted by 0.1.0a19: the new one of this code takes its place whole."""
    here, theirs = _find(doc, now.concept["code"])
    ours = here is not None and origins.get(_key(here)) == "mine"
    if here is not None and not ours and here not in [k.concept for k in (was, now) if k]:
        return doc
    if theirs is None or (_same(here, theirs, was) if was else ours):
        return _with(doc, now, now.concept, now.template)
    template = _words(theirs, was or Kind(now.concept, {}), now, registry.bodies(doc))
    return _with(doc, now, {**here, "label": now.concept["label"]}, template)


def _same(concept, template, kind):
    """The crystal has the kind as the library had it: a version is a number of the library, words are taken anyway."""
    rules, theirs = ({k: v for k, v in c.items() if k not in registry.WORDS} for c in (kind.concept, concept))
    return rules == theirs and {**template, "version": ""} == {**kind.template, "version": ""}


def _words(theirs, was, now, active):
    """The template of the crystal with the starting text, the names of the fields, the fields taken away and the new
    text properties of the saved kind."""
    before, after = ({f["path"]: f for f in _ui_fields(k.template)} for k in (was, now))
    fields = []
    for f in _ui_fields(theirs):
        path = f["path"]
        if path != "body" and path in before and path not in after:
            continue
        label = after.get(path, {}).get("label")
        if path in after and before.get(path, {}).get("label") != label:
            f = {**{k: v for k, v in f.items() if k != "label"}, **({"label": label} if label else {})}
        fields.append(f)
    there = before.keys() | {f["path"] for f in fields}
    for path, f in after.items():
        prop = packs.UI_PROPERTY.fullmatch(path)
        if path not in there and prop and prop[1] == "qualifiers" and f.get("type") == "text":
            fields.append({k: v for k, v in f.items() if k != "required"})  # a demand is a rule, not a word
    lists = {m[1] for m in (packs.UI_PROPERTY.fullmatch(f["path"]) for f in fields) if m}
    rules, kept = ({r["path"] for r in k.template.get("fields") or []} for k in (was, now))
    gone = rules - kept - lists - {"body", *packs.UI_BASE["atom"]}
    left = [r for r in theirs.get("fields") or [] if r["path"] not in gone]
    start = forms.start_of(now.template)
    ui = {k: v for k, v in (theirs.get("ui") or {}).items() if k != "fields"}
    if start and ui.get("body") == "none":
        ui["body"] = forms.BODY_DEFAULT
    if fields:
        ui["fields"] = fields
    out = {k: v for k, v in theirs.items() if k not in ("fields", "ui")}
    out |= {"version": now.template["version"], **({"fields": left} if left else {}), **({"ui": ui} if ui else {})}
    return forms.with_start(out, start, active)


# --- the write ---


def _write(conn, schema, doc, origins):
    """A changed schema of a crystal, or the first one. ValueError: its definitions do not hold together."""
    raw = encode(doc)
    if len(raw) > ARTIFACT_LIMIT:
        raise _refuse("the kinds of a crystal take over 2 MB together: make a starting text shorter", "invalid")
    pin = make_lock(doc, raw, FILE)
    checksum = registry.store(conn, pin, raw, origins=origins)
    if schema.crystal is None:
        conn.execute("UPDATE meta SET value=%s WHERE key='initial_crystal_lock'", (Jsonb(pin),))
    else:
        conn.execute(
            "UPDATE crystal_ontology SET snapshot=%s,lock=%s,generation=generation+1 WHERE crystal=%s",
            (checksum, Jsonb(pin), schema.crystal),
        )


def _where(schema):
    return f"the crystal {schema.crystal}" if schema.crystal else "the first schema of new crystals"


def _open(conn):
    """The schemas a save changes, locked, each with its document and the origins of its definitions."""
    with short_wait(conn):
        schemas = _schemas(conn, homes(conn), locked=True)
    for schema in schemas:
        if schema.main or not schema.git:
            yield schema, registry.document(conn, schema.digest), _origins(conn, schema)


def put(conn, was, now):
    """The saved kind in every own crystal, in the transaction of the save and under db.MINE_LOCK. `was` is the kind of
    the library before the save, None for a new one. A crystal it does not fit stays as it was, a line in the log says
    so."""
    from .. import team
    from ..mine import MineError

    if team.initialised(conn):
        return
    for schema, doc, origins in _open(conn):
        laid, code = _laid(doc, origins, was, now), now.concept["code"]
        if laid == doc:
            continue
        naming = schema.crystal and vocab.naming(conn, code, crystal=schema.crystal)
        try:
            _write(conn, schema, laid, {**now.origins, **origins, _key(now.concept): "mine"})
        except MineError:
            raise
        except ValueError:
            log.warning("the kind %s does not fit %s", code, _where(schema))
            continue
        if schema.crystal and vocab.naming(conn, code, crystal=schema.crystal) != naming:
            rows = conn.execute("SELECT id FROM atom WHERE crystal=%s AND kind=%s ORDER BY id", (schema.crystal, code))
            search.refresh_records(conn, "atom", [uid for (uid,) in rows.fetchall()])  # one name, one thing or not


def drop(conn, was):
    """A deleted kind leaves the crystals where it is this own kind. Its properties stay: records may hold values."""
    from .. import team

    if team.initialised(conn):
        return
    code = was.concept["code"]
    for schema, doc, origins in _open(conn):
        here, theirs = _find(doc, code)
        if here is None or (origins.get(_key(here)) != "mine" and here != was.concept):
            continue
        left = {
            **doc,
            "concepts": [c for c in doc["concepts"] if c is not here],
            "templates": [t for t in doc["templates"] if t is not theirs],
        }
        try:
            _write(conn, schema, left, origins)
        except ValueError as exc:
            raise _refuse(f"another kind of {_where(schema)} refers to the kind {code}: {exc}", "in_use") from exc


# --- the start of a base ---


def upgrade(conn):
    """Give the crystals of an installed base the kinds out of the box and the own kinds they lack. It only adds, never
    what was once taken out of a crystal, and no failure of it stops the start: the next start tries again."""
    try:
        with conn.transaction():
            if not any(lacking for _, lacking in _lacking(conn)):
                return
            with short_wait(conn):
                conn.execute("SELECT pg_advisory_xact_lock(%s)", (db.MINE_LOCK,))
                todo = _lacking(conn, locked=True)
            for schema, lacking in todo:
                try:
                    with conn.transaction():
                        _fill(conn, schema, lacking)
                except Exception:
                    log.exception("no kinds were added to %s", _where(schema))
    except Exception:
        log.exception("the kinds were not added to the crystals of this base")


def _lacking(conn, *, locked=False):
    """For each schema the kinds to add: those out of the box, then the own ones. A team server gets the first only,
    and in the first schema only."""
    from .. import team

    own = {} if team.initialised(conn) else kinds(conn)
    out = []
    for schema in _schemas(conn, homes(conn), locked=locked):
        if schema.git:
            continue
        rows = conn.execute("SELECT code FROM ontology_code WHERE snapshot=%s AND scheme='kind'", (schema.digest,))
        there = {code for (code,) in rows}
        lacking = [kind for code, kind in own.items() if code not in there]
        if any(c["code"] not in there for c in artifact.BOX_KINDS):
            box = registry.missing_box(conn, registry.document(conn, schema.digest))
            lacking = [*(Kind(c) for c in box), *lacking]
        out.append((schema, _never_there(conn, schema, lacking)))
    return out


def _never_there(conn, schema, lacking):
    """Without the kinds this crystal had in an earlier generation: somebody took them out."""
    if not lacking or schema.crystal is None:
        return lacking
    past = conn.execute(
        "SELECT DISTINCT c.code,c.origin,c.body FROM ontology_history h JOIN ontology_code c ON c.snapshot=h.snapshot "
        "WHERE h.crystal=%s AND c.scheme='kind' AND c.code=ANY(%s)",
        (schema.crystal, [kind.concept["code"] for kind in lacking]),
    ).fetchall()
    own = {code for code, origin, _ in past if origin == "mine"}
    bodies = [body for _, _, body in past]
    return [k for k in lacking if k.concept not in bodies and not (k.template and k.concept["code"] in own)]


def _fits(doc):
    raw = encode(doc)
    try:
        artifact.verify(encode(make_lock(doc, raw, FILE)), raw)
    except ValueError:
        return False
    return True


def _fill(conn, schema, lacking):
    """All at once, or one by one when they do not hold together: a kind that fits does not wait for one that never
    will, and a kind that names another one is tried again after it."""
    if not lacking:
        return
    doc, origins = registry.document(conn, schema.digest), _origins(conn, schema)

    def add(to, new):
        for kind in new:
            to = _with(to, kind, kind.concept, kind.template)
        return to

    out, waiting = add(doc, lacking), []
    if not _fits(out):
        out, waiting, tried = doc, lacking, None
        while waiting != tried:
            tried, waiting = waiting, []
            for kind in tried:
                if _fits(more := add(out, [kind])):
                    out = more
                else:
                    waiting.append(kind)
    for kind in waiting:
        log.warning("the kind %s does not fit %s", kind.concept["code"], _where(schema))
    if out is not doc:
        for kind in lacking:
            if kind.template:
                origins = {**kind.origins, **origins, _key(kind.concept): "mine"}
        _write(conn, schema, out, origins)
