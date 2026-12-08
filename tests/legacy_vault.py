"""A vault on migration 0028 with objects (entities), written with plain SQL for tests of migration 0029
(objects-as-atoms design, section 8). Bodies are canonical as written; hashes are canon.content_hash, as
records.commit computed them before 0029."""
from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from amemo import canon, ids, search

AT = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)
OWNER = "person:owner"


def agent(pg, name: str = OWNER) -> None:
    pg.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT DO NOTHING", (name,))


def concept(pg, scheme: str, code: str, **extra) -> None:
    data = {"scheme": scheme, "code": code, "label": {"ru": code, "en": code}, **extra}
    pg.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES (%s, %s, %s, 'core', %s) "
               "ON CONFLICT DO NOTHING", (scheme, code, Jsonb(data), AT))


def base(pg) -> None:
    """Vocabulary of the 0.1.0a13 core that the records below use, base_id and the current search projection."""
    agent(pg)
    for code in ("note", "parameter", "question", "fact"):
        concept(pg, "kind", code, family="work")
    for code in ("project", "document", "edition", "artifact"):
        concept(pg, "entity_class", code)
    concept(pg, "rel", "part_of", pairs=["atom>atom", "entity>entity"])
    concept(pg, "rel", "see_also", pairs=["atom>atom", "atom>entity", "entity>atom", "entity>entity"],
            symmetric=True)
    concept(pg, "rel", "about", pairs=["atom>entity"], via_field="about")
    pg.execute("INSERT INTO meta (key, value) VALUES ('base_id', %s) ON CONFLICT (key) DO NOTHING",
               (Jsonb(str(ids.uuid7())),))
    pg.execute("INSERT INTO meta (key, value) VALUES ('search_projection', %s) ON CONFLICT (key) DO NOTHING",
               (Jsonb(search.PROJECTION),))


def changeset(pg, who: str = OWNER):
    agent(pg, who)
    cs = ids.uuid7()
    pg.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, %s, 'approved', %s)", (cs, who, AT))
    return cs


def revision(pg, table: str, record_id, n: int, body: dict, *, who: str = OWNER, review_state: str = "none"):
    rev = ids.uuid7()
    schema = "amem.atom/1" if table == "atom" else "amem.entity/1"
    pg.execute(f"INSERT INTO {table}_revision (id, {table}_id, n, schema_version, payload, content_hash, "
               "changeset_id, recorded_at, review_state) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
               (rev, record_id, n, schema, Jsonb(body), canon.content_hash(body), changeset(pg, who), AT,
                review_state))
    for about in body.get("about") or []:
        pg.execute("INSERT INTO atom_about (revision_id, entity_id) VALUES (%s, %s)", (rev, about.split(":", 1)[1]))
    return rev


def record(pg, table: str, code: str, body: dict, *, key: str | None = None, folder: str | None = None,
           status: str = "draft", who: str = OWNER, review_state: str = "none"):
    """A new atom or entity with its revision 1; returns (record id, revision id)."""
    agent(pg, who)
    rid = ids.uuid7()
    column = "kind" if table == "atom" else "entity_class"
    if folder:
        pg.execute("INSERT INTO folder (path, created_at, created_by) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                   (folder, AT, OWNER))
    pg.execute(f"INSERT INTO {table} (id, key, {column}, status, created_at, status_changed_at, folder) "
               "VALUES (%s, %s, %s, %s, %s, %s, %s)", (rid, key, code, status, AT, AT, folder))
    pg.execute("INSERT INTO status_log (id, target, record_id, status, agent, changed_at) "
               "VALUES (%s, %s, %s, %s, %s, %s)", (ids.uuid7(), table, rid, status, who, AT))
    body = {**body, **({"key": key} if key else {}), column: code}
    return rid, revision(pg, table, rid, 1, body, who=who, review_state=review_state)


def link(pg, rel: str, src: tuple[str, object], dst: tuple[str, object]):
    lid = ids.uuid7()
    cols = {"src_atom": None, "src_entity": None, "dst_atom": None, "dst_entity": None,
            f"src_{src[0]}": src[1], f"dst_{dst[0]}": dst[1]}
    pg.execute("INSERT INTO link (id, rel, src_atom, src_entity, dst_atom, dst_entity, changeset_id, agent, "
               "created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
               (lid, rel, cols["src_atom"], cols["src_entity"], cols["dst_atom"], cols["dst_entity"],
                changeset(pg), OWNER, AT))
    return lid


def web_object(pg, url: str = "https://example.org/sp20"):
    oid = ids.uuid7()
    pg.execute("INSERT INTO object (id, kind, url, retrieved_at, created_at) VALUES (%s, 'web', %s, %s, %s)",
               (oid, url, AT.date(), AT))
    pg.execute("INSERT INTO object_version (object_id, kind, n, recorded_at) VALUES (%s, 'web', 1, %s)", (oid, AT))
    return oid


def source(pg, revision_id, object_id):
    sid = ids.uuid7()
    pg.execute("INSERT INTO source (id, entity_revision_id, position, object_id, object_version) "
               "VALUES (%s, %s, 0, %s, 1)", (sid, revision_id, object_id))
    return sid


def review_item(pg, record_id, revision_id):
    item = ids.uuid7()
    pg.execute("INSERT INTO review_item (id, target, record_id, entity_revision_id, reason, state, created_at, "
               "created_by) VALUES (%s, 'entity', %s, %s, 'semantic', 'queued', %s, %s)",
               (item, record_id, revision_id, AT, OWNER))
    return item


def edition(pg, edition_id, document_id, valid_from: str = "2017-06-04"):
    pg.execute("INSERT INTO edition (entity_id, edition_of, valid) VALUES (%s, %s, daterange(%s::date, NULL, '[]'))",
               (edition_id, document_id, valid_from))


def embedding(pg, revision_id, target: str = "entity"):
    model = pg.execute("SELECT id FROM embedding_model WHERE name = 'fake-text'").fetchone()
    if model is None:
        model = (ids.uuid7(),)
        pg.execute("INSERT INTO embedding_model (id, name, version, dims, backend, active, created_at) "
                   "VALUES (%s, 'fake-text', '1', 384, 'fake', false, %s)", (model[0], AT))
    vec = "[" + ",".join("1" if i == 0 else "0" for i in range(384)) + "]"
    pg.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
               "VALUES (%s, %s, %s, 384, 'h', %s::halfvec, %s)", (target, revision_id, model[0], vec, AT))
