# Several Local Crystals, Server Side — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** В одной базе — несколько локальных кристаллов: у каждого атома колонка `crystal`; основной кристалл — `base_id`; человек создаёт, переименовывает, переносит в кристалл и вливает кристаллы; поиск, похожие, список записей, карта и лента изменений принимают фильтр `crystal`; записи и подборки создаются в указанном кристалле или в основном.

**Architecture:** Миграция `0032_crystal.sql` — таблицы `crystal` и `crystal_log`, функция `amemo_main_crystal()` и колонка `atom.crystal` с ней по умолчанию. Модуль `amemo/crystals.py` — имя, основной кристалл, список, действия, подпись `{id, name}` для ответов. `records.commit(crystal=…)` кладёт новые записи в кристалл; `check.submit`, `api.submit`, `bundle.import_` передают его дальше. Фильтр `crystal` идёт тем же путём, что `author`: HTTP → `api` → `recipes`/`lookup` → SQL (`search._lexical_channel`, `search._vector`, `lookup._record_filters`, `recipes._overview_filtered`, `recipes.around_entity`, `recipes.what_changed`). HTTP — `/crystals…`, CLI — `amemo crystal …`. Инструменты MCP не меняются.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, pytest; web — только пересборка `web/src/api/schema.d.ts` (`openapi-typescript`). Спецификация: `docs/superpowers/specs/2026-12-13-amemo-crystals-design.md` (разделы «Данные», «Действия», «API», «Проверка»; «Интерфейс» и «Переименования» — не здесь).

**Тесты запускаются только в GitHub Actions** (`ci.yml`: ruff и pytest на PostgreSQL 18; `web.yml`: `api:check` и остальное). Шаг «проверить» каждой задачи — `git push` и `gh pr checks --watch`. Черновой PR: https://github.com/empty-complete/amemo/pull/166 (база — `feat/person-identity`, PR #164).

---

## Решения там, где спецификация оставила выбор

1. **Основной кристалл рождается там же, где `base_id`.** Миграция не выдаёт id (их выдаёт только `amemo/ids.py`). База, у которой `base_id` уже есть (любая база с данными), получает основной кристалл в самой миграции: его id — это уже выданный `base_id`, нового uuid не нужно; имя — `base_name`, обрезанное до 80 знаков, иначе «Основной». Новая база получает `base_id` в `db.prepare` после миграций, и в той же транзакции `crystals.ensure_main` создаёт кристалл с этим id. Пункт спецификации «если `base_id` ещё нет, миграция его записывает» поэтому выполняет `db.prepare`, а не SQL.
2. **Значение по умолчанию** — SQL-функция `amemo_main_crystal()` (имя по правилу 0013: функции базы — `amemo_*`), `STABLE`, читает `base_id` из `meta`. `ALTER TABLE atom ADD COLUMN crystal uuid NOT NULL DEFAULT amemo_main_crystal() REFERENCES crystal (id)` ставит основной кристалл всем существующим атомам и каждому новому атому, для которого кристалл не указан. `records._insert_record` пишет колонку только при явно указанном кристалле, поэтому код записи работает и на базе до 0032 (тесты обновления пишут данные новой версией кода на старой схеме).
3. **Триггеры `atom`.** Таблицу `atom` не охраняет ни один триггер (её `UPDATE` уже делают статус и папка; неизменяемы ревизии, а не строка записи), поэтому `UPDATE atom SET crystal` при переносе и вливании ничего не заменяет. `crystal_log` — только добавление: `UPDATE`/`DELETE` запрещает функция 0031 `amemo_changeset_person` (она пропускает только смену колонки `person`, иначе `ON UPDATE CASCADE` от `amemo identity adopt` упал бы), `TRUNCATE` — `amemo_forbid_change`.
4. **У `crystal` — CHECK UUIDv7**, как у каждой таблицы с id `uuid` (`tests/test_db.py::test_every_uuid_id_is_checked_for_uuid7`); `base_id` — UUIDv7 с 0004. Ещё два CHECK: `retired_at` и `merged_into` заданы вместе, кристалл не вливается в себя.
5. **Имя без учёта регистра проверяет Python** (`str.casefold` после NFC) под рекомендательной блокировкой имён `CRYSTALS_LOCK = 0x616D656D00000006`: `lower()` в базе зависит от локали кластера (в `C` он не знает кириллицы). Индекс `crystal_name ON crystal (lower(name)) WHERE retired_at IS NULL` из спецификации остаётся страховкой. Правила имени — как у имени базы: NFC, без пробелов по краям, 1–80 знаков, без управляющих и невидимых знаков.
6. **`crystal_log.person`** — `identity.for_changeset(conn, agent)` (у человека — он сам). `detail`: у `create` — `{name}`, у `rename` — `{from, to}`, у `merge` — `{atoms}`; у `move` — нет (`source` и `atom_id` — колонки). Создание основного кристалла строки журнала не пишет.
7. **Права.** Все действия — только человек (`person:`), как структура папок (`api._person_only`); модель получает 403 `forbidden`. Список кристаллов читает любой.
8. **Блокировки.** Вливание: строки обоих кристаллов `FOR UPDATE` по возрастанию id, затем атомы источника (`records._lock_many`). Перенос: кристалл-цель `FOR SHARE`, затем атомы. Создание записи с указанным кристаллом: кристалл `FOR SHARE` сразу после агента, до блокировок записей (иначе правка записи кристалла и его вливание встали бы в тупик). Так новая запись не ляжет в кристалл, который в этот миг вливают.
9. **Ответы действий.** `GET /crystals` → `{crystals: [Crystal]}` (основной первым, затем по имени); `POST /crystals` → 201 `Crystal`; `PATCH /crystals/{id}` → `Crystal`; `POST /crystals/{id}/atoms` → `{moved: [{ref, from, to, moved}], count}` (как перенос списком в папку; не больше 2000 ссылок); `POST /crystals/{id}/merge` → `{from, into: Crystal, atoms}`. Коды ошибок: `crystal_exists` 409, `crystal_retired` 409 (действие с влитым кристаллом или перенос в него), `crystal_main` 409 (вливание основного), `crystal_not_found` 404, `crystal_invalid` 422 (имя, id не UUID, вливание в себя); пустое или нестроковое поле тела — 400 `bad_request`.
10. **Фильтр.** `crystal=<uuid>` у `/search`, `/similar`, `/records`, `/graph`, `/changes`; пусто — все кристаллы; не UUID — 400; нет такого кристалла — 404 `crystal_not_found`; влитый кристалл — пустой ответ (в нём нет записей). В поиске и похожих — условие внутри каждого канала, до ранжирования и предела (как `author`). Карта: обзор отбирает узлы кристалла; окрестность записи не заходит в соседей другого кристалла (сама запись из `ref` показывается всегда — её попросили); рёбра — только между вернувшимися узлами, поэтому с фильтром ребро к атому другого кристалла не видно, без фильтра видно; `degree` по-прежнему считает все связи узла в базе. Лента: событие записи — если запись в кристалле; событие связи — если оба её конца в кристалле (то же правило, что на карте). История одной записи (`/records/{ref}/history`) фильтр не принимает.
11. **Поле `crystal: {id, name}`** — в `RecordSummary` (и в ответе переноса в папку, который отдаёт `RecordSummary`), `RecordView`, `SearchHit`, `GraphNode`. В контракте поле необязательное, служба отдаёт его всегда: обязательное поле поменяло бы типы веба, а интерфейс — отдельная часть. `amemo_get` в MCP отдаёт `RecordView` как есть, поэтому поле появится и там; параметры и описания инструментов MCP не меняются.
12. **Создание записи.** `POST /submit` принимает необязательный `crystal`; кристалл получают только новые записи пакета, правка существующей записи её не переносит. Повтор с `client_key` сравнивает и кристалл (он входит в отпечаток тела, только если задан: отпечатки прежних квитанций не меняются). Нет кристалла — 404, влитый — 409 `crystal_retired`, до проверки пакета.
13. **Подборки.** Экспорт кристалл не несёт (строки собирает `lookup.get`, колонки `crystal` в нём нет — тест это закрепляет). `POST /bundles/import` и `bundle.import_` принимают необязательный `crystal`: новые записи подборки ложатся в него, без него — в основной; запись, которая уже есть, остаётся в своём кристалле (как с папкой: импорт не двигает бывшую запись). Импорт заметок Markdown (`notes_md.import_`) идёт через `check.submit` и принимает тот же `crystal`.
14. **CLI:** `amemo crystal [list]`, `create NAME`, `rename ID NAME`, `move ID REF...` (ссылка или текст, как у `amemo folders move`), `merge ID --into ID`. Ошибки — через общую таблицу кодов (`CrystalError` → Problem → код выхода: 409 — 6, 404 — 4, 403 и 422 — 2).
15. **События переноса в ленте** (`crystal_log`) в `what_changed` не появляются: спецификация их не требует, а новый вид события поменял бы контракт `ChangeEvent` и веб.
16. **Одно имя у основного кристалла и базы** (решение владельца после первого отчёта). `crystals.set_main_name` под блокировкой имён пишет строку основного кристалла и `meta.base_name` в одной транзакции; его зовут `crystals.rename` основного кристалла (API, CLI `amemo crystal rename`) и `db.set_base_name` (`amemo base name`, `PATCH /base` идёт через `crystals.rename`, чтобы осталась строка журнала). Правило имени одно — `crystals.clean_name`: NFC, без пробелов по краям, 1–80 знаков, без невидимых знаков; предел имени базы поэтому снижен с 200 до 80 (колонка `crystal.name` уже ограничена 80 в 0032). Имя другого действующего кристалла — `crystal_exists` и для имени базы. База, у которой после 0032 имена разошлись, при старте не меняется: общим становится имя следующего переименования.

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/sql/0032_crystal.sql` (новый) | `crystal`, `amemo_main_crystal()`, основной кристалл базы с `base_id`, `atom.crystal`, `crystal_log` и его триггеры |
| `amemo/crystals.py` (новый) | имя, основной кристалл, список, `create`, `rename`, `move`, `merge`, подпись `of_records` |
| `amemo/db.py` | `prepare` зовёт `crystals.ensure_main` |
| `amemo/backup.py` | `crystal`, `crystal_log` в счётчиках с 0032 |
| `amemo/records.py` | `commit(crystal=…)`, `_lock_crystal`, `_insert_record` |
| `amemo/check/__init__.py` | `submit(crystal=…)` → `_write` → `records.commit` |
| `amemo/search.py`, `amemo/recipes.py`, `amemo/lookup.py` | фильтр `crystal`, поле `crystal` у сводки и узлов |
| `amemo/api.py` | `_crystal`, фильтр и поле в ответах, `submit`, `bundle_import`, действия `crystal_*` |
| `amemo/bundle.py`, `amemo/notes_md.py` | `import_(crystal=…)` |
| `amemo/service/http_v1.py`, `amemo/service/problems.py` | параметр, тела, маршруты `/crystals…`, коды ошибок |
| `amemo/cli/commands/crystals.py` (новый), `amemo/cli/commands/__init__.py` | `amemo crystal` |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | `Crystal`, `CrystalRef`, параметр `Crystal`, пути `/crystals…`, поля |
| `web/src/api/schema.d.ts` | пересобран `npm run api:types` |
| `tests/test_db.py`, `tests/test_sql_schema.py` | список миграций, функции, защищённые таблицы, перечни |
| `tests/test_crystals.py` (новый) | миграция, действия, создание в кристалле, фильтры, подборки |
| `tests/test_service_crystals.py` (новый) | HTTP по контракту и CLI |

---

### Task 1: Миграция `0032_crystal.sql` и основной кристалл

**Files:**
- Create: `amemo/sql/0032_crystal.sql`, `amemo/crystals.py` (основа), `tests/test_crystals.py`
- Modify: `amemo/db.py` (`prepare`), `amemo/backup.py` (`COUNTED_SINCE`), `tests/test_db.py`, `tests/test_sql_schema.py`

- [ ] **Step 1: Тесты базы.** `tests/test_db.py`: `"0032_crystal.sql"` — в конец `MIGRATIONS`; `"amemo_main_crystal"` — в множество `test_trigger_functions_are_renamed`; `"crystal_log"` — в `PROTECTED`; `_changeset_and_atom` зовёт `db.prepare(pg)` вместо `db.load_vocab(pg)` (атому нужен основной кристалл, а он рождается с `base_id`); новый тест:

```python
def test_crystal_log_changes_only_the_person(pg):
    """0032: журнал кристаллов — только добавление; меняется лишь person (ON UPDATE CASCADE из amemo identity adopt)."""
    db.prepare(pg)
    main = pg.execute("SELECT id FROM crystal").fetchone()[0]
    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
    first, second = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
    pg.execute("INSERT INTO crystal_log (agent, person, action, crystal) VALUES ('person:ann', %s, 'rename', %s)",
               (first, main))
    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))
    assert pg.execute("SELECT person FROM crystal_log").fetchone()[0] == second
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице crystal_log запрещено"):
        pg.execute("UPDATE crystal_log SET action = 'create'")
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице crystal_log запрещено"):
        pg.execute("DELETE FROM crystal_log")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO crystal (id, name) VALUES (%s, '  ')", (ids.uuid7(),))
```

`tests/test_sql_schema.py`: в `NOT_ENUM` — `("crystal_log", "action")` (вид действия журнала, своего перечисления LinkML нет).

- [ ] **Step 2: Тесты кристалла** `tests/test_crystals.py`:

```python
"""Несколько локальных кристаллов (спецификация 2026-12-13-amemo-crystals-design): основной кристалл, действия,
создание записей в кристалле, фильтр crystal на путях чтения, подборки — на PostgreSQL 18."""
import uuid

import pytest

from amemo import crystals, db, records
from amemo.records import Item

PERSON = "person:ann"
MODEL = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(kb, label, **kw) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}}
    done = records.commit(kb, [Item("atom", payload)], agent=MODEL, **kw)
    return f"atm:{done.revisions[0].record_id}"


def crystal_of(kb, ref) -> uuid.UUID:
    return kb.execute("SELECT crystal FROM atom WHERE id = %s", (ref[4:],)).fetchone()[0]


def base_id(kb) -> uuid.UUID:
    return uuid.UUID(kb.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0])


def snapshot(kb) -> tuple:
    return (kb.execute("SELECT * FROM crystal ORDER BY id").fetchall(),
            kb.execute("SELECT id, crystal FROM atom ORDER BY id").fetchall(),
            kb.execute("SELECT count(*) FROM crystal_log").fetchone())


# --- основной кристалл ---

def test_new_base_has_one_main_crystal(kb):
    assert kb.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (base_id(kb), "Основной", None, None)]
    assert crystals.main_id(kb) == base_id(kb)
    assert crystal_of(kb, atom(kb, "Анкер М10")) == base_id(kb)          # без кристалла — в основной
    before = snapshot(kb)
    db.prepare(kb)
    assert snapshot(kb) == before


def test_upgrade_puts_every_atom_into_the_main_crystal(pg, migrations_before):
    """База на 0031 с записями и именем: один основной кристалл с id = base_id и этим именем, все атомы в нём;
    повторная подготовка ничего не меняет."""
    with migrations_before("0032_crystal.sql") as pending:
        db.prepare(pg)
        db.set_base_name(pg, "Мастерская")
        refs = [atom(pg, "Ветер"), atom(pg, "Снег")]
    assert db.prepare(pg) == pending == ["0032_crystal.sql"]
    main = base_id(pg)
    assert pg.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (main, "Мастерская", None, None)]
    assert {crystal_of(pg, ref) for ref in refs} == {main}
    before = snapshot(pg)
    assert db.prepare(pg) == []
    assert snapshot(pg) == before
```

- [ ] **Step 3: Миграция** `amemo/sql/0032_crystal.sql`:

```sql
-- Несколько локальных кристаллов (спецификация 2026-12-13-amemo-crystals-design, раздел «Данные»).
-- Кристалл — пометка записи, а не отдельная база: колонка atom.crystal. Основной кристалл — id = base_id из meta.
-- База, у которой base_id уже есть, получает основной кристалл здесь (имя — base_name, иначе «Основной»); новая
-- база — в db.prepare (amemo.crystals.ensure_main), в той же транзакции, где рождается её base_id: id выдаёт
-- только amemo/ids.py. Атом без указанного кристалла попадает в основной — значение по умолчанию.
CREATE TABLE crystal (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    name        text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 80),
    created_at  timestamptz NOT NULL DEFAULT now(),
    retired_at  timestamptz,
    merged_into uuid REFERENCES crystal (id),
    CHECK ((retired_at IS NULL) = (merged_into IS NULL)),
    CHECK (merged_into IS DISTINCT FROM id)
);
-- имя среди действующих не повторяется; без учёта регистра его сверяет amemo.crystals (lower() зависит от локали
-- кластера), индекс — страховка
CREATE UNIQUE INDEX crystal_name ON crystal (lower(name)) WHERE retired_at IS NULL;

CREATE FUNCTION amemo_main_crystal() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT (value #>> '{}')::uuid FROM meta WHERE key = 'base_id' $$;

INSERT INTO crystal (id, name)
SELECT (m.value #>> '{}')::uuid, coalesce(nullif(btrim(left(n.value #>> '{}', 80)), ''), 'Основной')
FROM meta m LEFT JOIN meta n ON n.key = 'base_name'
WHERE m.key = 'base_id';

ALTER TABLE atom ADD COLUMN crystal uuid NOT NULL DEFAULT amemo_main_crystal() REFERENCES crystal (id);
CREATE INDEX atom_crystal ON atom (crystal);

-- Журнал действий с кристаллами: только добавление, как folder_log. move — по строке на атом (source — откуда),
-- merge — одна строка (crystal — куда, source — влитый кристалл).
CREATE TABLE crystal_log (
    id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at       timestamptz NOT NULL DEFAULT now(),
    agent    text NOT NULL REFERENCES agent (id),
    person   uuid REFERENCES person (uid) ON UPDATE CASCADE,
    action   text NOT NULL CHECK (action IN ('create', 'rename', 'move', 'merge')),
    crystal  uuid NOT NULL REFERENCES crystal (id),
    source   uuid REFERENCES crystal (id),
    atom_id  uuid REFERENCES atom (id),
    detail   jsonb
);
CREATE INDEX crystal_log_crystal ON crystal_log (crystal, at);
CREATE INDEX crystal_log_atom ON crystal_log (atom_id) WHERE atom_id IS NOT NULL;

-- меняется только person (ON UPDATE CASCADE, когда amemo identity adopt меняет uid) — функция 0031
CREATE TRIGGER crystal_log_immutable BEFORE UPDATE OR DELETE ON crystal_log
    FOR EACH ROW EXECUTE FUNCTION amemo_changeset_person();
CREATE TRIGGER crystal_log_no_truncate BEFORE TRUNCATE ON crystal_log
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();
```

- [ ] **Step 4: `amemo/crystals.py`** — модуль с описанием (решения 1–8), `MAIN_NAME = "Основной"`, `NAME_MAX = 80`, `CrystalError(code)`, `main_id`, `ensure_main`:

```python
def main_id(conn: psycopg.Connection) -> uuid.UUID | None:
    """id основного кристалла — base_id базы; None — у базы ещё нет base_id."""
    row = conn.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()
    return uuid.UUID(row[0]) if row else None


def ensure_main(conn: psycopg.Connection) -> None:
    """Основной кристалл базы, у которой base_id появился после миграции 0032 (новая база, db.prepare). Уже есть
    или база ещё до 0032 — ничего. Строки журнала нет: кристалл создал не человек."""
    if conn.execute("SELECT to_regclass('crystal')").fetchone()[0] is None:
        return
    conn.execute(
        "INSERT INTO crystal (id, name) SELECT (m.value #>> '{}')::uuid, "
        "coalesce(nullif(btrim(left(n.value #>> '{}', %(max)s)), ''), %(name)s) "
        "FROM meta m LEFT JOIN meta n ON n.key = 'base_name' WHERE m.key = 'base_id' "
        "ON CONFLICT (id) DO NOTHING", {"max": NAME_MAX, "name": MAIN_NAME})
```

- [ ] **Step 5: `db.prepare`.** В транзакции рождения `base_id`, после `folders.seed_defaults`, — `crystals.ensure_main(conn)` (локальный импорт, как `legacy_entities`); описание модуля называет шаг. `amemo/backup.py`: `COUNTED_SINCE["0032_crystal.sql"] = ("crystal", "crystal_log")`.

- [ ] **Step 6: Коммит и CI** — `feat(crystals): add the crystal table, the main crystal and atom.crystal`; `git push && gh pr checks 166 --watch`.

---

### Task 2: Действия с кристаллами (`amemo/crystals.py`)

**Files:**
- Modify: `amemo/crystals.py`, `tests/test_crystals.py`

- [ ] **Step 1: Тесты** (`tests/test_crystals.py`):

```python
def log(kb) -> list[tuple]:
    return kb.execute("SELECT action, agent, crystal, source, atom_id, detail FROM crystal_log ORDER BY id").fetchall()


def test_create_and_rename(kb):
    made = crystals.create(kb, "  Работа ", agent=PERSON)
    assert made["name"] == "Работа" and made["main"] is False and made["atoms"] == 0
    work = uuid.UUID(made["id"])
    assert work.version == 7
    with pytest.raises(crystals.CrystalError) as e:
        crystals.create(kb, "РАБОТА", agent=PERSON)                       # без учёта регистра, и в кириллице
    assert e.value.code == "exists"
    assert crystals.rename(kb, work, "Работа и дом", agent=PERSON)["name"] == "Работа и дом"
    main = crystals.rename(kb, crystals.main_id(kb), "Личное", agent=PERSON)          # основной — тоже
    assert main["main"] is True and main["name"] == "Личное"
    with pytest.raises(crystals.CrystalError) as e:
        crystals.rename(kb, work, "личное", agent=PERSON)
    assert e.value.code == "exists"
    for bad in ("", "   ", "a" * 81, "a​b", 5):
        with pytest.raises(crystals.CrystalError) as e:
            crystals.create(kb, bad, agent=PERSON)
        assert e.value.code == "invalid"
    person = kb.execute("SELECT uid FROM person WHERE agent = %s", (PERSON,)).fetchone()[0]
    assert kb.execute("SELECT DISTINCT person FROM crystal_log").fetchall() == [(person,)]
    assert [(row[0], row[5]) for row in log(kb)] == [
        ("create", {"name": "Работа"}), ("rename", {"from": "Работа", "to": "Работа и дом"}),
        ("rename", {"from": "Основной", "to": "Личное"})]
    assert [c["name"] for c in crystals.listing(kb)] == ["Личное", "Работа и дом"]        # основной первым


def test_move_atoms_logs_a_row_per_moved_atom(kb):
    a, b = atom(kb, "Анкер М10"), atom(kb, "Анкер М12")
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    moved = crystals.move(kb, work, [a, b, a], agent=PERSON)
    assert [(m["ref"], m["moved"]) for m in moved] == [(a, True), (b, True)]
    assert {crystal_of(kb, a), crystal_of(kb, b)} == {work}
    assert crystals.move(kb, work, [a], agent=PERSON)[0]["moved"] is False          # уже там — без строки журнала
    main = crystals.main_id(kb)
    assert [row[:5] for row in log(kb)[1:]] == [("move", PERSON, work, main, uuid.UUID(r[4:])) for r in sorted([a, b])]
    assert crystals.get(kb, work)["atoms"] == 2


def test_merge_moves_every_atom_and_retires_the_source(kb):
    a, b = atom(kb, "Анкер М10"), atom(kb, "Анкер М12")
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.move(kb, work, [a, b], agent=PERSON)
    done = crystals.merge(kb, work, home, agent=PERSON)
    assert done["from"] == str(work) and done["into"]["id"] == str(home) and done["atoms"] == 2
    assert {crystal_of(kb, a), crystal_of(kb, b)} == {home}
    retired, into = kb.execute("SELECT retired_at, merged_into FROM crystal WHERE id = %s", (work,)).fetchone()
    assert retired is not None and into == home
    rows = log(kb)
    assert [r[0] for r in rows[-3:]] == ["move", "move", "merge"]
    assert rows[-1][2:4] == (home, work) and rows[-1][5] == {"atoms": 2}
    assert [c["name"] for c in crystals.listing(kb)] == ["Основной", "Дом"]
    assert crystals.create(kb, "Работа", agent=PERSON)["name"] == "Работа"      # имя влитого свободно


def test_refusals(kb):
    a = atom(kb, "Анкер М10")
    main = crystals.main_id(kb)
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.merge(kb, work, home, agent=PERSON)

    def code(call) -> str:
        with pytest.raises(crystals.CrystalError) as e:
            call()
        return e.value.code

    assert code(lambda: crystals.merge(kb, main, home, agent=PERSON)) == "main"
    assert code(lambda: crystals.move(kb, work, [a], agent=PERSON)) == "retired"          # в закрытый
    assert code(lambda: crystals.merge(kb, home, work, agent=PERSON)) == "retired"
    assert code(lambda: crystals.rename(kb, work, "Снова", agent=PERSON)) == "retired"
    assert code(lambda: crystals.merge(kb, home, home, agent=PERSON)) == "invalid"
    assert code(lambda: crystals.rename(kb, "not-a-uuid", "X", agent=PERSON)) == "invalid"
    assert code(lambda: crystals.get(kb, uuid.uuid4())) == "not_found"
    assert crystal_of(kb, a) == main
```

- [ ] **Step 2: Код** — в `amemo/crystals.py`:

```python
CRYSTALS_LOCK = 0x616D656D00000006  # ключ pg_advisory_xact_lock имён кристаллов: «amemo» + 6


def check_name(name) -> str:
    """Имя кристалла: NFC, без пробелов по краям, 1–80 знаков, без управляющих и невидимых знаков (как имя базы)."""
    if not isinstance(name, str):
        raise CrystalError(f"crystal name {name!r}: a string is required", code="invalid")
    value = unicodedata.normalize("NFC", name).strip()
    if not value:
        raise CrystalError("crystal name: empty", code="invalid")
    if len(value) > NAME_MAX:
        raise CrystalError(f"crystal name: {len(value)} characters, up to {NAME_MAX} are allowed", code="invalid")
    bad = next((ch for ch in value if ch not in folders._ALLOWED and unicodedata.category(ch) in folders._FORBIDDEN),
               None)
    if bad is not None:
        raise CrystalError(f"crystal name: an invisible or control character U+{ord(bad):04X}", code="invalid")
    return value


def as_id(value, what: str = "crystal") -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    if isinstance(value, str):
        try:
            return uuid.UUID(value.strip())
        except ValueError:
            pass
    raise CrystalError(f"{what} {value!r}: the UUID of a crystal is required", code="invalid")


_VIEW = ("SELECT c.id, c.name, c.created_at, c.id = amemo_main_crystal() AS main, "
         "(SELECT count(*) FROM atom a WHERE a.crystal = c.id) AS atoms FROM crystal c")


def _view(row) -> dict:
    crystal_id, name, created_at, main, atoms = row
    return {"id": str(crystal_id), "name": name, "main": bool(main), "atoms": atoms,
            "created_at": created_at.isoformat()}


def listing(conn) -> list[dict]:
    """Действующие кристаллы: основной первым, затем по имени."""
    rows = conn.execute(_VIEW + " WHERE c.retired_at IS NULL ORDER BY main DESC, lower(c.name), c.id").fetchall()
    return [_view(row) for row in rows]


def get(conn, crystal_id) -> dict:
    row = conn.execute(_VIEW + " WHERE c.id = %s", (as_id(crystal_id),)).fetchone()
    if row is None:
        raise CrystalError(f"no crystal {crystal_id}", code="not_found")
    return _view(row)


def require_active(conn, crystal_id, *, lock: str = "") -> str:
    """Имя действующего кристалла; нет — not_found, влит — retired. lock — FOR SHARE / FOR UPDATE строки."""
    row = conn.execute(f"SELECT name, retired_at, merged_into FROM crystal WHERE id = %s {lock}",
                       (crystal_id,)).fetchone()
    if row is None:
        raise CrystalError(f"no crystal {crystal_id}", code="not_found")
    if row[1] is not None:
        raise CrystalError(f"the crystal {row[0]!r} was merged into {row[2]} — it takes no records", code="retired")
    return row[0]


def _actor(conn, agent: str) -> uuid.UUID | None:
    records._ensure_agent(conn, agent)
    return identity.for_changeset(conn, agent)


def _free(conn, name: str, *, but: uuid.UUID | None = None) -> None:
    """Имя не занято другим действующим кристаллом (без учёта регистра); под CRYSTALS_LOCK."""
    key = name.casefold()
    for other_id, other in conn.execute("SELECT id, name FROM crystal WHERE retired_at IS NULL").fetchall():
        if other_id != but and other.casefold() == key:
            raise CrystalError(f"a crystal named {other!r} already exists", code="exists")


def _log(conn, action: str, *, agent: str, person, crystal, at, source=None, atom_id=None, detail=None) -> None:
    conn.execute("INSERT INTO crystal_log (at, agent, person, action, crystal, source, atom_id, detail) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                 (at, agent, person, action, crystal, source, atom_id, Jsonb(detail) if detail is not None else None))


def _log_moves(conn, moves: list[tuple[uuid.UUID, uuid.UUID]], *, agent, person, crystal, at) -> None:
    """По строке move на атом одним запросом: moves — (атом, откуда), по возрастанию id атома."""
    conn.execute("INSERT INTO crystal_log (at, agent, person, action, crystal, source, atom_id) "
                 "SELECT %s, %s, %s, 'move', %s, u.source, u.atom "
                 "FROM unnest(%s::uuid[], %s::uuid[]) WITH ORDINALITY AS u(atom, source, n) ORDER BY u.n",
                 (at, agent, person, crystal, [a for a, _ in moves], [s for _, s in moves]))


def create(conn, name, *, agent: str) -> dict:
    records._require_autocommit(conn)
    name = check_name(name)
    with conn.transaction():
        person = _actor(conn, agent)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
        _free(conn, name)
        crystal_id, at = uuid7(), _now()
        conn.execute("INSERT INTO crystal (id, name, created_at) VALUES (%s, %s, %s)", (crystal_id, name, at))
        _log(conn, "create", agent=agent, person=person, crystal=crystal_id, at=at, detail={"name": name})
    return get(conn, crystal_id)


def rename(conn, crystal_id, name, *, agent: str) -> dict:
    records._require_autocommit(conn)
    crystal_id, name = as_id(crystal_id), check_name(name)
    with conn.transaction():
        person = _actor(conn, agent)
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (CRYSTALS_LOCK,))
        old = require_active(conn, crystal_id, lock="FOR UPDATE")
        if old != name:
            _free(conn, name, but=crystal_id)
            conn.execute("UPDATE crystal SET name = %s WHERE id = %s", (name, crystal_id))
            _log(conn, "rename", agent=agent, person=person, crystal=crystal_id, at=_now(),
                 detail={"from": old, "to": name})
    return get(conn, crystal_id)


def move(conn, crystal_id, refs: list[str], *, agent: str) -> list[dict]:
    """Атомы refs — в действующий кристалл одной транзакцией; по строке журнала на перенесённый атом. Ответ — по
    записи на ссылку, в порядке refs, без повторов: {ref, from, to, moved}."""
    records._require_autocommit(conn)
    crystal_id = as_id(crystal_id)
    resolved = [records.resolve(conn, ref) for ref in refs]                 # нет записи — RecordNotFound
    unique = sorted(set(resolved), key=lambda pair: pair[1])
    with conn.transaction():
        person = _actor(conn, agent)
        require_active(conn, crystal_id, lock="FOR SHARE")
        last = records._lock_many(conn, unique)
        at = max(_now(), last) if last else _now()
        before = dict(conn.execute("SELECT id, crystal FROM atom WHERE id = ANY(%s::uuid[])",
                                   ([record_id for _, record_id in unique],)).fetchall())
        moving = [(record_id, before[record_id]) for _, record_id in unique if before[record_id] != crystal_id]
        if moving:
            conn.execute("UPDATE atom SET crystal = %s WHERE id = ANY(%s::uuid[])",
                         (crystal_id, [record_id for record_id, _ in moving]))
            _log_moves(conn, moving, agent=agent, person=person, crystal=crystal_id, at=at)
    return [{"ref": f"atm:{record_id}", "from": str(before[record_id]), "to": str(crystal_id),
             "moved": before[record_id] != crystal_id} for _, record_id in dict.fromkeys(resolved)]


def merge(conn, crystal_id, into, *, agent: str) -> dict:
    """Влить кристалл в другой одной транзакцией: все его атомы — в into (по строке move на атом), сам он получает
    retired_at и merged_into, одна строка merge. Основной не вливается (main), в себя — invalid."""
    records._require_autocommit(conn)
    source, target = as_id(crystal_id), as_id(into, "into")
    if source == target:
        raise CrystalError("a crystal cannot be merged into itself", code="invalid")
    with conn.transaction():
        person = _actor(conn, agent)
        if source == main_id(conn):
            raise CrystalError("the main crystal cannot be merged into another", code="main")
        for one in sorted((source, target)):
            require_active(conn, one, lock="FOR UPDATE")
        atoms = [row[0] for row in conn.execute("SELECT id FROM atom WHERE crystal = %s ORDER BY id", (source,))]
        last = records._lock_many(conn, [("atom", record_id) for record_id in atoms])
        at = max(_now(), last) if last else _now()
        if atoms:
            conn.execute("UPDATE atom SET crystal = %s WHERE id = ANY(%s::uuid[])", (target, atoms))
            _log_moves(conn, [(record_id, source) for record_id in atoms], agent=agent, person=person,
                       crystal=target, at=at)
        conn.execute("UPDATE crystal SET retired_at = %s, merged_into = %s WHERE id = %s", (at, target, source))
        _log(conn, "merge", agent=agent, person=person, crystal=target, source=source, at=at,
             detail={"atoms": len(atoms)})
    return {"from": str(source), "into": get(conn, target), "atoms": len(atoms)}


def of_records(conn, refs) -> dict[str, dict]:
    """Кристалл записей atm: — {id, name} по ссылке (ключ — ссылка как дана); ссылки без записи в ответе нет."""
```

- [ ] **Step 3: Коммит и CI** — `feat(crystals): create, rename, move atoms into and merge crystals`.

---

### Task 3: Новая запись — в указанном кристалле

**Files:**
- Modify: `amemo/records.py` (`commit`, `_lock_crystal`, `_insert_record`), `amemo/check/__init__.py` (`submit`, `_write`), `amemo/api.py` (`_crystal`, `submit`, `_submit`), `amemo/service/http_v1.py` (`submit`), `amemo/service/problems.py` (`CRYSTAL`: `CrystalError` в Problem — здесь, а не в задаче 6: `api.submit` уже отвечает этими кодами), `docs/api/http-v1.openapi.yaml` + копия в `amemo/service/`, `web/src/api/schema.d.ts`
- Modify: `tests/test_crystals.py`

- [ ] **Step 1: Тесты** (`tests/test_crystals.py`):

```python
def test_a_new_record_goes_to_the_given_crystal(kb, store, docs):
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    ref = atom(kb, "Анкер М10", crystal=work)
    assert crystal_of(kb, ref) == work
    edited = records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": "Анкер М10 (правка)"}},
                                      record_id=uuid.UUID(ref[4:]))], agent=MODEL)
    assert edited.revisions[0].record_id == uuid.UUID(ref[4:]) and crystal_of(kb, ref) == work
    done = api.submit(kb, store, docs, agent=PERSON, crystal=str(work), proposals=[
        {"target": "atom", "payload": {"kind": "note", "label": {"ru": "Заметка"}, "basis": "author"}}])
    assert crystal_of(kb, done["records"][0]["ref"]) == work
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.merge(kb, work, home, agent=PERSON)
    with pytest.raises(crystals.CrystalError) as e:
        atom(kb, "В закрытый", crystal=work)
    assert e.value.code == "retired"
    with pytest.raises(crystals.CrystalError) as e:
        api.submit(kb, store, docs, agent=PERSON, crystal=str(work), proposals=[
            {"target": "atom", "payload": {"kind": "note", "label": {"ru": "Ещё"}, "basis": "author"}}])
    assert e.value.code == "retired"
    with pytest.raises(api.BadRequest):
        api.submit(kb, store, docs, agent=PERSON, crystal="work", proposals=[
            {"target": "atom", "payload": {"kind": "note", "label": {"ru": "Ещё"}, "basis": "author"}}])
```

- [ ] **Step 2: `records.commit(..., crystal=None)`.** Кристалл приводится `crystals.as_id`; если он задан и в пакете есть новые записи — `_lock_crystal` сразу после `_ensure_agent`, до блокировок записей (решение 8); `_insert_record(conn, item, record_id, agent, at, crystal)` пишет колонку `crystal` только при заданном кристалле:

```python
def _lock_crystal(conn, crystal: uuid.UUID) -> None:
    """Кристалл новых записей пакета — действующий и под FOR SHARE до конца транзакции: вливание его ждёт."""
    from . import crystals
    crystals.require_active(conn, crystal, lock="FOR SHARE")
```

- [ ] **Step 3: Проверка и служба.** `check.submit(..., crystal=None)` → `_write(..., crystal=crystal)` → `records.commit(..., crystal=crystal)`. `api._crystal(conn, value)` — `None` и `""` — без кристалла; не UUID — `BadRequest`; нет такого — `CrystalError not_found`. `api.submit(..., crystal=None)`: `crystal = _crystal(conn, crystal)`, у заданного — `crystals.require_active` до проверки; в отпечаток `client_key` — `"crystal": str(crystal)`, только если задан. `http_v1.submit` — `crystal=body.get("crystal")`. В контракте у тела `/submit` — `crystal: { type: [string, "null"], format: uuid, description: "Crystal of the new records of the batch (GET /crystals); without it — the main crystal. An edited record stays in its crystal" }`; копия контракта и `npm run api:types`.

- [ ] **Step 4: Коммит и CI** — `feat(crystals): create records in a given crystal`.

---

### Task 4: Поле `crystal` в ответах

**Files:**
- Modify: `amemo/crystals.py` (`of_records`), `amemo/lookup.py` (`_list_page`, `_summary`), `amemo/api.py` (`record`, `_search_result`, `graph`), контракт и копия, `web/src/api/schema.d.ts`
- Modify: `tests/test_crystals.py`

- [ ] **Step 1: Тест:**

```python
def test_answers_name_the_crystal_of_the_record(kb):
    work = crystals.create(kb, "Работа", agent=PERSON)
    ref = atom(kb, "Анкер М10", crystal=uuid.UUID(work["id"]))
    main = {"id": str(crystals.main_id(kb)), "name": "Основной"}
    other = atom(kb, "Анкер М12")
    place = {"id": work["id"], "name": "Работа"}
    assert {i["ref"]: i["crystal"] for i in api.record_list(kb)["items"]} == {ref: place, other: main}
    assert api.record(kb, ref)["crystal"] == place
    hits = api.search(kb, "Анкер", agent=MODEL)["items"]
    assert {h["ref"]: h["crystal"] for h in hits} == {ref: place, other: main}
    assert {n["ref"]: n["crystal"] for n in api.graph(kb, limit="all")["nodes"]} == {ref: place, other: main}
```

- [ ] **Step 2: Код.** `crystals.of_records`:

```python
def of_records(conn, refs) -> dict[str, dict]:
    wanted: dict[str, list[str]] = {}
    for ref in refs:
        if isinstance(ref, str) and ref.startswith("atm:"):
            try:
                wanted.setdefault(str(uuid.UUID(ref[4:])), []).append(ref)
            except ValueError:
                continue
    if not wanted:
        return {}
    rows = conn.execute("SELECT a.id, c.id, c.name FROM atom a JOIN crystal c ON c.id = a.crystal "
                        "WHERE a.id = ANY(%s::uuid[])", (list(wanted),)).fetchall()
    return {ref: {"id": str(crystal_id), "name": name} for atom_id, crystal_id, name in rows
            for ref in wanted[str(atom_id)]}
```

`lookup._list_page` выбирает `(SELECT jsonb_build_object('id', cc.id, 'name', cc.name) FROM crystal cc WHERE cc.id = rec.crystal) AS crystal`, `_summary` отдаёт `"crystal": r["crystal"]`. `api.record` — `"crystal": crystals.of_records(conn, [canonical]).get(canonical)`; `_search_result` и `graph` — `crystals.of_records(conn, refs)` одним запросом на ответ. Контракт: схема

```yaml
    CrystalRef:
      type: object
      description: "Crystal of the record (amemo.crystals): a local store inside this base"
      required: [id, name]
      properties:
        id: { type: string, format: uuid }
        name: { type: string }
```

и `crystal: { $ref: "#/components/schemas/CrystalRef" }` в `SearchHit`, `RecordSummary`, `RecordView`, `GraphNode` (необязательное, решение 11).

- [ ] **Step 3: Коммит и CI** — `feat(crystals): name the crystal of a record in answers`.

---

### Task 5: Фильтр `crystal` на путях чтения

**Files:**
- Modify: `amemo/search.py` (`_lexical_channel`, `_vector`), `amemo/recipes.py` (`exact_fact`, `similar`, `_graph_node_rows`, `_graph_neighbours`, `around_entity`, `_overview_filtered`, `overview`, `what_changed`), `amemo/lookup.py` (`list_records`, `_record_filters`, `_list_total`), `amemo/api.py` (`search`, `similar`, `record_list`, `graph`, `changes`), `amemo/service/http_v1.py`, контракт и копия, `web/src/api/schema.d.ts`
- Modify: `tests/test_crystals.py`

- [ ] **Step 1: Тесты — по одному на путь** (`tests/test_crystals.py`):

```python
@pytest.fixture
def two(kb):
    """Атом основного кристалла и атом «Работы» со связью между ними."""
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    main = crystals.main_id(kb)
    here = atom(kb, "Анкер М10 держит кронштейн")
    there = atom(kb, "Анкер М12 держит консоль", crystal=work)
    records.commit(kb, [], [{"rel": "see_also", "src": here, "dst": there}], agent=MODEL)
    return {"main": main, "work": work, "here": here, "there": there}


def test_search_filter(kb, two):
    refs = lambda **kw: {h["ref"] for h in api.search(kb, "Анкер", agent=MODEL, **kw)["items"]}  # noqa: E731
    assert refs(crystal=str(two["work"])) == {two["there"]}
    assert refs(crystal=str(two["main"])) == {two["here"]}
    assert refs() == {two["here"], two["there"]}


def test_similar_filter(kb, two):
    refs = lambda **kw: {h["ref"] for h in api.similar(kb, agent=MODEL, q="Анкер держит", **kw)["items"]}  # noqa: E731
    assert refs(crystal=str(two["work"])) == {two["there"]}
    assert refs() == {two["here"], two["there"]}


def test_record_list_filter(kb, two):
    page = api.record_list(kb, crystal=str(two["work"]))
    assert [i["ref"] for i in page["items"]] == [two["there"]] and page["total"] == 1
    assert {i["ref"] for i in api.record_list(kb)["items"]} == {two["here"], two["there"]}


def test_graph_filter(kb, two):
    """С фильтром — узлы кристалла и без ребра к другому; без фильтра — оба узла и связь между кристаллами."""
    one = api.graph(kb, limit="all", crystal=str(two["main"]))
    assert [n["ref"] for n in one["nodes"]] == [two["here"]] and one["edges"] == []
    near = api.graph(kb, two["here"], crystal=str(two["main"]))
    assert [n["ref"] for n in near["nodes"]] == [two["here"]] and near["edges"] == []
    every = api.graph(kb, limit="all")
    assert {n["ref"] for n in every["nodes"]} == {two["here"], two["there"]}
    assert [(e["src"], e["dst"]) for e in every["edges"]] == [(two["here"], two["there"])]
    assert {n["ref"] for n in api.graph(kb, two["here"])["nodes"]} == {two["here"], two["there"]}


def test_changes_filter(kb, two):
    refs = lambda **kw: {e.get("ref") for e in api.changes(kb, **kw)["events"]}  # noqa: E731
    assert refs(crystal=str(two["work"])) == {two["there"]}                  # связь между кристаллами — не здесь
    assert refs(crystal=str(two["main"])) == {two["here"]}
    assert {two["here"], two["there"]} <= refs()
    assert "link_created" in {e["type"] for e in api.changes(kb)["events"]}


def test_filter_value_is_checked(kb):
    with pytest.raises(api.BadRequest):
        api.record_list(kb, crystal="work")
    with pytest.raises(crystals.CrystalError) as e:
        api.search(kb, "Анкер", agent=MODEL, crystal=str(uuid.uuid4()))
    assert e.value.code == "not_found"
```

(В `api.changes` связь — `src` ссылкой `ref` события, решение 10.)

- [ ] **Step 2: SQL.** `search._lexical_channel` и `search._vector` принимают `crystal=None`; при заданном — `params["crystal"] = crystal`, `conditions.append("rec.crystal = %(crystal)s")` рядом с `authorship.scope_condition`. `recipes.exact_fact` и `recipes.similar` — `crystal=None` в `filters`. `lookup._record_filters(..., crystal=False)` — `"rec.crystal = %(crystal)s"`; `list_records(..., crystal=None)` кладёт его в `params`, `_list_total` передаёт флаг в `_record_filters`. `recipes._graph_node_rows` выбирает `rec.crystal AS crystal` в служебное `_crystal`; `around_entity(..., crystal=None)` пропускает соседа с другим `_crystal`, `_graph_neighbours(..., crystal=None)` — `AND a.crystal = %(crystal)s`; `_overview_filtered(..., crystal=False)` — `x.crystal = %(crystal)s`, а `overview(..., crystal=None)` берёт отфильтрованный отбор, если задан кристалл (фильтры tag/kind/folder — по прежнему правилу проекта). `what_changed(..., crystal=None)`: ревизии и решения — `EXISTS (SELECT 1 FROM atom x WHERE x.id = r.atom_id AND x.crystal = %(crystal)s)`, статусы и папки — то же по `status_log.record_id` / `folder_log.record_id`, связи — оба конца.

- [ ] **Step 3: Служба.** `api.search`, `api.similar`, `api.record_list`, `api.graph`, `api.changes` принимают `crystal` и приводят `_crystal`; `http_v1` передаёт `crystal=_q(request, "crystal")` в пяти обработчиках. Контракт — параметр

```yaml
    Crystal: { name: crystal, in: query, schema: { type: string, format: uuid }, description: "Only records of this crystal (GET /crystals); without it — every crystal. Unknown id — 404 crystal_not_found" }
```

у `/search`, `/similar`, `/records`, `/graph`, `/changes`; копия; `npm run api:types`.

- [ ] **Step 4: Коммит и CI** — `feat(crystals): filter search, similar, records, graph and changes by crystal`.

---

### Task 6: HTTP `/crystals`

**Files:**
- Modify: `amemo/api.py` (`crystal_list`, `crystal_create`, `crystal_rename`, `crystal_move`, `crystal_merge`), `amemo/service/problems.py` (`CRYSTAL`, заголовки), `amemo/service/http_v1.py` (обработчики, маршруты, `_q` фильтра в тестах), контракт и копия, `web/src/api/schema.d.ts`
- Create: `tests/test_service_crystals.py`

- [ ] **Step 1: Тесты** `tests/test_service_crystals.py` (фикстуры `kb`, `start` — `test_service_write`):

```python
"""Кристаллы в HTTP v1 и CLI (спецификация 2026-12-13-amemo-crystals-design): ответы по контракту, права, отказы,
параметр crystal, создание записи в кристалле."""
import contract
from amemo import crystals, records
from amemo.records import Item
from test_service_write import BOT, PERSON, V1, batch, fact, post_submit, problem

pytest_plugins = ["test_service_write", "test_cli"]


def note(kb, label, crystal=None) -> str:
    done = records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": label}})], agent=BOT, crystal=crystal)
    return f"atm:{done.revisions[0].record_id}"


def test_crystals_lifecycle_by_the_person(start, kb):
    client = start(person=True)
    listed = contract.check(client.get(f"{V1}/crystals"), "/crystals")
    assert [(c["name"], c["main"]) for c in listed["crystals"]] == [("Основной", True)]
    made = client.post(f"{V1}/crystals", json={"name": "Работа"})
    assert made.status_code == 201
    work = contract.check(made, "/crystals", "post")["id"]
    renamed = contract.check(client.patch(f"{V1}/crystals/{work}", json={"name": "Работа и дом"}),
                             "/crystals/{id}", "patch")
    assert renamed["name"] == "Работа и дом"
    ref = note(kb, "Анкер М10")
    moved = contract.check(client.post(f"{V1}/crystals/{work}/atoms", json={"refs": [ref]}),
                           "/crystals/{id}/atoms", "post")
    assert moved["count"] == 1 and moved["moved"][0]["to"] == work
    main = listed["crystals"][0]["id"]
    merged = contract.check(client.post(f"{V1}/crystals/{work}/merge", json={"into": main}),
                            "/crystals/{id}/merge", "post")
    assert merged["atoms"] == 1 and merged["into"]["id"] == main


def test_crystal_refusals(start, kb):
    client = start(person=True)
    work = client.post(f"{V1}/crystals", json={"name": "Работа"}).json()["id"]
    main = str(crystals.main_id(kb))
    problem(client.post(f"{V1}/crystals", json={"name": "работа"}), 409, "crystal_exists", "/crystals", "post")
    problem(client.post(f"{V1}/crystals/{main}/merge", json={"into": work}), 409, "crystal_main",
            "/crystals/{id}/merge", "post")
    client.post(f"{V1}/crystals/{work}/merge", json={"into": main})
    problem(client.post(f"{V1}/crystals/{work}/atoms", json={"refs": [note(kb, "Анкер")]}), 409, "crystal_retired",
            "/crystals/{id}/atoms", "post")
    problem(client.post(f"{V1}/crystals", json={"name": " "}), 422, "crystal_invalid", "/crystals", "post")
    problem(client.post(f"{V1}/crystals", json={}), 400, "bad_request", "/crystals", "post")
    problem(client.patch(f"{V1}/crystals/{main[:-1]}0", json={"name": "X"}), 404, "crystal_not_found",
            "/crystals/{id}", "patch")
    model = start()
    for response, path, method in (
            (model.post(f"{V1}/crystals", json={"name": "Модель"}), "/crystals", "post"),
            (model.patch(f"{V1}/crystals/{main}", json={"name": "Модель"}), "/crystals/{id}", "patch"),
            (model.post(f"{V1}/crystals/{main}/atoms", json={"refs": [note(kb, "Б")]}), "/crystals/{id}/atoms",
             "post"),
            (model.post(f"{V1}/crystals/{work}/merge", json={"into": main}), "/crystals/{id}/merge", "post")):
        assert "only a person" in problem(response, 403, "forbidden", path, method)["detail"]
    contract.check(model.get(f"{V1}/crystals"), "/crystals")                       # читает любой


def test_filter_and_capture_over_http(start, kb):
    client = start(person=True)
    work = client.post(f"{V1}/crystals", json={"name": "Работа"}).json()["id"]
    other = note(kb, "Кронштейн крепится к закладной")
    done = post_submit(client, batch(fact(), crystal=work))
    assert done.status_code == 200, done.text
    ref = done.json()["records"][0]["ref"]
    for path, params in (("/records", {}), ("/search", {"q": "Кронштейн"}), ("/graph", {"limit": "all"}),
                         ("/changes", {})):
        body = contract.check(client.get(f"{V1}{path}", params={**params, "crystal": work}), path)
        found = {x.get("ref") for x in body.get("items", body.get("nodes", body.get("events", [])))}
        assert ref in found and other not in found, path
    page = contract.check(client.get(f"{V1}/records"), "/records")
    assert {i["ref"] for i in page["items"]} >= {ref, other}
    assert next(i for i in page["items"] if i["ref"] == ref)["crystal"]["name"] == "Работа"
    problem(client.get(f"{V1}/records", params={"crystal": "work"}), 400, "bad_request", "/records")
```

- [ ] **Step 2: Код.** `api`:

```python
CRYSTAL_MOVE_LIMIT = MOVE_LIMIT     # ссылок в одном переносе в кристалл


def _person_crystals(agent: str, what: str) -> None:
    """Кристаллы меняет только человек (спецификация: все действия — владелец); модель их не создаёт и не вливает."""
    if not isinstance(agent, str) or not agent.startswith("person:"):
        raise Forbidden(f"only a person (person:) {what}, not {agent}")


def crystal_list(conn) -> dict:
    return {"crystals": crystals.listing(conn)}


def crystal_create(conn, name, *, agent: str) -> dict:
    _person_crystals(agent, "creates crystals")
    if not isinstance(name, str):
        raise BadRequest("name: the name of the crystal is required")
    return crystals.create(conn, name, agent=agent)


def crystal_rename(conn, crystal_id, name, *, agent: str) -> dict:
    _person_crystals(agent, "renames crystals")
    if not isinstance(name, str):
        raise BadRequest("name: the new name of the crystal is required")
    return crystals.rename(conn, crystal_id, name, agent=agent)


def crystal_move(conn, crystal_id, refs, *, agent: str) -> dict:
    _person_crystals(agent, "moves records between crystals")
    if not isinstance(refs, list) or not refs or len(refs) > CRYSTAL_MOVE_LIMIT:
        raise BadRequest(f"refs: a non-empty list of references is required, at most {CRYSTAL_MOVE_LIMIT}")
    moved = crystals.move(conn, crystal_id, [_ref(r, "refs") for r in refs], agent=agent)
    return {"moved": moved, "count": sum(1 for m in moved if m["moved"])}


def crystal_merge(conn, crystal_id, into, *, agent: str) -> dict:
    _person_crystals(agent, "merges crystals")
    if not isinstance(into, str):
        raise BadRequest("into: the id of the crystal to merge into is required")
    return crystals.merge(conn, crystal_id, into, agent=agent)
```

`problems`: `CRYSTAL = {"exists": (409, "crystal_exists"), "not_found": (404, "crystal_not_found"), "retired": (409, "crystal_retired"), "main": (409, "crystal_main"), "invalid": (422, "crystal_invalid")}`, ступень `CrystalError` рядом с `FolderError`, заголовки в `TITLES`. `http_v1`: `get_crystals`, `create_crystal` (201), `rename_crystal`, `move_to_crystal`, `merge_crystal` через `_call`, маршруты `GET/POST /crystals`, `PATCH /crystals/{id}`, `POST /crystals/{id}/atoms`, `POST /crystals/{id}/merge`. Контракт: пути, схемы `Crystal {id, name, main, atoms, created_at}`, `CrystalList {crystals}`, `CrystalMoved {moved: [{ref, from, to, moved}], count}`, `CrystalMerged {from, into: Crystal, atoms}`; копия; `npm run api:types`.

- [ ] **Step 3: Коммит и CI** — `feat(crystals): list, create, rename, move into and merge crystals over HTTP`.

---

### Task 7: `amemo crystal`

**Files:**
- Create: `amemo/cli/commands/crystals.py`
- Modify: `amemo/cli/commands/__init__.py`, `tests/test_service_crystals.py`

- [ ] **Step 1: Тест** (фикстуры `run`, `kb` — `test_cli`, `test_service_write`):

```python
def test_amemo_crystal(run, kb):
    code, out, err = run("crystal", "create", "Работа", "--json")
    assert code == 0, err
    work = js(out)["id"]
    code, out, _ = run("crystal", "rename", work, "Работа и дом", "--json")
    assert code == 0 and js(out)["name"] == "Работа и дом"
    ref = note(kb, "Анкер М10")
    code, out, _ = run("crystal", "move", work, ref, "--json")
    assert code == 0 and js(out)["count"] == 1
    main = str(crystals.main_id(kb))
    code, out, _ = run("crystal", "list")
    assert code == 0 and "Работа и дом" in out and "1 record" in out and "main" in out
    code, _, err = run("crystal", "merge", main, "--into", work)
    assert code == 6 and "main crystal" in err
    code, out, _ = run("crystal", "merge", work, "--into", main, "--json")
    assert code == 0 and js(out)["atoms"] == 1
    code, _, err = run("crystal", "create", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err
```

- [ ] **Step 2: Код** `amemo/cli/commands/crystals.py` — группа `crystal` (`list` по умолчанию, `create NAME`, `rename ID NAME`, `move ID REF...` — каждая ссылка через `api.pick`, `merge ID --into ID`), операции `api.crystal_*` от `ctx.agent`; текст `list` — строка на кристалл: `{id}  {name}  {n} record(s)` и `  (main)` у основного. Модуль — в `COMMANDS`.

- [ ] **Step 3: Коммит и CI** — `feat(cli): amemo crystal list, create, rename, move and merge`.

---

### Task 8: Подборки и кристалл

**Files:**
- Modify: `amemo/bundle.py` (`import_`, `_write`), `amemo/notes_md.py` (`import_`), `amemo/api.py` (`bundle_import`), `amemo/service/http_v1.py` (`import_bundle`), контракт и копия, `web/src/api/schema.d.ts`
- Modify: `tests/test_bundle_import.py`

- [ ] **Step 1: Тест** (`tests/test_bundle_import.py`):

```python
def test_crystal_does_not_travel_and_import_places_new_records(pg, pg2, monkeypatch, store, store2, docs,
                                                               tmp_path):
    """Кристалл записи в подборку не входит; импорт кладёт новые записи в указанный кристалл или в основной,
    а бывшую запись не переносит."""
    _prepare(pg, monkeypatch); _prepare(pg2, monkeypatch)
    refs = _seed(pg, store, docs)
    away = crystals.create(pg, "Чужой", agent=PERSON)["id"]
    crystals.move(pg, away, [f"atm:{refs['@n']}"], agent=PERSON)
    _export(pg, store, tmp_path / "b")
    text = (tmp_path / "b" / "atoms.jsonl").read_text(encoding="utf-8")
    assert "crystal" not in text and away not in text
    work = crystals.create(pg2, "Работа", agent=OTHER)["id"]
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER, crystal=work)
    placed = dict(pg2.execute("SELECT id::text, crystal::text FROM atom").fetchall())
    assert {placed[rid] for rid in refs.values()} == {work}
    crystals.move(pg2, str(crystals.main_id(pg2)), [f"atm:{refs['@n']}"], agent=OTHER)
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER, crystal=work)            # бывшая запись не едет
    assert pg2.execute("SELECT crystal FROM atom WHERE id = %s", (refs["@n"],)).fetchone()[0] == crystals.main_id(pg2)


def test_import_without_crystal_goes_to_the_main_one(pg, pg2, monkeypatch, store, store2, docs, tmp_path):
    _prepare(pg, monkeypatch); _prepare(pg2, monkeypatch)
    refs = _seed(pg, store, docs)
    _export(pg, store, tmp_path / "b")
    bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert {pg2.execute("SELECT crystal FROM atom WHERE id = %s", (rid,)).fetchone()[0]
            for rid in refs.values()} == {crystals.main_id(pg2)}
```

- [ ] **Step 2: Код.** `bundle.import_(..., crystal=None)`: у заданного — `crystals.require_active` до любого чтения подборки (отказ — `CrystalError`), дальше — `records.commit(..., crystal=crystal)` в транзакции записи (новые записи; бывшие не переносятся — решение 13). `api.bundle_import(..., crystal=None)` — `_crystal` и `crystals.require_active`; заметки Markdown — `notes_md.import_(..., crystal=…)` → `check.submit(..., crystal=…)`. `http_v1.import_bundle` — `crystal=body.get("crystal")`; в теле `/bundles/import` контракта — `crystal`; копия; `npm run api:types`.

- [ ] **Step 3: Коммит и CI** — `feat(bundle): import new records into a given crystal`.
