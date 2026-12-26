"""A first read by pages (sync._Page answers what each document asked, the projections written once for a page by
records._refresh_many and search.refresh_records) writes the same rows as a read that asks the base for every
document and projects each record alone: two members read the same server, one each way, and the tables are compared
by the wire ids of their rows."""
from amemo import records, sync

BODIES = [
    {"kind": "document", "label": {"ru": "Отчёт по участку 7", "en": "Site 7 report"}, "codes": ["ГОСТ 1.2", " ab-3 "]},
    {"kind": "person", "label": {"ru": "Анна Петровна Смирнова"}, "aliases": ["А. П. Смирнова"]},
    {"kind": "term", "label": {"ru": "Остекление"}, "aliases": ["Glazing"], "summary_plain": {"ru": "Окна"}},
    {"kind": "organization", "label": {"ru": "ООО Ромашка"}},
    {"kind": "fact", "label": {"ru": "Факт"}, "tags": ["t1", "t2"], "codes": ["X-1"]},
]


def _bodies(n=60):
    return [{**BODIES[i % len(BODIES)], "label": {**BODIES[i % len(BODIES)]["label"],
                                                  "ru": f"{BODIES[i % len(BODIES)]['label']['ru']} {i}"},
             **({"key": f"k-{i}"} if i % 7 == 0 else {})} for i in range(n)]


def projected(member) -> dict:
    """Every projected table of the cloud crystal, by wire ids (local ids differ between the members)."""
    crystal = sync.get(member.conn, "team").crystal
    q = {
        "atom": "SELECT coalesce(a.origin, a.id)::text, a.key, a.kind, a.status, a.folder::text FROM atom a "
                "WHERE a.crystal = %(c)s",
        "search_document": "SELECT coalesce(a.origin, a.id)::text, coalesce(r.origin, r.id)::text, d.content_hash, "
                           "d.document, d.search_vector::text, d.codes::text, d.updated_at::text "
                           "FROM search_document d JOIN atom a ON a.id = d.record_id "
                           "JOIN atom_revision r ON r.id = d.revision_id WHERE a.crystal = %(c)s",
        "search_code": "SELECT coalesce(a.origin, a.id)::text, s.target, s.code FROM search_code s "
                       "JOIN atom a ON a.id = s.record_id WHERE a.crystal = %(c)s",
        "record_name": "SELECT coalesce(a.origin, a.id)::text, n.key FROM record_name n "
                       "JOIN atom a ON a.id = n.record_id WHERE a.crystal = %(c)s",
        "edition": "SELECT coalesce(a.origin, a.id)::text, e.edition_of::text, e.valid::text FROM edition e "
                   "JOIN atom a ON a.id = e.atom_id WHERE a.crystal = %(c)s",
        "atom_revision": "SELECT coalesce(r.origin, r.id)::text, r.n, r.origin_n, r.content_hash, r.origin_hash, "
                         "r.payload::text, r.review_state FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                         "WHERE a.crystal = %(c)s",
        "sync_known": "SELECT coalesce(a.origin, a.id, r.origin, r.id)::text, k.kind, k.seq, k.confirmed "
                      "FROM sync_known k LEFT JOIN atom a ON a.id = k.ref AND a.crystal = %(c)s "
                      "LEFT JOIN atom_revision r ON r.id = k.ref WHERE k.kind IN ('atom', 'revision')",
        "status_log": "SELECT coalesce(a.origin, a.id)::text, l.status, l.changed_at::text FROM status_log l "
                      "JOIN atom a ON a.id = l.record_id WHERE a.crystal = %(c)s",
    }
    return {table: sorted(tuple(row) for row in member.conn.execute(sql, {"c": crystal}).fetchall())
            for table, sql in q.items()}


class _Asks(sync._Page):
    """A page that knows nothing: every document asks the base, as before the page answered for it."""
    def __init__(self, conn, crystal, docs):
        super().__init__(conn, crystal, [])


def test_a_read_by_pages_writes_the_rows_of_a_read_document_by_document(two, monkeypatch):
    server, a, b = two["server"], two["a"], two["b"]
    admin = two["world"]["admin"]["agent"]
    bodies = _bodies()
    records.commit(server, [records.Item("atom", x) for x in bodies[:30]], agent=admin)
    records.commit(server, [records.Item("atom", x) for x in bodies[30:]], agent=admin)
    pages = []
    original = sync._Apply.project_all

    def by_page(self, ids):
        pages.append(len(ids))
        original(self, ids)
    monkeypatch.setattr(sync._Apply, "project_all", by_page)
    b.exchange()
    assert pages and max(pages) > 1                     # b projected whole pages at once
    monkeypatch.setattr(sync, "_Page", _Asks)
    monkeypatch.setattr(sync._Apply, "project_all",
                        lambda self, ids: [self.project(record_id, quick=True) for record_id in ids])
    a.exchange()
    mine, theirs = projected(b), projected(a)
    assert len(mine["atom"]) == 60 and mine["search_document"] and mine["search_code"] and mine["record_name"]
    for table in mine:
        assert mine[table] == theirs[table], table
