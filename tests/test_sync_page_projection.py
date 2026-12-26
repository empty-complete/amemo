"""A first read by small pages (sync._Page answers what each document asked, the projections of a page written once
by records._refresh_many and search.refresh_records) writes the same rows as main: the control member asks the base
for every document and projects each record alone with the one-record code of main, copied below. Two exchanges over
records with history (second revisions, a status change, a pending and a declined revision, an own twin, a link, a
folder, an edition); every table with a row for these records is compared, as the schema lists them."""
import functools
import json
import re

from amemo import folders, records, search, sync
from amemo.ids import uuid7

pytest_plugins = ["test_team_service", "sync_support"]

PAGE = 40                       # journal rows a page: a record and its revision come on different pages

# the projection of one record on main (origin/main at 97661e93), verbatim: run in the namespaces of today's modules
MAIN_SEARCH = 'def refresh_record(conn: psycopg.Connection, target: Target, record_id) -> None:\n    """Проекция одной записи из её текущей ревизии; вызывается в транзакции записи и при перестройке."""\n    if target not in ("atom", "entity"):\n        raise ValueError(f"unknown record target {target!r}")\n    target = "atom"\n    with conn.transaction():\n        row = conn.execute(\n            "SELECT id, payload, content_hash, recorded_at FROM atom_current WHERE atom_id = %s",\n            (record_id,)).fetchone()\n        # Personal memory has its own partition-aware retrieval. Rebuilding the generic search index must\n        # never resurrect entries removed on consent withdrawal. Older schema versions have no registry.\n        if (row and conn.execute("SELECT to_regclass(\'catalyst_memory_item\')").fetchone()[0]\n                and conn.execute("SELECT 1 FROM catalyst_memory_item WHERE atom=%s", (record_id,)).fetchone()):\n            row = None\n        names_ = _has_record_name(conn)\n        if names_:\n            conn.execute("DELETE FROM record_name WHERE record_id = %s", (record_id,))\n        if row is None:\n            conn.execute("DELETE FROM search_code WHERE target = %s AND record_id = %s", (target, record_id))\n            conn.execute("DELETE FROM search_document WHERE target = %s AND record_id = %s", (target, record_id))\n            return\n        revision_id, payload, content_hash, recorded_at = row\n        text = search_text(payload, target)\n        # конфигурация FTS → части по весам; ключ параметра — «конфигурация_вес», имена только из кода\n        configs = {lang_.FTS["ru"]: text.weighted, lang_.FTS["en"]: text.english}\n        parts = {}\n        vectors = []\n        for config, weighted in configs.items():\n            for weight in "ABCD":\n                name = f"{config}_{weight.lower()}"\n                parts[name] = " ".join(weighted[weight])\n                part = lang_.tsvector(config, f"%({name})s")\n                vectors.append(f"setweight({part}, \'{weight}\')")\n        vector = " || ".join(vectors)\n        params = {"target": target, "record_id": record_id, "revision_id": revision_id,\n                  "content_hash": content_hash, "document": text.document, "codes": list(text.codes),\n                  "updated_at": recorded_at, **parts}\n        conn.execute(\n            f"INSERT INTO search_document (target, record_id, revision_id, content_hash, document, search_vector, "\n            f"codes, updated_at) VALUES (%(target)s, %(record_id)s, %(revision_id)s, %(content_hash)s, %(document)s, "\n            f"{vector}, %(codes)s, %(updated_at)s) ON CONFLICT (target, record_id) DO UPDATE SET "\n            "revision_id = EXCLUDED.revision_id, content_hash = EXCLUDED.content_hash, "\n            "document = EXCLUDED.document, search_vector = EXCLUDED.search_vector, codes = EXCLUDED.codes, "\n            "updated_at = EXCLUDED.updated_at", params)\n        conn.execute("DELETE FROM search_code WHERE target = %s AND record_id = %s", (target, record_id))\n        with conn.cursor() as cur:\n            cur.executemany("INSERT INTO search_code (target, record_id, code) VALUES (%s, %s, %s)",\n                            [(target, record_id, code) for code in text.codes])\n            if names_:\n                cur.executemany("INSERT INTO record_name (record_id, key) VALUES (%s, %s) ON CONFLICT DO NOTHING",\n                                [(record_id, key) for key in sorted(_name_keys(conn, payload, conn.execute(\n                                    "SELECT crystal FROM atom WHERE id=%s", (record_id,)).fetchone()[0]))])\n'
MAIN_RECORDS = 'def _refresh(conn, target: Target, record_id: uuid.UUID) -> None:\n    """Проекция текущей ревизии в записи: key, вид; редакция и её срок действия — у любого атома с edition_of (по\n    свойствам тела, а не по коду вида; без valid_from срок пуст, как прежде у редакции без даты). Текущей ревизии нет\n    (новая запись отклонена) — ключ и срок редакции освобождаются."""\n    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()\n    conn.execute("DELETE FROM edition WHERE atom_id = %s", (record_id,))\n    if row is None:\n        conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (record_id,))\n        return\n    body = row[0]\n    kind = body.get("kind") or body.get("entity_class")          # текущая ревизия до служебной — amem.entity/1\n    try:\n        conn.execute("UPDATE atom SET key = %s, kind = %s WHERE id = %s", (body.get("key"), kind, record_id))\n        if body.get("edition_of"):\n            edition_of = body["edition_of"].split(":", 1)[1]\n            if edition_of == str(record_id):\n                raise RecordError("an edition cannot be an edition of itself")\n            start, end = body.get("valid_from"), body.get("valid_to")\n            valid = Range(date.fromisoformat(start), date.fromisoformat(end) if end else None, "[]") if start else None\n            conn.execute("INSERT INTO edition (atom_id, edition_of, valid) VALUES (%s, %s, %s)",\n                         (record_id, edition_of, valid))\n    except psycopg.errors.UniqueViolation as e:\n        raise RecordError(f"the key {body.get(\'key\')!r} is already taken by another record in this crystal") from e\n    except psycopg.errors.ExclusionViolation as e:\n        raise RecordError("the validity period overlaps another edition of the same document") from e\n'

BODIES = [
    {"kind": "document", "label": {"ru": "Отчёт по участку", "en": "Site report"}, "codes": ["ГОСТ 1.2", " ab-3 "]},
    {"kind": "person", "label": {"ru": "Анна Петровна Смирнова"}, "aliases": ["А. П. Смирнова"]},
    {"kind": "term", "label": {"ru": "Остекление"}, "aliases": ["Glazing"], "summary_plain": {"ru": "Окна"}},
    {"kind": "organization", "label": {"ru": "ООО Ромашка"}},
    {"kind": "fact", "label": {"ru": "Факт"}, "tags": ["t1", "t2"], "codes": ["X-1"]},
]
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
LOCAL_DEFAULT = re.compile(r"now\(|clock_timestamp|nextval|uuidv7|gen_random_uuid|uuid_generate")
KEEP = {"atom", "atom_revision", "link", "review_item", "source", "status_log", "folder_log"}   # ids of the server


def _bodies(n=40):
    return [{**BODIES[i % len(BODIES)], "label": {**BODIES[i % len(BODIES)]["label"],
                                                  "ru": f"{BODIES[i % len(BODIES)]['label']['ru']} {i}"},
             **({"key": f"k-{i}"} if i % 7 == 0 else {})} for i in range(n)]


def snapshot(member) -> dict:
    """Every row of every table that names a record, revision, link or review item of the cloud crystal. A uuid
    made here (a new id beside an origin, a personal row, the remote, the crystal of the member) is written by what
    it stands for; a column the base fills itself (a time of here, a serial, a made id) is left out."""
    conn = member.conn
    remote = sync.get(conn, "team")
    names, seeds = {str(remote.id): "REMOTE"}, set()
    for table, join in (("atom", "atom a"), ("atom_revision", "atom_revision t JOIN atom a ON a.id = t.atom_id"),
                        ("link", "link t JOIN atom a ON a.id = t.src_atom"),
                        ("review_item", "review_item t JOIN atom a ON a.id = t.record_id")):
        alias = "a" if table == "atom" else "t"
        for local, wire in conn.execute(f"SELECT {alias}.id, coalesce({alias}.origin, {alias}.id) FROM {join} "
                                        "WHERE a.crystal = %s", (remote.crystal,)).fetchall():
            seeds.add(local)
            if local != wire:
                names[str(local)] = f"new-{table}:{wire}"
    for (crystal,) in conn.execute("SELECT id FROM crystal WHERE id <> %s", (remote.crystal,)).fetchall():
        names[str(crystal)] = "PERSONAL_CRYSTAL"
    for local, atom, n in conn.execute("SELECT r.id, r.atom_id, r.n FROM atom_revision r JOIN atom a ON "
                                       "a.id = r.atom_id WHERE a.crystal <> %s", (remote.crystal,)).fetchall():
        names[str(local)] = f"personal-revision:{atom}:{n}"
    columns = {}
    for table, column, kind, default in conn.execute(
            "SELECT c.table_name, c.column_name, c.udt_name, coalesce(c.column_default, '') FROM "
            "information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND "
            "t.table_name = c.table_name WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE' "
            "ORDER BY c.table_name, c.ordinal_position").fetchall():
        columns.setdefault(table, []).append((column, kind, default))
    out = {}
    for table, cols in columns.items():
        ids = [c for c, kind, _ in cols if kind == "uuid"]
        arrays = [c for c, kind, _ in cols if kind == "_uuid"]
        if not ids and not arrays:
            continue
        where = " OR ".join([f"{c} = ANY(%(s)s)" for c in ids] + [f"{c} && %(s)s::uuid[]" for c in arrays])
        # the id of a row of a table whose ids the server does not give (version_pair: uuid7 made here) is local
        dropped = {c for c, _, default in cols if (LOCAL_DEFAULT.search(default) or c == "id")
                   and not (c == "id" and table in KEEP)}
        rows = []
        for (row,) in conn.execute(f"SELECT to_jsonb(t) FROM {table} t WHERE {where}", {"s": list(seeds)}).fetchall():
            text = json.dumps({k: v for k, v in row.items() if k not in dropped}, sort_keys=True, ensure_ascii=False)
            rows.append(UUID.sub(lambda m: names.get(m.group(0), m.group(0)), text))
        if rows:
            out[table] = sorted(rows)
    return out


def _cursor(member):
    return member.conn.execute("SELECT cursor FROM remote WHERE name = 'team'").fetchone()[0]


class _Asks(sync._Page):
    """A page that knows nothing: every document asks the base, as on main."""
    def __init__(self, conn, crystal, docs):
        super().__init__(conn, crystal, [])


def _as_on_main(monkeypatch):
    """The control: documents ask the base, each record is projected alone with the code of main."""
    main_search, main_records = dict(vars(search)), dict(vars(records))
    exec(MAIN_SEARCH, main_search)
    exec(MAIN_RECORDS, main_records)
    monkeypatch.setattr(sync, "_Page", _Asks)
    monkeypatch.setattr(search, "refresh_record", main_search["refresh_record"])
    monkeypatch.setattr(records, "_refresh", main_records["_refresh"])
    monkeypatch.setattr(sync._Apply, "project_all",
                        lambda self, ids: [self.project(record_id, quick=True) for record_id in ids])


def test_a_read_by_pages_writes_the_rows_of_main(two, monkeypatch):
    server, a, b = two["server"], two["a"], two["b"]
    admin = two["world"]["admin"]["agent"]
    a.exchange()
    b.exchange()
    assert _cursor(a) == _cursor(b)                     # both read the journal from the same place
    monkeypatch.setattr(sync, "pull", functools.partial(sync.pull, limit=PAGE))
    pages = []
    original = sync._Apply.project_all
    monkeypatch.setattr(sync._Apply, "project_all", lambda self, ids: (pages.append(len(ids)), original(self, ids)))

    def both():
        b.exchange()
        with monkeypatch.context() as m:
            _as_on_main(m)
            a.exchange()

    twin = uuid7()                                      # an own record here whose id the server's record has
    for member in (a, b):
        records.commit(member.conn, [records.Item("atom", {"kind": "fact", "label": {"ru": "Своя"}}, twin)],
                       agent=member.agent, keep_ids=True)
    folders.create(server, "Папка", agent=admin)
    done = records.commit(server, [records.Item("atom", x) for x in _bodies()] +
                          [records.Item("atom", {"kind": "fact", "label": {"ru": "Своя на сервере"}}, twin)],
                          agent=admin, keep_ids=True)
    ids = [r.record_id for r in done.revisions]
    document = ids[0]
    records.commit(server, [records.Item("atom", {"kind": "edition", "label": {"ru": "Редакция 2"},
                                                 "edition_of": f"atm:{document}", "valid_from": "2020-01-01"})],
                   agent=admin)
    records.commit(server, [], [{"rel": "see_also", "src": f"atm:{ids[1]}", "dst": f"atm:{ids[2]}"}], agent=admin)
    folders.move(server, f"atm:{ids[3]}", "Папка", agent=admin)
    records.commit(server, [records.Item("atom", {**_bodies()[4], "label": {"ru": "Ждёт проверки"}}, ids[4],
                                         review_state="pending")], agent=admin)
    declined = records.commit(server, [records.Item("atom", {**_bodies()[5], "label": {"ru": "Отклонена"}}, ids[5],
                                                    review_state="pending")], agent=admin).revisions[0].revision_id
    records.decide(server, "atom", declined, False, agent=admin)
    both()
    assert pages and max(pages) > 1
    # the second exchange meets records made by earlier pages: second revisions and a status change
    records.commit(server, [records.Item("atom", {**_bodies()[i], "label": {"ru": f"Вторая {i}"}}, ids[i])
                            for i in range(6, 16)], agent=admin)
    records.set_status(server, "atom", ids[16], "deprecated", agent=admin)
    both()
    mine, theirs = snapshot(b), snapshot(a)
    for table in ("atom", "atom_revision", "search_document", "search_code", "record_name", "edition", "link",
                  "version_pair", "status_log", "folder_log", "sync_known"):
        assert mine.get(table), table                    # every case wrote rows the comparison sees
    assert sorted(mine) == sorted(theirs)
    for table in mine:
        assert mine[table] == theirs[table], table
    for member in (a, b):                                # a key set in the body is projected
        keyed = member.conn.execute(
            "SELECT a.key, c.payload->>'key' FROM atom a JOIN atom_current c ON c.atom_id = a.id "
            "WHERE a.crystal = %s AND c.payload ? 'key'", (sync.get(member.conn, "team").crystal,)).fetchall()
        assert keyed and all(key == wanted for key, wanted in keyed)
