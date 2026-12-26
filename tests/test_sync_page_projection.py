"""The projections of a first read written once for a page (records._refresh_many, search.refresh_records) are the
same rows as the projection of each record alone: two members read the same server, one by pages and one record by
record, and every projected table is compared by the wire ids of the records."""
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
        "atom_revision": "SELECT coalesce(r.origin, r.id)::text, r.n, r.content_hash, r.origin_hash, r.payload::text "
                         "FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %(c)s",
    }
    return {table: sorted(tuple(row) for row in member.conn.execute(sql, {"c": crystal}).fetchall())
            for table, sql in q.items()}


def test_a_page_projects_the_same_rows_as_each_record_alone(two, monkeypatch):
    server, a, b = two["server"], two["a"], two["b"]
    admin = two["world"]["admin"]["agent"]
    records.commit(server, [records.Item("atom", x) for x in _bodies()], agent=admin)
    pages = []
    original = sync._Apply.project_all

    def by_page(self, ids):
        pages.append(len(ids))
        original(self, ids)
    monkeypatch.setattr(sync._Apply, "project_all", by_page)
    b.exchange()
    assert pages and max(pages) > 1                     # b projected whole pages at once
    # a: each record alone, as before the page projection
    monkeypatch.setattr(sync._Apply, "project_all",
                        lambda self, ids: [self.project(record_id, quick=True) for record_id in ids])
    a.exchange()
    mine, theirs = projected(b), projected(a)
    assert len(mine["atom"]) == 60 and mine["search_document"] and mine["search_code"] and mine["record_name"]
    for table in mine:
        assert mine[table] == theirs[table], table
