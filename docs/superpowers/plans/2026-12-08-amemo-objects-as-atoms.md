# Objects as atoms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An object (today a separate `ent:` record with tables `entity`, `entity_revision`, `entity_current`, an `entity_class` vocabulary and a profile card) becomes an ordinary atom of a preset kind. Every id, revision, hash, source, review item, link, folder and vector survives, and every `ent:` address keeps resolving.

**Architecture:** Part 6 of [the 0.1.0a13 review](../specs/2026-12-08-amemo-ux-overhaul-design.md). The design, the chosen approach and the rejected alternatives are in [the objects-as-atoms design](../specs/2026-12-08-amemo-objects-as-atoms-design.md). In short:

- Migration `0029_objects_as_atoms.sql` moves entity rows into `atom`/`atom_revision` with the same UUIDs and byte-identical bodies. It repoints `source`, `link`, `review_item`, `atom_about`, `edition` and the logs, then drops the entity tables.
- A Python step (`amemo/legacy_entities.py`, run by `db.prepare`) writes one migration revision per former object in atom form, so every current body is an atom body.
- Entity classes become `kind` concepts with `family: object`. An abstract core template `object` relaxes `summary_plain`/`sources` for them.
- `ent:` stays a permanent alias of `atm:`.
- Bundles move to `amem.bundle/2` and still import `/1`. Markdown export drops «Объекты/».
- HTTP/MCP keep deprecated aliases until 0.3.0. The web merges the card into the record page.

**Tech Stack:** Python 3.12, PostgreSQL 16/18 (pgvector), psycopg 3, LinkML-generated Pydantic (`tools/gen_schema.py`), Starlette + FastMCP, React 19 + TanStack Router/Query + Vitest + Playwright.

**Tests run only in GitHub Actions** (`AGENTS.md`). The jobs that must be green:

- workflow `ci`, job `test` (pytest on PostgreSQL 18 with pgvector, `ruff check amemo tests tools`);
- workflow `ci`, job `windows`;
- workflow `ci`, job `docker`;
- workflow `web`, job `web` (lint, `api:check`, typecheck, Vitest, build, e2e);
- workflow `web`, job `web-service`;
- workflow `commits`, job `commits` (English Conventional Commits).

Push the branch `feat/objects-as-atoms` after each phase and read the runs (`gh run list --branch feat/objects-as-atoms`, `gh run view <id> --log-failed`). If a run hangs, close and reopen the PR.

**Phases keep the vault usable.**

- Phase 1 is behaviour-neutral groundwork on the current schema.
- Phase 2 is the switch. It is one PR, because the tables disappear and every SQL reader must move together. At its end the service, MCP and the unchanged web UI work on migrated data through the compatibility aliases.
- Phase 3 is the API surface.
- Phase 4 is the web UI.
- Phase 5 is the docs.

Do not merge a phase whose CI is red.

---

## Phase 1 — Groundwork (no schema change)

### Task 1: References resolve by UUID regardless of prefix

**Files:**
- Modify: `amemo/records.py` (`resolve`)
- Create: `tests/test_ref_alias.py`

- [ ] **Step 1: Write the failing test**

```python
# tests/test_ref_alias.py
"""ent: and atm: name one address space (objects-as-atoms design, section 2.4): a reference finds the record by its
UUID or key whatever the prefix, the prefix only decides which table is tried first."""
import pytest

from amemo import db, records
from amemo.records import Item

MODEL = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def _atom(kb, key=None):
    payload = {"kind": "note", "label": {"ru": "Заметка"}, "summary_plain": {"ru": "Заметка"}, "basis": "assumed",
               **({"key": key} if key else {})}
    return records.commit(kb, [Item("atom", payload)], agent=MODEL).revisions[0].record_id


def test_both_prefixes_find_an_atom_by_uuid(kb):
    rid = _atom(kb)
    assert records.resolve(kb, f"atm:{rid}") == ("atom", rid)
    assert records.resolve(kb, f"ent:{rid}")[1] == rid


def test_both_prefixes_find_an_atom_by_key(kb):
    rid = _atom(kb, key="alpha.note")
    assert records.resolve(kb, "ent:alpha.note")[1] == rid


def test_unknown_reference_is_not_found(kb):
    with pytest.raises(records.RecordNotFound):
        records.resolve(kb, "ent:0193b7c2-5e1a-7d40-9f2e-000000000099")
```

- [ ] **Step 2: Implement.** Replace the body of `records.resolve`:

```python
def resolve(conn: psycopg.Connection, ref: str) -> tuple[Target, uuid.UUID]:
    """atm:/ent: с UUID или ключом → (вид, UUID записи). Приставка решает только, какая таблица проверяется
    первой: ent: — постоянный псевдоним atm: (спецификация objects-as-atoms, разд. 2.4). Записи нет —
    RecordNotFound, не та ссылка — RecordError. Ключ ищется в проекции текущей ревизии: старый ключ не находится."""
    target, record_id, key = parse_ref(ref)
    column, value = ("id", record_id) if record_id is not None else ("key", key)
    for table in (target, "entity" if target == "atom" else "atom"):
        row = conn.execute(f"SELECT id FROM {table} WHERE {column} = %s", (value,)).fetchone()
        if row is not None:
            return table, row[0]
    raise RecordNotFound(f"{ref}: no such record" if record_id is not None else f"{ref}: no record with the key {key}")
```

- [ ] **Step 3: Commit**

```bash
git add amemo/records.py tests/test_ref_alias.py
git commit -m "feat(records): resolve atm: and ent: references by UUID or key whatever the prefix"
```

### Task 2: Schema — atom fields of objects, abstract templates, kind rules

**Files:**
- Modify: `amemo/schema/amemo_v1.yaml`
- Regenerate: `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json` (`python tools/gen_schema.py`; CI's `test` job runs the `--check` test)
- Modify: `tests/test_v1_schema.py`

- [ ] **Step 1: Edit `amemo/schema/amemo_v1.yaml`.**
  1. In `AtomPayload.attributes`, add after `codes`:

     ```yaml
           description:
             range: LangString
             inlined: true
           external_ids:
             range: ExternalIds
             inlined: true
           edition_of:
             description: Норматив или документ, редакцией которого является этот атом; задаёт срок действия редакции (проекция edition).
             pattern: '^((atm|ent):([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|[a-z0-9][a-z0-9_.]*)|@[a-z0-9_]+)$'
     ```

  2. Leave the `about`, `Scope.project` and `Source.edition` patterns alone here: while the entity tables exist, an `atm:` value there would point past the `atom_about`/`source.edition_id` foreign keys. Task 9 widens them.
  3. `KindFamily.permissible_values`: add `object: {annotations: {label_ru: "объект", label_en: "object", definition_ru: "Именованный предмет: проект, документ, редакция, организация, человек, место, программа, тема, изделие."}}`.
  4. `Template.attributes`: add `abstract: {range: boolean, description: "Только для extends: без applies_to, но не интерфейс — сам не применяется (спецификация objects-as-atoms, разд. 2.2)."}`. Change the `parameters` description to «Профиль величин вида».
  5. `FieldRule.attributes`: add `kinds: {multivalued: true, pattern: '^[a-z][a-z0-9_]*$', description: "Вид атома, на который ведёт ссылка."}` and keep `entity_classes` with the description «Устарело: читается как kinds».
  6. In the required-link rule class (`grep -n "to_classes" amemo/schema/amemo_v1.yaml`), add `to_kinds` the same way and keep `to_classes` as deprecated.
  7. `Card`: keep the class (format `amem.card/1`, field `entity`). Add a class `PropertyCard` with the same attributes except `record` instead of `entity` and the format pattern `^amem\.card/2$`.
  8. Leave `EntityPayload` and `Entity` in this task. Phase 2, Task 15 removes them.
- [ ] **Step 2: Regenerate.** Run `python tools/gen_schema.py`. `tools/gen_schema.py --check` in CI fails if the generated files are stale.
- [ ] **Step 3: Test the new fields.** Add to the schema test file:

```python
def test_atom_accepts_object_fields():
    payload = {"kind": "edition", "label": {"ru": "СП 20.13330.2016"}, "description": {"ru": "Нагрузки и воздействия"},
               "external_ids": {"isbn": "978-5-00-000000-0"},
               "edition_of": "atm:0193b7c2-5e1a-7d40-9f2e-000000000003", "valid_from": "2017-06-04"}
    assert pydantic_errors("AtomPayload", payload) == []
    assert json_errors("AtomPayload", payload) == []

```

  Check the field name of `ExternalIds` before you write the test: `grep -n "ExternalIds:" -A8 amemo/schema/amemo_v1.yaml`. Use one of its real keys.
- [ ] **Step 4: Commit**

```bash
git add amemo/schema amemo/model_v1.py tests/
git commit -m "feat(schema): atom fields of objects, abstract templates and kind rules"
```

### Task 3: One search text for every record

**Files:**
- Modify: `amemo/search.py` (`_parts`)
- Modify: `tests/test_search_text.py` (add `from amemo import search` if missing)

- [ ] **Step 1: Write the failing test**

```python
def test_search_text_is_the_same_for_an_object_body_under_either_target():
    body = {"label": {"ru": "Метеостанция МС-1"}, "description": {"ru": "Площадка у реки"}}
    assert search.search_text(body, "atom") == search.search_text(body, "entity")


def test_atom_text_without_description_is_unchanged():
    body = {"label": {"ru": "Ветер"}, "summary_plain": {"ru": "Сильный"}, "body": {"ru": "Порывы"}}
    assert search.search_text(body, "atom").document.count("Сильный") == 1
```

- [ ] **Step 2: Implement.** In `_parts`, drop the target conditions:

```python
def _parts(payload: dict, target: Target, text) -> tuple[list[str], list[str], list[str], list[str]]:
    """LangString-поля тела по весам A–D; одинаково для любой записи: у атома нет description, у бывшего объекта —
    summary_plain и body, поэтому документ поиска каждой записи совпадает с прежним (векторы не пересчитываются)."""
    a = text(payload.get("label"))
    b = text(payload.get("summary_plain")) + text(payload.get("body"))
    c = text(payload.get("description"))
    return a, b, c, text(payload.get("retrieval_context"))
```

  Do not change `SEARCH_TEXT_VERSION` or `PROJECTION`. The document of every existing revision stays byte-identical.
- [ ] **Step 3: Commit** with `refactor(search): build one search text for atoms and objects`.

### Task 4: Abstract templates, the `object` fallback and legacy templates read as atom templates

**Files:**
- Modify: `amemo/check/templates.py` (`active`, `rules_for`)
- Modify: `amemo/packs.py` (`_check_template`, `_check_parameters`: allow `abstract`, allow `parameters` on `target: atom`)
- Create: `tests/test_templates_object.py`

- [ ] **Step 1: Write the failing test**

```python
# tests/test_templates_object.py
"""Kinds are defined by their templates (objects-as-atoms design, section 2.2): an abstract template applies only
through extends, a kind of family object without its own template takes the core template object, a legacy
target: entity template reads as an atom template extending object."""
from amemo.check import templates

HAS_LABEL = {"code": "has_label", "version": "1.0.0", "target": "atom",
             "fields": [{"path": "summary_plain", "required": True, "severity": "violation"}]}
OBJECT = {"code": "object", "version": "1.0.0", "target": "atom", "abstract": True,
          "fields": [{"path": "summary_plain", "required": False}, {"path": "sources", "required": False}]}
SENSOR = {"code": "sensor", "version": "1.0.0", "target": "entity", "applies_to": "sensor",
          "parameters": [{"property": "operating_temperature", "required": True}]}


def active(*bodies):
    return templates.normalize({b["code"]: b for b in bodies})


def test_abstract_template_is_not_an_interface():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT), "atom", "note")
    assert rules.templates == ("has_label@1.0.0",)
    assert rules.fields["summary_plain"]["required"] is True


def test_object_family_without_own_template_takes_object():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT), "atom", "person", families={"person": "object"})
    assert rules.templates == ("has_label@1.0.0", "object@1.0.0")
    assert rules.fields["summary_plain"]["required"] is False


def test_legacy_entity_template_reads_as_atom_template_extending_object():
    rules = templates.rules_for(active(HAS_LABEL, OBJECT, SENSOR), "atom", "sensor")
    assert rules.templates == ("has_label@1.0.0", "object@1.0.0", "sensor@1.0.0")
    assert [p["property"] for p in rules.parameters] == ["operating_temperature"]
```

- [ ] **Step 2: Implement in `amemo/check/templates.py`.**

```python
def normalize(bodies: dict[str, dict]) -> dict[str, dict]:
    """Старый формат шаблона читается как новый (спецификация objects-as-atoms, разд. 4.1): target entity —
    шаблон атома, расширяющий object; entity_classes — kinds, to_classes — to_kinds. Тело в таблице template не
    меняется: body_hash загруженных версий тот же."""
    out = {}
    for code, body in bodies.items():
        body = dict(body)
        if body.get("target") == "entity":
            body["target"] = "atom"
            body["extends"] = ["object", *[e for e in body.get("extends") or [] if e != "object"]]
        if body.get("fields"):
            body["fields"] = [{**{k: v for k, v in r.items() if k != "entity_classes"},
                               **({"kinds": r["entity_classes"]} if r.get("entity_classes") else {})}
                              for r in body["fields"]]
        links = body.get("links") or {}
        if links.get("required"):
            body["links"] = {**links, "required": [
                {**{k: v for k, v in r.items() if k != "to_classes"},
                 **({"to_kinds": r["to_classes"]} if r.get("to_classes") else {})} for r in links["required"]]}
        out[code] = body
    return out


```

  Leave `active()` unchanged in this phase: entities still exist and their `target: entity` templates must keep applying to them. Task 12c makes `active()` return `normalize({code: body for code, body in rows})`.

  Change the signature of `rules_for` to `rules_for(active, target, code, *, families: dict[str, str] | None = None)`. Replace the interface and own-template selection with:

```python
    of_target = {name: t for name, t in active.items() if t["target"] == target}
    for name in sorted(n for n, t in of_target.items() if not t.get("applies_to") and not t.get("abstract")):
        apply(name)
    own = next((name for name, t in of_target.items() if t.get("applies_to") == code), None)
    if own is None and (families or {}).get(code) == "object" and "object" in of_target:
        own = "object"
    if own is not None:
        apply(own)
```

  Every caller that has a connection passes `families=vocab.families(conn)`:

  - `profile.rules_for_entity` (renamed in Task 11);
  - `check/level1.py`, where the checker builds rules per item;
  - `forms.py`;
  - `mine.py`.

  Find them all with `grep -rn "rules_for(" amemo`.
- [ ] **Step 3: Allow the new shapes in `amemo/packs.py`.**
  - `_check_parameters`: replace `if params and t.target != "entity"` with `if params and t.target == "link"`, and say «parameters — only for atom templates» in the message.
  - `_check_template`: an `abstract: true` template must have no `applies_to` (`PackError(f"{file}: abstract — a template without applies_to")`).
  - `_rule_paths` / `extends` checks accept an abstract parent.
- [ ] **Step 4: Commit** with `feat(templates): abstract templates and the object base for kinds of family object`.

### Task 5: Backup counts for tables that a migration removes

**Files:**
- Modify: `amemo/backup.py` (`COUNTED`, new `COUNTED_UNTIL`, `_facts`)
- Modify: `tests/test_backup.py`

- [ ] **Step 1: Write the failing test**

```python
def test_counted_tables_follow_applied_migrations(monkeypatch):
    monkeypatch.setattr(backup, "COUNTED_UNTIL", {"9999_gone.sql": ("entity",)})
    assert "entity" in backup.counted_tables({"0001_core.sql"})
    assert "entity" not in backup.counted_tables({"0001_core.sql", "9999_gone.sql"})
```

- [ ] **Step 2: Implement.** In `amemo/backup.py`:

```python
COUNTED = ("atom", "atom_revision", "link", "source", "object", "object_version", "atom_use", "changeset",
           "review_item", "verification", "atom_property", "import_history", "folder", "folder_log", "task")
# Tables counted only until a migration removes them (objects-as-atoms, 0029): a dump taken before it restores into
# a base that still has them, and restore compares the manifest with that base before the next start migrates it.
COUNTED_UNTIL = {"0029_objects_as_atoms.sql": ("entity", "entity_revision")}


def counted_tables(applied: set[str], *, extended_counts: bool = True) -> tuple[str, ...]:
    since = COUNTED_SINCE | EXTENDED_COUNTS if extended_counts else COUNTED_SINCE
    until = tuple(t for name, tables in COUNTED_UNTIL.items() if name not in applied for t in tables)
    return COUNTED + until + tuple(t for name, tables in since.items() if name in applied for t in tables)
```

  In `_facts`, replace the two lines that build `counted` with `counted = counted_tables(applied, extended_counts=extended_counts)`.

  The table order changes, but `counts` is a dict, so manifests compare equal. `entity` and `entity_revision` are still counted before 0029, so manifests of 0.1.0a13 dumps keep matching.
- [ ] **Step 3: Commit** with `refactor(backup): count tables until the migration that removes them`.

- [ ] **Phase 1 gate:** push and wait for `ci/test`, `ci/windows`, `ci/docker`, `web/web`, `web/web-service`, `commits/commits` to be green.

---

## Phase 2 — The switch (one PR: migration, packs, writer, readers, bundles, Markdown)

Inside this phase, intermediate commits may leave `ci/test` red. Every SQL reader has to move before the suite passes. The phase gate is the last step.

### Task 6: A 0028 vault built by hand, for migration tests

**Files:**
- Create: `tests/legacy_vault.py`

The current code no longer writes entities, so the old shape is built row by row with SQL. Bodies are written already canonical, and the hash is `canon.content_hash(body)`, as `records.commit` computed it.

- [ ] **Step 1: Create the helper**

```python
# tests/legacy_vault.py
"""A vault on migration 0028 with objects (entities), written with plain SQL for tests of migration 0029
(objects-as-atoms design, section 8). Bodies are canonical as written; hashes are canon.content_hash, as
records.commit computed them before 0029."""
from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from amemo import canon, ids, search

AT = datetime(2026, 11, 1, 12, tzinfo=timezone.utc)
OWNER = "person:owner"


def concept(pg, scheme: str, code: str, **extra) -> None:
    data = {"scheme": scheme, "code": code, "label": {"ru": code, "en": code}, **extra}
    pg.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES (%s, %s, %s, 'core', %s) "
               "ON CONFLICT DO NOTHING", (scheme, code, Jsonb(data), AT))


def base(pg) -> None:
    """Vocabulary of the 0.1.0a13 core that the records below use, base_id and the current search projection."""
    for code in ("note", "parameter", "question", "fact"):
        concept(pg, "kind", code, family="work")
    for code in ("project", "document", "edition", "artifact"):
        concept(pg, "entity_class", code)
    concept(pg, "rel", "part_of", pairs=["atom>atom", "entity>entity"])
    concept(pg, "rel", "see_also", pairs=["atom>atom", "atom>entity", "entity>atom", "entity>entity"],
            symmetric=True)
    concept(pg, "rel", "about", pairs=["atom>entity"], via_field="about")
    pg.execute("INSERT INTO meta (key, value) VALUES ('base_id', %s)", (Jsonb(str(ids.uuid7())),))
    pg.execute("INSERT INTO meta (key, value) VALUES ('search_projection', %s) ON CONFLICT (key) DO NOTHING",
               (Jsonb(search.PROJECTION),))


def changeset(pg, agent: str = OWNER):
    pg.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT DO NOTHING", (agent,))
    cs = ids.uuid7()
    pg.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, %s, 'approved', %s)", (cs, agent, AT))
    return cs


def revision(pg, table: str, record_id, n: int, body: dict, *, agent: str = OWNER, review_state: str = "none"):
    rev = ids.uuid7()
    schema = "amem.atom/1" if table == "atom" else "amem.entity/1"
    pg.execute(f"INSERT INTO {table}_revision (id, {table}_id, n, schema_version, payload, content_hash, "
               "changeset_id, recorded_at, review_state) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
               (rev, record_id, n, schema, Jsonb(body), canon.content_hash(body), changeset(pg, agent), AT,
                review_state))
    for about in body.get("about") or []:
        pg.execute("INSERT INTO atom_about (revision_id, entity_id) VALUES (%s, %s)", (rev, about.split(":", 1)[1]))
    return rev


def record(pg, table: str, code: str, body: dict, *, key: str | None = None, folder: str | None = None,
           status: str = "draft", agent: str = OWNER, review_state: str = "none"):
    """A new atom or entity with its revision 1; returns (record id, revision id)."""
    rid = ids.uuid7()
    column = "kind" if table == "atom" else "entity_class"
    if folder:
        pg.execute("INSERT INTO folder (path, created_at, created_by) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                   (folder, AT, OWNER))
    pg.execute(f"INSERT INTO {table} (id, key, {column}, status, created_at, status_changed_at, folder) "
               "VALUES (%s, %s, %s, %s, %s, %s, %s)", (rid, key, code, status, AT, AT, folder))
    pg.execute("INSERT INTO status_log (id, target, record_id, status, agent, changed_at) "
               "VALUES (%s, %s, %s, %s, %s, %s)", (ids.uuid7(), table, rid, status, agent, AT))
    body = {**body, **({"key": key} if key else {}), ("kind" if table == "atom" else "entity_class"): code}
    return rid, revision(pg, table, rid, 1, body, agent=agent, review_state=review_state)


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
                   "VALUES (%s, 'fake-text', '1', 384, 'fake', true, %s)", (model[0], AT))
    vec = "[" + ",".join("1" if i == 0 else "0" for i in range(384)) + "]"
    pg.execute("INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) "
               "VALUES (%s, %s, %s, 384, 'h', %s::halfvec, %s)", (target, revision_id, model[0], vec, AT))
```

- [ ] **Step 2: Commit** with `test(objects): build a 0028 vault with objects row by row`.

### Task 7: Migration `0029_objects_as_atoms.sql`

**Files:**
- Create: `amemo/sql/0029_objects_as_atoms.sql`
- Create: `tests/test_objects_as_atoms.py`

- [ ] **Step 1: Write the failing test**

```python
# tests/test_objects_as_atoms.py
"""Migration 0029 and the migration revisions (objects-as-atoms design, sections 3 and 8): objects become atoms with
the same ids, revisions, hashes, sources, review items, links, folders and vectors; ent: keeps resolving."""
import psycopg
import pytest

from amemo import canon, db, legacy_entities, records
import legacy_vault as v


@pytest.fixture
def old(pg, migrations_before):
    """A vault on 0028: project ⊃ station (part_of), a document with an edition and a source, a note about the
    station, a see_also between the note and the document, an open review item, a folder and a vector."""
    with migrations_before("0029_objects_as_atoms.sql"):
        db.migrate(pg)
        v.base(pg)
        project, _ = v.record(pg, "entity", "project", {"label": {"ru": "Метеостанция"}}, key="meteo",
                              folder="Проекты")
        station, station_rev = v.record(pg, "entity", "artifact",
                                        {"label": {"ru": "МС-1"}, "description": {"ru": "Площадка у реки"}})
        document, document_rev = v.record(pg, "entity", "document", {"label": {"ru": "СП 20.13330"}},
                                          key="sp20_13330")
        obj = v.web_object(pg)
        doc_body = {"entity_class": "document", "key": "sp20_13330", "label": {"ru": "СП 20.13330"},
                    "sources": [{"object": f"obj:{obj}", "object_version": 1}]}
        document_rev2 = v.revision(pg, "entity", document, 2, doc_body)
        source = v.source(pg, document_rev2, obj)
        edition, _ = v.record(pg, "entity", "edition", {"label": {"ru": "СП 20.13330.2016"},
                                                       "edition_of": f"ent:{document}", "valid_from": "2017-06-04"})
        v.edition(pg, edition, document)
        note, _ = v.record(pg, "atom", "note", {"label": {"ru": "Ветер"}, "summary_plain": {"ru": "Ветер"},
                                                "about": [f"ent:{station}"], "basis": "assumed"})
        part = v.link(pg, "part_of", ("entity", station), ("entity", project))
        see = v.link(pg, "see_also", ("atom", note), ("entity", document))
        item = v.review_item(pg, station, station_rev)
        v.embedding(pg, station_rev)
    return {"project": project, "station": station, "station_rev": station_rev, "document": document,
            "document_rev": document_rev, "document_rev2": document_rev2, "source": source, "edition": edition,
            "note": note, "part": part, "see": see, "item": item}


def test_objects_keep_ids_revisions_and_hashes(pg, old):
    before = pg.execute("SELECT id, payload, content_hash FROM entity_revision ORDER BY id").fetchall()
    db.prepare(pg)
    assert pg.execute("SELECT to_regclass('entity'), to_regclass('entity_revision'), "
                      "to_regclass('entity_current')").fetchone() == (None, None, None)
    for rev, payload, digest in before:
        row = pg.execute("SELECT payload, content_hash, schema_version FROM atom_revision WHERE id = %s",
                         (rev,)).fetchone()
        assert row == (payload, digest, "amem.entity/1")
        assert canon.content_hash(row[0]) == digest
    ids = {r[0] for r in pg.execute("SELECT id FROM atom")}
    assert {old["project"], old["station"], old["document"], old["edition"], old["note"]} <= ids


def test_current_body_of_an_object_is_an_atom_body(pg, old):
    db.prepare(pg)
    row = pg.execute("SELECT r.payload, r.schema_version, r.n, c.agent, a.kind FROM atom_current r "
                     "JOIN changeset c ON c.id = r.changeset_id JOIN atom a ON a.id = r.atom_id "
                     "WHERE r.atom_id = %s", (old["edition"],)).fetchone()
    payload, schema, n, agent, kind = row
    assert (schema, n, agent, kind) == ("amem.atom/1", 2, legacy_entities.MIGRATION_AGENT, "edition")
    assert payload["kind"] == "edition" and "entity_class" not in payload
    assert payload["edition_of"] == f"atm:{old['document']}"
    assert legacy_entities.upgrade(pg) == 0                       # idempotent


def test_references_and_projections_follow(pg, old):
    db.prepare(pg)
    assert records.resolve(pg, f"ent:{old['station']}") == ("atom", old["station"])
    assert records.resolve(pg, "ent:sp20_13330") == ("atom", old["document"])
    assert pg.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (old["part"],)).fetchone() == (
        old["station"], old["project"])
    assert pg.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (old["see"],)).fetchone() == (
        old["note"], old["document"])
    assert pg.execute("SELECT atom_revision_id FROM source WHERE id = %s", (old["source"],)).fetchone() == (
        old["document_rev2"],)
    assert pg.execute("SELECT target, atom_revision_id, state FROM review_item WHERE id = %s",
                      (old["item"],)).fetchone() == ("atom", old["station_rev"], "queued")
    assert pg.execute("SELECT about_id FROM atom_about ab JOIN atom_revision r ON r.id = ab.revision_id "
                      "WHERE r.atom_id = %s", (old["note"],)).fetchone() == (old["station"],)
    assert pg.execute("SELECT edition_of FROM edition WHERE atom_id = %s", (old["edition"],)).fetchone() == (
        old["document"],)
    assert pg.execute("SELECT folder FROM atom WHERE id = %s", (old["project"],)).fetchone() == ("Проекты",)
    assert pg.execute("SELECT target FROM embedding WHERE revision_id = %s", (old["station_rev"],)).fetchone() == (
        "atom",)
    assert pg.execute("SELECT count(*) FROM status_log WHERE target = 'entity'").fetchone() == (0,)
    columns = {r[0] for r in pg.execute("SELECT column_name FROM information_schema.columns "
                                        "WHERE table_schema = current_schema() AND table_name IN ('link', 'source', "
                                        "'review_item')")}
    assert not columns & {"src_entity", "dst_entity", "entity_revision_id"}


def test_classes_become_kinds_of_family_object(pg, old):
    db.prepare(pg)
    assert pg.execute("SELECT data->>'family' FROM concept WHERE scheme = 'kind' AND code = 'project'").fetchone() == (
        "object",)
    assert pg.execute("SELECT count(*) FROM concept WHERE scheme = 'entity_class'").fetchone() == (0,)


def test_immutability_is_back_after_the_migration(pg, old):
    db.prepare(pg)
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("UPDATE link SET rel = 'see_also' WHERE id = %s", (old["part"],))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("UPDATE source SET quote = 'x' WHERE id = %s", (old["source"],))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("DELETE FROM review_item WHERE id = %s", (old["item"],))


def test_reading_works_on_the_migrated_vault(pg, old):
    from amemo import profile, recipes
    db.prepare(pg)
    graph = recipes.around_entity(pg, f"ent:{old['station']}", depth=1)
    assert f"atm:{old['project']}" in {n["ref"] for n in graph["nodes"]}
    assert profile.card(pg, f"ent:{old['station']}")["record"]["ref"] == f"atm:{old['station']}"
    found = recipes.exact_fact(pg, "МС-1", agent="person:owner")
    assert f"atm:{old['station']}" in {i["ref"] for i in found["items"]}


def test_same_key_on_an_atom_and_an_object_stops_the_migration(pg, migrations_before):
    with migrations_before("0029_objects_as_atoms.sql"):
        db.migrate(pg)
        v.base(pg)
        v.record(pg, "atom", "note", {"label": {"ru": "a"}}, key="alpha")
        v.record(pg, "entity", "project", {"label": {"ru": "b"}}, key="alpha")
    with pytest.raises(psycopg.errors.RaiseException, match="alpha"):
        db.migrate(pg)


def test_class_code_taken_by_a_kind_stops_the_migration(pg, migrations_before):
    with migrations_before("0029_objects_as_atoms.sql"):
        db.migrate(pg)
        v.base(pg)
        v.concept(pg, "kind", "project")
    with pytest.raises(psycopg.errors.RaiseException, match="project"):
        db.migrate(pg)
```

  `around_entity` returns `nodes` and `exact_fact` returns `items` (`amemo/recipes.py:757`, `:131`); check the per-item key `ref` in `_response` before you run it.

- [ ] **Step 2: Write the migration**

```sql
-- amemo/sql/0029_objects_as_atoms.sql
-- Объект — предустановленный вид атома (docs/superpowers/specs/2026-12-08-amemo-objects-as-atoms-design.md, разд. 3.1).
-- Сущности и их ревизии переходят в atom / atom_revision с теми же id, телами и content_hash; источники, связи,
-- пункты очереди, «о чём» и редакции перецепляются на атомы; журналы и производные таблицы перепомечаются 'atom';
-- таблицы сущностей удаляются. Ревизии не переписываются: тело старой ревизии объекта остаётся amem.entity/1,
-- текущую форму атома пишет amemo/legacy_entities.py после загрузки словаря.
-- Триггеры неизменяемости отключаются только на время UPDATE столбцов-указателей, в этой же транзакции.

-- 1. Предпроверки: код класса не занят видом или псевдонимом вида, ключ объекта не занят атомом.
DO $$
DECLARE clash text;
BEGIN
    SELECT string_agg(e.code, ', ' ORDER BY e.code) INTO clash FROM concept e
    WHERE e.scheme = 'entity_class'
      AND (EXISTS (SELECT 1 FROM concept k WHERE k.scheme = 'kind' AND k.code = e.code)
           OR EXISTS (SELECT 1 FROM kind_alias a WHERE a.alias = e.code AND a.retired_at IS NULL));
    IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'amemo 0029: % — both an atom kind and an entity class; rename one before upgrading', clash;
    END IF;
    SELECT string_agg(format('%s (atm:%s, ent:%s)', a.key, a.id, e.id), '; ' ORDER BY a.key) INTO clash
    FROM atom a JOIN entity e ON e.key = a.key;
    IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'amemo 0029: keys taken by both an atom and an object: %; change one key before upgrading',
            clash;
    END IF;
END $$;

-- 2. Словарь: класс → вид семьи object; пары видов связей — только atom>atom.
INSERT INTO concept (scheme, code, data, origin, updated_at)
SELECT 'kind', code,
       jsonb_set(data, '{scheme}', '"kind"') || CASE WHEN data ? 'family' THEN '{}'::jsonb
                                                   ELSE '{"family": "object"}'::jsonb END,
       origin, now()
FROM concept WHERE scheme = 'entity_class';

UPDATE concept SET data = jsonb_set(data, '{pairs}', '["atom>atom"]'::jsonb)
WHERE scheme = 'rel' AND data ? 'pairs';

-- 3. Записи и ревизии — с теми же id.
INSERT INTO atom (id, key, kind, status, created_at, status_changed_at, folder)
SELECT id, key, entity_class, status, created_at, status_changed_at, folder FROM entity;

INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, valid_from, valid_to,
                           recorded_at, review_state, reviewed_by, reviewed_at)
SELECT id, entity_id, n, schema_version, payload, content_hash, changeset_id, valid_from, valid_to,
       recorded_at, review_state, reviewed_by, reviewed_at
FROM entity_revision;

-- 4. Проекции «о чём» и редакций.
ALTER TABLE atom_about DROP CONSTRAINT atom_about_entity_id_fkey;
ALTER TABLE atom_about RENAME COLUMN entity_id TO about_id;
ALTER TABLE atom_about ADD CONSTRAINT atom_about_about_id_fkey FOREIGN KEY (about_id) REFERENCES atom (id);
ALTER INDEX atom_about_entity RENAME TO atom_about_target;

ALTER TABLE edition DROP CONSTRAINT edition_entity_id_fkey, DROP CONSTRAINT edition_edition_of_fkey;
ALTER TABLE edition RENAME COLUMN entity_id TO atom_id;
ALTER TABLE edition ADD CONSTRAINT edition_atom_id_fkey FOREIGN KEY (atom_id) REFERENCES atom (id),
    ADD CONSTRAINT edition_edition_of_fkey FOREIGN KEY (edition_of) REFERENCES atom (id);

-- 5. Источники.
ALTER TABLE source DISABLE TRIGGER source_immutable;
UPDATE source SET atom_revision_id = entity_revision_id, entity_revision_id = NULL
WHERE entity_revision_id IS NOT NULL;
ALTER TABLE source ENABLE TRIGGER source_immutable;
ALTER TABLE source DROP COLUMN entity_revision_id;
ALTER TABLE source ALTER COLUMN atom_revision_id SET NOT NULL;
ALTER TABLE source DROP CONSTRAINT source_edition_id_fkey,
    ADD CONSTRAINT source_edition_id_fkey FOREIGN KEY (edition_id) REFERENCES atom (id);

-- 6. Связи: концы — только атомы; индексы строятся заново по одному столбцу.
ALTER TABLE link DISABLE TRIGGER link_immutable;
UPDATE link SET src_atom = coalesce(src_atom, src_entity), src_entity = NULL,
                dst_atom = coalesce(dst_atom, dst_entity), dst_entity = NULL
WHERE src_entity IS NOT NULL OR dst_entity IS NOT NULL;
ALTER TABLE link ENABLE TRIGGER link_immutable;
ALTER TABLE link DROP COLUMN src_entity, DROP COLUMN dst_entity;    -- уходят link_src, link_dst, link_active
ALTER TABLE link ALTER COLUMN src_atom SET NOT NULL, ALTER COLUMN dst_atom SET NOT NULL,
    ADD CONSTRAINT link_not_loop CHECK (src_atom <> dst_atom);
CREATE INDEX link_src ON link (src_atom);
CREATE INDEX link_dst ON link (dst_atom);
-- одна действующая связь одного вида между двумя записями; у симметричных A→B и B→A — одна (как в 0001)
CREATE UNIQUE INDEX link_active ON link (
    rel,
    (CASE WHEN rel IN ('contradicts', 'same_as', 'see_also') THEN least(src_atom, dst_atom) ELSE src_atom END),
    (CASE WHEN rel IN ('contradicts', 'same_as', 'see_also') THEN greatest(src_atom, dst_atom) ELSE dst_atom END))
    WHERE retired_at IS NULL;

-- 7. Очередь проверки.
ALTER TABLE review_item DISABLE TRIGGER review_item_check;
UPDATE review_item SET atom_revision_id = entity_revision_id, entity_revision_id = NULL, target = 'atom'
WHERE entity_revision_id IS NOT NULL;
ALTER TABLE review_item ENABLE TRIGGER review_item_check;
ALTER TABLE review_item DROP COLUMN entity_revision_id;              -- уходит review_item_open
ALTER TABLE review_item ALTER COLUMN atom_revision_id SET NOT NULL;
CREATE UNIQUE INDEX review_item_open ON review_item (atom_revision_id, reason) WHERE state IN ('queued', 'claimed');

CREATE OR REPLACE FUNCTION amemo_review_item_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    owner uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: пункт очереди нельзя удалить';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'queued' THEN
            RAISE EXCEPTION 'amemo: пункт очереди создаётся в состоянии queued, а не %', NEW.state;
        END IF;
        SELECT atom_id INTO owner FROM atom_revision WHERE id = NEW.atom_revision_id;
        IF owner IS DISTINCT FROM NEW.record_id THEN
            RAISE EXCEPTION 'amemo: ревизия пункта очереди принадлежит другой записи';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'claimed_by' - 'claimed_until' - 'closed_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'claimed_by' - 'claimed_until' - 'closed_at') THEN
        RAISE EXCEPTION 'amemo: пункт очереди нельзя изменить — только ход работы (состояние, кто взял, срок)';
    END IF;
    IF OLD.state IN ('done', 'obsolete') THEN
        RAISE EXCEPTION 'amemo: закрытый пункт очереди (%) не открывается снова', OLD.state;
    END IF;
    IF NOT ((OLD.state = 'queued' AND NEW.state = 'claimed')
            OR (OLD.state = 'claimed' AND NEW.state IN ('claimed', 'queued'))
            OR (OLD.state IN ('queued', 'claimed') AND NEW.state IN ('done', 'obsolete'))) THEN
        RAISE EXCEPTION 'amemo: переход пункта очереди % → % не разрешён', OLD.state, NEW.state;
    END IF;
    RETURN NEW;
END
$$;

-- 8. Журналы и производные: меняется только метка вида записи.
ALTER TABLE status_log DISABLE TRIGGER status_log_immutable;
UPDATE status_log SET target = 'atom' WHERE target = 'entity';
ALTER TABLE status_log ENABLE TRIGGER status_log_immutable;
ALTER TABLE folder_log DISABLE TRIGGER folder_log_immutable;
UPDATE folder_log SET target = 'atom' WHERE target = 'entity';
ALTER TABLE folder_log ENABLE TRIGGER folder_log_immutable;
ALTER TABLE import_history DISABLE TRIGGER import_history_immutable;
UPDATE import_history SET target = 'atom' WHERE target = 'entity';
ALTER TABLE import_history ENABLE TRIGGER import_history_immutable;
ALTER TABLE revision_verbatim DISABLE TRIGGER revision_verbatim_immutable;
UPDATE revision_verbatim SET target = 'atom' WHERE target = 'entity';
ALTER TABLE revision_verbatim ENABLE TRIGGER revision_verbatim_immutable;
UPDATE search_document SET target = 'atom' WHERE target = 'entity';
UPDATE search_code SET target = 'atom' WHERE target = 'entity';
UPDATE embedding SET target = 'atom' WHERE target = 'entity';

CREATE OR REPLACE FUNCTION amemo_verbatim_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM atom_revision WHERE id = NEW.revision_id) THEN
        RAISE EXCEPTION 'revision_verbatim: no revision %', NEW.revision_id;
    END IF;
    RETURN NEW;
END $$;

-- 9. Таблицы сущностей и схема словаря entity_class. Без CASCADE: забытая зависимость — ошибка миграции.
DROP VIEW entity_current;
DROP TABLE entity_revision;
DROP TABLE entity;
DELETE FROM concept WHERE scheme = 'entity_class';
```

  Before you commit, confirm the default constraint names on a 0028 base:

  ```sql
  SELECT conname FROM pg_constraint
  WHERE conrelid IN ('atom_about'::regclass, 'edition'::regclass, 'source'::regclass)
    AND contype = 'f';
  ```

  The plan assumes `atom_about_entity_id_fkey`, `edition_entity_id_fkey`, `edition_edition_of_fkey` and `source_edition_id_fkey`. If a name differs, a test in Step 1 fails with «constraint … does not exist».

- [ ] **Step 3: Update `tests/test_sql_schema.py`.**
  - Drop `("entity", "status", "Status")` and `("entity_revision", "review_state", "ReviewState")` from `ENUM_COLUMNS`.
  - Drop the `"Entity"` entry from `RECORD_COLUMNS` and `PAYLOAD`.
  - Change `"Link"` to `"src": "link.src_atom", "dst": "link.dst_atom"`.
  - Change the `test_content_hash_check_matches_schema` parameters to `[("atom_revision", "Atom")]`.
- [ ] **Step 4: Commit** with `feat(db): migrate objects into atoms with the same ids and history`.

### Task 8: Core pack 2.0.0 and pack compatibility

**Files:**
- Modify: `amemo/packs/core/pack.yaml` (version `2.0.0`, description)
- Delete: `amemo/packs/core/vocab/entity_class.yaml`
- Modify: `amemo/packs/core/vocab/kind.yaml` (append the nine kinds), `amemo/packs/core/vocab/rel.yaml` (every `pairs` → `[atom>atom]`; `about`: «Атом говорит о другом атоме — упоминание, не смысловая связь.»)
- Create: `amemo/packs/core/templates/object.yaml`, `project.yaml`, `document.yaml`, `edition.yaml`, `organization.yaml`, `person.yaml`, `place.yaml`, `software.yaml`, `topic.yaml`, `artifact.yaml`
- Modify: `amemo/packs.py` (`load_pack` normalization, `APPLIES_TO`, `ROOTS`, `UI_BASE`)
- Modify: `amemo/db.py` (`load_vocab`: `scheme IN ('kind', 'entity_class')` → `scheme = 'kind'`)
- Modify: `amemo/vocab.py` (`FAMILIES = ("source", "work", "object")`)
- Modify: `amemo/mine.py` (`FAMILIES = {"atom": ("source", "work", "object")}`; a draft with `target: entity` is read as `atom` with family `object`)
- Modify: `tests/test_packs.py`, `tests/test_ontology_packs.py`

- [ ] **Step 1: Write the failing tests**

```python
def test_core_has_object_kinds_and_no_entity_classes():
    core = packs.load_pack(packs.CORE_PACK)
    kinds = {c.code: c for c in core.concepts if c.scheme == "kind"}
    preset = {"project", "document", "edition", "organization", "person", "place", "software", "topic", "artifact"}
    assert preset <= set(kinds)
    assert {getattr(kinds[k].family, "value", kinds[k].family) for k in preset} == {"object"}
    assert not [c for c in core.concepts if c.scheme == "entity_class"]
    assert {t.code for t in core.templates if t.extends and "object" in t.extends} == preset


def test_old_pack_with_entity_classes_loads_as_kinds(tmp_path):
    pack = packs.load_pack(Path("tools/sample-pack/meteo"))
    sensor = next(c for c in pack.concepts if c.code == "sensor")
    assert sensor.scheme == "kind" and getattr(sensor.family, "value", sensor.family) == "object"
    assert all(pair == "atom>atom" for c in pack.concepts if c.scheme == "rel" for pair in c.pairs or [])
```

- [ ] **Step 2: Write the templates.**

```yaml
# amemo/packs/core/templates/object.yaml
code: object
version: 1.0.0
target: atom
abstract: true
description: {ru: "Основа видов-объектов (проект, документ, редакция, …): подпись обязательна, «простыми словами» и источник — нет. Действует через extends и для вида семьи object без своего шаблона."}
fields:
  - {path: summary_plain, required: false}
  - {path: sources, required: false}
  - {path: sources[].selectors, required: false}
```

```yaml
# amemo/packs/core/templates/edition.yaml
code: edition
version: 1.0.0
target: atom
applies_to: edition
extends: [object]
description: {ru: "Редакция норматива или документа со сроком действия."}
fields:
  - {path: edition_of, required: true, severity: warning, kinds: [document], message: {ru: "Не указан документ, редакцией которого это является."}}
  - {path: valid_from, required: true, severity: warning, message: {ru: "Не указано, с какой даты действует редакция."}}
```

  The other eight templates (`project`, `document`, `organization`, `person`, `place`, `software`, `topic`, `artifact`) contain only `code`, `version: 1.0.0`, `target: atom`, `applies_to: <code>`, `extends: [object]` and a one-line `description` taken from the old `entity_class.yaml` definition.

  `kind.yaml` gets the nine concepts from the deleted `entity_class.yaml` verbatim (labels, definitions), each with `family: object`. Update the `pack.yaml` description: «… виды атомов, в том числе предустановленные виды-объекты (семья object) …».
- [ ] **Step 3: Normalize old packs in `amemo/packs.py`.** Right after the concepts and templates of a pack are parsed in `load_pack`:

```python
def _as_kinds(concepts: list[Concept]) -> list[Concept]:
    """Старый пакет (спецификация objects-as-atoms, разд. 4.1): класс сущности — вид атома семьи object;
    пары видов связей — atom>atom. Дайджест пакета считается по файлам и не меняется."""
    out = []
    for c in concepts:
        if c.scheme == "entity_class":
            c = c.model_copy(update={"scheme": "kind", "family": c.family or "object"})
        if c.pairs:
            c = c.model_copy(update={"pairs": sorted({"atom>atom" for _ in c.pairs})})
        out.append(c)
    return out
```

  Validate templates on `templates.normalize({t.code: t.model_dump(...)})` so that `applies_to` of a `target: entity` template is checked against the `kind` vocabulary. Keep the `Template` objects as parsed for `db.load_vocab`, so `body_hash` of already loaded versions does not change.

  `APPLIES_TO = {"atom": "kind", "entity": "kind", "link": "rel"}`. `ROOTS["entity"] = "AtomPayload"`. `UI_BASE["atom"] = ("about", "tags", "codes")` and drop the `"entity"` key.
- [ ] **Step 4: Commit** with `feat(packs)!: core 2.0.0 ships object kinds; entity classes load as kinds`.

### Task 9: One record target in the writer

**Files:**
- Modify: `amemo/records.py`, `amemo/canon.py`
- Modify: `amemo/schema/amemo_v1.yaml` (patterns of `AtomPayload.about`, `Scope.project` and `Source.edition` become `'^((atm|ent):(<uuid7>|<key>)|@[a-z0-9_]+)$'`, descriptions «атом вида …»), then `python tools/gen_schema.py`
- Modify: `tests/test_records.py`, `tests/test_canon.py`, `tests/test_v1_schema.py`

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_v1_schema.py
def test_about_accepts_both_prefixes():
    for ref in ("atm:0193b7c2-5e1a-7d40-9f2e-000000000003", "ent:0193b7c2-5e1a-7d40-9f2e-000000000003"):
        payload = {"kind": "note", "label": {"ru": "x"}, "about": [ref]}
        assert pydantic_errors("AtomPayload", payload) == []
```

```python
# tests/test_records.py
def test_entity_item_is_written_as_an_atom(kb):
    done = records.commit(kb, [Item("entity", {"entity_class": "project", "label": {"ru": "Альфа"}})], agent=MODEL)
    rev = done.revisions[0]
    assert rev.target == "atom"
    assert kb.execute("SELECT kind FROM atom WHERE id = %s", (rev.record_id,)).fetchone() == ("project",)


def test_about_and_edition_are_written_as_atm(kb):
    doc = records.commit(kb, [Item("atom", {"kind": "document", "label": {"ru": "СП 20"}})], agent=MODEL)
    doc_id = doc.revisions[0].record_id
    ed = records.commit(kb, [Item("atom", {"kind": "edition", "label": {"ru": "СП 20.2016"},
                                           "edition_of": f"ent:{doc_id}", "valid_from": "2017-06-04"})],
                        agent=MODEL).revisions[0]
    body = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (ed.revision_id,)).fetchone()[0]
    assert body["edition_of"] == f"atm:{doc_id}"
    assert kb.execute("SELECT edition_of FROM edition WHERE atom_id = %s", (ed.record_id,)).fetchone() == (doc_id,)
```

- [ ] **Step 2: Implement in `amemo/canon.py`.** `REF_FIELDS` has a single target, and both prefixes are accepted where `ent:` used to be:

```python
REF_FIELDS = {
    "atom": {
        "about[]": ("atm", "ent"),
        "derived_from[]": ("atm",),
        "scope.project": ("atm", "ent"),
        "edition_of": ("atm", "ent"),
        "attachments[].object": ("obj",),
        "sources[].object": ("obj",),
        "sources[].edition": ("atm", "ent"),
        "content.formula.symbols[].term": ("atm",),
    },
}
```

  In `canonical`, test `m.group(1) not in prefixes`, and keep `target in ("atom", "entity")` accepted (an `entity` target reads `REF_FIELDS["atom"]`). Update the message to name `{'/'.join(prefixes)}:<UUIDv7>`.
- [ ] **Step 3: Implement in `amemo/records.py`.**
  1. Set the module constants:

     ```python
     Target = Literal["atom"]
     PREFIX = {"atom": "atm", "entity": "atm"}
     TARGET = {"atm": "atom", "ent": "atom"}
     SCHEMA_VERSION = {"atom": "amem.atom/1"}
     ```

  2. In `Item`, add `__post_init__`. When `target == "entity"`, it sets `self.target = "atom"` and `self.payload = legacy_entities.as_atom_payload(self.payload)`. The import is local, to avoid a cycle.
  3. `check_target` accepts `"atom"` only. `Item` has already converted `"entity"`.
  4. `resolve` looks only in `atom` (drop the Task 1 loop): `SELECT id FROM atom WHERE id = %s` / `WHERE key = %s`.
  5. `resolve_ref` returns `f"atm:{record_id}"`.
  6. Delete `_check_new_id`'s other-table check. The only table is `atom`.
  7. `_insert_record` always writes `atom (id, kind, …)`.
  8. In `_project_atom`, change the column name to `about_id`: `INSERT INTO atom_about (revision_id, about_id)`.
  9. `_refresh` becomes target-free and property-driven:

     ```python
     def _refresh(conn, target: Target, record_id: uuid.UUID) -> None:
         """Проекция текущей ревизии: key, вид; срок действия редакции — у любого атома с edition_of и valid_from.
         Текущей ревизии нет — ключ и срок редакции освобождаются."""
         row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
         conn.execute("DELETE FROM edition WHERE atom_id = %s", (record_id,))
         if row is None:
             conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (record_id,))
             return
         body = row[0]
         kind = body.get("kind") or body.get("entity_class")         # текущая ревизия до служебной — amem.entity/1
         try:
             conn.execute("UPDATE atom SET key = %s, kind = %s WHERE id = %s", (body.get("key"), kind, record_id))
             if body.get("edition_of") and body.get("valid_from"):
                 edition_of = body["edition_of"].split(":", 1)[1]
                 if edition_of == str(record_id):
                     raise RecordError("an edition cannot be an edition of itself")
                 end = body.get("valid_to")
                 valid = Range(date.fromisoformat(body["valid_from"]), date.fromisoformat(end) if end else None, "[]")
                 conn.execute("INSERT INTO edition (atom_id, edition_of, valid) VALUES (%s, %s, %s)",
                              (record_id, edition_of, valid))
         except psycopg.errors.UniqueViolation as e:
             raise RecordError(f"the key {body.get('key')!r} is already taken by another record") from e
         except psycopg.errors.ExclusionViolation as e:
             raise RecordError("the validity period overlaps another edition of the same document") from e
     ```

  10. In `_write_revision`, the `source` insert drops `entity_revision_id`.
  11. In `_write_link`/`_active_link`/`_plan_link`/`_node`, ends are `src_atom`/`dst_atom` only. `_node("ent:…")` yields `("atom", uuid)`.
  12. In `_last_change_sql`, drop `AND target = '{target}'` from the `folder_log` subquery.
  13. `decide`, after its transaction, checks whether the accepted revision has `schema_version = 'amem.entity/1'`. If so, it calls `legacy_entities.upgrade_one(conn, record_id)`.
  14. `revert`, `set_status`, `rebuild_projections` and `_lock` use `atom` only.
- [ ] **Step 4: Commit** with `refactor(records)!: one record target; ent: is an alias of atm:`.

### Task 10: Migration revisions in atom form

**Files:**
- Create: `amemo/legacy_entities.py`
- Modify: `amemo/db.py` (`prepare`)
- Modify: `amemo/recipes.py` (`what_changed`: the feed hides migration revisions; the history of a record diffs them as no change)
- Create: `tests/test_legacy_entities.py`

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_legacy_entities.py
"""Bodies of objects in atom form (objects-as-atoms design, section 3.2)."""
import pytest

from amemo import db, legacy_entities, recipes
import legacy_vault as v


def test_as_atom_payload_renames_the_class_and_the_prefixes():
    body = {"entity_class": "edition", "label": {"ru": "СП"}, "edition_of": "ent:0193b7c2-5e1a-7d40-9f2e-000000000003",
            "sources": [{"object": "obj:0193b7c2-5e1a-7d40-9f2e-000000000004", "object_version": 1,
                         "edition": "ent:0193b7c2-5e1a-7d40-9f2e-000000000005"}]}
    out = legacy_entities.as_atom_payload(body)
    assert out["kind"] == "edition" and "entity_class" not in out
    assert out["edition_of"] == "atm:0193b7c2-5e1a-7d40-9f2e-000000000003"
    assert out["sources"][0]["edition"] == "atm:0193b7c2-5e1a-7d40-9f2e-000000000005"
    assert out["sources"][0]["object"] == "obj:0193b7c2-5e1a-7d40-9f2e-000000000004"
    assert body["entity_class"] == "edition"                         # the input is not changed


def test_pending_object_revision_is_upgraded_when_accepted(pg, migrations_before):
    from amemo import records
    with migrations_before("0029_objects_as_atoms.sql"):
        db.migrate(pg)
        v.base(pg)
        rid, _ = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
        pending = v.revision(pg, "entity", rid, 2, {"entity_class": "project", "label": {"ru": "Альфа-2"}},
                             review_state="pending")
    db.prepare(pg)
    records.decide(pg, "atom", pending, True, agent="person:owner")
    row = pg.execute("SELECT payload, schema_version FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()
    assert row[1] == "amem.atom/1" and row[0]["label"] == {"ru": "Альфа-2"} and row[0]["kind"] == "project"


def test_changes_feed_hides_migration_revisions_but_record_history_keeps_them(pg, migrations_before):
    with migrations_before("0029_objects_as_atoms.sql"):
        db.migrate(pg)
        v.base(pg)
        rid, _ = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
    db.prepare(pg)
    feed = recipes.what_changed(pg)
    assert not [e for e in feed["events"] if e.get("agent") == legacy_entities.MIGRATION_AGENT]
    history = recipes.what_changed(pg, ref=f"ent:{rid}")
    migrated = [e for e in history["events"] if e["type"] == "revision" and e["revision"] == 2]
    assert migrated and migrated[0]["changes"] == []
```

- [ ] **Step 2: Implement `amemo/legacy_entities.py`.**

```python
"""Тела бывших объектов в форме атома (спецификация objects-as-atoms, разд. 3.2).

Миграция 0029 переносит ревизии сущностей в atom_revision как есть (amem.entity/1). upgrade() пишет каждой записи,
у которой текущая ревизия — amem.entity/1, одну служебную ревизию с тем же содержанием в форме атома: entity_class →
kind, ent: → atm: в полях-ссылках. Пишет агент model:amemo-migration в активности вида migration; статус, папка и
решение проверки не меняются. Идемпотентно: db.prepare вызывает при каждом старте, records.decide — после принятия
ожидавшей ревизии объекта."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from itertools import batched

import psycopg

from .ids import uuid7

MIGRATION_AGENT = "model:amemo-migration"
REASON = "0029: the object became an atom"
LEGACY_SCHEMA = "amem.entity/1"
REF_PATHS = ("about[]", "scope.project", "edition_of", "sources[].edition")
BATCH = 200


def _atm(ref):
    return f"atm:{ref[4:]}" if isinstance(ref, str) and ref.startswith("ent:") else ref


def _swap(node, parts: list[str]):
    name, each = parts[0].removesuffix("[]"), parts[0].endswith("[]")
    if not isinstance(node, dict) or node.get(name) is None:
        return node
    value, out = node[name], dict(node)
    if len(parts) == 1:
        out[name] = [_atm(v) for v in value] if each and isinstance(value, list) else _atm(value)
    elif each and isinstance(value, list):
        out[name] = [_swap(v, parts[1:]) for v in value]
    else:
        out[name] = _swap(value, parts[1:])
    return out


def as_atom_payload(payload: dict) -> dict:
    """Тело сущности (или атома со ссылками ent:) → тело атома; вход не меняется."""
    body = {k: v for k, v in payload.items() if k != "entity_class"}
    if "entity_class" in payload and "kind" not in payload:
        body["kind"] = payload["entity_class"]
    for path in REF_PATHS:
        body = _swap(body, path.split("."))
    return body


def legacy_ids(conn: psycopg.Connection) -> list[uuid.UUID]:
    return [r[0] for r in conn.execute(
        "SELECT atom_id FROM atom_current WHERE schema_version = %s ORDER BY atom_id", (LEGACY_SCHEMA,))]


def _activity(conn) -> uuid.UUID:
    activity = uuid7()
    conn.execute("INSERT INTO activity (id, kind, label, started_at) VALUES (%s, 'migration', %s, %s)",
                 (activity, REASON, datetime.now(timezone.utc)))
    return activity


def _write(conn, record_ids, activity) -> None:
    from . import records
    rows = conn.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s) AND schema_version = %s",
                        (list(record_ids), LEGACY_SCHEMA)).fetchall()
    if rows:
        records.commit(conn, [records.Item("atom", as_atom_payload(p), record_id=i) for i, p in rows],
                       agent=MIGRATION_AGENT, activity=activity, reason=REASON)


def upgrade(conn: psycopg.Connection) -> int:
    """Служебные ревизии всем записям с текущей ревизией amem.entity/1; число таких записей."""
    ids = legacy_ids(conn)
    if ids:
        activity = _activity(conn)
        for chunk in batched(ids, BATCH):
            _write(conn, chunk, activity)
    return len(ids)


def upgrade_one(conn: psycopg.Connection, record_id: uuid.UUID) -> None:
    _write(conn, [record_id], _activity(conn))
```

  The activity row is written in autocommit before the batches. A crash between batches leaves records that the next start picks up again: the function is idempotent by `legacy_ids`.
- [ ] **Step 3: Call it from `db.prepare`** right after `load_vocab(conn)`:

```python
    from . import legacy_entities
    legacy_entities.upgrade(conn)               # 0029: текущие тела бывших объектов — в форме атома
```

- [ ] **Step 4: History in `recipes.what_changed`.**
  - When `ref is None`, add `AND cs.activity IS DISTINCT FROM ALL(ARRAY(SELECT id FROM activity WHERE kind = 'migration'))` to the revisions query.
  - When the previous revision's `schema_version` is `amem.entity/1`, diff against `legacy_entities.as_atom_payload(previous)`. Select `p.schema_version AS previous_schema` in the `LEFT JOIN`.

  The record history then shows the migration revision with no field changes.
- [ ] **Step 5: Commit** with `feat(records): write current bodies of former objects in atom form`.

### Task 11: The property view (`amem.card/2`)

**Files:**
- Modify: `amemo/profile.py`
- Modify: `tests/test_profile_card.py`, `tests/test_profile_projection.py`

- [ ] **Step 1: Write the failing test**

```python
def test_card_of_any_atom_kind(kb):
    station = records.commit(kb, [Item("atom", {"kind": "artifact", "label": {"ru": "МС-1"}})],
                             agent=MODEL).revisions[0].record_id
    card = profile.card(kb, f"atm:{station}")
    assert card["format"] == "amem.card/2" and card["record"]["ref"] == f"atm:{station}"
    assert profile.as_card_v1(card)["entity"] == card["record"]
    assert profile.as_card_v1(card)["format"] == "amem.card/1"
```

- [ ] **Step 2: Implement.**
  - `FORMAT = "amem.card/2"`.
  - Delete `_entity_uuid`. `card()` takes `records.resolve(conn, ref)[1]` for any prefix.
  - Rename `rules_for_entity` → `rules_for_kind(conn, kind)`, implemented as `templates.rules_for(templates.active(conn), "atom", kind, families=vocab.families(conn))`.
  - `_one()` reads `lookup.get(conn, "atom", atom_id)` and uses `record["kind"]`.
  - `_atoms_about` uses `ab.about_id`.
  - `_parents` uses `SELECT DISTINCT dst_atom FROM link WHERE rel = 'part_of' AND src_atom = %s AND retired_at IS NULL`.
  - The output key is `record` instead of `entity`.

  Add the v1 mapping:

```python
def as_card_v1(card: dict) -> dict:
    """amem.card/2 → amem.card/1 для устаревшего GET /entities/{ref}/card (до 0.3.0)."""
    out = {k: v for k, v in card.items() if k != "record"}
    return {**out, "format": "amem.card/1", "entity": card["record"],
            "ancestors": [as_card_v1(a) if isinstance(a, dict) and "record" in a else a
                          for a in card.get("ancestors") or []]}
```

- [ ] **Step 3: Commit** with `feat(profile)!: the card is the property view of any atom kind (amem.card/2)`.

### Task 12: Move every SQL reader to the atom tables

The rules are the same in every file:

- `FROM entity`, `entity_current`, `entity_revision` → `atom`, `atom_current`, `atom_revision`;
- `entity_class` column → `kind`;
- `coalesce(src_atom, src_entity)` → `src_atom`, and the same for `dst`;
- `atom_about.entity_id` → `about_id`;
- a ref is always `f"atm:{id}"`;
- loops `for target in ("atom", "entity")` become one pass;
- `target == "entity"` branches disappear;
- a `kind` filter covers former classes;
- the `entity_class=` argument of a recipe is merged into `kind` (`search._codes(kind, "kind") + search._codes(entity_class, "kind")`) and stays accepted until 0.3.0.

**Files (from `grep -rlc entity amemo --include=*.py`), in sub-steps that can be done by parallel subagents:**

- [ ] **12a Graph and recipes:** `amemo/recipes.py`, `amemo/graph_roles.py`.
  - `_GRAPH_FIELD_TABLES = {"about": ("atom_about", "about_id"), "derived_from": ("atom_derived", "atom_id")}`. The prefix of both is `atm`.
  - `_graph_node_rows` reads only `atom` and `kind`.
  - `_CURRENT_ENTITY` is deleted.
  - `overview(project=…)` accepts any atom and drops the «an entity ent: is required» error.
  - `around_entity` keeps its name. `exact_fact`/`similar` scope via `search.object_scope(conn, about)` for any atom.
  - Tests: `tests/test_recipes_graph.py`, `tests/test_recipes_graph_roles.py`, `tests/test_recipes_history.py`, `tests/test_recipes_search.py`. Replace `Item("entity", {"entity_class": X, …})` with `Item("atom", {"kind": X, …})`, `ent:` expectations with `atm:`, and `"family": "object"` expectations stay true for preset kinds.
- [ ] **12b Search, lookup, folders, embeddings:** `amemo/search.py`, `amemo/lookup.py`, `amemo/folders.py`, `amemo/embed.py`.
  - `search.Target = Literal["atom"]`. `_search_targets` returns `("atom",)`.
  - In `object_scope`, `l.src_atom`/`l.dst_atom` and `ab.about_id`.
  - `lookup.list_records(target=…)`: `target="entity"` filters `kind = ANY(<kinds of family object>)` and is marked deprecated in the docstring.
  - `lookup.get(conn, target, id)` ignores `target` and returns `"target": "atom"`.
  - Tests: `tests/test_lookup_lists.py`, `tests/test_folders.py` (the `entity()` helper becomes `Item("atom", {"kind": "project", …})`, `folder_of` reads `atom`), `tests/test_embed.py`, `tests/test_search_lexical.py`, `tests/test_search_projection.py`, `tests/test_search_text.py`.
- [ ] **12c Checks:** `amemo/check/level1.py`, `level2.py`, `level3.py`, `level4.py`, `amemo/check/__init__.py`.
  - `templates.active()` returns `normalize(...)` (deferred from Task 4).
  - `MODELS = {"atom": model_v1.AtomPayload}`.
  - `CODE_FIELD = {"atom": "kind"}`.
  - A `Proposal("entity", …)` is converted with `legacy_entities.as_atom_payload` and a warning issue `deprecated_target`.
  - `_rule_entity_classes` → `_rule_kinds`, reading `slot.rule.get("kinds")`: «{ref} is an atom of kind {node.code}, but one of {kinds} is needed.».
  - The link-requirement query joins `atom` for both ends and checks `to_kinds`.
  - level3 `entity()` helper → `about_target()` over `atom`, with `ab.about_id`.
  - level4 `SUGGEST = {"atom": "merge"}`.
  - Tests: `tests/test_check_level1.py`, `test_check_level3.py`, `test_check_level4.py`, `test_check_submit.py`, `test_ontology_level1.py`, `test_ontology_profile_rules.py`.
- [ ] **12d Review, authorship, enrichment, forms:** `amemo/review.py`, `amemo/review_queue.py`, `amemo/authorship.py`, `amemo/enrichment.py`, `amemo/derived.py`, `amemo/forms.py`, `amemo/mine.py`, `amemo/canon.py` (docstrings).
  - Review items are atom-only (`atom_revision_id`).
  - `authorship._PREFIX/_TARGET` collapse to atom with `ent` as an alias.
  - In `forms.py:207`, the family comes from `data.get("family") or vocab.DEFAULT_FAMILY`.
- [ ] **12e Service, CLI, agents, maintenance:** `amemo/api.py`, `amemo/service/mcp.py`, `amemo/service/http_v1.py`, `amemo/maintenance/responses.py`, `amemo/maintenance/executors.py`, `amemo/agents/hooks.py` (the `ent:{found[0]}` at line ~361 becomes `atm:`), `amemo/cli/commands/read.py`, `amemo/cli/commands/bundles.py`, `amemo/cli/commands/tokens.py`, `amemo/cli/commands/maintain.py`, `amemo/cli/__init__.py`, `amemo/anthology.py`, `amemo/db.py`.
  - In `api.py:858`: `family = families.get(code, vocab.DEFAULT_FAMILY)`.
  - `api.pick(target="entity")` picks among kinds of family object.
  - `api.card` calls `profile.card` and keeps returning `amem.card/1` through `profile.as_card_v1` until Task 16 adds the new route.
- [ ] **Step: Guard test.** Create `tests/test_no_entity_tables.py`:

```python
"""After migration 0029 no code reads the tables and columns it removed (objects-as-atoms design, section 3.1)."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GONE = re.compile(r"\b(entity_revision|entity_current|src_entity|dst_entity|entity_revision_id|entity_class_scheme)\b"
                  r"|\b(FROM|JOIN|INTO|UPDATE)\s+entity\b|\bab\.entity_id\b")
# legacy_entities reads the legacy schema label; backup counts the old tables of a dump taken before 0029
ALLOWED = {"amemo/legacy_entities.py", "amemo/backup.py", "amemo/model_v1.py"}


def test_no_code_reads_removed_entity_tables():
    hits = []
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        if rel in ALLOWED:
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if GONE.search(line):
                hits.append(f"{rel}:{n}: {line.strip()}")
    assert hits == []
```

- [ ] **Step: Commit each sub-step separately**, for example `refactor(recipes): read objects as atoms`, `refactor(search): one record target`, `refactor(check): kinds instead of entity classes`, `refactor(review): atom revisions only`, `refactor(api): objects are atoms in responses`, `test(objects): no code reads the removed entity tables`.

### Task 13: Bundles `amem.bundle/2`, import of `/1`

**Files:**
- Modify: `amemo/bundle.py`
- Modify: `tests/test_bundle_export.py`, `tests/test_bundle_import.py`, `tests/test_bundle_lowlevel.py`, `tests/test_service_bundles.py`
- Create: `tests/fixtures/bundle-v1-objects/` (a small `amem.bundle/1` folder: `manifest.json`, `entities.jsonl` with one project and one document, `atoms.jsonl` with a note about the project, `links.jsonl` with one `part_of`, empty `objects.jsonl`, `sources.jsonl`, `concepts.jsonl`; compute `parts` hashes with `hashlib.sha256` while you create it, and commit the folder)

- [ ] **Step 1: Write the failing tests**

```python
def test_export_is_bundle_v2_without_entities(kb, store, tmp_path):
    rid = records.commit(kb, [Item("atom", {"kind": "project", "label": {"ru": "Альфа"}})],
                         agent=MODEL).revisions[0].record_id
    manifest = bundle.export(kb, store=store, folder=tmp_path / "b", selection=bundle.Selection(
        refs=(f"atm:{rid}",)), agent=MODEL)
    assert manifest["format"] == "amem.bundle/2"
    assert "entities.jsonl" not in manifest["parts"] and "entities" not in manifest["counts"]


def test_bundle_v1_objects_import_as_atoms_with_the_same_ids(kb, store, docs):
    src = Path(__file__).parent / "fixtures" / "bundle-v1-objects"
    project_id = json.loads((src / "entities.jsonl").read_text(encoding="utf-8").splitlines()[0])["id"]
    report = bundle.import_(kb, store, docs, src, agent=HUMAN, dry_run=False)
    assert report["complete"]
    assert kb.execute("SELECT kind FROM atom WHERE id = %s", (project_id,)).fetchone() == ("project",)
    assert kb.execute("SELECT schema_version FROM atom_current WHERE atom_id = %s", (project_id,)).fetchone() == (
        "amem.atom/1",)
```

  Match the real signatures of `bundle.export` and `bundle.import_` (`grep -n "^def export\|^def import_" amemo/bundle.py`).

- [ ] **Step 2: Implement.**
  - `FORMAT = "amem.bundle/2"` and `READABLE = ("amem.bundle/1", "amem.bundle/2")`. `_manifest` accepts `READABLE`.
  - `PARTS = ("atoms.jsonl", "links.jsonl", "objects.jsonl", "sources.jsonl", "concepts.jsonl")`. For `/1`, `PARTS_V1 = ("entities.jsonl", *PARTS)`.
  - `Selection.entity_classes` stays as a deprecated alias that is merged into `kinds`.
  - `_select`, `_closure`, `_containers`, `_part_tree`, `_links` work on `atom` and `src_atom/dst_atom`.
  - On import of `/1`, each `entities.jsonl` row passes through `_v1_entity_row(row)`. It returns the atom row shape: `kind = row["entity_class"]`. The revision payloads stay as they are, so `_check_hash` holds. History revisions keep `schema_version` `amem.entity/1`.
  - `_plan_record` writes them with `keep_ids`.
  - After the import commit, call `legacy_entities.upgrade(conn)`.
- [ ] **Step 3: Commit** with `feat(bundle)!: export amem.bundle/2; import amem.bundle/1 objects as atoms`.

### Task 14: Markdown export without «Объекты/»

**Files:**
- Modify: `amemo/notes_md.py`
- Modify: `tests/test_notes_md.py`

- [ ] **Step 1: Write the failing test**

```python
def test_object_is_an_ordinary_note_in_its_folder(kb, store, tmp_path):
    made = records.commit(kb, [Item("atom", {"kind": "project", "label": {"ru": "Альфа"}})], agent=MODEL)
    ref = f"atm:{made.revisions[0].record_id}"
    folders.move(kb, ref, "Проекты", agent=MODEL)
    out = tmp_path / "notes.zip"
    manifest = notes_md.export(kb, store=store, out=out, selection=bundle.Selection(refs=(ref,)), agent=MODEL,
                               with_files=False)
    names = zipfile.ZipFile(out).namelist()
    assert "Проекты/Альфа.md" in names and not [n for n in names if n.startswith(("Объекты/", "Objects/"))]
    text = zipfile.ZipFile(out).read("Проекты/Альфа.md").decode("utf-8")
    assert f"amemo_id: {ref}" in text and "kind: project" in text and "class:" not in text
    assert manifest["counts"] == {"notes": 1, "files": 0}
```

- [ ] **Step 2: Implement.**
  - `DIRS = {"ru": "Источники", "en": "Sources"}`, and `sources_dir = DIRS[lang]`.
  - `atoms = bundle.gather(conn, selection)` returns atoms only after Task 13. Drop the `entities` loops.
  - `folder = folder_of.get(rid) or ""`.
  - `meta = {"amemo_id": f"atm:{rid}", "kind": row["code"], …}`.
  - `text = _text(p.get("body"), lang) or _text(p.get("description"), lang)` stays.
  - `counts = {"notes": 0, "files": …}`.
  - Update the module docstring: «Каждая запись — в своей папке; объект — такая же заметка».

  Import keeps skipping files with a `class` header (exports of 0.1.0a13).
- [ ] **Step 3: Commit** with `feat(notes)!: export objects as ordinary notes in their folders`.

### Task 15: Remove `Entity` from the schema; sweep tests and tools

**Files:**
- Modify: `amemo/schema/amemo_v1.yaml` (delete `EntityPayload`, `Entity`; `TemplateTarget` keeps `entity` for stored templates with the description «устарело: читается как atom»), then `python tools/gen_schema.py`
- Modify: `amemo/backup.py` (no further change; Task 5 already counts the old tables until 0029)
- Modify: `tests/test_backup_restore.py`, `tests/test_canon.py`, `tests/test_model_v1*.py`, and every test in `grep -rl 'Item("entity"\|"entity_class"\|ent:' tests`
- Modify: `tools/seed_sample.py`, `tools/seed_sample_en.py`, `tools/seed_map_benchmark.py`, `tools/sample-pack/meteo/*` (leave as is: it loads through the compatibility path, which Task 8's test covers), `tools/readme_agent_session.py`
- Modify: `tests/fake_agents/*`, `tests/fixtures/*` that contain `ent:` refs written by the service (not the v1 bundle fixture)

- [ ] **Step 1: Restore test of a pre-0029 dump.** Add to `tests/test_backup_restore.py`:

```python
def test_dump_taken_before_0029_restores_and_migrates(pgdb, tmp_path, migrations_before):
    import legacy_vault as v
    dsn = pgdb()
    with psycopg.connect(dsn, autocommit=True) as conn:
        with migrations_before("0029_objects_as_atoms.sql"):
            db.migrate(conn)
            v.base(conn)
            rid, _ = v.record(conn, "entity", "project", {"label": {"ru": "Альфа"}})
            made = backup.create(dsn, tmp_path / "backups", keep=None)
    target = pgdb()
    backup.restore(made["manifest"], target)          # counts compared on the 0028 schema: entity is counted
    with psycopg.connect(target, autocommit=True) as conn:
        db.prepare(conn)
        assert conn.execute("SELECT kind FROM atom WHERE id = %s", (rid,)).fetchone() == ("project",)
```

  Use the real names of the returned manifest path and of `backup.restore`'s arguments: `grep -n "^def create\|^def restore" amemo/backup.py`.

- [ ] **Step 2: Sweep the tests.** In each test, `Item("entity", {"entity_class": C, …})` → `Item("atom", {"kind": C, …})`. Expected refs become `atm:`.

  Tests that assert entity-only behaviour change to the new rule:

  - `same_as` suggestion → `merge`;
  - «a card is built only for an entity» → card of any atom;
  - `target=entity` filters → kinds of family object.

  Keep the tests of deprecated aliases (`Item("entity")` converts, `target=entity` filters) as explicit compatibility tests.
- [ ] **Step 3: Sweep the tools.** `tools/seed_sample.py` and `tools/seed_sample_en.py` create objects with `{"target": "atom", "payload": {"kind": "<class>", …}}`. `tools/readme_agent_session.py` expects `atm:`.
- [ ] **Step 4: Commit** with `refactor(schema)!: drop the entity record from the schema` and `test: objects are atoms across the suite`.

- [ ] **Phase 2 gate:** push. `ci/test` must be green, including the `Restore tests ran on PostgreSQL 18` step. `ci/windows` and `ci/docker` must also be green. `web/web` must stay green on the unchanged UI, because the HTTP aliases still serve `/entities/{ref}/card` and accept `ent:`. `web/web-service` must be green: its e2e on the «метеостанция» sample exercises the migrated objects.

---

## Phase 3 — HTTP and MCP surface

### Task 16: HTTP v1 — the property view and deprecations

**Files:**
- Modify: `docs/api/http-v1.openapi.yaml`, then copy it to `amemo/service/http-v1.openapi.yaml`
- Modify: `amemo/service/http_v1.py`, `amemo/api.py`
- Modify: `tests/test_service_read.py` (or the service test that covers `getCard`: `grep -ln "entities/.*card" tests`)

- [ ] **Step 1: Write the failing test**

```python
def test_properties_route_and_deprecated_card_alias(serve, kb):
    rid = records.commit(kb, [Item("atom", {"kind": "artifact", "label": {"ru": "МС-1"}})],
                         agent=MODEL).revisions[0].record_id
    client = serve()
    new = client.get(f"/api/v1/records/atm:{rid}/properties")
    assert new.status_code == 200 and new.json()["format"] == "amem.card/2"
    old = client.get(f"/api/v1/entities/ent:{rid}/card")
    assert old.status_code == 200 and old.json()["format"] == "amem.card/1"
    assert old.headers["Deprecation"] == "true" and "Sunset" in old.headers
    found = client.get("/api/v1/records", params={"target": "entity"})
    assert found.headers["Deprecation"] == "true"
    assert {i["ref"] for i in found.json()["items"]} == {f"atm:{rid}"}
```

  Adjust the base path (`API`) and the auth helper to those used by the neighbouring service tests.

- [ ] **Step 2: Contract.**
  - Add `/records/{ref}/properties` (`operationId: getProperties`, schema `PropertyCard` = `Card` with `record` instead of `entity`, `format: { const: amem.card/2 }`).
  - Mark `/entities/{ref}/card` `deprecated: true` and add the response headers `Deprecation` and `Sunset`.
  - On `target`, `entity_class` and the `EntityClass` parameter, set `deprecated: true` and add the description «Устарело (до 0.3.0): виды семьи object / то же, что kind».
  - In `RecordSummary.target`, document that the value is always `atom`.
  - In `SubmitProposal.target`, document that `entity` is converted.
- [ ] **Step 3: Service.**
  - In `http_v1.py`, add `Route(f"{API}/records/{{ref}}/properties", get_properties, methods=["GET"])`.
  - `get_card` returns `profile.as_card_v1(...)` with `headers={"Deprecation": "true", "Sunset": SUNSET}`, where `SUNSET = "Wed, 01 Apr 2027 00:00:00 GMT"` (the planned 0.3.0 date in `docs/`; if there is none, the owner sets it in review).
  - Every handler that receives `target=entity` or `entity_class` adds the same headers.
- [ ] **Step 4: Commit** with `feat(api): property view route; deprecate entity aliases until 0.3.0`.

### Task 17: MCP tools and agent texts

**Files:**
- Modify: `amemo/service/mcp.py` (`amemo_card`, `amemo_vocab`, `amemo_submit` descriptions and behaviour, `_hint` texts at line ~79)
- Modify: `amemo/packs/core/skills/amemo-answer/SKILL.md`, `amemo/packs/core/skills/amemo-link-review/SKILL.md`, `amemo/agents/plugin/agents/ingester.md`, `amemo/agents/hooks.py` (line ~111 text), `amemo/agents/chat.py`, `amemo/agents/cowork.py`, `amemo/agents/install.py`, `amemo/agents/platforms.py`, `tools/orca-plugin/src/workflows.ts`
- Modify: `tests/test_mcp.py`

- [ ] **Step 1: Write the failing test**

```python
async def test_card_tool_takes_any_atom_and_vocab_keeps_entity_class(mcp_session, kb):
    rid = records.commit(kb, [Item("atom", {"kind": "artifact", "label": {"ru": "МС-1"}})],
                         agent=MODEL).revisions[0].record_id
    card = await mcp_session.call("amemo_card", {"ref": f"atm:{rid}"})
    assert card["format"] == "amem.card/2"
    vocab = await mcp_session.call("amemo_vocab", {"scheme": "entity_class"})
    assert "artifact" in {e["code"] for e in vocab["items"]} and vocab.get("deprecated") is True
```

  Use the session helper that `tests/test_mcp.py` already uses.

- [ ] **Step 2: Implement.**
  - `amemo_card` description: «Свойства записи по профилю её вида (amem.card/2). / Property view of a record.».
  - `ref` accepts `atm:/ent:`.
  - `amemo_vocab("entity_class")` returns the kinds of family `object` with `deprecated: true`.
  - `amemo_submit` converts `target: "entity"` (already done by `check`) and keeps the warning in the result.
  - Replace «atm: or ent: references» with «atm: references (ent: still resolves)» in every text listed above.
- [ ] **Step 3: Commit** with `feat(mcp): property view of any atom; entity_class vocabulary deprecated`.

- [ ] **Phase 3 gate:** push. `ci/test` must be green. `web/web` (`api:check` regenerates `web/src/api/schema.d.ts`) will be red until Task 18 updates the types, so do Task 18's Step 1 in the same push.

---

## Phase 4 — Web UI

### Task 18: Types, links and the `/entity` redirect

**Files:**
- Regenerate: `web/src/api/schema.d.ts` (`npm run api:types` in `web/`)
- Create: `web/src/features/record/ref.ts`, `web/src/features/record/ref.test.ts`
- Modify: `web/src/routes/entity/$ref.tsx`, `web/src/features/records/RecordList.tsx` (`recordPath`), `web/src/features/record/Body.tsx`, `web/src/api/queries/index.ts` (`card` → `/records/{ref}/properties`), `web/src/mocks/handlers*.ts` and `web/src/mocks/fixtures/*.json` (refs `ent:` → `atm:`, `kind_or_class` values unchanged)

- [ ] **Step 1: Write the failing test**

```ts
// web/src/features/record/ref.test.ts
import { atomRef, recordPath } from "./ref";

test("ent: is the same address as atm:", () => {
  expect(atomRef("ent:0193b7c2-5e1a-7d40-9f2e-000000000003")).toBe("atm:0193b7c2-5e1a-7d40-9f2e-000000000003");
  expect(atomRef("ent:sp20_13330")).toBe("atm:sp20_13330");
  expect(atomRef("atm:x")).toBe("atm:x");
});

test("every record opens on the atom page", () => {
  expect(recordPath("ent:abc")).toEqual({ to: "/atom/$ref", params: { ref: "atm:abc" } });
  expect(recordPath("atm:abc")).toEqual({ to: "/atom/$ref", params: { ref: "atm:abc" } });
});
```

- [ ] **Step 2: Implement.**

```ts
// web/src/features/record/ref.ts
/** ent: — постоянный псевдоним atm: (спецификация objects-as-atoms, разд. 2.4). */
export function atomRef(ref: string): string {
  return ref.startsWith("ent:") ? `atm:${ref.slice(4)}` : ref;
}

export function recordPath(ref: string) {
  return { to: "/atom/$ref", params: { ref: atomRef(ref) } } as const;
}
```

```tsx
// web/src/routes/entity/$ref.tsx
import { createFileRoute, redirect } from "@tanstack/react-router";
import { atomRef } from "../../features/record/ref";

export const Route = createFileRoute("/entity/$ref")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/atom/$ref", params: { ref: atomRef(params.ref) }, replace: true });
  },
});
```

  `RecordList.tsx` re-exports `recordPath` from `../record/ref`. Replace every other `"/entity/$ref"` link (`grep -rn '"/entity/\$ref"' web/src --include=*.tsx | grep -v routeTree`) with `recordPath(ref)`. `routeTree.gen.ts` is regenerated by the router plugin during `npm run build`/`typecheck`.
- [ ] **Step 3: Commit** with `feat(web): open every record on the atom page; /entity redirects`.

### Task 19: «Свойства» and «Упоминания» on the record page

**Files:**
- Create: `web/src/features/record/PropertyView.tsx`, `web/src/features/record/PropertyView.test.tsx`
- Move: `web/src/features/card/CardTable.tsx`, `Notes.tsx`, `card.ts`, `card.test.ts`, `card.css` → `web/src/features/record/properties/` (keep the components; rename `entityRef` props to `recordRef`)
- Delete: `web/src/features/card/CardPage.tsx`, `CardPage.test.tsx` (its assertions move to `PropertyView.test.tsx`)
- Modify: `web/src/features/record/RecordPage.tsx` (render `<PropertyView recordRef={ref} />` after the body; add the «Упоминания» tab from `CardPage`'s `Atoms` when `q.about(ref)` is non-empty; drop `view.target === "entity"`, `entity_class` fallbacks and `q.vocab("entity_class")`)
- Modify: `web/src/features/record/Properties.tsx` (`p.kind ?? p.entity_class` → `p.kind`)

- [ ] **Step 1: Write the failing test** (port the existing card fixture: the msw handler for `/records/{ref}/properties` returns the old `/entities/{ref}/card` fixture with `format: "amem.card/2"` and `record` instead of `entity`)

```tsx
// web/src/features/record/PropertyView.test.tsx
import { screen, within } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { PropertyView } from "./PropertyView";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const NOTE = "atm:0193b7c2-5e1a-7d40-9f2e-000000000010";

test("a kind with a profile shows its properties", async () => {
  await renderWithApp(<PropertyView recordRef={A3} />, `/atom/${A3}`);
  const region = await screen.findByRole("region", { name: "Свойства" });
  const line = "Известно 2 из 7. 1 расхождение, 1 открытый вопрос, нет 1 обязательного поля.";
  expect(within(region).getByText(line)).toBeInTheDocument();
  expect(within(region).getByRole("region", { name: "Измерение" })).toBeInTheDocument();
});

test("a kind without a profile and without values shows nothing", async () => {
  const { container } = await renderWithApp(<PropertyView recordRef={NOTE} />, `/atom/${NOTE}`);
  await screen.findByTestId("property-view-empty");
  expect(container.querySelector("[role=region]")).toBeNull();
});
```

  Add the `NOTE` fixture to the handler: `{format: "amem.card/2", record: {ref: NOTE, label: "…"}, profile: null, fields: [], extra: [], summary: {known: 0, total: 0}, ancestors: []}`.

- [ ] **Step 2: Implement `PropertyView`.** It queries `q.card(recordRef)`.
  - With no `profile` and no `extra`, it renders `<span data-testid="property-view-empty" hidden />`.
  - Otherwise it renders `<section aria-label={t("record.properties")}>` with the summary line, the grouped `CardTable` and `Notes`, taken from `CardPage` without the page chrome (heading, path).

  The path «О чём» (`ancestors`) moves into `RecordPage`'s header next to the folder. Add `record.properties` to `web/src/i18n/ru.json` («Свойства») and `en.json` («Properties»).
- [ ] **Step 3: Commit** with `feat(web): property view and mentions on the record page`.

### Task 20: Create an object as an atom of a kind

**Files:**
- Delete: `web/src/features/write/CreateObject.tsx`
- Modify: `web/src/features/write/fields.tsx` (`NamedObject` and the `object` field type)
- Modify: `web/src/features/write/KindPicker.tsx` (prop `kinds?: string[]` to limit the list; a `family` filter)
- Create: `web/src/features/write/NamedObject.test.tsx`

- [ ] **Step 1: Write the failing test**

```tsx
// web/src/features/write/NamedObject.test.tsx
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "../../mocks/server";
import { renderWithApp } from "../../test/render";
import { NamedObject } from "./fields";

test("«создать» makes an atom of the chosen object kind", async () => {
  let sent: unknown;
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ records: [{ ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000aa" }], queued: [] });
    }),
  );
  const picked: string[] = [];
  await renderWithApp(
    <NamedObject field={{ path: "about", type: "object", accepts: { kinds: ["project"] } }}
                 value={[]} onChange={(refs) => picked.push(...refs)} />,
  );
  await userEvent.type(screen.getByRole("combobox"), "Альфа");
  await userEvent.click(await screen.findByRole("button", { name: /Создать/ }));
  await userEvent.click(await screen.findByRole("radio", { name: /Проект/ }));
  await userEvent.click(screen.getByRole("button", { name: "Создать" }));
  await waitFor(() => expect(picked).toEqual(["atm:0193b7c2-5e1a-7d40-9f2e-0000000000aa"]));
  expect(sent).toEqual({ proposals: [{ target: "atom", payload: { kind: "project", label: { ru: "Альфа" } } }] });
});
```

  Match the real props of `NamedObject` and the import path of the msw `server` (`grep -rn "export const server" web/src/mocks`). If the button labels differ, use the i18n strings from `web/src/i18n/ru.json`.

- [ ] **Step 2: Implement.**
  - In `fields.tsx`, the `object` type searches every record (`target` is no longer sent to `/suggest`).
  - The allowed kinds are `f.accepts?.kinds ?? f.accepts?.entity_classes`. With neither, the kinds with `family === "object"` from `q.vocab("kind")` are used.
  - «Создать» opens `KindPicker` limited to those kinds and posts `{target: "atom", payload: {kind, label}}`.
  - The person-only write check (`session.can_write && agent.startsWith("person:")`) stays, because `basis` is not set.
  - Delete `CreateObject.tsx` and its strings `edit.object_*` that are no longer used (`npm run lint` reports unused i18n keys if the project checks them; otherwise grep).
- [ ] **Step 3: Commit** with `feat(web): create an object as an atom of a preset kind`.

### Task 21: Families from the vocabulary only; lists without the atom/entity split

**Files:**
- Modify: `web/src/ui/families.ts`, `web/src/ui/families.test.ts`, `web/src/ui/useFamily.ts`, `web/src/ui/KindChip.tsx`
- Modify: `web/src/features/records/RecordFilters.tsx`, `RecordList.tsx`, `web/src/features/search/SearchResults.tsx`, `web/src/features/home/HomeSky.tsx`, `web/src/features/sky/{Sky,StarCard,layout}.tsx`, `web/src/features/kinds/KindDrawer.tsx`, `web/src/features/bundles/{ExportForm,ImportFlow}.tsx`, `web/src/features/review/{diff,groups,QueueList}.ts(x)`, `web/src/app/shell/{Folders,FolderMove,TopBar}.tsx`, `web/src/app/{core-plugin,plugin,desktopContextMenu}.ts`, `web/src/features/chat/*.ts(x)`, `web/src/features/maintenance/api.ts`, `web/src/setup/bridge.ts`

- [ ] **Step 1: Rewrite the family test**

```ts
// web/src/ui/families.test.ts
import { familyFrom } from "./families";

const kinds = [
  { code: "fact", family: "source" as const },
  { code: "note", family: "work" as const },
  { code: "project", family: "object" as const },
  { code: "lesson" },
];

test("the family comes from the kind vocabulary only", () => {
  expect(familyFrom(kinds, "fact")).toBe("source");
  expect(familyFrom(kinds, "project")).toBe("object");
  expect(familyFrom(kinds, "lesson")).toBe("work");
  expect(familyFrom(kinds, "unknown_kind")).toBe("work");
});

test("before the vocabulary arrives every kind is work", () => {
  expect(familyFrom(undefined, "project")).toBe("work");
});
```

- [ ] **Step 2: Implement.**

```ts
// web/src/ui/families.ts
export type Family = "source" | "work" | "object";

type KindEntry = { code: string; family?: Family | null };

/** Семья вида — только из словаря видов службы (VocabEntry.family): цвет на плашках и узлах карты.
 * Вид без family и вид, которого ещё нет в словаре, — «работа». */
export function familyFrom(kinds: KindEntry[] | undefined, kind: string): Family {
  return kinds?.find((k) => k.code === kind)?.family ?? "work";
}
```

  Remove `familyOf` and its callers. They pass the vocabulary from `useFamily`. Remove the «Атомы / Сущности» filter from `RecordFilters`, the `target` query param from list and search requests, and every `"entity"` branch reported by `grep -rn '"entity"\|entity_class\|ent:' web/src --include=*.ts --include=*.tsx | grep -v "test\|mocks\|schema.d.ts\|ref.ts"`, so the grep ends empty.
- [ ] **Step 3: Playwright.** Update `web/e2e/*.spec.ts` scenarios that open `/entity/…` or expect «Объекты» (`grep -rln "entity\|Объект" web/e2e`). They open the atom page and look for the «Свойства» region.
- [ ] **Step 4: Commit** with `refactor(web): families from the kind vocabulary; no atom/entity split in lists`.

- [ ] **Phase 4 gate:** push. `web/web` must be green (lint, `api:check`, typecheck, Vitest, build, chunks, size, e2e), and so must `web/web-service` and `ci/test`.

---

## Phase 5 — Documents

### Task 22: Replace the atom/entity requirement in the product spec

**Files:**
- Modify: `docs/superpowers/specs/2026-12-04-amemo-personal-memory-design.md` (line 41 and the counters in the acceptance table, line 83)
- Modify: `docs/superpowers/specs/2026-11-05-amemo-subproject-3c-ontology-profiles-bundles-design.md` (a note under the title)
- Modify: `README.md`, `README.ru.md`, `docs/install-agent.md` and any user doc that mentions «сущность»/`ent:`/«Объекты/» (`grep -rln "сущност\|ent:\|Объекты/" README* docs --include=*.md | grep -v "superpowers/plans\|superpowers/specs/2026-1[01]"`)

- [ ] **Step 1: Line 41.** Replace the sentence «Сущность («здание», «инструмент», «проект») объединяет упоминания именованного предмета. … Визуально и в поиске различать атом, сущность и файл-источник.» with:

  «Атом предустановленного вида («проект», «документ», «изделие», …) объединяет упоминания именованного предмета. Существующий можно выбрать, новый — создать из контекста. Визуально и в поиске различаются атом и файл-источник; вид атома различается цветом ([объект — вид атома](2026-12-08-amemo-objects-as-atoms-design.md)).»
- [ ] **Step 2: Line 83.** Replace «раздельные счётчики атомов/сущностей» with «счётчики по видам».
- [ ] **Step 3: 3c note.** Under the title of the 3c spec, add: «> С 0.1.0a14 профиль и карточка — у вида атома (`amem.card/2`), формат подборки — `amem.bundle/2`, классов сущностей нет: [объект — вид атома](2026-12-08-amemo-objects-as-atoms-design.md).»
- [ ] **Step 4: Release notes.** In the release notes source the project uses (`grep -rn "0.1.0a13" docs CHANGELOG* 2>/dev/null | head`), add the table from the design's section 4.4 and the note: «Обновление необратимо: откат — восстановление копии, снятой перед обновлением.»
- [ ] **Step 5: Commit** with `docs: objects are atoms of preset kinds`.

- [ ] **Final gate:** every job listed in the header must be green on the PR. Then the owner reviews the PR.
