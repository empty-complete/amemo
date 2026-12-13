# Person Identity and Per-Revision Authorship Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** У человека — постоянный `uid`, единый во всех кристаллах; у каждого пакета изменений — человек, который его сделал или для которого его сделала модель; при переносе записи `uid` и имя автора сохраняются.

**Architecture:** Новая таблица `person (uid, name, agent)` и колонка `changeset.person` (миграция `0031_person.sql`). Человек пакета определяется в одном месте — `amemo/identity.py: for_changeset`, его зовёт `records._new_changeset` (и заранее, до блокировок, `records._ensure_agent`). Для модели «владелец» передаётся контекстной переменной `identity.using(owner)`, как язык в `amemo/lang.py`: её ставят `service/app.connection` (HTTP), `service/mcp.py` (оба входа MCP) и `cli._run`. Заполнение старых данных — `identity.upgrade`, часть `db.prepare`. Подборка получает формат `amem.bundle/3` с людьми рядом с агентами; API — поле `person` в `RecordView`, `RecordSummary`, `ChangeEvent`, `Session`; интерфейс — `agentName()`.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, MCP SDK, pytest; web — TypeScript, openapi-typescript, vitest. Спецификация: `docs/superpowers/specs/2026-12-13-amemo-person-identity-design.md`.

**Тесты в этом репозитории запускаются только в GitHub Actions** (`ci.yml`: ruff и pytest на PostgreSQL 18; `web.yml`: biome, `api:check`, tsc, vitest, e2e). Шаг «проверить» в каждой задаче — `git push` и `gh pr checks --watch`. Черновой PR открыт до плана: https://github.com/empty-complete/amemo/pull/164. Если запуски висят — закрыть и переоткрыть PR.

---

## Решения там, где спецификация оставила выбор

1. **`uid` старых людей рождается в `db.prepare`, а не в SQL-миграции.** `uid` — UUIDv7, а id в amemo выдаёт только `amemo/ids.py` (серверный `uuidv7()` не используется, `amemo/ids.py` и `0001_core.sql`). Миграция создаёт схему; `identity.upgrade` в `db.prepare` (как `legacy_entities.upgrade` после 0029) создаёт строки `person` и заполняет `changeset.person`. Повторная подготовка ничего не меняет — это и проверяет тест.
2. **Пакеты неизменяемы — триггер `changeset_immutable` заменён.** Заполнение `changeset.person` и `ON UPDATE CASCADE` из `adopt` — это `UPDATE changeset`, а `amemo_forbid_change` запрещает любое `UPDATE`. Новая функция `amemo_changeset_person` пропускает изменение одной колонки `person`; любое другое `UPDATE` и `DELETE` — та же ошибка «amemo: … запрещено», что и раньше.
3. **Служебные агенты — `model:amemo-…`.** «Служебные записи» спецификации (импорт машинных связей `model:amemo-bundle-import`, публикация связей, обогащение, миграции `model:amemo-migration`, папки `model:amemo-init`) узнаются по префиксу `model:amemo-`, а пакеты задачи вида `migration` — по задаче. У них `person` — `NULL` даже под владельцем. Пакет агента-человека всегда получает его самого.
4. **Владелец запроса службы:** запрос с токеном (`request.state.token` — токен общей службы или ключ прогона обслуживания) — без владельца; иначе — `Settings.agent`. /mcp — так же по состоянию запроса; `amemo mcp` — `Settings.agent` (ключ прогона — без владельца); CLI — `Settings.agent` на время команды.
5. **Строка `person` владельца создаётся при первой записи модели для него** (вместе со строкой `agent`) — «первая запись человека в кристалле» включает запись, сделанную для него. `GET /session` ничего не пишет: до первой записи `Session.person` — `null`. `amemo identity` создаёт строку, если её нет.
6. **Поля подборки:** у строки записи — `author_person` рядом с `author` (`author` — строка агента, вложить в неё нельзя); у `revision` и каждой строки `history[]` — `person`. Формат `amem.bundle/3`; `/1` и `/2` читаются как раньше, человек у них — `null`.
7. **Отчёт пакета импорта:** рядом с `authors` (ref → агент) — `author_persons` (ref → `uid`). Значения `authors` не меняют вид: `authorship.origin_sql` читает их строкой.
8. **Исходный человек записи** (`authorship.origin_person_sql`) решается так же, как исходный агент: у импорта `amem.import/1` — `author_persons` отчёта; у импорта до отчёта и у миграции — `NULL`; иначе `changeset.person` ревизии 1.
9. **`adopt` и человек, известный только по перенесённым записям.** Если указанный `uid` уже есть в кристалле со строкой без агента (человек пришёл с подборкой — это и есть владелец с другой машины), эта строка удаляется и владелец получает её `uid`. Если у `uid` есть агент — отказ (код выхода 6, `identity_taken`).
10. **Менять имя и `uid` может только человек** (как `amemo token`): модель, сменившая `uid`, переписала бы авторство владельца. Показ — любому.
11. **`ChangeEvent.person`** приходит у событий `revision`, `link_created`, `link_retired` (у них есть пакет), когда человек известен; иначе поля нет. `RecordView.person` и `RecordSummary.person` есть всегда (`null` — неизвестен).
12. **`agentName(agent, lang, person)`:** человек — `person.name`, если есть; модель с человеком — `«extractor · для Анна»` (en: `extractor · for Anna`), как написано в спецификации; модель без человека — как раньше, `«extractor (модель)»`.

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/sql/0031_person.sql` (новый) | таблица `person`, `changeset.person`, `import_history.person`, триггер `changeset_immutable` с правом менять `person` |
| `amemo/identity.py` (новый) | владелец вызова, человек пакета, показ, имя, `adopt`, регистрация людей подборки, `upgrade` |
| `amemo/records.py` | `_ensure_agent` и `_new_changeset` пишут человека |
| `amemo/db.py` | `prepare` зовёт `identity.upgrade` |
| `amemo/service/app.py`, `amemo/service/mcp.py`, `amemo/cli/__init__.py` | владелец вызова |
| `amemo/cli/commands/identity.py` (новый), `amemo/cli/commands/__init__.py` | `amemo identity` |
| `amemo/authorship.py` | `origin_person_sql`, `origin_persons`, `author_persons` в отчёте импорта |
| `amemo/bundle.py` | `amem.bundle/3`: люди в экспорте, регистрация и `import_history.person` при импорте |
| `amemo/schema/amemo_v1.yaml`, `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json` | шаблон формата манифеста `amem.bundle/[123]` |
| `amemo/api.py`, `amemo/lookup.py`, `amemo/recipes.py`, `amemo/service/http_v1.py` | `person` в ответах |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | `PersonRef` и поля `person` |
| `web/src/api/schema.d.ts` | пересобран `npm run api:types` |
| `web/src/ui/format.ts` и места вызова | `agentName` показывает человека |
| `tests/test_db.py`, `tests/test_identity.py` (новый), `tests/test_identity_surfaces.py` (новый), `tests/test_bundle_import.py`, тесты с `amem.bundle/2` | проверки |

---

### Task 1: Миграция `0031_person.sql`

**Files:**
- Create: `amemo/sql/0031_person.sql`
- Modify: `tests/test_db.py`

- [ ] **Step 1: Тесты.** В `tests/test_db.py` добавить `"0031_person.sql"` в конец `MIGRATIONS`, `"amemo_changeset_person"` — в множество функций `test_trigger_functions_are_renamed`, и новый тест:

```python
def test_changeset_person_is_the_only_column_that_changes(pg):
    """0031: у пакета меняется только person (заполнение и ON UPDATE CASCADE из amemo identity adopt);
    остальное — как прежде, запрещено, и удалить пакет нельзя."""
    db.migrate(pg)
    cs, _ = _changeset_and_atom(pg)
    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
    first, second = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
    pg.execute("UPDATE changeset SET person = %s WHERE id = %s", (first, cs))
    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))         # каскад в changeset
    assert pg.execute("SELECT person FROM changeset WHERE id = %s", (cs,)).fetchone()[0] == second
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице changeset запрещено"):
        pg.execute("UPDATE changeset SET reason = 'задним числом' WHERE id = %s", (cs,))
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице changeset запрещено"):
        pg.execute("DELETE FROM changeset WHERE id = %s", (cs,))
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO person (uid, agent) VALUES (%s, 'model:claude')", (ids.uuid7(),))
    pg.execute("INSERT INTO person (uid, name) VALUES (%s, 'гость')", (ids.uuid7(),))     # без агента — можно
```

- [ ] **Step 2: Миграция** `amemo/sql/0031_person.sql`:

```sql
-- Человек и авторство каждой ревизии (спецификация 2026-12-13-amemo-person-identity-design).
-- person.uid — постоянный идентификатор человека (UUIDv7 из amemo/ids.py), один во всех кристаллах; name — имя для
-- показа; agent — как человек называется в этом кристалле (person:anna), NULL — известен только по перенесённым
-- записям. agent.id и всё, что на него ссылается, не меняется: это локальное имя, а не идентификатор.
-- Строки людей, которые уже писали, и changeset.person их пакетов заполняет amemo.identity.upgrade (db.prepare):
-- uid выдаёт только amemo/ids.py.
CREATE TABLE person (
    uid   uuid PRIMARY KEY,
    name  text,
    agent text UNIQUE REFERENCES agent (id) CHECK (agent LIKE 'person:%')
);

-- человек пакета: кто сделал изменение или для кого его сделала модель (amemo.identity.for_changeset)
ALTER TABLE changeset ADD COLUMN person uuid REFERENCES person (uid) ON UPDATE CASCADE;
CREATE INDEX changeset_person ON changeset (person);
-- человек исходной ревизии подборки (uid из подборки; строки person у него может не быть)
ALTER TABLE import_history ADD COLUMN person uuid;

-- Пакет по-прежнему не меняется и не удаляется — кроме колонки person: её заполняет upgrade и обновляет
-- ON UPDATE CASCADE, когда amemo identity adopt меняет uid владельца.
CREATE FUNCTION amemo_changeset_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'person') = (to_jsonb(OLD) - 'person') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'amemo: % в таблице % запрещено — записи не меняются и не удаляются', TG_OP, TG_TABLE_NAME;
END
$$;

DROP TRIGGER changeset_immutable ON changeset;
CREATE TRIGGER changeset_immutable BEFORE UPDATE OR DELETE ON changeset
    FOR EACH ROW EXECUTE FUNCTION amemo_changeset_person();
```

- [ ] **Step 3: Коммит и CI.**

```bash
git add amemo/sql/0031_person.sql tests/test_db.py
git commit -F msg   # feat(identity): add the person table and changeset.person
git push && gh pr checks 164 --watch
```

---

### Task 2: Человек пакета (`amemo/identity.py`, `records`, `db.prepare`)

**Files:**
- Create: `amemo/identity.py`, `tests/test_identity.py`
- Modify: `amemo/records.py` (`_ensure_agent`, `_new_changeset`), `amemo/db.py` (`prepare`)

- [ ] **Step 1: Тесты** `tests/test_identity.py`:

```python
"""Человек кристалла и человек каждого пакета (спецификация 2026-12-13-amemo-person-identity-design)."""
import uuid

import pytest

from amemo import db, identity, ids, records
from amemo.records import Item

ANN, BOB, MODEL = "person:ann", "person:bob", "model:writer"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def write(conn, text, agent, **kw):
    payload = {"kind": "fact", "label": {"ru": text}, "summary_plain": {"ru": text}}
    return records.commit(conn, [Item("atom", payload)], agent=agent, **kw).changeset_id


def person_of(conn, cs):
    return conn.execute("SELECT person FROM changeset WHERE id = %s", (cs,)).fetchone()[0]


def test_a_person_gets_a_permanent_id_on_the_first_write(kb):
    cs = write(kb, "Анкер М10", ANN)
    uid, name, agent = kb.execute("SELECT uid, name, agent FROM person").fetchone()
    assert (name, agent) == ("ann", ANN) and uid.version == 7
    assert person_of(kb, cs) == uid
    assert person_of(kb, write(kb, "Анкер М12", ANN)) == uid                     # тот же человек — тот же uid


def test_a_model_writes_for_the_owner_of_the_call(kb):
    with identity.using(ANN):
        cs = write(kb, "Шаг 300 мм", MODEL)
    assert person_of(kb, cs) == uuid.UUID(identity.find(kb, ANN)["uid"])
    assert person_of(kb, write(kb, "Шаг 400 мм", MODEL)) is None                    # без владельца — неизвестен


def test_service_agents_and_migrations_have_no_person(kb):
    with identity.using(ANN):
        assert person_of(kb, write(kb, "Связь", "model:amemo-bundle-import")) is None
        activity = ids.uuid7()
        kb.execute("INSERT INTO activity (id, kind, started_at) VALUES (%s, 'migration', now())", (activity,))
        assert person_of(kb, write(kb, "Миграция", MODEL, activity=activity)) is None
        assert person_of(kb, write(kb, "Человек", BOB)) is not None                  # человек — всегда он сам


def test_owner_must_be_a_person():
    with pytest.raises(ValueError, match="person:"):
        with identity.using(MODEL):
            pass


def test_prepare_fills_people_and_changesets_once(kb):
    """Пакеты, записанные до 0031: строка person каждому агенту-человеку, changeset.person его пакетам; у пакетов
    моделей человек остаётся неизвестен; повторная подготовка ничего не меняет."""
    kb.execute("INSERT INTO agent (id) VALUES ('person:old'), ('model:old') ON CONFLICT DO NOTHING")
    old, model = ids.uuid7(), ids.uuid7()
    for cs, agent in ((old, "person:old"), (model, "model:old")):
        kb.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, %s, 'approved', now())",
                   (cs, agent))
    db.prepare(kb)
    uid, name = kb.execute("SELECT uid, name FROM person WHERE agent = 'person:old'").fetchone()
    assert name == "old" and person_of(kb, old) == uid and person_of(kb, model) is None
    snapshot = (kb.execute("SELECT * FROM person ORDER BY uid").fetchall(),
                kb.execute("SELECT id, person FROM changeset ORDER BY id").fetchall())
    db.prepare(kb)
    assert (kb.execute("SELECT * FROM person ORDER BY uid").fetchall(),
            kb.execute("SELECT id, person FROM changeset ORDER BY id").fetchall()) == snapshot
```

- [ ] **Step 2: `amemo/identity.py`** — модуль из раздела «Архитектура»: `current`, `using`, `ensure`, `for_changeset`, `find`, `of_changesets`, `upgrade` (код — как в коммите задачи; функции показа и правки — в задаче 4, регистрация людей подборки — в задаче 5):

```python
PERSON_PREFIX = "person:"
SERVICE_PREFIX = "model:amemo-"
_owner: ContextVar[str | None] = ContextVar("amemo_owner", default=None)

def ensure(conn, agent: str) -> uuid.UUID:
    conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
    conn.execute("INSERT INTO person (uid, name, agent) VALUES (%s, %s, %s) ON CONFLICT (agent) DO NOTHING",
                 (uuid7(), default_name(agent), agent))
    return conn.execute("SELECT uid FROM person WHERE agent = %s", (agent,)).fetchone()[0]

def for_changeset(conn, agent: str, activity=None) -> uuid.UUID | None:
    if agent.startswith(PERSON_PREFIX):
        return ensure(conn, agent)
    owner = current()
    if owner is None or agent.startswith(SERVICE_PREFIX):
        return None
    if activity is not None and conn.execute("SELECT kind FROM activity WHERE id = %s",
                                             (activity,)).fetchone() == ("migration",):
        return None
    return ensure(conn, owner)

def upgrade(conn) -> None:
    with conn.transaction():
        for (agent,) in conn.execute("SELECT a.id FROM agent a WHERE a.id LIKE 'person:%' AND NOT EXISTS "
                                     "(SELECT 1 FROM person p WHERE p.agent = a.id) ORDER BY a.id").fetchall():
            ensure(conn, agent)
        conn.execute("UPDATE changeset cs SET person = p.uid FROM person p "
                     "WHERE p.agent = cs.agent AND cs.person IS NULL")
```

- [ ] **Step 3: `records.py`.** `_ensure_agent` после строки агента зовёт `identity.for_changeset(conn, agent)` — человек появляется до блокировок записей, как агент (иначе первый пакет нового человека мог бы встать в тупик); `_new_changeset` пишет `person = identity.for_changeset(conn, agent, activity)` в `INSERT INTO changeset`.

- [ ] **Step 4: `db.prepare`** после `seed_ids(conn)` зовёт `identity.upgrade(conn)`.

- [ ] **Step 5: Коммит и CI** — `feat(identity): record the person of every changeset`.

---

### Task 3: Владелец вызова в службе, MCP и CLI

**Files:**
- Modify: `amemo/service/app.py` (`connection`, новая `owner`), `amemo/service/mcp.py` (`Caller.owner`, `answer`, `ServiceRuntime.caller`, `StdioRuntime.caller`), `amemo/cli/__init__.py` (`_run`, `_owner`)
- Create: `tests/test_identity_surfaces.py`

- [ ] **Step 1: Тесты** `tests/test_identity_surfaces.py` (фикстуры `start`, `kb` — `test_service_write`; `env`, `run` — `test_cli`; `connect`, `http`, `_open`, `_tool` — `test_mcp`):

```python
def owner_uid(kb):
    return uuid.UUID(identity.find(kb, PERSON)["uid"])

def person_of(kb, cs):
    return kb.execute("SELECT person FROM changeset WHERE id = %s", (cs,)).fetchone()[0]

def test_person_and_model_of_the_local_service_write_for_the_owner(start, kb):
    person = post_submit(start(person=True), batch(fact()))
    model = post_submit(start(), batch(fact("@b", label="Анкер ставят в бетон класса B25")))
    assert person_of(kb, person.json()["changeset_id"]) == owner_uid(kb)
    assert person_of(kb, model.json()["changeset_id"]) == owner_uid(kb)

def test_model_by_token_writes_for_nobody(start, kb, tmp_path):
    client = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-bot", "model:helper", True))})
    client.headers["Authorization"] = "Bearer t-bot"
    done = post_submit(client, batch(fact("@h", label="Шаг анкеров 300 мм")))
    assert person_of(kb, done.json()["changeset_id"]) is None

def test_amemo_mcp_writes_for_the_owner(env, kb):
    async def main():
        async with connect(env) as client:
            err, done = await call(client, "amemo_submit", proposals=[{"target": "atom", "payload": fact()}])
            assert not err, done
            return done
    assert person_of(kb, anyio.run(main)["changeset_id"]) == owner_uid(kb)

def test_http_mcp_writes_for_the_owner(http, kb):
    client = http()
    sid = _open(client)
    done = _tool(client, sid, "amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]})
    assert person_of(kb, done["structuredContent"]["changeset_id"]) == owner_uid(kb)

def test_cli_model_writes_for_the_owner(run, kb, docs, tmp_path):
    body = tmp_path / "batch.json"
    body.write_text(json.dumps(batch(fact()), ensure_ascii=False), encoding="utf-8")
    code, out, err = run("submit", str(body), "--agent", "model:cli", "--json")
    assert code in (0, 5), err
    [(person,)] = kb.execute("SELECT person FROM changeset WHERE agent = 'model:cli'").fetchall()
    assert person == owner_uid(kb)
```

- [ ] **Step 2: Служба.** `app.owner(request)` — `None`, если `request.state.token`, иначе `request.app.state.settings.agent`; `connection(request)` входит в `identity.using(owner(request))` рядом с `lang.using`.

- [ ] **Step 3: MCP.** `Caller` получает поле `owner: str | None = None`; `answer.run` — `identity.using(caller.owner)` рядом с `lang_.using`; `ServiceRuntime.caller` — `owner = None if state.get("token") else self.settings.agent`; `StdioRuntime.caller` — `self.settings.agent`, с ключом прогона — `None`.

- [ ] **Step 4: CLI.** `_run`: `with lang.using(_language(args, ctx)), identity.using(_owner(ctx)):`; `_owner(ctx)` — `ctx.settings.agent`, при `SettingsError` — `None`.

- [ ] **Step 5: Коммит и CI** — `feat(identity): models write for the owner of the call`.

---

### Task 4: `amemo identity`

**Files:**
- Modify: `amemo/identity.py` (`IdentityError`, `show`, `rename`, `adopt`), `amemo/cli/commands/__init__.py`
- Create: `amemo/cli/commands/identity.py`
- Modify: `tests/test_identity.py`, `tests/test_identity_surfaces.py`

- [ ] **Step 1: Тесты библиотеки** (`tests/test_identity.py`):

```python
def test_show_rename_and_adopt(kb):
    cs = write(kb, "Анкер М10", ANN)
    shown = identity.show(kb, ANN)
    assert shown["name"] == "ann" and shown["agent"] == ANN
    assert identity.rename(kb, ANN, "  Анна  ")["name"] == "Анна"
    other = str(ids.uuid7())
    assert identity.adopt(kb, ANN, other) == {"uid": other, "name": "Анна", "agent": ANN}
    assert person_of(kb, cs) == uuid.UUID(other)                                  # ссылки пакетов — каскадом
    assert identity.adopt(kb, ANN, other)["uid"] == other                          # повтор ничего не меняет


def test_adopt_refuses_an_id_of_another_person(kb):
    write(kb, "Анкер", BOB)
    taken = identity.find(kb, BOB)["uid"]
    with pytest.raises(identity.IdentityError, match="belongs to person:bob") as e:
        identity.adopt(kb, ANN, taken)
    assert e.value.code == "identity_taken"
    with pytest.raises(identity.IdentityError, match="not a UUID"):
        identity.adopt(kb, ANN, "anna")
    with pytest.raises(identity.IdentityError, match="name"):
        identity.rename(kb, ANN, "   ")


def test_adopt_takes_the_id_known_from_moved_records(kb):
    """Анна уже приходила сюда подборкой со своей машины: её uid известен без агента — adopt его и берёт."""
    known = str(ids.uuid7())
    identity.register(kb, [{"uid": known, "name": "Анна"}])
    assert identity.adopt(kb, ANN, known)["uid"] == known
    assert kb.execute("SELECT count(*) FROM person WHERE uid = %s", (known,)).fetchone()[0] == 1
```

(`identity.register` появляется в этой задаче вместе с `adopt`; подборка начинает его звать в задаче 5.)

- [ ] **Step 2: Тесты CLI** (`tests/test_identity_surfaces.py`):

```python
def test_amemo_identity_show_name_adopt(run, kb):
    code, out, _ = run("identity", "--json")
    assert code == 0 and js(out)["agent"] == PERSON and js(out)["name"] == "ann"
    code, out, _ = run("identity", "--name", "Анна", "--json")
    assert code == 0 and js(out)["name"] == "Анна"
    born = str(ids.uuid7())
    code, out, _ = run("identity", "adopt", born, "--json")
    assert code == 0 and js(out)["uid"] == born
    code, out, _ = run("identity")
    assert code == 0 and "Анна (person:ann)" in out and born in out


def test_amemo_identity_refuses_a_taken_id_and_a_model(run, kb):
    records.commit(kb, [Item("atom", {"kind": "fact", "label": {"ru": "Боб"}, "summary_plain": {"ru": "Боб"}})],
                   agent="person:bob")
    code, _, err = run("identity", "adopt", identity.find(kb, "person:bob")["uid"])
    assert code == 6 and "person:bob" in err
    code, _, err = run("identity", "--name", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err
```

- [ ] **Step 3: Код.** `identity.show/rename/adopt/register` и команда `amemo/cli/commands/identity.py` (`amemo identity [adopt UID] [--name NAME]`, владелец — `ctx.settings.agent`, правка — только `ctx.is_person`, `IdentityError` → `CliError`: `identity_taken` — выход 6, прочее — 2). Команда — в `COMMANDS`.

- [ ] **Step 4: Коммит и CI** — `feat(identity): show, rename and adopt the person id from the CLI`.

---

### Task 5: Люди в подборке (`amem.bundle/3`)

**Files:**
- Modify: `amemo/authorship.py`, `amemo/bundle.py`, `amemo/identity.py` (`register` уже есть), `amemo/schema/amemo_v1.yaml`, `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json`
- Modify: `tests/test_bundle_import.py`, `tests/test_bundle_export.py`, `tests/test_anthology.py`, `tests/test_service_bundles.py`

- [ ] **Step 1: Тесты** (`tests/test_bundle_import.py`):

```python
def test_person_ids_travel_with_records(pg, pg2, store, store2, docs, tmp_path, monkeypatch):
    """uid и имя автора — те же в другой базе: в person (без агента), в исходном авторе записей, в import_history
    и в отчёте пакета импорта; подборка из второй базы несёт того же человека."""
    _prepare(pg, monkeypatch)
    _prepare(pg2, monkeypatch)
    refs = [f"atm:{rid}" for rid in _seed(pg, store, docs).values()]
    alice = identity.rename(pg, PERSON, "Алиса")
    alice = {"uid": alice["uid"], "name": alice["name"]}
    _export(pg, store, tmp_path / "b", with_history=True)
    rows = _jsonl(tmp_path / "b" / "atoms.jsonl")
    assert json.loads((tmp_path / "b" / "manifest.json").read_text(encoding="utf-8"))["format"] == "amem.bundle/3"
    assert all(row["author_person"] == alice and row["revision"]["person"] == alice for row in rows)
    done = bundle.import_(pg2, store2, tmp_path / "b", agent=OTHER)
    assert pg2.execute("SELECT name, agent FROM person WHERE uid = %s", (alice["uid"],)).fetchone() == ("Алиса", None)
    assert authorship.origin_persons(pg2, refs) == {ref: alice for ref in refs}
    assert {r[0] for r in pg2.execute("SELECT person FROM import_history")} == {uuid.UUID(alice["uid"])}
    report, person = pg2.execute("SELECT check_report, person FROM changeset WHERE id = %s",
                                 (done.changeset_id,)).fetchone()
    assert set(report["author_persons"].values()) == {alice["uid"]}
    assert str(person) == identity.find(pg2, OTHER)["uid"]                # пакет импорта — от импортирующего
    bundle.export(pg2, store=store2, folder=tmp_path / "c", selection=bundle.Selection(tags=("shared",)), agent=OTHER)
    assert all(row["author_person"] == alice for row in _jsonl(tmp_path / "c" / "atoms.jsonl"))


def test_bundle_of_the_previous_format_imports_without_persons(pg, pg2, store, store2, docs, tmp_path, monkeypatch):
    _prepare(pg, monkeypatch)
    _prepare(pg2, monkeypatch)
    refs = [f"atm:{rid}" for rid in _seed(pg, store, docs).values()]
    folder = tmp_path / "b"
    _export(pg, store, folder)
    atoms = folder / "atoms.jsonl"
    rows = _jsonl(atoms)
    for row in rows:
        del row["author_person"]
        for revision in [row["revision"], *row.get("history", [])]:
            del revision["person"]
    atoms.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    manifest["format"] = "amem.bundle/2"
    manifest["parts"]["atoms.jsonl"] = hashlib.sha256(atoms.read_bytes()).hexdigest()
    (folder / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    bundle.import_(pg2, store2, folder, agent=OTHER)
    assert authorship.origin_persons(pg2, refs) == {ref: None for ref in refs}
    assert pg2.execute("SELECT count(*) FROM person WHERE agent IS NULL").fetchone()[0] == 0
```

Тесты, которые проверяют формат экспорта (`tests/test_bundle_export.py`, `tests/test_anthology.py`, `tests/test_service_bundles.py`), ждут `amem.bundle/3`.

- [ ] **Step 2: `authorship`.** Общая часть `origin_sql` (FROM и условие «импорт до отчёта») выносится в `_origin_from` и `_legacy_import`; `origin_person_sql(table, record)` — `uid` по правилам решения 8; `origin_persons(conn, refs)` — ref → `{uid, name}` или `None`; `import_report(origin_base, authors, persons=None)` добавляет `author_persons`.

- [ ] **Step 3: `bundle`.** `FORMAT = "amem.bundle/3"`, `READABLE` — `/1`, `/2`, `/3`. Экспорт: `_current` выбирает `r.changeset_id`; `_revision(row, persons)` добавляет `person`; `_record_rows` — `author_person` (`authorship.origin_persons`) и людей ревизий (`identity.of_changesets`). Импорт: `_person_ref` проверяет `{uid, name}` (в `_check_row` — для `author_person` и каждой ревизии); `_write` регистрирует людей подборки (`identity.register`), пишет `author_persons` в отчёт и `person` в `import_history`.

- [ ] **Step 4: Схема манифеста.** Шаблон `format` — `^amem\.bundle/[123]$`, описание — «Манифест подборки amem.bundle/3 (импорт читает и /1, /2)» — одинаково в `amemo_v1.yaml`, `model_v1.py` и `amemo_v1.schema.json` (`tests/test_v1_generated.py` сверяет их с генератором).

- [ ] **Step 5: Коммит и CI** — `feat(bundle): carry person ids of authors and revisions (amem.bundle/3)`.

---

### Task 6: `person` в API

**Files:**
- Modify: `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` (копия), `amemo/api.py` (`session`, `record`), `amemo/lookup.py` (`_list_page`, `_summary`), `amemo/recipes.py` (`what_changed`), `amemo/service/http_v1.py` (`get_session`), `web/src/api/schema.d.ts`
- Modify: `tests/test_identity_surfaces.py`

- [ ] **Step 1: Тест.**

```python
def test_api_shows_the_person_of_revisions_and_the_session(start, kb):
    client = start()
    assert contract.check(client.get(f"{V1}/session"), "/session", "get")["person"] is None   # ещё не писал
    done = post_submit(client, batch(fact())).json()
    ann = identity.find(kb, PERSON)
    ref = done["records"][0]["ref"]
    assert contract.check(client.get(f"{V1}/session"), "/session", "get")["person"] == ann
    view = contract.check(client.get(f"{V1}/records/{ref}"), "/records/{ref}", "get")
    assert view["person"] == ann and view["agent"] == MODEL
    listed = contract.check(client.get(f"{V1}/records"), "/records", "get")
    assert {item["ref"]: item["person"] for item in listed["items"]}[ref] == ann
    events = contract.check(client.get(f"{V1}/changes"), "/changes", "get")["events"]
    assert [e["person"] for e in events if e["type"] == "revision" and e["ref"] == ref] == [ann]
```

- [ ] **Step 2: Контракт.** Схема `PersonRef {uid: uuid, name: string|null}`; `person` — `oneOf [PersonRef, null]` в `Session`, `RecordSummary`, `RecordView`; `$ref PersonRef` в `ChangeEvent`. Копия в пакете — `cp docs/api/http-v1.openapi.yaml amemo/service/http-v1.openapi.yaml`.

- [ ] **Step 3: Код.** `api.session(..., owner=None)` → `person = identity.find(conn, owner)`, служба передаёт `settings.agent`; `api.record` — человек пакета показанной ревизии (`identity.of_changesets`); `lookup._list_page` — `jsonb_build_object('uid', …, 'name', …)` подзапросом по `cs.person`, `_summary` — `person`; `recipes.what_changed` — тот же подзапрос у ревизий и связей, поле только когда человек есть.

- [ ] **Step 4: Типы интерфейса.** `cd web && npm ci && npm run api:types` — `web/src/api/schema.d.ts`.

- [ ] **Step 5: Коммит и CI** — `feat(api): show the person of revisions, events and the session`.

---

### Task 7: `agentName()` показывает человека

**Files:**
- Modify: `web/src/ui/format.ts`, `web/src/ui/format.test.ts`, `web/src/features/record/Properties.tsx`, `web/src/features/record/RecordPage.tsx`, `web/src/features/changes/event.ts`

- [ ] **Step 1: Тест** (`format.test.ts`):

```ts
test("агент и человек ревизии", () => {
  const anna = { uid: "0190b5a0-0000-7000-8000-000000000001", name: "Анна" };
  expect(agentName("person:anna", "ru", anna)).toBe("Анна");
  expect(agentName("model:claude", "ru", anna)).toBe("claude · для Анна");
  expect(agentName("model:claude", "en", anna)).toBe("claude · for Анна");
  expect(agentName("model:claude", "ru", null)).toBe("claude (модель)");
  expect(agentName("person:anna", "ru", { uid: anna.uid, name: null })).toBe("anna");
});
```

- [ ] **Step 2: Код.**

```ts
type Person = { uid: string; name?: string | null } | null | undefined;

export function agentName(agent: string | null | undefined, lang = "ru", person?: Person) {
  if (!agent) return "";
  const [kind, name] = agent.split(":", 2);
  const shown = person?.name?.trim();
  if (kind === "model") {
    if (shown) return `${name} · ${lang.startsWith("en") ? "for" : "для"} ${shown}`;
    return `${name} (${lang.startsWith("en") ? "model" : "модель"})`;
  }
  return shown || (name ?? agent);
}
```

Места вызова передают человека: `Properties.tsx` и `RecordPage.tsx` — `view.person`; `event.ts` — `e.person` у всех событий, кроме `review` (у решения проверки свой автор, `reviewed_by`).

- [ ] **Step 3: Коммит и CI** — `feat(web): name the person of a revision in agentName`.

---

## Самопроверка плана по спецификации

| Пункт спецификации | Задача |
|---|---|
| таблица `person`, `changeset.person`, `import_history.person` | 1 |
| человек пакета: человек, модель для владельца (служба, `amemo mcp`, CLI), токен — `NULL`, служебные — `NULL` | 2, 3 |
| строка `person` при первой записи, вместе с `agent` | 2 |
| существующие данные: строки людей и `person` их пакетов, модели — `NULL`, повтор ничего не меняет | 2 |
| `amemo identity`, `--name`, `adopt`, отказ при занятом `uid` | 4 |
| экспорт и импорт с людьми, новая версия формата, прежняя читается, пакет импорта — от импортирующего | 5 |
| `person` в `RecordView`, `RecordSummary`, `ChangeEvent`, `Session`; типы интерфейса | 6 |
| `agentName()` | 7 |
| инструменты MCP и хуки не меняются; новых экранов нет | — |
