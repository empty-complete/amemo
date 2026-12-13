# Migration from Obsidian, Server Side — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Человек указывает папку (или загруженный архив) своего хранилища Obsidian; amemo показывает, что заберёт и что не сможет, и переносит заметки в новый кристалл — с папками, связями `[[ ]]`, тегами из шапки и текста, псевдонимами, вложениями и происхождением; повторный перенос в тот же кристалл подтягивает изменения и продолжает прерванный.

**Architecture:** Пакет `amemo/migrate/`: `__init__.py` — общий вид заметки (`Note`, `Link`, `Attachment`, `Source`) и безопасное чтение папки (`walk`: без символических ссылок, пределы распаковки архива); `obsidian.py` — первый источник (папка → `Source`); `writer.py` — одна запись для всех источников: `preview` (без записи в базу) и `write` (файлы → `objects.store_file`, заметки пачками через `check.submit(crystal=…)` с откатом на поштучную запись, затем связи `see_also`); `runs.py` — фоновые запуски службы (состояние — `<state>/migrations/<id>/meta.json`). Происхождение — новые поля `provenance.import_*` схемы LinkML. `api.migration_*` → HTTP `POST /migrations/inspect`, `POST /migrations` (202), `GET /migrations/{id}` и CLI `amemo migrate obsidian PATH --name ИМЯ [--dry-run] [--into КРИСТАЛЛ]`. Инструменты MCP не меняются; веб — только пересборка `web/src/api/schema.d.ts`.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, pytest, LinkML (`tools/gen_schema.py`), `openapi-typescript`. Спецификация: `docs/superpowers/specs/2026-12-13-amemo-migration-obsidian-design.md` (всё, кроме раздела «Интерфейс»). Стоит на `feat/crystals` (PR #166, он — на `feat/person-identity`, PR #164).

**Тесты запускаются только в GitHub Actions** (`ci.yml`: ruff, pytest на PostgreSQL 18, `gen_schema.py --check`; `web.yml`: `api:check`). Шаг «проверить» каждой задачи — `git push` и `gh pr checks --watch`; черновой PR — в базу `feat/crystals`.

---

## Решения там, где спецификация оставила выбор

1. **Происхождение — новые поля `provenance`**: `import_source` (`obsidian`), `import_path`, `import_hash` (`sha256:` исходного текста), `import_created`, `import_updated`. Поля `origin_*` не годятся: они значат «пришло из другой базы amemo», а `authorship` читает `origin_agent` как автора; автор перенесённой заметки — тот, кто переносит (спецификация: «Автор записей — он же»). Схема — `amemo/schema/amemo_v1.yaml`, `model_v1.py` и JSON Schema пересобирает `tools/gen_schema.py`.
2. **Даты источника — только из шапки** (`created`/`date`, `updated`/`modified`), строкой как записаны. Даты файлов при распаковке архива теряются и разные на разных машинах.
3. **Связь — `see_also`**, тот же вид, что даёт `[[ ]]` в редакторе (`web/src/features/write/proposal.ts`, `QuickWrite.tsx`). Она симметрична, поэтому A→B и B→A — одна связь; ссылка на себя (`[[#Раздел]]`, `[[Эта же]]`) связи не даёт; связи с заметкой, не прошедшей проверку, нет. Число связей просмотра — пары принятых заметок, и именно столько строк `link` даёт перенос.
4. **Просмотр проверяет только уровнем 1** (схема, коды словаря, правила шаблонов): он базу только читает. `check.submit` на отказе пишет отклонённый пакет (`records.reject`), а уровню 2 нужны файлы в хранилище — просмотр же «ничего не пишет». Перенос проверяет всеми уровнями; заметка, которую отвергнет только уровень 2–4, видна лишь в итоговом отчёте.
5. **Вложения** — `objects.store_file`: объект и версия по содержимому (то же содержимое — та же версия), без строки `object_path`: путь чужой папки не должен стать ключом пути документов. Неиспользуемые вложения тоже кладутся в хранилище (спецификация: «переносится как файл») и ни к чему не привязаны. `[[файл.pdf]]` без `!` — тоже ссылка на вложение.
6. **Язык слотов** названия и текста — `ru`, если в названии или тексте есть кириллица, иначе `en` (импорт заметок Markdown всегда пишет `ru`).
7. **Фон — поток службы и файл состояния**, без новой таблицы: `<state>/migrations/<id>/meta.json` (владелец как у подборок — `session.owner`). Состояния: `running`, `done`, `failed`, `interrupted`. Остановка службы просит перенос остановиться между шагами и ждёт его — `interrupted`; запуск, который в этом процессе не идёт, а в файле остался `running`, тоже `interrupted`. Продолжение — новый запуск в тот же кристалл (`crystal`): записанное пропускается.
8. **`POST /migrations` читает источник и создаёт кристалл до ответа**: отказ (403, 404, 409, 422) приходит ответом, а не в фоне; пустой кристалл без заметок от неудачного чтения не остаётся.
9. **«Владелец локальной службы»** — как у черновиков на устройстве: нет файла токенов, вход без токена, агент — человек службы (`settings.agent`). Модель у локальной службы и любой вход общей службы получают 403 `forbidden` на `path`. Загрузку (`upload_id`) смотрит её владелец; переносит только человек с правом записи (`_person_crystals`, `ReadOnly`).
10. **Архив** — через существующую загрузку `POST /bundles/inspect` (там пределы распаковки); архив с одной папкой наверху раскрывается в неё, её имя — предлагаемое имя кристалла, иначе «Obsidian». CLI принимает только папку: архив распаковывает интерфейс через службу.
11. **Папки**: глубже восьми уровней — в восьмой с предупреждением; путь, который `folders.check` не принимает, — без папки с предупреждением. В папку встаёт только новый атом: повторный перенос бывшую запись не двигает (как подборка). «Папок» в просмотре — разных папок принятых заметок после обрезки.
12. **Не переносится и считается** по виду: `canvas`, `base`, `dataview` (блоки ```` ```dataview ````/`dataviewjs`), `templater` (`<% … %>`), `block_ref` (`^id` в конце строки и `[[…#^id]]` — сама ссылка на заметку остаётся связью), `settings` (файлы `.obsidian`). Ссылки Markdown `[текст](Папка/Заметка.md)` (настройка Obsidian «ссылки Markdown» вместо `[[ ]]`) — такие же связи, как `[[ ]]`: путь от заметки или от корня хранилища, с `.md` или без, с `#разделом`, `%`-кодировка (`%20`, кириллица) раскрывается; цели нет — ссылка в никуда. Адреса со схемой (`https:`, `mailto:` и прочие) и якорь `#раздел` — не заметки, в коде ссылки не читаются; ссылка Markdown на файл хранилища, не заметку, — вложение, как `![]()` (задача 7).
13. **Отказы проверки при повторном переносе**: не прошедшая заметка пробуется снова и снова отклоняется — `check.submit` пишет отклонённый пакет (`changeset`), атомов, ревизий, связей и файлов это не создаёт.
14. **Ошибки**: `MigrationError` → `invalid` 422 `migration_invalid`, `not_found` 404 `not_found`, `too_large` 413 `too_large`; CLI — по общей таблице (422, 413 → 2; 404 → 4).
15. **Существующий импорт заметок Markdown** (`notes_md.import_`) не меняется; из него вынесен только `notes_md.summary` («простыми словами»), которым пользуются оба.

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/schema/amemo_v1.yaml`, `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json` | поля `provenance.import_*` |
| `amemo/objects.py` | `store_file` |
| `amemo/migrate/__init__.py` (новый) | `Note`, `Link`, `Attachment`, `Source`, `MigrationError`, `walk`, `read_bytes`, `folder_root`, `unpacked_root` |
| `amemo/migrate/obsidian.py` (новый) | источник Obsidian |
| `amemo/migrate/writer.py` (новый) | `preview`, `write` |
| `amemo/migrate/runs.py` (новый) | фоновые запуски |
| `amemo/notes_md.py` | `summary` |
| `amemo/api.py` | `migration_inspect`, `migration_start`, `migration_get`, `migration_run` |
| `amemo/service/app.py`, `amemo/service/http_v1.py`, `amemo/service/problems.py` | `Runs` в lifespan, маршруты `/migrations…`, коды ошибок |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml`, `web/src/api/schema.d.ts` | контракт и типы |
| `amemo/cli/commands/migrate.py` (новый), `amemo/cli/commands/__init__.py` | `amemo migrate obsidian` |
| `tests/fixtures/obsidian-vault/` (новый) | образец хранилища |
| `tests/test_ontology_schema.py`, `tests/test_objects.py` | поля происхождения, `store_file` |
| `tests/test_migrate_obsidian.py`, `tests/test_migrate.py`, `tests/test_service_migrate.py` (новые) | источник, просмотр и перенос, HTTP и CLI |

## Образец хранилища `tests/fixtures/obsidian-vault`

| Файл | Что проверяет |
|------|---------------|
| `Справочник.md` | заголовок `#` как название, `aliases`, теги в шапке и в тексте, даты в шапке |
| `Входящие/Идея.md` | `[[Заметка]]`, `[[псевдоним\|подпись]]`, ссылка в никуда, `[[ ]]` и `#` в коде, в адресе и в блоке кода — не ссылки и не теги |
| `Входящие/Снег.md` | тёзка: `[[Снег#Нормативы]]` из «Проекты/Кампус» ведёт к ближайшему Снегу |
| `Проекты/Кампус/Нагрузка ветра.md` | `[[Заметка#Раздел]]`, путь `[[Проекты/…/Сводка]]`, `![[схема.png]]`, `![](../../Вложения/отчёт.pdf)`, ссылка на блок `^abc123`, вложенный тег |
| `Проекты/Кампус/Снег.md` | `title` в шапке, обратная ссылка (та же связь) |
| `Проекты/Кампус/Расчёты/Сводка.md` | запрос Dataview, шаблон Templater; ссылки Markdown — от корня без `.md` с кириллицей в `%`-кодировке, от заметки с `#разделом`, с `%20`, в никуда, на файл; `https:`, `mailto:`, якорь и ссылки в коде — не ссылки |
| `Глубоко/1/…/8/Дно.md` | девять уровней папок |
| `Ошибка.md` | `kind: nosuchkind` — не проходит проверку |
| `Вложения/лишний.txt` | вложение без ссылки |
| `Доска.canvas`, `.obsidian/app.json`, `.trash/Старое.md` | не переносится; корзина пропускается |

Точные числа: заметок 8, атомов 7, папок 4, тегов 6 (`справка`, `термины`, `идея`, `входящие`, `расчёт`, `проект/кампус`), связей 7, ссылок в никуда 2, файлов 3, неиспользуемых 1, не прошли проверку 1; не переносится — по одному `block_ref`, `canvas`, `dataview`, `settings`, `templater`.

---

### Task 1: Происхождение перенесённой заметки в схеме

**Files:**
- Modify: `amemo/schema/amemo_v1.yaml`; regenerate `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json` (`python tools/gen_schema.py`)
- Modify: `tests/test_ontology_schema.py`

- [ ] **Step 1: Test** (`tests/test_ontology_schema.py`):

```python
def test_import_provenance_fields():
    """Происхождение перенесённой заметки (amemo.migrate): источник, путь, хэш исходного текста, даты источника."""
    p = model_v1.Provenance.model_validate({
        "import_source": "obsidian", "import_path": "Проекты/Кампус/Нагрузка ветра.md",
        "import_hash": "sha256:" + "a" * 64, "import_created": "2024-03-01", "import_updated": "2024-05-02"},
        strict=True)
    assert p.import_source == "obsidian" and p.import_created == "2024-03-01"
    for bad in ({"import_source": "Obsidian"}, {"import_hash": "sha256-c1:" + "0" * 64}):
        with pytest.raises(ValueError):
            model_v1.Provenance.model_validate(bad, strict=True)
```

- [ ] **Step 2: Schema** — в класс `Provenance` (`amemo/schema/amemo_v1.yaml`), затем `python tools/gen_schema.py` (CI сверяет `--check`):

```diff
diff --git a/amemo/schema/amemo_v1.yaml b/amemo/schema/amemo_v1.yaml
index c338251..4449cb6 100644
--- a/amemo/schema/amemo_v1.yaml
+++ b/amemo/schema/amemo_v1.yaml
@@ -636,6 +636,20 @@ classes:
         pattern: '^sha256-c[1-9][0-9]*:[0-9a-f]{64}$'
       origin_agent:
         pattern: '^(person|model):[a-z0-9_.-]+$'
+      import_source:
+        description: >-
+          Программа, из которой заметка перенесена (amemo.migrate): obsidian. Пишет только перенос; автор записи —
+          тот, кто переносит.
+        pattern: '^[a-z][a-z0-9_]*$'
+      import_path:
+        description: Путь заметки в источнике, устойчивый между запусками — по нему повторный перенос находит запись.
+      import_hash:
+        description: sha256 исходного текста заметки — тот же текст повторный перенос пропускает.
+        pattern: '^sha256:[0-9a-f]{64}$'
+      import_created:
+        description: Дата создания заметки в источнике, как она там записана; системные даты amemo не подделываются.
+      import_updated:
+        description: Дата изменения заметки в источнике, как она там записана.
 
   AtomPayload:
     description: >-
```

- [ ] **Commit and CI** — `feat(schema): record where a migrated note came from in provenance`; `git push && gh pr checks --watch`.

---

### Task 2: Файл не из папки документов — в хранилище копий

**Files:**
- Modify: `amemo/objects.py` (`store_file`, строка в описании модуля), `tests/test_objects.py`

- [ ] **Step 1: Test** (`tests/test_objects.py`):

```python
def test_store_file_keeps_a_file_from_outside_the_documents_folder(kb, docs, store, tmp_path):
    """Вложение перенесённой заметки (amemo.migrate): копия в хранилище без пути в object_path; то же содержимое —
    та же версия, и у файла из папки документов тоже."""
    outside = tmp_path / "vault" / "схема.png"
    outside.parent.mkdir()
    outside.write_bytes(b"\x89PNG fixture")
    first = objects.store_file(kb, store, outside, "Вложения/схема.png", agent=AGENT)
    again = objects.store_file(kb, store, outside, "схема.png", agent=AGENT)
    assert first.created and not again.created and (again.object_id, again.n) == (first.object_id, 1)
    record = lookup.get_object(kb, first.object_id)
    assert "logical_paths" not in record and record["kind"] == "file" and record["original_name"] == "схема.png"
    assert record["media_type"] == "image/png"
    assert store.content(first.object_id, 1).read_bytes() == outside.read_bytes()
    shutil.copy(outside, docs / "схема.png")
    assert objects.ingest(kb, store, docs, "схема.png", agent=AGENT).object_id == first.object_id
    assert objects.store_file(kb, store, docs / PDF, "СП 99.pdf", agent=AGENT).created
    ok, log = validate(store.root)
    assert ok, log
```

- [ ] **Step 2: Code** (`amemo/objects.py`, после `ingest`):

```diff
diff --git a/amemo/objects.py b/amemo/objects.py
index bf53bb3..0608e95 100644
--- a/amemo/objects.py
+++ b/amemo/objects.py
@@ -5,6 +5,8 @@
     - путь известен, содержимое новое — следующая версия объекта этого пути; ревизии со ссылкой на прежние
       версии получают пункт source_changed (review.on_new_version) в той же транзакции;
     - иначе — новый объект. Файл копируется в хранилище один раз.
+  store_file(conn, store, file, name, agent=…) — файл не из папки документов (вложение перенесённой заметки) →
+    объект и версия по тем же правилам содержимого, но без пути в object_path.
   web(conn, url) / message(conn, title) — объект без файла: одна версия без digest.
   upload(conn, store, docs, part, path, agent=…) — загруженный файл: в папку документов по пути (не затирая
     другой файл: ObjectError path_taken) и ingest; docs_root — папка документов или ObjectError docs_unavailable.
@@ -211,6 +213,37 @@ def ingest(conn: psycopg.Connection, store: ObjectStore, docs: Path, path: str,
     return Version(object_id, n, digest, "file", created=True)
 
 
+def store_file(conn: psycopg.Connection, store: ObjectStore, file: Path, name: str, *, agent: str) -> Version:
+    """Файл не из папки документов (вложение перенесённой заметки, amemo.migrate) → объект и версия, без пути
+    в object_path: путь чужой папки не должен стать ключом пути документов. Такое содержимое (digest) уже есть — та
+    же версия (created False); иначе новый объект с одной версией и копией в хранилище. Блокировка и порядок — как у
+    ingest."""
+    _require_autocommit(conn)
+    _check_agent(agent)
+    name = _nfc(PurePosixPath(_clean(name)).name) or "file"
+    try:
+        with open(file, "rb") as f:
+            digest = "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
+            size = os.fstat(f.fileno()).st_size
+    except OSError as e:
+        raise ObjectError(f"{name}: the file is not readable ({e.strerror or e})") from e
+    with conn.transaction():
+        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
+        at = _lock(conn)
+        has_files = conn.execute("SELECT EXISTS (SELECT 1 FROM object_version WHERE digest IS NOT NULL)").fetchone()[0]
+        store.init(create=not has_files)
+        row = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s", (digest,)).fetchone()
+        if row is not None:
+            return Version(row[0], row[1], digest, "file", created=False)
+        object_id = uuid7()
+        conn.execute("INSERT INTO object (id, kind, original_name, media_type, created_at) "
+                     "VALUES (%s, 'file', %s, %s, %s)", (object_id, name, mimetypes.guess_type(name)[0], at))
+        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
+                     "VALUES (%s, 'file', 1, %s, %s, %s)", (object_id, digest, size, at))
+        store.add_version(object_id, 1, Path(file), name, digest, user=agent, message=f"amemo: {name}")
+    return Version(object_id, 1, digest, "file", created=True)
+
+
 UPLOADS = "Загрузки"                     # папка загрузок в папке документов: путь по умолчанию — Загрузки/<имя>
 # os.link не умеет здесь ссылку (файловая система без жёстких ссылок, другой том) — тогда os.replace после проверки
 NO_LINKS = frozenset({errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP, errno.EXDEV})
```

- [ ] **Commit and CI** — `feat(objects): keep a file from outside the documents folder`; `git push && gh pr checks --watch`.

---

### Task 3: Общий вид заметки и источник Obsidian

**Files:**
- Create: `amemo/migrate/__init__.py`, `amemo/migrate/obsidian.py`, `tests/fixtures/obsidian-vault/…` (таблица выше), `tests/test_migrate_obsidian.py`

- [ ] **Step 1: Fixture vault** — файлы из таблицы «Образец хранилища». Содержимое заметок (бинарные `схема.png` и `отчёт.pdf` — несколько байт с сигнатурой PNG и PDF):

`Справочник.md`:

````markdown
---
aliases: [Глоссарий, "Словарь терминов"]
tags: [справка]
created: 2024-03-01
updated: 2024-05-02
---
# Справочник

Термины проекта. #термины
````

`Входящие/Идея.md`:

````markdown
---
tags: идея
---
Мысль о ветре: см. [[Нагрузка ветра]] и [[Глоссарий|словарь]].

Ссылка в никуда: [[Несуществующая заметка]].

Код: `[[Справочник]]` и `#не_тег`, адрес https://example.org/#якорь.

```python
# комментарий — не заголовок и не тег
x = "[[Снег]] #тоже_не_тег"
```

#входящие
````

`Входящие/Снег.md`:

````markdown
Снег во входящих: тёзка заметки из проекта.
````

`Проекты/Кампус/Нагрузка ветра.md`:

````markdown
# Нагрузка ветра

Расчёт по [[Снег#Нормативы]] и [[Проекты/Кампус/Расчёты/Сводка]]. #расчёт #проект/кампус

![[схема.png]]

Отчёт: ![отчёт](../../Вложения/отчёт.pdf)

Абзац с блоком ^abc123
````

`Проекты/Кампус/Снег.md`:

````markdown
---
title: Снеговая нагрузка
tags: [расчёт]
---
## Нормативы

Ссылка обратно: [[Нагрузка ветра]]. Вторая на то же: [[Нагрузка ветра|ветер]].
````

`Проекты/Кампус/Расчёты/Сводка.md`:

````markdown
Сводка расчётов для [[Справочник]].

```dataview
LIST FROM #расчёт
```

<% tp.date.now() %>
````

`Глубоко/1/2/3/4/5/6/7/8/Дно.md`:

````markdown
Самая глубокая заметка.
````

`Ошибка.md`:

````markdown
---
kind: nosuchkind
---
Эта заметка не пройдёт проверку и ссылается на [[Справочник]].
````

`Вложения/лишний.txt`:

````markdown
Вложение, на которое не ссылается ни одна заметка.
````

`Доска.canvas`:

````markdown
{"nodes": [], "edges": []}
````

`.obsidian/app.json`:

````markdown
{"attachmentFolderPath": "Вложения"}
````

`.trash/Старое.md`:

````markdown
Удалённая заметка в корзине Obsidian.
````

- [ ] **Step 2: Tests** `tests/test_migrate_obsidian.py`:

```python
"""Источник Obsidian (amemo/migrate/obsidian.py) без базы: образец хранилища tests/fixtures/obsidian-vault — вложенные
папки, кириллица, связи трёх видов, ссылка в никуда, вложения с ссылкой и без, теги в шапке и в тексте, псевдонимы,
.canvas; ссылки и теги не читаются в коде, адресах и заголовках; чтение папки не выходит по символическим ссылкам и
держит пределы распаковки архива."""
import os
import shutil
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, folder_root, obsidian, unpacked_root

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def test_the_sample_vault_is_read_whole(vault):
    source = obsidian.read(vault)
    found = notes(source)
    assert source.kind == "obsidian" and source.name == "Хранилище"
    assert sorted(found) == ["Входящие/Идея.md", "Входящие/Снег.md", "Глубоко/1/2/3/4/5/6/7/8/Дно.md", "Ошибка.md",
                             "Проекты/Кампус/Нагрузка ветра.md", "Проекты/Кампус/Расчёты/Сводка.md",
                             "Проекты/Кампус/Снег.md", "Справочник.md"]            # .trash и .obsidian — нет
    assert [(a.path, a.size) for a in source.attachments] == [
        (p, (vault / p).stat().st_size) for p in ("Вложения/лишний.txt", "Вложения/отчёт.pdf", "Вложения/схема.png")]
    assert source.unused == ["Вложения/лишний.txt"]
    assert source.dangling == [("Входящие/Идея.md", "[[Несуществующая заметка]]")]
    assert source.unsupported == {"settings": 1, "canvas": 1, "block_ref": 1, "dataview": 1, "templater": 1}
    assert source.warnings == []


def test_titles_tags_aliases_and_dates(vault):
    found = notes(obsidian.read(vault))
    ref = found["Справочник.md"]
    assert (ref.title, ref.tags, ref.aliases) == ("Справочник", ["справка", "термины"], ["Глоссарий", "Словарь терминов"])
    assert (ref.created, ref.updated) == ("2024-03-01", "2024-05-02")
    assert ref.hash.startswith("sha256:") and ref.folder is None
    assert found["Проекты/Кампус/Снег.md"].title == "Снеговая нагрузка"                    # title из шапки
    assert found["Входящие/Идея.md"].title == "Идея"                                       # имя файла
    assert found["Входящие/Идея.md"].tags == ["идея", "входящие"]        # не из кода, адреса и комментария
    assert found["Проекты/Кампус/Нагрузка ветра.md"].tags == ["расчёт", "проект/кампус"]
    assert found["Проекты/Кампус/Расчёты/Сводка.md"].tags == []                   # #расчёт — в запросе dataview
    assert found["Ошибка.md"].kind == "nosuchkind"
    assert found["Глубоко/1/2/3/4/5/6/7/8/Дно.md"].folder == "Глубоко/1/2/3/4/5/6/7/8"


def test_three_link_forms_the_closest_target_and_attachments(vault):
    found = notes(obsidian.read(vault))
    idea = found["Входящие/Идея.md"]
    assert [(lk.target, lk.label) for lk in idea.links] == [
        ("Проекты/Кампус/Нагрузка ветра.md", None),           # [[Заметка]]
        ("Справочник.md", "словарь"),                          # [[псевдоним|подпись]]
        (None, None)]                                          # в никуда; [[Справочник]] в коде — не ссылка
    wind = found["Проекты/Кампус/Нагрузка ветра.md"]
    # [[Снег#Нормативы]] — ближайший Снег, в той же папке, а не во «Входящих»; путь — [[Проекты/…/Сводка]]
    assert [lk.target for lk in wind.links] == ["Проекты/Кампус/Снег.md", "Проекты/Кампус/Расчёты/Сводка.md"]
    assert wind.links[0].text == "[[Снег#Нормативы]]" and wind.body[wind.links[0].at:].startswith("[[Снег#")
    assert wind.attachments == ["Вложения/схема.png", "Вложения/отчёт.pdf"]      # ![[файл]] и ![](../../файл)
    assert [lk.target for lk in found["Проекты/Кампус/Снег.md"].links] == ["Проекты/Кампус/Нагрузка ветра.md"] * 2


@pytest.mark.parametrize("text, tags", [
    ("# Заголовок\n\n## Раздел", []),
    ("#тег и #второй_тег, #проект/кампус.", ["тег", "второй_тег", "проект/кампус"]),
    ("адрес https://example.org/#якорь и a#b", []),
    ("`#код` и\n```\n#блок\n```\n~~~\n#тильды\n~~~", []),
    ("[[#Раздел]] и [ссылка](#якорь) и #2024 и #2024-й", ["2024-й"]),
])
def test_inline_tags(text, tags):
    assert obsidian.inline_tags(text) == tags


def test_symbolic_links_are_not_followed(vault, tmp_path):
    outside = tmp_path / "чужое"
    outside.mkdir()
    (outside / "Секрет.md").write_text("Чужая заметка вне хранилища.", encoding="utf-8")
    try:
        os.symlink(outside, vault / "Ссылка на папку", target_is_directory=True)
        os.symlink(outside / "Секрет.md", vault / "Секрет.md")
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links are not available here")
    source = obsidian.read(vault)
    assert "Секрет.md" not in notes(source) and not [n for n in notes(source) if n.startswith("Ссылка")]
    assert set(source.warnings) == {"Ссылка на папку: a symbolic link — skipped",
                                    "Секрет.md: a symbolic link — skipped"}


def test_limits_of_the_archive_apply_to_a_folder(vault, monkeypatch):
    monkeypatch.setattr(bundle, "MAX_MEMBERS", 5)
    with pytest.raises(MigrationError) as e:
        obsidian.read(vault)
    assert e.value.code == "too_large"
    monkeypatch.setattr(bundle, "MAX_MEMBERS", 200_000)
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    with pytest.raises(MigrationError) as e:
        obsidian.read(vault)
    assert e.value.code == "too_large"


def test_folder_root_and_unpacked_root(vault, tmp_path):
    assert folder_root(str(vault)) == vault.resolve()
    for bad, code in (("Хранилище", "invalid"), (str(tmp_path / "нет"), "not_found"),
                      (str(vault / "Справочник.md"), "invalid"), ("", "invalid")):
        with pytest.raises(MigrationError) as e:
            folder_root(bad)
        assert e.value.code == code
    only = tmp_path / "архив"
    shutil.copytree(VAULT, only / "Моё хранилище")
    assert unpacked_root(only) == (only / "Моё хранилище", "Моё хранилище")    # одна папка наверху
    assert unpacked_root(tmp_path) == (tmp_path, None)                     # наверху две папки
    empty = tmp_path / "пусто"
    empty.mkdir()
    (empty / "файл.txt").write_text("не заметка", encoding="utf-8")
    with pytest.raises(MigrationError):
        obsidian.read(empty)
```

- [ ] **Step 3: Code** `amemo/migrate/__init__.py`:

```python
"""Перенос заметок из других программ (спецификация 2026-12-13-amemo-migration-obsidian-design).

Чтение источника отделено от записи в amemo. Источник (amemo/migrate/obsidian.py; позже Notion, Evernote) читает
свою папку и отдаёт Source — заметки Note в одном виде, вложения Attachment, ссылки в никуда, то, что не переносится,
и предупреждения. Запись (amemo/migrate/writer.py) одна для всех источников: просмотр без записи в базу, новый
кристалл, атомы, связи, файлы, отчёт. Фоновые запуски службы — amemo/migrate/runs.py.

Папка источника — недоверенный ввод: walk не идёт по символическим ссылкам (ни на файлы, ни на папки — они
пропускаются с предупреждением, так из выбранной папки не выйти), служебные папки (.obsidian, .trash, .git и прочие
с точкой) пропускаются, а число файлов и их общий размер ограничены теми же пределами, что распаковка архива
(bundle.MAX_MEMBERS, bundle.MAX_UNPACKED). Файл читается с O_NOFOLLOW: подменённый ссылкой после обхода не
прочитается.
"""
from __future__ import annotations

import hashlib
import os
import stat
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from .. import bundle

SKIP_DIRS = frozenset({".obsidian", ".trash", ".git"})


class MigrationError(ValueError):
    """Источник не читается или вызов неверен. code: invalid (не папка, нет заметок, неверный путь), not_found
    (нет такой папки), too_large (сверх пределов распаковки)."""

    def __init__(self, message: str, *, code: str = "invalid"):
        super().__init__(message)
        self.code = code


@dataclass
class Link:
    """Ссылка заметки на другую: target — путь заметки-цели в источнике (None — ссылка в никуда), text — как она
    записана, label — подпись, at — место в тексте (смещение в теле)."""
    target: str | None
    text: str
    label: str | None = None
    at: int = 0


@dataclass
class Attachment:
    """Вложенный файл источника: путь в источнике, размер, файл на диске."""
    path: str
    size: int
    file: Path


@dataclass
class Note:
    """Заметка источника в общем виде (таблица «Общее устройство импортёров» спецификации)."""
    path: str                               # путь в источнике, устойчивый между запусками
    title: str
    body: str                               # текст в Markdown, как в источнике
    tags: list[str] = field(default_factory=list)
    aliases: list[str] = field(default_factory=list)
    links: list[Link] = field(default_factory=list)
    attachments: list[str] = field(default_factory=list)     # пути вложений источника, в порядке появления
    created: str | None = None
    updated: str | None = None
    hash: str = ""                          # sha256:<hex> исходного текста — по нему повторный перенос её пропускает
    folder: str | None = None               # папка в источнике (путь без имени файла)
    kind: str | None = None                 # вид атома из шапки (kind), иначе note
    summary: str | None = None              # «простыми словами» из шапки (summary, description)
    amemo_id: str | None = None             # заметка, выгруженная из amemo: та же запись


@dataclass
class Source:
    """Что источник отдал записи: заметки, вложения, ссылки в никуда (путь заметки, как записана), неиспользуемые
    вложения, то, что не переносится (вид → число файлов или вхождений), предупреждения и предлагаемое имя кристалла."""
    kind: str                               # obsidian
    name: str
    notes: list[Note] = field(default_factory=list)
    attachments: list[Attachment] = field(default_factory=list)
    dangling: list[tuple[str, str]] = field(default_factory=list)
    unused: list[str] = field(default_factory=list)          # вложения, на которые не ссылается ни одна заметка
    unsupported: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


def walk(root: Path) -> tuple[list[tuple[str, Path, int]], list[str], dict[str, int]]:
    """Обычные файлы папки root: (путь от корня POSIX, файл, размер) по порядку путей. Символические ссылки не
    читаются — их пути в предупреждениях; файлы служебных папок не читаются — их число по имени папки (вторая
    часть ответа — предупреждения, третья — {.obsidian: n}). Сверх пределов распаковки — MigrationError
    too_large."""
    root = Path(root)
    files: list[tuple[str, Path, int]] = []
    warnings: list[str] = []
    hidden: dict[str, int] = {}
    total = 0
    for top, dirs, names in os.walk(root, followlinks=False):
        here = Path(top)
        rel_top = here.relative_to(root)
        keep = []
        for d in sorted(dirs):
            entry = here / d
            rel = (rel_top / d).as_posix()
            if entry.is_symlink():
                warnings.append(f"{rel}: a symbolic link — skipped")
            elif d.startswith("."):
                hidden[d] = hidden.get(d, 0) + sum(len(n) for _, _, n in os.walk(entry, followlinks=False))
            else:
                keep.append(d)
        dirs[:] = keep
        for name in sorted(names):
            entry = here / name
            rel = (rel_top / name).as_posix()
            try:
                info = entry.lstat()
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode):
                warnings.append(f"{rel}: a symbolic link — skipped")
                continue
            if not stat.S_ISREG(info.st_mode) or name.startswith("."):
                continue
            files.append((rel, entry, info.st_size))
            total += info.st_size
            if len(files) > bundle.MAX_MEMBERS:
                raise MigrationError(f"{root.name}: more than {bundle.MAX_MEMBERS} files — over the limit",
                                     code="too_large")
            if total > bundle.MAX_UNPACKED:
                raise MigrationError(f"{root.name}: the files are over the limit of {bundle.MAX_UNPACKED} bytes",
                                     code="too_large")
    files.sort(key=lambda f: f[0])
    return files, warnings, hidden


def read_bytes(file: Path) -> bytes:
    """Содержимое обычного файла, не переходя по символической ссылке (O_NOFOLLOW, где он есть)."""
    fd = os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
    with os.fdopen(fd, "rb") as f:
        return f.read()


def digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def folder_root(path) -> Path:
    """Папка источника по пути с этой машины: абсолютный путь к существующей папке; иначе MigrationError."""
    if not isinstance(path, str) or not path.strip() or "\x00" in path:
        raise MigrationError("path: the absolute path of a folder is required")
    root = Path(path.strip()).expanduser()
    if not root.is_absolute():
        raise MigrationError(f"{path}: an absolute path is required")
    if not root.exists():
        raise MigrationError(f"{path}: no such folder", code="not_found")
    if not root.is_dir():
        raise MigrationError(f"{path}: not a folder")
    return root.resolve()


def unpacked_root(root: Path) -> tuple[Path, str | None]:
    """Корень распакованного архива хранилища: архив с одной папкой наверху и без файлов рядом — эта папка (и её
    имя как предлагаемое имя кристалла), иначе сам корень и None."""
    root = Path(root)
    entries = [e for e in root.iterdir() if not e.name.startswith(".")]
    if len(entries) == 1 and entries[0].is_dir() and not entries[0].is_symlink():
        return entries[0], entries[0].name
    return root, None


def posix_parent(path: str) -> str | None:
    parent = PurePosixPath(path).parent.as_posix()
    return None if parent == "." else parent
```

`amemo/migrate/obsidian.py`:

```python
"""Источник Obsidian: папка хранилища → Source (amemo/migrate/__init__.py).

Заметка — файл .md (шапка и название — notes_md.parse: title, первый заголовок # или имя файла). Ссылки:
[[Заметка]], [[Заметка|подпись]], [[Заметка#Раздел]] (и [[Заметка#^блок]]); ![[файл]] и ![подпись](файл) —
вложения; ![[Заметка]] — тоже ссылка. Цель ищется как в Obsidian, без учёта регистра: по пути, по имени файла без
расширения, по псевдониму (aliases); при нескольких совпадениях — ближайшая к заметке по пути (общая папка
длиннее, затем путь короче). Теги — из шапки (tags, tag) и #теги в тексте; псевдонимы — aliases, alias.

Код не читается: в блоках ``` и ~~~ и во `встроенном коде` нет ни ссылок, ни тегов. Тег — # в начале строки или
после пробела, затем буквы, цифры, «_», «-», «/» и хотя бы один знак не цифра: «# Заголовок» — заголовок, а
адрес https://x.org/#якорь — не тег (перед # нет пробела); [[#Раздел]] и ссылки Markdown для тегов не читаются.

Не переносится и считается: холсты .canvas, файлы .base, запросы Dataview (блоки ```dataview / dataviewjs),
шаблоны Templater (<% … %>), ссылки на блоки (^id в конце строки и [[…#^id]]), настройки и данные плагинов
(файлы .obsidian). Даты — created и updated из шапки (также date и modified), как они там записаны: файловые
даты при распаковке архива теряются, а системные даты amemo не подделываются."""
from __future__ import annotations

import re
import unicodedata
from datetime import date, datetime
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from .. import notes_md
from . import Attachment, Link, MigrationError, Note, Source, digest, posix_parent, read_bytes, walk

KIND = "obsidian"
UNSUPPORTED_FILES = {".canvas": "canvas", ".base": "base"}
_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([\w-]*)[^\n]*\n.*?(?:^[ \t]{0,3}\1[ \t]*$|\Z)", re.M | re.S)
_INLINE_CODE = re.compile(r"(`+)(?!`).+?(?<!`)\1", re.S)
_WIKI = re.compile(r"(!?)\[\[([^\[\]\n]+?)\]\]")
_MD_EMBED = re.compile(r"!\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")
_MD_LINK = re.compile(r"\[[^\]\n]*\]\([^)\n]*\)")
_URL = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+", re.I)
_TAG = re.compile(r"(?:(?<=\s)|^)#([\w/-]+)", re.M)
_BLOCK = re.compile(r"\s\^[A-Za-z0-9-]+[ \t]*$", re.M)
_TEMPLATER = re.compile(r"<%.*?%>", re.S)
_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)


def _key(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


def _blank(text: str, pattern: re.Pattern) -> str:
    """Текст, где совпадения pattern заменены пробелами той же длины: места в тексте не сдвигаются."""
    return pattern.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), text)


def _strings(value) -> list[str]:
    items = value if isinstance(value, list) else [value] if isinstance(value, str) else []
    out = []
    for item in items:
        text = str(item).strip() if isinstance(item, (str, int, float)) else ""
        if text and text not in out:
            out.append(text)
    return out


def _date(value) -> str | None:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, str) and value.strip():
        return value.strip()[:64]
    return None


def inline_tags(text: str) -> list[str]:
    """#теги текста вне кода, ссылок и адресов, в порядке появления; «# Заголовок» — не тег."""
    text = _blank(_blank(text, _FENCE), _INLINE_CODE)
    for pattern in (_WIKI, _MD_LINK, _URL):
        text = _blank(text, pattern)
    out = []
    for m in _TAG.finditer(text):
        tag = m.group(1).strip("/")
        if tag and not tag.replace("/", "").replace("-", "").replace("_", "").isdigit() and tag not in out:
            out.append(tag)
    return out


def code_free(text: str) -> str:
    """Текст без блоков и встроенного кода (заменены пробелами): в нём ищутся ссылки и вложения."""
    return _blank(_blank(text, _FENCE), _INLINE_CODE)


class _Index:
    """Пути заметок и вложений хранилища для поиска цели ссылки, как в Obsidian."""

    def __init__(self, notes: dict[str, dict], files: list[str]):
        self.by_path: dict[str, str] = {}
        self.by_name: dict[str, list[str]] = {}
        self.by_alias: dict[str, list[str]] = {}
        for path, note in notes.items():
            self.by_path[_key(path[:-3])] = path
            self.by_name.setdefault(_key(PurePosixPath(path).stem), []).append(path)
            for alias in note["aliases"]:
                self.by_alias.setdefault(_key(alias), []).append(path)
        self.file_path = {_key(p): p for p in files}
        self.file_name: dict[str, list[str]] = {}
        for p in files:
            self.file_name.setdefault(_key(PurePosixPath(p).name), []).append(p)

    @staticmethod
    def _closest(found: list[str], here: str) -> str | None:
        if not found:
            return None
        folder = PurePosixPath(here).parent.parts

        def rank(path: str):
            parts = PurePosixPath(path).parent.parts
            common = 0
            for a, b in zip(folder, parts):
                if a != b:
                    break
                common += 1
            return -common, len(path), path
        return min(found, key=rank)

    @staticmethod
    def _relative(here: str, target: str) -> str | None:
        """Путь цели от папки заметки (../x, ./x); выше корня хранилища — None."""
        parts: list[str] = list(PurePosixPath(here).parent.parts)
        for part in PurePosixPath(target).parts:
            if part == "..":
                if not parts:
                    return None
                parts.pop()
            elif part != ".":
                parts.append(part)
        return "/".join(parts)

    def note(self, target: str, here: str) -> str | None:
        name = target[:-3] if target.lower().endswith(".md") else target
        if "/" in name:
            found = self.by_path.get(_key(name.lstrip("/")))
            if found is None and (rel := self._relative(here, name)) is not None:
                found = self.by_path.get(_key(rel))
            return found
        return self._closest(self.by_name.get(_key(name), []), here) or \
            self._closest(self.by_alias.get(_key(name), []), here)

    def file(self, target: str, here: str) -> str | None:
        if "/" in target:
            found = self.file_path.get(_key(target.lstrip("/")))
            if found is None and (rel := self._relative(here, target)) is not None:
                found = self.file_path.get(_key(rel))
            return found
        return self._closest(self.file_name.get(_key(target), []), here)


def _links(path: str, body: str, index: _Index, unsupported: dict[str, int]) -> tuple[list[Link], list[str], list[str]]:
    """Ссылки заметки на заметки, пути вложений и ссылки в никуда (как записаны)."""
    text = code_free(body)
    links: list[Link] = []
    files: list[str] = []
    dangling: list[str] = []
    for m in _WIKI.finditer(text):
        inner = m.group(2)                            # ![[Заметка]] — тоже ссылка, ![[файл]] — вложение
        target, _, label = inner.partition("|")
        target = target.rstrip("\\").strip()          # [[Заметка\|подпись]] в таблице
        name, _, section = target.partition("#")
        if section.startswith("^"):
            unsupported["block_ref"] = unsupported.get("block_ref", 0) + 1
        name = name.strip()
        if not name:                                  # [[#Раздел]] — ссылка внутри той же заметки
            continue
        note = index.note(name, path)
        if note is not None:
            links.append(Link(note, m.group(0), label.strip() or None, m.start()))
            continue
        file = index.file(name, path)
        if file is not None:
            if file not in files:
                files.append(file)
            continue
        dangling.append(m.group(0))
        links.append(Link(None, m.group(0), label.strip() or None, m.start()))
    for m in _MD_EMBED.finditer(text):
        raw = m.group(1).strip("<>")
        if _SCHEME.match(raw):                        # https:, data: — не файл хранилища
            continue
        file = index.file(unquote(raw), path)
        if file is not None:
            if file not in files:
                files.append(file)
        else:
            dangling.append(m.group(0))
    return links, files, dangling


def read(root: Path, *, name: str | None = None) -> Source:
    """Хранилище Obsidian в папке root → Source. Нет ни одной заметки — MigrationError."""
    root = Path(root)
    found, warnings, hidden = walk(root)
    source = Source(KIND, name or root.name or "Obsidian", warnings=warnings)
    if hidden.get(".obsidian"):
        source.unsupported["settings"] = hidden[".obsidian"]
    raw: dict[str, dict] = {}
    files: dict[str, tuple] = {}
    for rel, file, size in found:
        suffix = PurePosixPath(rel).suffix.lower()
        if suffix == ".md":
            data = read_bytes(file)
            text = data.decode("utf-8", errors="replace")
            note = notes_md.parse(text, PurePosixPath(rel).stem)
            meta = note["meta"]
            raw[rel] = {"note": note, "meta": meta, "hash": digest(data),
                        "aliases": list(dict.fromkeys(_strings(meta.get("aliases")) + _strings(meta.get("alias"))))}
        elif suffix in UNSUPPORTED_FILES:
            kind = UNSUPPORTED_FILES[suffix]
            source.unsupported[kind] = source.unsupported.get(kind, 0) + 1
        else:
            files[rel] = (file, size)
    if not raw:
        raise MigrationError(f"{root.name}: no notes (.md) in the folder")
    index = _Index(raw, list(files))
    used: set[str] = set()
    for rel, item in raw.items():
        note, meta = item["note"], item["meta"]
        body = note["body"]
        dataview = sum(1 for m in _FENCE.finditer(body) if m.group(2).lower() in ("dataview", "dataviewjs"))
        if dataview:
            source.unsupported["dataview"] = source.unsupported.get("dataview", 0) + dataview
        if templater := len(_TEMPLATER.findall(code_free(body))):
            source.unsupported["templater"] = source.unsupported.get("templater", 0) + templater
        if blocks := len(_BLOCK.findall(code_free(body))):
            source.unsupported["block_ref"] = source.unsupported.get("block_ref", 0) + blocks
        links, attached, dangling = _links(rel, body, index, source.unsupported)
        used.update(attached)
        source.dangling += [(rel, text) for text in dangling]
        tags = list(dict.fromkeys(notes_md._tags(meta.get("tags")) + notes_md._tags(meta.get("tag"))
                                  + notes_md._tags(inline_tags(body))))
        source.notes.append(Note(
            path=rel, title=note["title"], body=body, tags=tags, aliases=item["aliases"], links=links,
            attachments=attached, created=_date(meta.get("created", meta.get("date"))),
            updated=_date(meta.get("updated", meta.get("modified"))), hash=item["hash"], folder=posix_parent(rel),
            kind=str(meta["kind"]) if meta.get("kind") else None,
            summary=str(meta.get("summary") or meta.get("description") or "").strip() or None,
            amemo_id=str(meta["amemo_id"]) if meta.get("amemo_id") else None))
    source.attachments = [Attachment(rel, size, file) for rel, (file, size) in files.items()]
    source.unused = [rel for rel in files if rel not in used]
    return source
```

- [ ] **Commit and CI** — `feat(migrate): read an Obsidian vault into the common note form`; `git push && gh pr checks --watch`.

---

### Task 4: Просмотр и перенос в кристалл

**Files:**
- Create: `amemo/migrate/writer.py`, `tests/test_migrate.py`
- Modify: `amemo/notes_md.py` (`summary`), `amemo/api.py` (`migration_*`)

- [ ] **Step 1: Tests** `tests/test_migrate.py`:

```python
"""Перенос хранилища Obsidian в кристалл на PostgreSQL 18 (спецификация 2026-12-13-amemo-migration-obsidian-design,
«Проверка»): просмотр даёт точные числа образца и ничего не пишет в базу; перенос — новый кристалл с заданным именем,
атомы, связи, файлы и теги — как в просмотре, заметка с нарушением — в отчёте; повторный перенос без изменений
ничего не создаёт, изменённая заметка — новая ревизия, удалённая — в отчёте; прерванный перенос продолжается."""
import shutil
import threading
from pathlib import Path

import pytest

from amemo import api, db
from amemo.migrate import obsidian, writer

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"
PERSON = "person:alice"
COUNTS = {"notes": 8, "atoms": 7, "folders": 4, "tags": 6, "links": 5, "dangling": 1, "files": 3, "unused": 1,
          "rejected": 1}
KEPT = ("atom", "atom_revision", "link", "object", "object_version", "crystal", "folder_log")


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")         # уровень 4 — только текст
    db.prepare(pg)
    return pg


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def rows(conn) -> dict[str, int]:
    """Число строк каждой таблицы схемы теста."""
    tables = [r[0] for r in conn.execute("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() "
                                         "ORDER BY tablename")]
    return {t: conn.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}


def migrate(kb, store, docs, vault, **kw) -> dict:
    return api.migration_run(kb, store, docs, agent=PERSON, path=str(vault), **kw)


def atoms(kb, crystal) -> dict[str, tuple]:
    """Атомы кристалла: путь заметки → (id, тело текущей ревизии, номер ревизии, папка)."""
    found = kb.execute("SELECT a.id, r.payload, r.n, a.folder FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                       "WHERE a.crystal = %s", (crystal,)).fetchall()
    return {p["provenance"]["import_path"]: (rid, p, n, folder) for rid, p, n, folder in found}


def links(kb, ids) -> set[frozenset]:
    return {frozenset(r) for r in kb.execute("SELECT src_atom, dst_atom FROM link WHERE rel = 'see_also' "
                                             "AND retired_at IS NULL AND src_atom = ANY(%s)", (list(ids),))}


def test_preview_gives_exact_numbers_and_writes_nothing(kb, vault, tmp_path):
    before = rows(kb)
    report = api.migration_inspect(kb, tmp_path / "state", agent=PERSON, owner=PERSON, local_owner=True,
                                   path=str(vault))
    assert rows(kb) == before
    assert not (tmp_path / "objects").exists()                         # хранилище копий не тронуто
    size = sum(f.stat().st_size for f in (vault / "Вложения").iterdir())
    assert report["counts"] == {**COUNTS, "files_size": size}
    assert report["source"] == "obsidian" and report["name"] == "Хранилище"
    assert report["dangling"] == [{"path": "Входящие/Идея.md", "text": "[[Несуществующая заметка]]"}]
    assert report["unused"] == ["Вложения/лишний.txt"]
    assert report["unsupported"] == [{"kind": k, "count": 1}
                                     for k in ("block_ref", "canvas", "dataview", "settings", "templater")]
    assert [r["path"] for r in report["rejected"]] == ["Ошибка.md"]
    assert "nosuchkind" in report["rejected"][0]["reason"]
    assert report["warnings"] == ["Глубоко/1/2/3/4/5/6/7/8/Дно.md: the folder is deeper than 8 levels — placed into "
                                  "Глубоко/1/2/3/4/5/6/7"]


def test_import_into_a_new_crystal_matches_the_preview(kb, store, docs, vault):
    plan = writer.preview(kb, obsidian.read(vault), agent=PERSON)["counts"]
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    crystal = done["crystal"]
    assert crystal["name"] == "Из Obsidian"
    assert kb.execute("SELECT name FROM crystal WHERE id = %s", (crystal["id"],)).fetchone()[0] == "Из Obsidian"
    found = atoms(kb, crystal["id"])
    assert len(found) == plan["atoms"] == done["counts"]["atoms"] == 7
    ids = {path: rid for path, (rid, *_) in found.items()}
    made = links(kb, ids.values())
    assert len(made) == plan["links"] == done["counts"]["links"] == 5
    assert len({t for _, p, *_ in found.values() for t in p.get("tags", [])}) == plan["tags"] == done["counts"]["tags"]
    assert kb.execute("SELECT count(*) FROM object").fetchone()[0] == plan["files"] == done["counts"]["files"] == 3
    assert [r["path"] for r in done["rejected"]] == ["Ошибка.md"] and "Ошибка.md" not in found
    assert done["unused"] == ["Вложения/лишний.txt"] and done["missing"] == []
    # связь [[Снег#Нормативы]] — с ближайшим Снегом; автор записей — тот, кто переносит
    assert frozenset((ids["Проекты/Кампус/Нагрузка ветра.md"], ids["Проекты/Кампус/Снег.md"])) in made
    assert not [pair for pair in made if ids["Входящие/Снег.md"] in pair]
    agents = kb.execute("SELECT DISTINCT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                        "WHERE r.atom_id = ANY(%s)", (list(ids.values()),)).fetchall()
    assert agents == [(PERSON,)]


def test_a_record_keeps_text_tags_aliases_files_folder_and_provenance(kb, store, docs, vault):
    done = migrate(kb, store, docs, vault, name="Из Obsidian")
    found = atoms(kb, done["crystal"]["id"])
    _, wind, _, folder = found["Проекты/Кампус/Нагрузка ветра.md"]
    assert wind["label"] == {"ru": "Нагрузка ветра"} and folder == "Проекты/Кампус"
    assert "[[Снег#Нормативы]]" in wind["body"]["ru"]                   # запись [[ ]] в тексте остаётся
    assert wind["tags"] == ["расчёт", "проект/кампус"]
    assert [a["name"] for a in wind["attachments"]] == ["схема.png", "отчёт.pdf"]
    assert all(a["digest"].startswith("sha256:") for a in wind["attachments"])
    provenance = wind["provenance"]
    assert provenance["import_source"] == "obsidian" and provenance["import_path"] == "Проекты/Кампус/Нагрузка ветра.md"
    assert provenance["import_hash"] == obsidian.digest((vault / "Проекты/Кампус/Нагрузка ветра.md").read_bytes())
    _, ref, _, _ = found["Справочник.md"]
    assert ref["aliases"] == ["Глоссарий", "Словарь терминов"]
    assert (ref["provenance"]["import_created"], ref["provenance"]["import_updated"]) == ("2024-03-01", "2024-05-02")
    assert found["Глубоко/1/2/3/4/5/6/7/8/Дно.md"][3] == "Глубоко/1/2/3/4/5/6/7"           # восьмой уровень
    assert found["Справочник.md"][3] is None


def test_repeated_import(kb, store, docs, vault):
    crystal = migrate(kb, store, docs, vault, name="Из Обсидиана")["crystal"]["id"]
    before = rows(kb)
    again = migrate(kb, store, docs, vault, crystal=crystal)
    assert {k: again["counts"][k] for k in ("atoms", "revised", "same", "links")} == \
        {"atoms": 0, "revised": 0, "same": 7, "links": 0}
    after = rows(kb)
    assert {t: after[t] for t in KEPT} == {t: before[t] for t in KEPT}          # ничего не создано
    snow = vault / "Входящие" / "Снег.md"
    snow.write_text("Снег во входящих: правка в Obsidian.\n", encoding="utf-8")
    (vault / "Входящие" / "Идея.md").unlink()
    changed = migrate(kb, store, docs, vault, crystal=crystal)
    assert {k: changed["counts"][k] for k in ("atoms", "revised", "same")} == {"atoms": 0, "revised": 1, "same": 5}
    found = atoms(kb, crystal)
    rid, body, n, _ = found["Входящие/Снег.md"]
    assert n == 2 and body["body"]["ru"] == "Снег во входящих: правка в Obsidian."
    assert changed["missing"] == [{"path": "Входящие/Идея.md", "ref": f"atm:{found['Входящие/Идея.md'][0]}"}]
    assert len(found) == 7                                             # удалённое в источнике не удаляется


def test_an_interrupted_import_continues(kb, store, docs, vault, monkeypatch):
    monkeypatch.setattr(writer, "BATCH", 2)
    source = obsidian.read(vault)
    target = api._migration_target(kb, agent=PERSON, can_write=True, name="Из Obsidian", crystal=None)
    stop = threading.Event()

    def progress(state):
        if state["phase"] == "notes":
            stop.set()                                     # после первой пачки заметок
    with pytest.raises(writer.Interrupted):
        writer.write(kb, store, docs, source, crystal=target["id"], agent=PERSON, progress=progress, cancel=stop)
    assert len(atoms(kb, target["id"])) == 2
    done = writer.write(kb, store, docs, obsidian.read(vault), crystal=target["id"], agent=PERSON)
    assert done["counts"]["same"] == 2 and done["counts"]["atoms"] == 5 and done["counts"]["links"] == 5
    assert len(atoms(kb, target["id"])) == 7


def test_refusals(kb, store, docs, vault, tmp_path):
    with pytest.raises(api.Forbidden):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=False, path=str(vault))
    with pytest.raises(api.Forbidden):
        api.migration_run(kb, store, docs, agent="model:bot", path=str(vault), name="Модель")
    with pytest.raises(api.BadRequest):
        api.migration_run(kb, store, docs, agent=PERSON, path=str(vault))                 # ни имени, ни кристалла
    with pytest.raises(api.BadRequest):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=True, path=str(vault),
                              upload_id="x")
    with pytest.raises(api.BadRequest):
        api.migration_inspect(kb, tmp_path, agent=PERSON, owner=PERSON, local_owner=True, path=str(vault),
                              source="notion")
    assert kb.execute("SELECT count(*) FROM crystal").fetchone()[0] == 1
```

- [ ] **Step 2: Code** `amemo/migrate/writer.py`:

```python
"""Запись перенесённых заметок в amemo — одна для всех источников (Source из amemo/migrate/__init__.py).

preview(conn, source, agent=…) — отчёт без записи в базу: числа заметок, атомов, папок, тегов, связей и ссылок в
никуда, вложений и их размер, неиспользуемые вложения, что не переносится, заметки, которые не пройдут проверку
(уровень 1 автопроверки — он базу только читает), предупреждения и предлагаемое имя кристалла. Уровни 2–4 в
просмотре не идут: им нужны файлы в хранилище, а просмотр ничего не пишет.

write(conn, store, docs, source, crystal=…, agent=…) — перенос в действующий кристалл:
1. вложения — в хранилище копий (objects.store_file; то же содержимое — та же версия), и те, на которые никто не
   ссылается (они перечисляются в отчёте);
2. заметки — пачками по BATCH через check.submit с crystal: новые атомы ложатся в кристалл, автор — тот, кто
   переносит. Пачка, отклонённая проверкой, пишется по одной заметке: не прошедшие — в отчёте с причиной и не мешают
   остальным. Новый атом сразу встаёт в папку источника (глубже folders.MAX_DEPTH — в восьмую, с предупреждением);
3. затем связи see_also между атомами (тот же вид, что даёт [[ ]] в редакторе): цель уже существует; связь, которая
   уже есть, не повторяется, на себя — не ставится.

Повторный перенос того же источника в тот же кристалл: заметка находится по provenance.import_path среди атомов
кристалла с тем же import_source (с amemo_id в шапке — по нему, как в notes_md). Тот же import_hash — пропуск
(same); другой — новая ревизия (revised); новой — новый атом. Атомы кристалла, чьей заметки в источнике больше нет,
не трогаются и перечисляются в отчёте (missing). Так же продолжается прерванный перенос: записанное пропускается.

В каждой записи — provenance: import_source, import_path, import_hash (sha256 исходного текста), import_created и
import_updated (даты источника, если есть). Системные даты amemo не подделываются. Язык слотов названия и текста —
ru, если в названии или тексте есть кириллица, иначе en."""
from __future__ import annotations

import re
import threading
import uuid
from collections.abc import Callable
from pathlib import PurePosixPath

import psycopg

from .. import bundle, check, crystals, folders, notes_md, objects
from ..check import Proposal, level1
from ..check.report import Report
from . import Note, Source

BATCH = 50                          # заметок в одной пачке check.submit
LINK_BATCH = 200                    # связей в одной пачке
REL = "see_also"
SAMPLE = 20                         # примеров в списках отчёта (ссылки в никуда, лишние вложения)
REASON = "перенос заметок"
_CYRILLIC = re.compile(r"[Ѐ-ӿ]")


class Interrupted(Exception):
    """Перенос остановлен (служба останавливается): повторный запуск его продолжит."""


def _lang(note: Note) -> str:
    return "ru" if _CYRILLIC.search(note.title) or _CYRILLIC.search(note.body) else "en"


def payload(note: Note, kind: str, attachments: list[dict] | None = None) -> dict:
    """Тело атома заметки: название, «простыми словами» (из шапки, иначе первый абзац, иначе название), текст, теги,
    другие названия, вложения и происхождение."""
    lang = _lang(note)
    plain = notes_md.summary(note.summary or "", note.body, note.title)
    out = {"kind": note.kind or "note", "label": {lang: note.title}, "summary_plain": {lang: plain},
           "basis": "author"}
    if note.body:
        out["body"] = {lang: note.body}
    if note.tags:
        out["tags"] = list(note.tags)
    if note.aliases:
        out["aliases"] = list(note.aliases)
    if attachments:
        out["attachments"] = attachments
    provenance = {"import_source": kind, "import_path": note.path, "import_hash": note.hash,
                  "import_created": note.created, "import_updated": note.updated}
    out["provenance"] = {k: v for k, v in provenance.items() if v is not None}
    return out


def place(note: Note) -> tuple[str | None, str | None]:
    """Папка amemo заметки и предупреждение: глубже восьми уровней — восьмой уровень; путь, который amemo не
    принимает, — без папки."""
    if not note.folder:
        return None, None
    parts = note.folder.split("/")
    warning = None
    if len(parts) > folders.MAX_DEPTH:
        parts = parts[:folders.MAX_DEPTH]
        warning = f"{note.path}: the folder is deeper than {folders.MAX_DEPTH} levels — placed into {'/'.join(parts)}"
    try:
        return folders.check("/".join(parts)), warning
    except folders.FolderError as e:
        return None, f"{note.path}: the folder is not accepted ({e}) — placed without a folder"


def _amemo_record(conn, note: Note) -> tuple[uuid.UUID, str | None] | None:
    """Запись базы по amemo_id шапки (заметка, выгруженная из amemo) и import_hash её текущей ревизии; нет такой —
    None."""
    if not note.amemo_id or not note.amemo_id.startswith(("atm:", "ent:")):
        return None
    try:
        record_id = bundle._ref_uuid(note.amemo_id)
    except (ValueError, bundle.BundleError):
        return None
    row = bundle._current(conn, "atom", {record_id}).get(record_id)
    return None if row is None else (record_id, (row["payload"].get("provenance") or {}).get("import_hash"))


def pairs(source: Source, accepted: set[str]) -> list[tuple[str, str]]:
    """Связи между принятыми заметками: пары путей (откуда, куда) по первому появлению, без повторов — see_also
    симметрична, поэтому A→B и B→A — одна связь, — и без ссылки на себя."""
    seen: set[frozenset] = set()
    out = []
    for note in source.notes:
        if note.path not in accepted:
            continue
        for link in note.links:
            if link.target is None or link.target == note.path or link.target not in accepted:
                continue
            pair = frozenset((note.path, link.target))
            if pair not in seen:
                seen.add(pair)
                out.append((note.path, link.target))
    return out


def _violations(conn, proposal: Proposal, agent: str) -> list[str]:
    report = Report()
    level1.check(conn, [proposal], [], report, agent=agent)
    return [f"{i.code}: {i.message}" for i in report.violations()]


def _unsupported(source: Source) -> list[dict]:
    return [{"kind": kind, "count": count} for kind, count in sorted(source.unsupported.items())]


def preview(conn: psycopg.Connection, source: Source, *, agent: str) -> dict:
    """Отчёт просмотра; в базу ничего не пишет (только читает словари, шаблоны и записи по amemo_id)."""
    rejected: list[dict] = []
    accepted: set[str] = set()
    warnings = list(source.warnings)
    found_folders: set[str] = set()
    tags: set[str] = set()
    for note in source.notes:
        found = _amemo_record(conn, note)
        problems = _violations(conn, Proposal("atom", payload(note, source.kind), found and found[0]), agent)
        if problems:
            rejected.append({"path": note.path, "reason": "; ".join(problems)})
            continue
        accepted.add(note.path)
        tags.update(note.tags)
        folder, warning = place(note)
        if folder:
            found_folders.add(folder)
        if warning:
            warnings.append(warning)
    counts = {"notes": len(source.notes), "atoms": len(accepted), "folders": len(found_folders), "tags": len(tags),
              "links": len(pairs(source, accepted)), "dangling": len(source.dangling),
              "files": len(source.attachments), "files_size": sum(a.size for a in source.attachments),
              "unused": len(source.unused), "rejected": len(rejected)}
    return {"source": source.kind, "name": source.name, "counts": counts,
            "dangling": [{"path": p, "text": t} for p, t in source.dangling[:SAMPLE]],
            "unused": source.unused[:SAMPLE], "unsupported": _unsupported(source), "rejected": rejected,
            "warnings": warnings}


def _existing(conn, crystal: uuid.UUID, kind: str) -> dict[str, tuple[uuid.UUID, str | None]]:
    """Атомы кристалла из этого источника: путь заметки → (id, import_hash текущей ревизии)."""
    rows = conn.execute(
        "SELECT r.payload->'provenance'->>'import_path', a.id, r.payload->'provenance'->>'import_hash' "
        "FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s "
        "AND r.payload->'provenance'->>'import_source' = %s ORDER BY a.id", (crystal, kind)).fetchall()
    return {path: (atom_id, digest) for path, atom_id, digest in rows if path}


def _reason(made: check.Submitted) -> str:
    return "; ".join(f"{i.get('where', '')}: {i.get('message', i.get('code', ''))}"
                     for i in (made.report.get("issues") or []) if i.get("severity") == "violation")


def _submit(conn, store, docs, proposals: list[Proposal], links: list[dict], *, agent: str,
            crystal: uuid.UUID) -> list[uuid.UUID | str]:
    """Пачка через проверку: по предложению — id записи или причина отказа. Отклонённая пачка из нескольких —
    по одному предложению (связи — по одной связи)."""
    made = check.submit(conn, store, docs, proposals, links, agent=agent, reason=REASON, crystal=crystal)
    if made.state == "approved":
        return [rec["record_id"] for rec in made.records] if proposals else ["" for _ in links]
    if len(proposals) + len(links) == 1:
        return [_reason(made) or "rejected by the check"]
    if proposals:
        return [_submit(conn, store, docs, [p], [], agent=agent, crystal=crystal)[0] for p in proposals]
    return [_submit(conn, store, docs, [], [lk], agent=agent, crystal=crystal)[0] for lk in links]


def write(conn: psycopg.Connection, store, docs, source: Source, *, crystal, agent: str,
          progress: Callable[[dict], None] | None = None, cancel: threading.Event | None = None) -> dict:
    """Перенести source в действующий кристалл crystal (правила — в описании модуля); ответ — итоговый отчёт."""
    crystal = crystals.as_id(crystal)
    name = crystals.require_active(conn, crystal)
    state = {"phase": "files", "done": 0, "total": len(source.attachments) + len(source.notes)}

    def tick(phase: str, n: int = 1) -> None:
        """Ход после шага; остановка — между шагами: записанное до неё остаётся, повторный запуск его пропустит."""
        state["phase"] = phase
        state["done"] += n
        if progress is not None:
            progress(dict(state))
        if cancel is not None and cancel.is_set():
            raise Interrupted("the migration was stopped — run it again into the same crystal to continue")

    stored: dict[str, dict] = {}
    for item in source.attachments:
        version = objects.store_file(conn, store, item.file, PurePosixPath(item.path).name, agent=agent)
        stored[item.path] = {"object": version.ref, "object_version": version.n,
                             "name": PurePosixPath(item.path).name}
        tick("files")

    existing = _existing(conn, crystal, source.kind)
    ids: dict[str, uuid.UUID] = {}
    counts = {"atoms": 0, "revised": 0, "same": 0}
    rejected: list[dict] = []
    warnings = list(source.warnings)
    todo: list[tuple[Note, Proposal, str | None]] = []
    for note in source.notes:
        body = payload(note, source.kind, [stored[p] for p in note.attachments if p in stored])
        found = _amemo_record(conn, note) or existing.get(note.path)
        record_id = found[0] if found else None
        if found and found[1] == note.hash:
            ids[note.path] = record_id
            counts["same"] += 1
            tick("notes")
            continue
        folder, warning = place(note)
        if warning:
            warnings.append(warning)
        todo.append((note, Proposal("atom", body, record_id), folder if record_id is None else None))
    for start in range(0, len(todo), BATCH):
        part = todo[start:start + BATCH]
        results = _submit(conn, store, docs, [p for _, p, _ in part], [], agent=agent, crystal=crystal)
        placed: dict[str, list[str]] = {}
        for (note, proposal, folder), result in zip(part, results):
            if isinstance(result, uuid.UUID):
                ids[note.path] = result
                counts["revised" if proposal.record_id else "atoms"] += 1
                if folder:
                    placed.setdefault(folder, []).append(f"atm:{result}")
            else:
                rejected.append({"path": note.path, "reason": result})
        for folder, refs in placed.items():
            folders.move_many(conn, refs, folder, agent=agent)
        tick("notes", len(part))

    wanted = [(ids[a], ids[b]) for a, b in pairs(source, set(ids))]
    have = {frozenset(row) for row in conn.execute(
        "SELECT src_atom, dst_atom FROM link WHERE rel = %s AND retired_at IS NULL "
        "AND src_atom = ANY(%s::uuid[]) AND dst_atom = ANY(%s::uuid[])",
        (REL, list(ids.values()), list(ids.values()))).fetchall()}
    links = [{"rel": REL, "src": f"atm:{a}", "dst": f"atm:{b}"} for a, b in wanted if frozenset((a, b)) not in have]
    made_links = 0
    state["total"] += len(links)
    for start in range(0, len(links), LINK_BATCH):
        part = links[start:start + LINK_BATCH]
        results = _submit(conn, store, docs, [], part, agent=agent, crystal=crystal)
        for link, result in zip(part, results):
            if result == "":
                made_links += 1
            else:
                warnings.append(f"{link['src']} → {link['dst']}: the link is not written: {result}")
        tick("links", len(part))

    paths = {note.path for note in source.notes}
    written_tags = {t for note in source.notes if note.path in ids for t in note.tags}
    return {"crystal": {"id": str(crystal), "name": name},
            "counts": {**counts, "links": made_links, "files": len(stored), "tags": len(written_tags),
                       "dangling": len(source.dangling), "unused": len(source.unused), "rejected": len(rejected)},
            "rejected": rejected, "unused": source.unused,
            "missing": [{"path": path, "ref": f"atm:{rid}"} for path, (rid, _) in sorted(existing.items())
                        if path not in paths],
            "unsupported": _unsupported(source), "warnings": warnings}
```

`amemo/notes_md.py` — «простыми словами» одной функцией для обоих импортов:

```diff
diff --git a/amemo/notes_md.py b/amemo/notes_md.py
index 3e8847e..902011d 100644
--- a/amemo/notes_md.py
+++ b/amemo/notes_md.py
@@ -294,6 +294,13 @@ def parse(text: str, stem: str) -> dict:
     return {"meta": meta, "title": title or stem, "body": text.strip(), "tags": _tags(meta.get("tags"))}
 
 
+def summary(given: str, body: str, title: str) -> str:
+    """«Простыми словами» — обязательно у атома (шаблон has_label): из шапки, иначе первый абзац текста (до 240
+    знаков), иначе название — как делает и редактор интерфейса."""
+    first = re.split(r"\n\s*\n", body, maxsplit=1)[0].strip() if body else ""
+    return given.strip() or first[:240] or title
+
+
 def import_(conn: psycopg.Connection, store, docs, root: Path, *, agent: str, dry_run: bool = True,
             lang: str = "ru", crystal=None) -> dict:
     """Заметки папки root (распакованная загрузка) → записи: с amemo_id существующей записи — её новая ревизия
@@ -339,10 +346,7 @@ def import_(conn: psycopg.Connection, store, docs, root: Path, *, agent: str, dr
             proposals.append(Proposal("atom", {k: v for k, v in p.items() if v is not None}, current["record_id"]))
             counts["changed"] += 1
         else:
-            # «простыми словами» обязательно у атома (шаблон has_label): из шапки, иначе первый абзац, иначе
-            # название — как делает и редактор интерфейса
-            first = re.split(r"\n\s*\n", note["body"], maxsplit=1)[0].strip() if note["body"] else ""
-            plain = str(meta.get("summary") or meta.get("description") or "").strip() or first[:240] or note["title"]
+            plain = summary(str(meta.get("summary") or meta.get("description") or ""), note["body"], note["title"])
             payload = {"ref": f"@n{len(proposals)}", "kind": str(meta.get("kind") or "note"),
                        "label": {lang: note["title"]}, "summary_plain": {lang: plain}, "basis": "author"}
             if note["body"]:
```

`amemo/api.py` — импорт `migrate`, `migrate_obsidian`, `migrate_writer` и операции в конце модуля:

```python
# --- перенос из других программ (amemo.migrate, спецификация 2026-12-13-amemo-migration-obsidian-design) ---

MIGRATION_SOURCES = ("obsidian",)


def _migration_source(state: Path, *, source, path, upload_id, owner: str, local_owner: bool) -> migrate.Source:
    """Прочитать источник: папку на этой машине (path) или распакованную загрузку (upload_id, как у подборок).
    Папку по пути читает только владелец локальной службы (local_owner): у службы на сервере и у модели — 403."""
    _enum(source, "source", MIGRATION_SOURCES, default="obsidian")
    if (path is None) == (upload_id is None):
        raise BadRequest("exactly one of path (a folder on this machine) and upload_id (POST /bundles/inspect) is "
                         "required")
    if path is not None:
        if not local_owner:
            raise Forbidden("a folder is read by its path only for the owner of the local service: upload a .zip "
                            "of the vault instead (POST /bundles/inspect, then upload_id)")
        return migrate_obsidian.read(migrate.folder_root(_str(path, "path")))
    folder, _ = _stored(state, UPLOADS, upload_id, owner)
    root, top = migrate.unpacked_root(folder / UPLOAD_DIR)
    return migrate_obsidian.read(root, name=top or "Obsidian")


def migration_inspect(conn: psycopg.Connection, state: Path, *, agent: str, owner: str, local_owner: bool,
                      source=None, path=None, upload_id=None) -> dict:
    """MigrationPreview: что перенос заберёт и что не сможет; в базу ничего не пишет."""
    read = _migration_source(state, source=source, path=path, upload_id=upload_id, owner=owner,
                             local_owner=local_owner)
    return _jsonable(migrate_writer.preview(conn, read, agent=agent))


def _migration_target(conn: psycopg.Connection, *, agent: str, can_write: bool, name, crystal) -> dict:
    """Кристалл переноса: новый с именем name или действующий crystal (повторный перенос) — {id, name}. Переносит
    только человек с правом записи."""
    _person_crystals(agent, "migrates notes into a crystal")
    if not can_write:
        raise ReadOnly(f"the login {agent} is read-only")
    if (name is None) == (crystal is None):
        raise BadRequest("exactly one of name (a new crystal) and crystal (an existing one) is required")
    if crystal is not None:
        crystal_id = _crystal(conn, crystal)
        crystals.require_active(conn, crystal_id)
        made = crystals.get(conn, crystal_id)
    else:
        made = crystals.create(conn, _str(name, "name") or "", agent=agent)
    return {"id": made["id"], "name": made["name"]}


def migration_start(conn: psycopg.Connection, runs, state: Path, *, agent: str, owner: str, local_owner: bool,
                    can_write: bool = True, source=None, path=None, upload_id=None, name=None, crystal=None) -> dict:
    """Migration: источник читается сразу (ошибка — ответом), кристалл создаётся, перенос идёт в фоне (runs)."""
    read = _migration_source(state, source=source, path=path, upload_id=upload_id, owner=owner,
                             local_owner=local_owner)
    target = _migration_target(conn, agent=agent, can_write=can_write, name=name, crystal=crystal)
    return runs.start(read, crystal=target, agent=agent, owner=owner)


def migration_get(runs, run_id, *, owner: str) -> dict:
    found = runs.get(run_id, owner=owner)
    if found is None:
        raise Missing(f"no migration {str(run_id)[:80]!r}")
    return _jsonable(found)


def migration_run(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, path, name=None,
                  crystal=None, source=None) -> dict:
    """Перенос папки на этой машине сразу, без фона (CLI amemo migrate): ответ — итоговый отчёт writer.write."""
    read = _migration_source(Path("."), source=source, path=path, upload_id=None, owner=agent, local_owner=True)
    target = _migration_target(conn, agent=agent, can_write=True, name=name, crystal=crystal)
    return _jsonable(migrate_writer.write(conn, store, docs, read, crystal=target["id"], agent=agent))
```

- [ ] **Commit and CI** — `feat(migrate): preview and move a vault into a crystal`; `git push && gh pr checks --watch`.

---

### Task 5: Фоновый перенос по HTTP

**Files:**
- Create: `amemo/migrate/runs.py`, `tests/test_service_migrate.py`
- Modify: `amemo/service/app.py`, `amemo/service/http_v1.py`, `amemo/service/problems.py`, `docs/api/http-v1.openapi.yaml` и копия `amemo/service/http-v1.openapi.yaml`, `web/src/api/schema.d.ts` (`npm run api:types`)

- [ ] **Step 1: Tests** `tests/test_service_migrate.py`:

```python
"""Перенос из Obsidian в HTTP v1 и CLI (спецификация 2026-12-13-amemo-migration-obsidian-design): ответы по контракту,
фоновый перенос с ходом и итогом, повторный запуск в тот же кристалл, папка по пути — только владельцу локальной
службы, архив .zip — через загрузку; amemo migrate obsidian. starlette.testclient на настоящей базе (PostgreSQL 18)."""
import shutil
import time
from pathlib import Path

import pytest

import contract
from test_cli import js
from test_service_core import tokens_file
from test_service_write import ORIGIN, PERSON, V1, problem

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start, run

VAULT = Path(__file__).parent / "fixtures" / "obsidian-vault"


@pytest.fixture
def vault(tmp_path) -> Path:
    return Path(shutil.copytree(VAULT, tmp_path / "Хранилище"))


def wait(client, run_id: str) -> dict:
    """Ход переноса по контракту, пока он не закончится."""
    deadline = time.monotonic() + 120
    while True:
        body = contract.check(client.get(f"{V1}/migrations/{run_id}"), "/migrations/{id}")
        if body["state"] != "running":
            return body
        assert body["progress"]["done"] <= body["progress"]["total"]
        assert time.monotonic() < deadline, body
        time.sleep(0.1)


def test_preview_then_migrate_a_folder_in_the_background(start, kb, vault):
    client = start(person=True)
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"path": str(vault)}),
                             "/migrations/inspect", "post")
    assert preview["name"] == "Хранилище" and preview["counts"]["atoms"] == 7
    started = client.post(f"{V1}/migrations", json={"path": str(vault), "name": "Из Obsidian"})
    assert started.status_code == 202, started.text
    run = contract.check(started, "/migrations", "post")
    assert run["state"] in ("running", "done") and run["crystal"]["name"] == "Из Obsidian"
    done = wait(client, run["id"])
    assert done["state"] == "done", done
    counts = done["report"]["counts"]
    assert {k: counts[k] for k in ("atoms", "links", "files", "tags")} == \
        {k: preview["counts"][k] for k in ("atoms", "links", "files", "tags")}
    assert [r["path"] for r in done["report"]["rejected"]] == ["Ошибка.md"]
    again = client.post(f"{V1}/migrations", json={"path": str(vault), "crystal": done["crystal"]["id"]})
    repeated = wait(client, contract.check(again, "/migrations", "post")["id"])
    assert repeated["report"]["counts"]["same"] == 7 and repeated["report"]["counts"]["atoms"] == 0
    problem(client.post(f"{V1}/migrations", json={"path": str(vault), "name": "из obsidian"}), 409,
            "crystal_exists", "/migrations", "post")
    problem(client.get(f"{V1}/migrations/0193b7c2-5e1a-7d40-9f2e-000000000099"), 404, "not_found",
            "/migrations/{id}")
    assert start().get(f"{V1}/migrations/{run['id']}").status_code == 404           # чужой запуск не виден
    problem(client.post(f"{V1}/migrations/inspect", json={"path": str(vault / "нет")}), 404, "not_found",
            "/migrations/inspect", "post")
    problem(client.post(f"{V1}/migrations/inspect", json={}), 400, "bad_request", "/migrations/inspect", "post")


def test_a_folder_path_only_for_the_owner_of_the_local_service(start, kb, vault, tmp_path):
    model = start()                                         # локальная служба, но не человек
    shared = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-ann", PERSON, True))})
    shared.headers["Authorization"] = "Bearer t-ann"       # тот же человек, но служба общая
    for client in (model, shared):
        for path, body in (("/migrations/inspect", {"path": str(vault)}),
                           ("/migrations", {"path": str(vault), "name": "Чужое"})):
            assert "local service" in problem(client.post(f"{V1}{path}", json=body), 403, "forbidden", path,
                                              "post")["detail"]
    assert kb.execute("SELECT count(*) FROM crystal").fetchone()[0] == 1
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0


def test_a_zip_goes_through_the_upload(start, kb, vault, tmp_path):
    client = start(person=True)
    archive = shutil.make_archive(str(tmp_path / "vault"), "zip", vault.parent, vault.name)
    with open(archive, "rb") as f:
        up = client.post(f"{V1}/bundles/inspect", files={"file": ("vault.zip", f, "application/zip")},
                         headers={"Origin": ORIGIN})
    assert up.status_code == 200, up.text
    upload_id = up.json()["upload_id"]
    preview = contract.check(client.post(f"{V1}/migrations/inspect", json={"upload_id": upload_id}),
                             "/migrations/inspect", "post")
    assert preview["name"] == "Хранилище" and preview["counts"]["atoms"] == 7
    done = wait(client, contract.check(client.post(f"{V1}/migrations", json={"upload_id": upload_id,
                                                                            "name": "Архив"}),
                                       "/migrations", "post")["id"])
    assert done["state"] == "done" and done["report"]["counts"]["atoms"] == 7
```

- [ ] **Step 2: Code** `amemo/migrate/runs.py`:

```python
"""Фоновые переносы службы: POST /migrations запускает перенос в потоке и сразу отвечает, GET /migrations/{id}
показывает ход и итоговый отчёт (спецификация: «Импорт идёт в фоне: интерфейс показывает, сколько сделано, и не
блокируется»).

Запуск — папка <state>/migrations/<id> с meta.json: владелец (как у подборок — session.owner), состояние (running,
done, failed, interrupted), кристалл, ход {phase, done, total}, итоговый отчёт или ошибка, время начала и конца.
meta.json переписывается целиком через временный файл: чтение не застанет его наполовину. Поток берёт соединение
из пула службы (connect) на весь перенос. Остановка службы (close) просит переносы остановиться между шагами и ждёт
их: такой перенос — interrupted. Запуск, который в этом процессе не идёт, а в meta.json остался running (служба
упала), тоже показывается как interrupted. Прерванный перенос продолжается новым запуском в тот же кристалл:
записанное пропускается (writer.write)."""
from __future__ import annotations

import hmac
import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from ..ids import uuid7
from . import Source, writer

MIGRATIONS = "migrations"
META = "meta.json"
log = logging.getLogger("amemo.service")


class Runs:
    def __init__(self, state: Path, *, connect: Callable, store, docs):
        self.state, self.connect, self.store, self.docs = Path(state), connect, store, docs
        self.cancel = threading.Event()
        self.threads: dict[str, threading.Thread] = {}
        self.lock = threading.Lock()

    def _folder(self, run_id: str) -> Path:
        return self.state / MIGRATIONS / run_id

    def _save(self, run_id: str, meta: dict) -> None:
        folder = self._folder(run_id)
        part = folder / f".{META}.{uuid.uuid4().hex}.part"
        part.write_text(json.dumps(meta, ensure_ascii=False, default=str), encoding="utf-8")
        part.replace(folder / META)

    def _read(self, run_id: str) -> dict | None:
        try:
            meta = json.loads((self._folder(run_id) / META).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return meta if isinstance(meta, dict) else None

    def start(self, source: Source, *, crystal: dict, agent: str, owner: str) -> dict:
        """Запустить перенос source в кристалл crystal ({id, name}) в потоке; ответ — вид запуска (view)."""
        run_id = str(uuid7())
        self._folder(run_id).mkdir(parents=True)
        meta = {"id": run_id, "owner": owner, "source": source.kind, "state": "running", "crystal": crystal,
                "progress": {"phase": "files", "done": 0,
                             "total": len(source.attachments) + len(source.notes)},
                "started_at": time.time()}
        self._save(run_id, meta)
        thread = threading.Thread(target=self._run, args=(run_id, meta, source, agent),
                                  name=f"amemo-migration-{run_id}", daemon=True)
        with self.lock:
            self.threads[run_id] = thread
        thread.start()
        return view(meta, alive=True)

    def _run(self, run_id: str, meta: dict, source: Source, agent: str) -> None:
        def progress(state: dict) -> None:
            meta["progress"] = state
            self._save(run_id, meta)
        try:
            with self.connect() as conn:
                meta["report"] = writer.write(conn, self.store, self.docs, source, crystal=meta["crystal"]["id"],
                                              agent=agent, progress=progress, cancel=self.cancel)
            meta["state"] = "done"
        except writer.Interrupted as e:
            meta["state"], meta["error"] = "interrupted", str(e)
        except Exception as e:                    # отчёт запуска — вместо ответа запроса, которого уже нет
            log.exception("migration %s failed", run_id)
            meta["state"], meta["error"] = "failed", f"{type(e).__name__}: {e}"
        finally:
            meta["finished_at"] = time.time()
            self._save(run_id, meta)
            with self.lock:
                self.threads.pop(run_id, None)

    def get(self, run_id, *, owner: str) -> dict | None:
        """Вид своего запуска; нет, чужой, не UUID — None."""
        try:
            run_id = str(uuid.UUID(str(run_id)))
        except ValueError:
            return None
        meta = self._read(run_id)
        if meta is None or not isinstance(meta.get("owner"), str) \
                or not hmac.compare_digest(meta["owner"].encode(), owner.encode()):
            return None
        with self.lock:
            alive = run_id in self.threads
        return view(meta, alive=alive)

    def close(self, timeout: float | None = 60) -> None:
        self.cancel.set()
        with self.lock:
            threads = list(self.threads.values())
        for thread in threads:
            thread.join(timeout)


def _iso(value) -> str | None:
    if not isinstance(value, (int, float)):
        return None
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def view(meta: dict, *, alive: bool) -> dict:
    """Запуск в форме контракта (Migration): без владельца; running без живого потока — interrupted."""
    state = meta.get("state")
    out = {"id": meta["id"], "source": meta.get("source", "obsidian"), "crystal": meta["crystal"],
           "progress": meta.get("progress") or {"phase": "files", "done": 0, "total": 0},
           "started_at": _iso(meta.get("started_at"))}
    if state == "running" and not alive:
        state = "interrupted"
        out["error"] = "the service stopped during the migration — run it again into the same crystal to continue"
    out["state"] = state
    if meta.get("finished_at") is not None:
        out["finished_at"] = _iso(meta["finished_at"])
    if meta.get("report") is not None:
        out["report"] = meta["report"]
    if meta.get("error") and "error" not in out:
        out["error"] = meta["error"]
    return out
```

Служба:

```diff
diff --git a/amemo/service/app.py b/amemo/service/app.py
index 1c97b91..d1ffd23 100644
--- a/amemo/service/app.py
+++ b/amemo/service/app.py
@@ -32,6 +32,7 @@ from starlette.responses import PlainTextResponse
 from starlette.routing import Route
 
 from .. import api, db, drafts, embed, identity, lang, speech, updates
+from ..migrate import runs as migrate_runs
 from ..ocfl_store import ObjectStore
 from ..settings import Settings, SettingsError, load_tokens
 from . import problems, session, timing
@@ -71,6 +72,9 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
                               name="amemo")
         app.state.base_id = await anyio.to_thread.run_sync(_open, pool)
         app.state.pool = pool
+        # фоновые переносы (amemo.migrate.runs): соединение пула на весь перенос, остановка — до закрытия пула
+        app.state.migrations = migrate_runs.Runs(settings.state, connect=pool.connection, store=app.state.store,
+                                                 docs=settings.docs)
         updater.before_restart = pool.close
         updater.idle = lambda: activity.quiet_for(updates.IDLE) and updates.pool_idle(pool)
         updater.free = lambda: activity.inflight == 0 and updates.pool_idle(pool)
@@ -97,6 +101,7 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
         finally:
             if capture_work.thread.is_alive():
                 await anyio.to_thread.run_sync(capture_work.close)
+            await anyio.to_thread.run_sync(app.state.migrations.close)
             await anyio.to_thread.run_sync(pool.close)
 
     from . import http_chat, http_derived, http_enrichment, http_speech, http_v1, maintenance_http, ui       # маршруты зовут connection() отсюда: импорт — после того, как модуль готов
diff --git a/amemo/service/http_v1.py b/amemo/service/http_v1.py
index 952de6b..dce3615 100644
--- a/amemo/service/http_v1.py
+++ b/amemo/service/http_v1.py
@@ -923,6 +923,40 @@ async def import_bundle(request: Request) -> JSONResponse:
         can_write=request.state.can_write, docs=state.settings.docs, crystal=body.get("crystal"))))
 
 
+# --- перенос из других программ (amemo.migrate) ---
+
+def _local_owner(request: Request) -> bool:
+    """Папку на этой машине читает только владелец локальной службы: без файла токенов, без токена, человек службы
+    (как черновики на устройстве)."""
+    settings = request.app.state.settings
+    return settings.tokens is None and getattr(request.state, "token", None) is None \
+        and request.state.agent == settings.agent
+
+
+async def inspect_migration(request: Request) -> JSONResponse:
+    body = await _body(request)
+    state = request.app.state
+    return JSONResponse(await _call(request, lambda conn: api.migration_inspect(
+        conn, state.settings.state, agent=request.state.agent, owner=session.owner(request),
+        local_owner=_local_owner(request), source=body.get("source"), path=body.get("path"),
+        upload_id=body.get("upload_id"))))
+
+
+async def start_migration(request: Request) -> JSONResponse:
+    body = await _body(request)
+    state = request.app.state
+    started = await _call(request, lambda conn: api.migration_start(
+        conn, state.migrations, state.settings.state, agent=request.state.agent, owner=session.owner(request),
+        local_owner=_local_owner(request), can_write=request.state.can_write, source=body.get("source"),
+        path=body.get("path"), upload_id=body.get("upload_id"), name=body.get("name"), crystal=body.get("crystal")))
+    return JSONResponse(started, status_code=202)
+
+
+def get_migration(request: Request) -> JSONResponse:
+    return JSONResponse(api.migration_get(request.app.state.migrations, request.path_params["id"],
+                                          owner=session.owner(request)))
+
+
 # --- обновления (amemo/updates.py) ---
 
 def _person_writer(request: Request, what: str) -> None:
@@ -1037,5 +1071,8 @@ ROUTES = [
     Route(f"{API}/bundles/import", import_bundle, methods=["POST"]),
     Route(f"{API}/bundles/{{id}}/download", download_bundle, methods=["GET"]),
     Route(f"{API}/bundles/{{id}}/report", bundle_report, methods=["GET"]),
+    Route(f"{API}/migrations/inspect", inspect_migration, methods=["POST"]),
+    Route(f"{API}/migrations", start_migration, methods=["POST"]),
+    Route(f"{API}/migrations/{{id}}", get_migration, methods=["GET"]),
     Route(f"{API}/openapi.json", get_openapi, methods=["GET"]),
 ]
diff --git a/amemo/service/problems.py b/amemo/service/problems.py
index bd4acaa..133f363 100644
--- a/amemo/service/problems.py
+++ b/amemo/service/problems.py
@@ -5,7 +5,7 @@ by и at у review_closed; missing…); расширение не заменяе
 ValueError, поэтому перевод идёт от частного к общему одной цепочкой (to_problem): отказ проверки (api.CheckRejected)
 и RecordNotFound раньше RecordError (api.Missing — подборки нет — тоже 404; api.Ambiguous — текст указал не на
 одну запись — 409 ambiguous с candidates: путей с текстом вместо ссылки у службы нет, перевод — для CLI и MCP),
-коды ReviewError, FolderError, CrystalError, MineError, TaskError, ObjectError и UpdateError (409 с кодом отказа обновления) раньше «прочего», EmbeddingError (503) раньше прочего ValueError —
+коды ReviewError, FolderError, CrystalError, MigrationError, MineError, TaskError, ObjectError и UpdateError (409 с кодом отказа обновления) раньше «прочего», EmbeddingError (503) раньше прочего ValueError —
 последней ступени перед 500: так библиотека отвечает на неверный ввод, и ответ — 400 с её сообщением.
 Необработанная ошибка — 500 internal: подробности уходят в журнал службы (logger amemo.service), в ответе их нет.
 Недоступная база — 503 без строки соединения: в тексте ошибки psycopg бывают адрес и порт сервера; значение,
@@ -33,6 +33,7 @@ from ..canon import CanonError
 from ..check import CheckError
 from ..crystals import CrystalError
 from ..folders import FolderError
+from ..migrate import MigrationError
 from ..packs import PackError
 
 MEDIA_TYPE = "application/problem+json"
@@ -51,6 +52,7 @@ CODE_TITLES = {"read_only": "Read only", "snapshot_stale": "The graph changed",
                "folder_exists": "The folder already exists", "folder_not_empty": "The folder is not empty",
                "crystal_exists": "The crystal already exists", "crystal_retired": "The crystal was merged",
                "crystal_main": "The main crystal cannot be merged",
+               "migration_invalid": "The notes cannot be migrated",
                "semantic_unavailable": "Semantic search is unavailable",
                "db_unavailable": "The database is unavailable",
                "store_unavailable": "The file store is unavailable", "timeout": "The request took too long",
@@ -75,6 +77,7 @@ OBJECT = {"too_large": (413, "too_large"), "not_found": (404, "not_found"), "inv
           "path_taken": (409, "object_path_taken"), "docs_unavailable": (503, "docs_unavailable")}
 TASK = {"not_found": (404, "not_found"), "closed": (409, "task_closed"), "claimed": (409, "task_claimed"),
         "forbidden": (403, "forbidden"), "invalid": (400, "bad_request")}
+MIGRATION = {"not_found": (404, "not_found"), "too_large": (413, "too_large"), "invalid": (422, "migration_invalid")}
 HTTP = {404: "not_found", 405: "method_not_allowed"}
 
 
@@ -143,6 +146,9 @@ def to_problem(exc: BaseException) -> Problem:
     if isinstance(exc, CrystalError):
         status, code = CRYSTAL.get(exc.code, (422, "crystal_invalid"))
         return Problem(status, code, message)
+    if isinstance(exc, MigrationError):
+        status, code = MIGRATION.get(exc.code, (422, "migration_invalid"))
+        return Problem(status, code, message)
     if isinstance(exc, mine.MineError):
         status, code = MINE.get(exc.code, (422, "template_invalid"))
         return Problem(status, code, message, **({"issues": exc.issues} if exc.issues else {}))
@@ -201,7 +207,7 @@ async def handle(request: Request, exc: Exception) -> JSONResponse:
 # (ServerErrorMiddleware): он отвечает 500 и передаёт исключение серверу дальше
 HANDLED = (Problem, api.CheckRejected, api.Ambiguous, api.Forbidden, api.ReadOnly, api.Missing, api.BadRequest,
            api.RunCredentialRequired, api.Conflict, link_review.LinkReviewError,
-           records.RecordError, review.ReviewError, FolderError, mine.MineError, tasks.TaskError, bundle.BundleError,
+           records.RecordError, review.ReviewError, FolderError, MigrationError, mine.MineError, tasks.TaskError, bundle.BundleError,
            updates.UpdateError,
            objects.ObjectError, CheckError,
            db.BaseNameError, vocab.VocabError, CanonError, PackError, embed.EmbeddingError, api.StoreUnavailable,
```

- [ ] **Step 3: Contract** — пути и схемы; копия в пакет; `cd web && npm run api:types`:

```diff
diff --git a/docs/api/http-v1.openapi.yaml b/docs/api/http-v1.openapi.yaml
index cd66274..2e81182 100644
--- a/docs/api/http-v1.openapi.yaml
+++ b/docs/api/http-v1.openapi.yaml
@@ -1597,6 +1597,63 @@ paths:
         "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/Imported" } } } }
         default: { $ref: "#/components/responses/Problem" }
 
+  /migrations/inspect:
+    post:
+      tags: [bundles]
+      operationId: inspectMigration
+      summary: "amemo.migrate: preview of moving an Obsidian vault into amemo — what is taken and what is not; writes nothing to the base. The source is a folder on this machine (path: only the owner of the local service, otherwise 403 forbidden) or an uploaded .zip (upload_id from POST /bundles/inspect)"
+      requestBody:
+        required: true
+        content:
+          application/json:
+            schema:
+              type: object
+              properties:
+                source: { type: string, enum: [obsidian], default: obsidian }
+                path: { type: string, description: "Absolute path of the vault folder on the machine of the service" }
+                upload_id: { type: string, description: "An uploaded .zip of the vault (POST /bundles/inspect)" }
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/MigrationPreview" } } } }
+        "403": { $ref: "#/components/responses/Problem" }
+        "404": { $ref: "#/components/responses/Problem" }
+        "422": { $ref: "#/components/responses/Problem" }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /migrations:
+    post:
+      tags: [bundles]
+      operationId: startMigration
+      summary: "amemo.migrate: move a vault into a new crystal (name) or again into an existing one (crystal) to pull changes or continue an interrupted run. The source is read and the crystal is made before the answer; the notes are written in the background — GET /migrations/{id}. Only a person with a writable login (403 forbidden / read_only); a taken name — 409 crystal_exists"
+      requestBody:
+        required: true
+        content:
+          application/json:
+            schema:
+              type: object
+              properties:
+                source: { type: string, enum: [obsidian], default: obsidian }
+                path: { type: string }
+                upload_id: { type: string }
+                name: { type: string, description: "Name of the new crystal" }
+                crystal: { type: string, format: uuid, description: "An existing crystal (repeated migration)" }
+      responses:
+        "202": { description: Started, content: { application/json: { schema: { $ref: "#/components/schemas/Migration" } } } }
+        "400": { $ref: "#/components/responses/Problem" }
+        "403": { $ref: "#/components/responses/Problem" }
+        "409": { $ref: "#/components/responses/Problem" }
+        "422": { $ref: "#/components/responses/Problem" }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /migrations/{id}:
+    get:
+      tags: [bundles]
+      operationId: getMigration
+      summary: "The progress and the final report of an own migration; another's or unknown — 404"
+      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/Migration" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
   /records/{ref}/derived:
     get:
       tags: [derived]
@@ -3136,6 +3193,93 @@ components:
         report: { type: object }
         complete: { type: boolean }
 
+    MigrationCounts:
+      type: object
+      description: "Numbers of a migration preview or report"
+      properties:
+        notes: { type: integer, description: "Notes in the source" }
+        atoms: { type: integer, description: "Preview: records to be made; report: records made" }
+        revised: { type: integer, description: "Report: notes changed since the last run — a new revision" }
+        same: { type: integer, description: "Report: notes unchanged since the last run — skipped" }
+        folders: { type: integer }
+        tags: { type: integer, description: "Distinct tags of the written notes" }
+        links: { type: integer, description: "Preview: links between notes to be made; report: links made" }
+        dangling: { type: integer, description: "Links to notes that do not exist: they stay text" }
+        files: { type: integer, description: "Attached files, used or not" }
+        files_size: { type: integer, description: "Bytes of the attached files" }
+        unused: { type: integer, description: "Files no note refers to: moved as files" }
+        rejected: { type: integer, description: "Notes that do not pass the check" }
+
+    MigrationUnsupported:
+      type: array
+      description: "What is not moved: a line per kind (canvas, base, dataview, templater, block_ref, settings) with the number of files or places"
+      items:
+        type: object
+        required: [kind, count]
+        properties:
+          kind: { type: string }
+          count: { type: integer }
+
+    MigrationRejected:
+      type: array
+      items:
+        type: object
+        required: [path, reason]
+        properties:
+          path: { type: string }
+          reason: { type: string }
+
+    MigrationPreview:
+      type: object
+      required: [source, name, counts, dangling, unused, unsupported, rejected, warnings]
+      properties:
+        source: { type: string }
+        name: { type: string, description: "Suggested crystal name — the name of the vault folder" }
+        counts: { $ref: "#/components/schemas/MigrationCounts" }
+        dangling:
+          type: array
+          description: "First links that lead nowhere"
+          items: { type: object, required: [path, text], properties: { path: { type: string }, text: { type: string } } }
+        unused: { type: array, items: { type: string }, description: "First unused files" }
+        unsupported: { $ref: "#/components/schemas/MigrationUnsupported" }
+        rejected: { $ref: "#/components/schemas/MigrationRejected" }
+        warnings: { type: array, items: { type: string } }
+
+    MigrationReport:
+      type: object
+      required: [crystal, counts, rejected, unused, missing, unsupported, warnings]
+      properties:
+        crystal: { $ref: "#/components/schemas/CrystalRef" }
+        counts: { $ref: "#/components/schemas/MigrationCounts" }
+        rejected: { $ref: "#/components/schemas/MigrationRejected" }
+        unused: { type: array, items: { type: string } }
+        missing:
+          type: array
+          description: "Records of the crystal whose note is gone from the source: they are not touched"
+          items: { type: object, required: [path, ref], properties: { path: { type: string }, ref: { type: string } } }
+        unsupported: { $ref: "#/components/schemas/MigrationUnsupported" }
+        warnings: { type: array, items: { type: string } }
+
+    Migration:
+      type: object
+      required: [id, source, state, crystal, progress, started_at]
+      properties:
+        id: { type: string, format: uuid }
+        source: { type: string }
+        state: { type: string, enum: [running, done, failed, interrupted], description: "interrupted — run it again into the same crystal to continue" }
+        crystal: { $ref: "#/components/schemas/CrystalRef" }
+        progress:
+          type: object
+          required: [phase, done, total]
+          properties:
+            phase: { type: string, enum: [files, notes, links] }
+            done: { type: integer }
+            total: { type: integer }
+        report: { $ref: "#/components/schemas/MigrationReport" }
+        error: { type: string }
+        started_at: { type: [string, "null"], format: date-time }
+        finished_at: { type: [string, "null"], format: date-time }
+
     ClientKey:
       type: string
       pattern: "^[A-Za-z0-9:_.-]{8,200}$"
```

- [ ] **Commit and CI** — `feat(migrate): run a migration in the background over HTTP`; `git push && gh pr checks --watch`.

---

### Task 6: `amemo migrate obsidian`

**Files:**
- Create: `amemo/cli/commands/migrate.py`
- Modify: `amemo/cli/commands/__init__.py`, `tests/test_service_migrate.py`

- [ ] **Step 1: Test** (в конец `tests/test_service_migrate.py`):

```python
def test_amemo_migrate_obsidian(run, kb, vault):
    code, out, err = run("migrate", "obsidian", str(vault), "--dry-run")
    assert code == 0, err
    assert "notes 8, records to make 7" in out and "Not moved: canvas — 1" in out
    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    code, out, err = run("migrate", "obsidian", str(vault), "--name", "Из Obsidian", "--json")
    assert code == 0, err
    done = js(out)
    assert done["crystal"]["name"] == "Из Obsidian" and done["counts"]["atoms"] == 7
    code, out, err = run("migrate", "obsidian", str(vault), "--into", done["crystal"]["id"])
    assert code == 0 and "unchanged 7" in out, err
    code, _, err = run("migrate", "obsidian", str(vault))
    assert code == 2 and "--name" in err
    code, _, err = run("migrate", "obsidian", str(vault), "--name", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err
```

- [ ] **Step 2: Code** `amemo/cli/commands/migrate.py`:

```python
"""amemo migrate — перенос заметок из другой программы в кристалл (amemo.migrate, спецификация
2026-12-13-amemo-migration-obsidian-design).

amemo migrate obsidian PATH --name ИМЯ — папка хранилища Obsidian на этой машине → новый кристалл, сразу, без фона
службы; --into КРИСТАЛЛ — снова в существующий (подтянуть изменения или продолжить прерванный перенос); --dry-run —
только просмотр, в базу ничего не пишется. Переносит только человек, как в службе (api.migration_run); ошибки — по
общей таблице кодов. Архив .zip CLI не распаковывает: его загружает интерфейс (POST /bundles/inspect)."""
from __future__ import annotations

from pathlib import Path

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "migrate", "Move notes from another program into a crystal")
    p = add(inner, shared, "obsidian", "Move an Obsidian vault folder into a new crystal (person only)", run_obsidian)
    p.add_argument("path", metavar="PATH", help="the vault folder on this machine")
    p.add_argument("--name", metavar="NAME", help="the name of the new crystal")
    p.add_argument("--into", metavar="CRYSTAL", help="an existing crystal: pull changes or continue a migration")
    p.add_argument("--dry-run", action="store_true", help="only show what would be moved; nothing is written")


def _preview(d: dict) -> str:
    c = d["counts"]
    lines = [f"Preview of {d['source']} «{d['name']}» (no changes written):",
             f"  notes {c['notes']}, records to make {c['atoms']}, folders {c['folders']}, tags {c['tags']}",
             f"  links {c['links']}, leading nowhere {c['dangling']}",
             f"  files {c['files']} ({c['files_size']} bytes), not used by any note {c['unused']}"]
    lines += [f"  Not moved: {u['kind']} — {u['count']}" for u in d["unsupported"]]
    lines += [f"  Will not pass the check: {r['path']} — {r['reason']}" for r in d["rejected"]]
    lines += [f"  Warning: {w}" for w in d["warnings"]]
    lines.append("To move, repeat without --dry-run and with --name NAME (or --into CRYSTAL).")
    return "\n".join(lines)


def _report(d: dict) -> str:
    c = d["counts"]
    lines = [f"Moved into the crystal «{d['crystal']['name']}» ({d['crystal']['id']}):",
             f"  new records {c['atoms']}, changed {c['revised']}, unchanged {c['same']}",
             f"  links {c['links']}, files {c['files']}, tags {c['tags']}, leading nowhere {c['dangling']}"]
    lines += [f"  Not moved: {u['kind']} — {u['count']}" for u in d["unsupported"]]
    lines += [f"  Not accepted: {r['path']} — {r['reason']}" for r in d["rejected"]]
    lines += [f"  Unused file: {path}" for path in d["unused"]]
    lines += [f"  Gone from the source (kept): {m['path']} — {m['ref']}" for m in d["missing"]]
    lines += [f"  Warning: {w}" for w in d["warnings"]]
    return "\n".join(lines)


def run_obsidian(ctx, args) -> int:
    from ... import api

    path = str(Path(args.path).expanduser().absolute())
    conn = ctx.connect()
    if args.dry_run:
        ctx.emit(api.migration_inspect(conn, ctx.settings.state, agent=ctx.agent, owner=ctx.agent, local_owner=True,
                                       path=path), _preview)
        return 0
    if (args.name is None) == (args.into is None):
        raise CliError("exactly one of --name (a new crystal) and --into (an existing one) is required",
                       exit=USAGE, code="usage")
    ctx.emit(api.migration_run(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, path=path, name=args.name,
                               crystal=args.into), _report)
    return 0
```

```diff
diff --git a/amemo/cli/commands/__init__.py b/amemo/cli/commands/__init__.py
index 7964118..de92589 100644
--- a/amemo/cli/commands/__init__.py
+++ b/amemo/cli/commands/__init__.py
@@ -24,7 +24,7 @@ def _help(ctx, parser) -> int:
 
 
 # модули команд берут add и group отсюда — импорт после них
-from . import (agents, backup, bundles, crystals, embed, identity, local, maintain, ocr, read, setup, tasks, tokens,  # noqa: E402
-               update, write)
+from . import (agents, backup, bundles, crystals, embed, identity, local, maintain, migrate, ocr, read, setup, tasks,  # noqa: E402
+               tokens, update, write)
 
-COMMANDS = (setup, local, read, write, crystals, tasks, bundles, backup, tokens, identity, ocr, embed, agents, update, maintain)
+COMMANDS = (setup, local, read, write, crystals, migrate, tasks, bundles, backup, tokens, identity, ocr, embed, agents, update, maintain)
```

- [ ] **Commit and CI** — `feat(cli): amemo migrate obsidian`; `git push && gh pr checks --watch`.

---

### Task 7: Ссылки Markdown на заметки — тоже связи

Хранилище с настройкой «ссылки Markdown» пишет `[текст](Папка/Заметка.md)` вместо `[[ ]]`; без этой задачи оно пришло бы без связей (решение 12).

**Files:**
- Modify: `amemo/migrate/obsidian.py` (`_MD_NOTE`, `_links`, описание модуля), `tests/fixtures/obsidian-vault/Проекты/Кампус/Расчёты/Сводка.md`, `tests/test_migrate_obsidian.py`, `tests/test_migrate.py` (связей 7, в никуда 2)

- [ ] **Step 1: Fixture** — `Сводка.md`:

````markdown
Сводка расчётов для [[Справочник]].

Ссылки Markdown: [дно](Глубоко/1/2/3/4/5/6/7/8/%D0%94%D0%BD%D0%BE) от корня без .md,
[снег](../Снег.md#%D0%9D%D0%BE%D1%80%D0%BC%D0%B0%D1%82%D0%B8%D0%B2%D1%8B) от заметки с разделом,
[ветер](../Нагрузка%20ветра.md), [в никуда](../Нет%20такой.md), [схема](../../../Вложения/схема.png).

Не заметки: [сайт](https://example.org/Справочник.md), [почта](mailto:team@example.org), [раздел](#Итог),
`[код](../../../Справочник.md)`.

```dataview
LIST FROM #расчёт
```

```
[блок](../../../Справочник.md)
```

<% tp.date.now() %>
````

- [ ] **Step 2: Test** (`tests/test_migrate_obsidian.py`):

````python
def test_markdown_links_to_notes_are_links(vault):
    summary = notes(obsidian.read(vault))["Проекты/Кампус/Расчёты/Сводка.md"]
    assert [(lk.target, lk.label) for lk in summary.links] == [
        ("Справочник.md", None), ("Глубоко/1/2/3/4/5/6/7/8/Дно.md", "дно"), ("Проекты/Кампус/Снег.md", "снег"),
        ("Проекты/Кампус/Нагрузка ветра.md", "ветер"), (None, "в никуда")]
    assert summary.attachments == ["Вложения/схема.png"] and summary.tags == []
````

`tests/test_migrate.py`: `COUNTS` — `"links": 7, "dangling": 2`; связи `Сводка` с `Дно`, `Снег`, `Нагрузка ветра`, `Справочник` — среди записанных.

- [ ] **Step 3: Code** (`amemo/migrate/obsidian.py`): регулярное выражение рядом с `_MD_EMBED` и проход в `_links` перед вложениями `![]()`:

````python
_MD_NOTE = re.compile(r"(?<![!\]])\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")

    for m in _MD_NOTE.finditer(text):
        raw = unquote(m.group(2).strip("<>"))
        if _SCHEME.match(raw):                        # https:, mailto: — не заметка хранилища
            continue
        name = raw.partition("#")[0].strip()
        if not name:                                  # [подпись](#Раздел) — внутри той же заметки
            continue
        note = index.note(name, path)
        if note is not None:
            links.append(Link(note, m.group(0), m.group(1).strip() or None, m.start()))
            continue
        file = index.file(name, path)
        if file is not None:
            if file not in files:
                files.append(file)
            continue
        dangling.append(m.group(0))
        links.append(Link(None, m.group(0), m.group(1).strip() or None, m.start()))
    links.sort(key=lambda lk: lk.at)
````

- [ ] **Commit and CI** — `feat(migrate): treat Markdown links to notes like wikilinks`; `git push && gh pr checks --watch`.
