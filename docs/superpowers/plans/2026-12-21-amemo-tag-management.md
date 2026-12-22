# Tag Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** В «Настройки → Теги» человек видит плоский список всех тегов с поиском, переписывает имя тега в строке, и тег меняется во всех записях личных кристаллов; если такой тег уже есть, два тега объединяются после подтверждения.

**Architecture:** Новый модуль `amemo/tags.py`: правило имени, чистая функция переписывания одной записи и `rename` — пачки по 200 записей под одной блокировкой, каждая запись пишется новой ревизией тем же способом, что объединение записей (`records._prepare_body` + `records._write_revision`), без автопроверки. Пакет переименования помечен `check_report = {"format": "amem.tags/1"}`; одна функция в `amemo/authorship.py` отдаёт «ревизию текста» записи — последнюю действующую ревизию, которую записало не переименование, — и её читают все места, где программа спрашивает автора или время текста. Связи Каталиста переносятся на новую ревизию, если цитата на месте (`link_review.carry`). HTTP: `GET /tags?all=true` и `POST /tags/rename`, только человек приложения своей службы. Web: раздел настроек `TagsSection` на строках раздела «Кристаллы».

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, pytest; web — React 19, HeroUI v3, react-aria-components, TanStack Router/Query, openapi-typescript, vitest, Playwright (e2e и сцены ui-review), size-limit. Спецификация: `docs/superpowers/specs/2026-12-21-amemo-tag-management-design.md`. Правила текстов: `2026-12-14-amemo-interface-audit-design.md`.

**Тесты в этом репозитории запускаются только в GitHub Actions** (`ci.yml`: ruff, pytest на PostgreSQL 18; `web.yml`: redocly, biome, `api:check`, tsc, vitest, сборка, `chunks`, `size`, e2e на образце и против службы; `ui-review.yml`: снимки). Локально тесты не запускаются. Локально можно только генераторы и форматирование: `npm run api:types`, `cp docs/api/http-v1.openapi.yaml amemo/service/`, `npx biome check --write <файлы>`. Шаг «проверить» в каждой задаче — `python3 tools/check_commits.py --revs origin/main..HEAD`, `git push`, `gh pr checks --watch`. Если запуски висят и не стартуют — закрыть и переоткрыть PR.

**Тест пишется первым.** В каждой задаче сначала пишется тест; без реализации он обязан падать, и причина падения названа в задаче. Красное состояние отдельно в CI не прогоняется: один push на задачу, тест и реализация — одним коммитом.

---

## Условия начала

1. **PR ветки `fix/tag-pool` слит в `main`.** Проверка: `git fetch origin && git cat-file -e origin/main:web/src/features/write/tagPool.ts`. Файла нет — остановиться и доложить: работа начинается только после слияния.
2. Ветка `feat/tag-management` от свежего `origin/main`, рабочая папка `/home/zeefy/projects/amemo.worktrees/tag-management`.
3. PR — черновик до конца. Исполнитель **не сливает** PR и не делает выпуск.

**Что берётся из `fix/tag-pool` и не повторяется:**

| Из `fix/tag-pool` | Как используется здесь |
|---|---|
| Поле тега с поиском по мере ввода — `TagFilter` (`web/src/features/records/RecordFilters.tsx`) и `useTagPool`, `knownSpelling` (`web/src/features/write/tagPool.ts`) | Второе поле ввода тега с подсказками не строится. Поиск в разделе «Теги» — обычный фильтр уже загруженного списка. `knownSpelling` решает, является ли набранное имя существующим тегом (тогда правило имени не проверяется). Значение `TagFilter` на карте и в списке записей следует за переименованием (задача 13). |
| Обновление запросов `["tags"]` после записи, решения проверки, импорта, расхождения | Запрос списка — `["tags", { all: true }]`: он под тем же ключом и обновляется теми же вызовами. Новых списков ключей нет; после переименования — `qc.invalidateQueries()` без ключа. |
| `order=recent` у `GET /tags`, `drafts.hashtags` | Не меняются. `all=true` — третий режим того же адреса. |

---

## Решения там, где спецификация оставила выбор

### 1. Имена и константы

- `amemo/tags.py`: `TAGS_LOCK = 0x616D656D00000008` (ключи 1–7 заняты: `db.py`, `objects.py`, `embed.py`, `folders.py`, `search.py`, `crystals.py`, `sync_docs.py`; перед первым push — `git grep -n "0x616D656D0000000" origin/main -- amemo` и открытые ветки), `BATCH = 200`, `NAME_MAX = 80`.
- `amemo/authorship.py`: `TAG_REPORT = "amem.tags/1"`, `tag_report(source, target) -> dict` — рядом с `IMPORT_REPORT`. Модуль не импортирует другие модули amemo, поэтому его читают `check`, `sync`, `records`, `merges` без циклов.
- Причина пакета: `tag rename: #a → #b` и `tag merge: #a → #b`.

### 2. Правило имени

```python
_NAME = re.compile(r"(?=[\d_-]*[^\W\d_])[\w-]+")        # как web/src/features/write/tokens.ts и drafts._TAG

def clean(name) -> str:        # не строка — TagError invalid
    return unicodedata.normalize("NFC", name.strip().lstrip("#").strip())

def fold(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()

def valid(name: str) -> bool:
    return len(name) <= NAME_MAX and _NAME.fullmatch(name) is not None
```

Порядок решения в `rename` (под блокировкой): `to = clean(to)`; пусто — `invalid`; `from` нет ни в одной текущей ревизии — `not_found`; `to == from` — ответ без записи; близнецы = теги, кроме `from`, с `fold(t) == fold(to)`; близнецов нет — `valid(to)`, иначе `invalid`, цель = `to`; близнецы есть — цель = точное `to`, если оно среди них, иначе близнец с наибольшим числом записей (при равенстве — меньший по строке); если не `merge` или `to != цель` — `exists` с `target = {"tag": цель, "count": n}`. Заменяется всегда только `from`.

### 3. Переписывание одной записи — `tags.rewrite(payload, source, target) -> dict`

Чистая функция, вход не меняется. Вход — тело с точными знаками автора: `legacy_entities.as_atom_payload(verbatim.overlay(…))`, как читают `merges.merge` и `records.revert`.

1. `tags`: элемент, чей NFC равен `source`, становится `target`; элемент, равный более раннему, выбрасывается.
2. Текстовые поля `body`, `summary_plain`, `description`: значение — словарь по языкам или (старые записи) строка. В тексте, где код, `[[…]]`, ссылки Markdown и адреса заменены пробелами той же длины (`migrate.obsidian.blanked` — новая открытая функция из того, что уже делает `inline_tags`), ищется `#` в начале или после пробельного знака; за ним — отрезок из букв, цифр, `_`, `-`, `/` и следующих за ними комбинируемых знаков (`unicodedata.combining`). Если `fold(отрезок) == fold(source)` — заменяется весь отрезок. Иначе если часть до первого `/` равна `source` так же и `fold(отрезок)` нет среди `fold` тегов записи — заменяется эта часть. Замены делаются в исходном тексте по найденным местам, справа налево.
3. `label`: для языка, где `label[язык] == titles.title_of(старый body[язык])`, — `titles.title_of(новый body[язык])`. Если `summary_plain[язык]` равнялось старому `label[язык]`, оно становится новым `label[язык]` (вместо шага 2).

### 4. Ревизия текста — одна функция

```python
def text_revision_sql(record: str, n: str) -> str:
    """SQL expression: the id of the revision that holds the text of the record — its current revision (number n), or,
    when a tag rename wrote that one (TAG_REPORT), the newest acting revision under it that a rename did not write.
    record and n are SQL expressions from code, never from a request."""
    return ("(SELECT t_r.id FROM atom_revision t_r JOIN changeset t_cs ON t_cs.id = t_r.changeset_id "
            f"WHERE t_r.atom_id = {record} AND t_r.n <= {n} "
            f"AND (t_r.n = {n} OR t_r.review_state IN ('none', 'accepted')) "
            f"AND coalesce(t_cs.check_report->>'format', '') <> '{TAG_REPORT}' ORDER BY t_r.n DESC LIMIT 1)")
```

Рядом: `text_agent_sql(record, n)` — то же с `SELECT t_cs.agent`; `text_head(conn, record_id) -> tuple[uuid, int, str] | None` — id, номер и агент ревизии текста одной записи (текущий номер берётся из `atom_current` по параметру). Номер текущей ревизии вызывающий передаёт сам: условие по колонке внутрь вида `atom_current` не проникает (см. комментарий в `profile.py`).

Где читается (задачи 5–7): `check._owner`; `sync.queue_units`, `sync.resend`; `records.revert`; `merges._why_not`; `merges.merge` (причина пакета); `enrichment._human_head`; `profile` (агент записи-кандидата); `duplicates._person_hands` (ревизия пакета `amem.tags/1` — не касание человека); `capture_work.next_capture` (ревизия пакета `amem.tags/1` обход не будит); `maintenance/scan.changed` (время записи в окне — время ревизии текста).

### 5. Связи Каталиста — `link_review.carry`

```python
def carry(conn, atom_id, *, old_n: int, old_texts: list[str], new_n: int, new_texts: list[str]) -> int:
    """Move the pending and published proposals pinned to revision old_n of the atom onto new_n where the quote still
    stands in the text; return how many sides moved. What it cannot move is left for reconcile()."""
```

`old_texts` и `new_texts` — `[revision_text(p) for p in verbatim.payloads(conn, "atom", revision_id, payload)]` (точный текст, затем канонический, если отличается). Для стороны предложения (`src_*` или `dst_*`): берётся первый старый текст, где `text[start:end] == quote`; для каждого нового текста по порядку — `_moved(old, new, start, end)`:

```python
def _moved(old: str, new: str, start: int, end: int) -> tuple[int, int] | None:
    if old == new:
        return start, end
    quote = old[start:end]
    was = [m.start() for m in re.finditer(re.escape(quote), old)]
    now = [m.start() for m in re.finditer(re.escape(quote), new)]
    if start not in was or len(was) != len(now):
        return None                       # the quote held the tag, or its occurrences changed: not carried
    at = now[was.index(start)]
    return at, at + len(quote)
```

Нашлось — `UPDATE link_proposal SET {side}_revision = new_n, {side}_start = …, {side}_end = … WHERE id = …` (строки берутся `FOR UPDATE`, порядок — по `id`, как в `reconcile`). Затем `tags.rename` зовёт `link_review.reconcile(conn, atoms=[atom_id])`: оно снимает то, что не перенеслось; его `hidden` суммируется в `links_retired`. Чтобы `reconcile` не сработал раньше переноса, у `records._write_revision` появляется параметр `links: bool = True`; `tags` передаёт `links=False`.

### 6. Сервер команды и доступ

`access.HTTP[("POST", f"{V}/tags/rename")] = _r(OFF, why=TAGS)`, `TAGS = "renaming a tag rewrites every record that carries it; on a team server that is every member's records, and it is not offered there"`. Строки в `FEATURES` нет: интерфейс решает по `session.local`. Итоги `test_rule_totals`: `off` на одну больше, чем на `main` в день работы.

### 7. Бюджеты сборки

`TagsSection` и `TagMergeDialog` импортируются статически в `SettingsView` (кусок `Settings*`, предел 30 kB). Ленивого куска для окна нет: кусок `TagMergeDialog-*.js` не входит в исключения записи «JS: приложение без ленивых кусков» и попал бы в основной предел (524 kB при измеренных 523,74). Если `npm run size` в CI красный — предел упавшей записи поднимается до измеренного значения, округлённого вверх до 0,5 kB, в `name` записи дописывается причина («тексты раздела „Теги“ на двух языках — около N kB»), числа «было — стало» идут в описание PR (образец — коммит `2ebf3ff7`).

---

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/tags.py` (новый) | правило имени, `rewrite`, `rename`, `TagError` |
| `amemo/authorship.py` | `TAG_REPORT`, `tag_report`, `text_revision_sql`, `text_agent_sql`, `text_head` |
| `amemo/migrate/obsidian.py` | открытая `blanked(text)`; `inline_tags` зовёт её |
| `amemo/records.py` | `_write_revision(…, links=True)`; `revert`: отказ пакету переименования, взгляд сквозь служебную ревизию |
| `amemo/link_review.py` | `carry`, `_moved` |
| `amemo/check/__init__.py`, `amemo/sync.py`, `amemo/merges.py`, `amemo/enrichment.py`, `amemo/profile.py`, `amemo/duplicates.py`, `amemo/service/capture_work.py`, `amemo/maintenance/scan.py` | читают ревизию текста |
| `amemo/api.py` | `tag_counts(all=…)`, `count(DISTINCT …)`; `tags_rename` |
| `amemo/service/http_v1.py`, `access.py`, `problems.py` | маршрут, строка таблицы ролей, коды `tag_*` |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | `all`, `POST /tags/rename`, `TagRenameResult` |
| `tests/test_tags_rewrite.py`, `test_tags_rename.py`, `test_tags_links.py`, `test_tags_neutral.py`, `test_service_tags.py` (новые) | тесты |
| `tests/test_team_service.py` | итоги таблицы ролей |
| `web/src/api/schema.d.ts`, `web/src/api/queries/index.ts`, `web/src/api/queries/tags.ts` (новый) | типы, `q.tagsAll`, `tagApi.rename` |
| `web/src/mocks/handlers.ts`, `web/src/mocks/tags.ts` (новый), `node.ts`, `browser.ts` | образец: `all`, переименование |
| `web/src/features/settings/TagsSection.tsx`, `TagMergeDialog.tsx`, `tagState.ts` и их тесты (новые) | раздел |
| `web/src/features/settings/SettingsView.tsx`, `SettingsView.test.tsx` | раздел в списке и в поиске |
| `web/src/i18n/ru.json`, `en.json` | строки `tags.*`, `error.code.tag_*` |
| `web/e2e/settings.spec.ts`, `web/e2e/service/tag-rename.spec.ts` (новый) | сквозные тесты |
| `web/tools/ui-review.mjs`, `web/.size-limit.json` | сцены, бюджеты |
| `docs/superpowers/specs/2026-12-14-amemo-crystals-program-status.md` | строка в списке программы |

---

### Task 0: Ветка, документы, черновой PR

**Files:**
- Commit: `docs/superpowers/specs/2026-12-21-amemo-tag-management-design.md`
- Commit: `docs/superpowers/plans/2026-12-21-amemo-tag-management.md`

- [ ] **Step 1: проверить условие начала и создать рабочую папку**

```bash
cd /home/zeefy/projects/amemo
git fetch origin
git cat-file -e origin/main:web/src/features/write/tagPool.ts      # нет файла — остановиться: fix/tag-pool не слит
git worktree add /home/zeefy/projects/amemo.worktrees/tag-management -b feat/tag-management origin/main
```

- [ ] **Step 2: положить документы и закоммитить**

```bash
cd /home/zeefy/projects/amemo.worktrees/tag-management
cp /home/zeefy/projects/amemo.worktrees/_specs-in/2026-12-21-amemo-tag-management-design.md docs/superpowers/specs/
cp /home/zeefy/projects/amemo.worktrees/_specs-in/2026-12-21-amemo-tag-management.md docs/superpowers/plans/
git add docs/superpowers/specs/2026-12-21-amemo-tag-management-design.md docs/superpowers/plans/2026-12-21-amemo-tag-management.md
git commit -m "docs(spec): add the tag management design and plan"
```

- [ ] **Step 3: черновой PR**

```bash
git push -u origin feat/tag-management
gh pr create --draft --base main --title "feat(tags): list, rename and merge tags in Settings" \
  --body "Settings → Tags: a flat searchable list of every tag; a tag is renamed in its row; a name that already exists merges the two tags after a confirmation. Personal crystals only. Spec: docs/superpowers/specs/2026-12-21-amemo-tag-management-design.md"
```

Expected: адрес PR. Его номер — во всех следующих `gh pr checks`.

---

### Task 1: Весь список тегов — `GET /tags?all=true`

**Files:**
- Modify: `amemo/api.py` (`tag_counts`), `amemo/service/http_v1.py` (`get_tags`)
- Modify: `docs/api/http-v1.openapi.yaml`, затем `cp` в `amemo/service/http-v1.openapi.yaml`; `web/src/api/schema.d.ts` — `npm run api:types`
- Test: `tests/test_service_tags.py` (новый)

- [ ] **Step 1: тест.** Падает до реализации: `all` не читается, приходит 50 тегов, а `all` вместе с `q` даёт 200.

```python
"""Теги в HTTP v1 (спецификация 2026-12-21-amemo-tag-management-design): весь список, переименование, права.
starlette.testclient на настоящей базе (PostgreSQL 18)."""
import contract
from amemo import records
from amemo.records import Item
from test_service_write import BOT, V1, problem

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start


def note(kb, label, tags, agent=BOT, **extra) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}, "tags": tags, **extra}
    done = records.commit(kb, [Item("atom", payload)], agent=agent)
    return f"atm:{done.revisions[0].record_id}"


def test_all_tags_come_whole_and_count_records(start, kb):
    client = start(person=True)
    for i in range(60):
        note(kb, f"Заметка {i}", [f"t{i:02d}"])
    note(kb, "Две метки", ["t00", "Научка"])
    got = contract.check(client.get(f"{V1}/tags", params={"all": "true"}), "/tags")
    assert len(got) == 61                                          # без all список кончается на 50
    assert {"tag": "t00", "count": 2} in got and {"tag": "Научка", "count": 1} in got
    assert [x["tag"] for x in got if x["tag"].startswith("t")] == [f"t{i:02d}" for i in range(60)]
    for extra in ({"q": "t"}, {"limit": "5"}, {"order": "recent"}):
        problem(client.get(f"{V1}/tags", params={"all": "true", **extra}), 400, "bad_request", "/tags")
```

- [ ] **Step 2: `api.tag_counts`.** Параметр `all` (`_bool(all, "all", default=False)`); с ним `q`, `limit`, `order` не пусты — `BadRequest`; запрос: `SELECT t, count(DISTINCT c.atom_id) FROM atom_current c, jsonb_array_elements_text(coalesce(c.payload->'tags', '[]')) t GROUP BY t ORDER BY t`. В остальных режимах `count(*)` → `count(DISTINCT c.atom_id)` (и в `ORDER BY`). `get_tags` передаёт `all=_q(request, "all")`.
- [ ] **Step 3: контракт.** У `/tags`: `- { name: all, in: query, schema: { type: boolean, default: false } }`, в `summary` — «all=true — все теги по имени; q, limit и order с ним не передаются». Копия и типы.
- [ ] **Step 4: commit** — `feat(api): list every tag with all=true and count each record once`; push; checks.

---

### Task 2: Правило имени и переписывание одной записи

**Files:**
- Create: `amemo/tags.py`
- Modify: `amemo/migrate/obsidian.py` (`blanked`)
- Test: `tests/test_tags_rewrite.py` (новый, без базы)

- [ ] **Step 1: тесты.** Падают до реализации: модуля `amemo.tags` нет.

```python
"""Правило имени тега и переписывание тега в одной записи (amemo/tags.py): чистые функции, без базы."""
import pytest

from amemo import tags, titles


def quick(text: str, **extra) -> dict:
    """Тело быстрой заметки: заголовок и «простыми словами» — из текста, как пишет редактор."""
    title = titles.title_of(text)
    return {"kind": "note", "label": {"ru": title}, "summary_plain": {"ru": title}, "body": {"ru": text}, **extra}


def test_tag_is_replaced_once_and_the_rest_keep_their_order():
    assert tags.rewrite({"tags": ["a", "yfxer", "b"]}, "yfxer", "научка")["tags"] == ["a", "научка", "b"]
    assert tags.rewrite({"tags": ["научка", "a", "yfxer"]}, "yfxer", "научка")["tags"] == ["научка", "a"]


def test_hashtag_in_the_text_follows_but_not_in_code_links_and_addresses():
    text = "#yfxer первая\n\nи #YFXER, и `#yfxer`, и [[#yfxer]], и https://x.test/ #yfxer-2 [т](u#yfxer)"
    got = tags.rewrite(quick(text, tags=["yfxer"]), "yfxer", "научка")
    assert got["body"]["ru"] == "#научка первая\n\nи #научка, и `#yfxer`, и [[#yfxer]], и https://x.test/ #yfxer-2 [т](u#yfxer)"
    assert got["label"]["ru"] == "научка первая" and got["summary_plain"]["ru"] == "научка первая"


def test_title_written_by_hand_stays():
    p = {**quick("#yfxer первая\n\nтекст", tags=["yfxer"]), "label": {"ru": "Про yfxer"}}
    got = tags.rewrite(p, "yfxer", "научка")
    assert got["label"]["ru"] == "Про yfxer" and got["body"]["ru"].startswith("#научка")


def test_summary_and_description_follow_and_a_plain_string_body_too():
    p = {"tags": ["yfxer"], "summary_plain": {"ru": "#yfxer коротко"}, "description": {"en": "about #yfxer"},
         "body": "#yfxer"}
    got = tags.rewrite(p, "yfxer", "научка")
    assert (got["summary_plain"]["ru"], got["description"]["en"], got["body"]) == \
        ("#научка коротко", "about #научка", "#научка")


def test_decomposed_text_is_not_corrupted():
    got = tags.rewrite({"tags": ["всё"], "body": {"ru": "#всё и точка"}}, "всё", "all")
    assert got["body"]["ru"] == "#all и точка"


def test_nested_hashtag_follows_unless_it_is_a_tag_of_its_own():
    assert tags.rewrite({"tags": ["old"], "body": {"en": "#old/sub"}}, "old", "new")["body"]["en"] == "#new/sub"
    both = {"tags": ["old", "old/sub"], "body": {"en": "#old/sub #old"}}
    assert tags.rewrite(both, "old", "new")["body"]["en"] == "#old/sub #new"
    assert tags.rewrite({"tags": ["old/sub"], "body": {"en": "#old/sub"}}, "old/sub", "x")["body"]["en"] == "#x"


def test_other_fields_and_the_input_stay():
    p = {"tags": ["yfxer"], "codes": ["yfxer"], "aliases": ["yfxer"], "body": {"ru": "#yfxer"}}
    got = tags.rewrite(p, "yfxer", "научка")
    assert (got["codes"], got["aliases"]) == (["yfxer"], ["yfxer"]) and p["tags"] == ["yfxer"]


@pytest.mark.parametrize("bad", ["", " ", "#", "12", "a b", "a/b", "a:b", "-_-", "x" * 81])
def test_names_that_are_not_tags(bad):
    assert not tags.valid(tags.clean(bad))


def test_clean_and_fold():
    assert tags.clean("  #Научка ") == "Научка" and tags.clean("#é") == "é"
    assert tags.valid("Научка-2_б") and tags.fold("Научка") == tags.fold("НАУЧКА")
    assert tags.fold("straße") == tags.fold("STRASSE")
```

- [ ] **Step 2: `obsidian.blanked(text)`** — текст той же длины, где блоки и встроенный код, `[[…]]`, ссылки Markdown и адреса заменены пробелами: тело первых четырёх строк `inline_tags` выносится в неё, `inline_tags` зовёт её. Поведение `inline_tags` не меняется (`tests/test_migrate_obsidian.py` остаётся зелёным).
- [ ] **Step 3: `amemo/tags.py`** — описание модуля, `NAME_MAX`, `clean`, `fold`, `valid`, `rewrite` по решениям 2 и 3. `TagError(ValueError)` с полями `code` (`not_found`, `exists`, `invalid`) и `target`.
- [ ] **Step 4: commit** — `feat(tags): rewrite one tag in the tags, text and mechanical title of a record`; push; checks.

---

### Task 3: Переименование и объединение в базе — `tags.rename`

**Files:**
- Modify: `amemo/tags.py` (`rename`), `amemo/authorship.py` (`TAG_REPORT`, `tag_report`)
- Test: `tests/test_tags_rename.py` (новый)

- [ ] **Step 1: тесты.** Падают до реализации: у `amemo.tags` нет `rename`. Фикстура `kb` — как в `tests/test_hook_tool.py` (`db.prepare(pg)`, `AMEMO_BACKEND=none`); записи пишутся `records.commit` (много записей — одним пакетом) и, где нужен статус и очередь, `check.submit`; командный кристалл — фикстура `two` из `tests/sync_support.py`. Человек — `PERSON = "person:ann"`.

| Тест | Что утверждает |
|---|---|
| `test_rename_writes_one_revision_per_record` | 3 записи с `yfxer`: ответ `{"from": "yfxer", "to": "научка", "merged": False, "changed": 3, "links_retired": 0, "skipped": []}`; у каждой ревизия n+1 с `научка`, ревизия n цела; пакет один, `check_report == {"format": "amem.tags/1", "from": "yfxer", "to": "научка"}`, агент пакета — человек, причина — `tag rename: #yfxer → #научка` |
| `test_merge_into_a_tag_that_exists_ends` | случай владельца: 450 записей `yfxer`, 300 записей `научка`; `rename(…, "научка", merge=True)` возвращается, `changed == 450`, новых ревизий 450, пакетов 3, `yfxer` больше нет, у 300 записей `научка` ревизий не прибавилось; запись с обоими тегами получает один `научка` |
| `test_merge_needs_the_target_the_person_saw` | есть `Научка` (3 записи): `rename("yfxer", "научка")` — `TagError` `exists`, `target == {"tag": "Научка", "count": 3}`, ничего не записано; `rename("yfxer", "научка", merge=True)` — снова `exists` (подтверждена не цель); `rename("yfxer", "Научка", merge=True)` — записи получают `Научка`, `merged` истинно |
| `test_target_is_the_exact_tag_or_the_most_used_twin` | `Научка` (2), `НАУЧКА` (5): `to="научка"` → цель `НАУЧКА`; `to="Научка"` → цель `Научка`; после объединения второе написание цело |
| `test_existing_target_may_break_the_name_rule` | цель `проект/кампус` и цель `два слова` принимаются; новое имя `a/b` без такого тега — `invalid` |
| `test_case_only_rename_and_same_name` | `наука` → `Наука` без `merge` — простое переименование; `yfxer` → ` #yfxer ` — `changed == 0`, ревизий нет |
| `test_unknown_tag` | `not_found` |
| `test_status_stays_for_every_status` | по записи в каждом из семи статусов: статус прежний, строк `status_log` не прибавилось |
| `test_open_review_items_move_with_their_time` | черновик модели с пунктом `semantic` (и запись с `warning`): после переименования открыт один пункт той же причины на новой ревизии, `details`, `changeset_id`, `created_by` и `created_at` прежние; пункт прежней ревизии `obsolete`; новых причин нет |
| `test_source_verdicts_and_the_vector_are_copied` | у ревизии с источником `verdict`, `page`, `anchor`, `checked_at` на новой ревизии те же; строка `embedding` прежней ревизии скопирована на новую с тем же `text_hash` |
| `test_skipped_records_are_left_alone_and_counted` | запись с ждущей правкой модели — `pending`; запись, у которой `records._prepare_body` бросает `RecordError` (monkeypatch по id), — `invalid`; запись подключённого командного кристалла — `team` с именем кристалла; у всех трёх ревизий не прибавилось; остальные изменены; `skipped` — три строки с числами |
| `test_codes_and_aliases_with_the_same_string_stay` | `codes` и `aliases` прежние |
| `test_exact_text_survives` | запись с NFD-строкой в `label` и в другом теге: после переименования `verbatim.overlay` отдаёт те же точные знаки |
| `test_two_renames_run_one_after_another` | два соединения в потоках: второй вызов ждёт блокировку и получает `not_found` |

- [ ] **Step 2: `rename`.** Скелет:

```python
def rename(conn, source, to, *, agent: str, merge: bool = False) -> dict:
    """Rename the tag `source` to `to` in the current revision of every record of a personal crystal, or merge it
    into the tag that already has that name (see the module text). Answer: from, to, merged, changed,
    links_retired, skipped [{why, count, crystal?}]."""
    records._require_autocommit(conn)
    conn.execute("SELECT pg_advisory_lock(%s)", (TAGS_LOCK,))
    try:
        target, merged = _decide(conn, source, to, merge)        # решение 2; TagError
        out = {"from": source, "to": target, "merged": merged, "changed": 0, "links_retired": 0}
        skipped = collections.Counter()
        if target != source:
            last = uuid.UUID(int=0)
            while True:
                ids = _batch(conn, source, target, last, agent, out, skipped)
                if not ids:
                    break
                last = ids[-1]
        team = _team_counts(conn, source)                         # [(имя кристалла, число)]
        out["skipped"] = [{"why": why, "count": n} for why, n in sorted(skipped.items())] + \
                         [{"why": "team", "count": n, "crystal": name} for name, n in team]
        return out
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (TAGS_LOCK,))
```

Пачка — одна транзакция:

```sql
-- носители на текущей ревизии, личные кристаллы, после последней просмотренной записи
SELECT r.atom_id FROM atom_revision r JOIN atom a ON a.id = r.atom_id
WHERE r.payload->'tags' @> %(tag)s                                   -- GIN atom_revision_tags (jsonb_path_ops)
  AND r.id = (SELECT c.id FROM atom_current c WHERE c.atom_id = r.atom_id)
  AND NOT EXISTS (SELECT 1 FROM remote t WHERE t.crystal = a.crystal)
  AND r.atom_id > %(after)s
ORDER BY r.atom_id LIMIT 200;
```

Порядок в пачке: `records._ensure_agent`; `SELECT pg_advisory_xact_lock_shared(objects.OBJECTS_LOCK)` (как `check._write`: вопрос `source_changed` не остаётся на прежней ревизии); `records._lock_many` по возрастанию id; `at = max(records._now(), время последнего изменения)`; пакет создаётся перед первой записью, которая действительно пишется (`records._new_changeset(…, check_report=authorship.tag_report(source, target))`), — пачка из одних пропусков пакета не оставляет.

Запись — в своей точке сохранения (`with conn.transaction():` внутри пачки; `except (records.RecordError, psycopg.Error)` снаружи неё — `invalid`):

```sql
-- под блокировкой записи: перечитать
SELECT c.id, c.n, c.payload, a.crystal,
       EXISTS (SELECT 1 FROM atom_revision p WHERE p.atom_id = c.atom_id AND p.review_state = 'pending'
               AND p.n >= c.n) AS pending,
       EXISTS (SELECT 1 FROM remote t WHERE t.crystal = a.crystal) AS team
FROM atom_current c JOIN atom a ON a.id = c.atom_id WHERE c.atom_id = %(id)s;
```

1. Тега уже нет — пропуск без счёта. `team` — пропуск без счёта (посчитает `_team_counts`). `pending` — счёт `pending`.
2. `body = rewrite(legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", rev_id, payload)), source, target)`; `plan = records._Planned(records.Item("atom", body, atom_id), atom_id, f"atm:{atom_id}", new=False, crystal=crystal)`; `records._prepare_body(conn, plan, {})`; `rev = records._write_revision(conn, plan, cs, agent, reason, at)`. `rev.created` ложно — пропуск без счёта.
3. Итоги сверки:

```sql
UPDATE source n SET verdict = o.verdict, page = o.page, anchor = o.anchor, checked_at = o.checked_at
FROM source o WHERE n.atom_revision_id = %(new)s AND o.atom_revision_id = %(old)s
  AND o.position = n.position AND o.verdict IS NOT NULL;
```

4. Вектор: `INSERT INTO embedding (target, revision_id, model_id, dims, text_hash, vec, created_at) SELECT target, %(new)s, model_id, dims, text_hash, vec, %(at)s FROM embedding WHERE target = 'atom' AND revision_id = %(old)s ON CONFLICT DO NOTHING`. Строка с прежним `text_hash` при изменённом тексте поиском не читается (`search._FRESH_TEXT_HASH`) и пересчитывается `embed.keep`.
5. Пункты очереди: открытые пункты прежней ревизии (`state IN ('queued', 'claimed')`, `atom_revision_id = old`) — `review.insert_item(conn, "atom", atom_id, rev.revision_id, reason, changeset_id=…, details=…, agent=created_by, at=created_at)` (образец — `merges._reopen`), затем `review.close_stale(conn, "atom", atom_id, at=at)`.
6. `out["changed"] += 1`.

- [ ] **Step 3: commit** — `feat(tags): rename or merge a tag across personal crystals in batches`; push; checks.

---

### Task 4: Связи Каталиста остаются, если цитата на месте

**Files:**
- Modify: `amemo/link_review.py` (`carry`, `_moved`), `amemo/records.py` (`_write_revision`: `links: bool = True`), `amemo/tags.py`
- Test: `tests/test_tags_links.py` (новый; предложение, проверка и публикация связи — помощниками `tests/test_link_review.py`)

- [ ] **Step 1: тесты.** Падают до реализации: после переименования связь снята (`link.retired_at` не пуст), `links_retired` равно 0.

| Тест | Что утверждает |
|---|---|
| `test_tag_only_rename_keeps_a_published_link` | тег только в `tags`: связь действует, у предложения `src_revision` — новый номер, смещения прежние, `links_retired == 0`, событий «связь снята» нет |
| `test_quote_after_the_hashtag_moves_with_the_text` | текст «#yfxer стенд готов», цитата «стенд готов»: связь действует, `verbatim.quote_at` для новой ревизии истинно с новыми смещениями |
| `test_quote_that_holds_the_tag_is_retired_and_counted` | цитата «#yfxer стенд»: связь снята, предложение `stale` с `stale_revision`, `links_retired == 1` |
| `test_pending_proposal_and_its_staged_verdict_stay` | ждущее предложение с поставленным вердиктом остаётся `pending` на новой ревизии, вердикт не `void` |
| `test_both_ends_renamed_in_one_call` | обе записи пары несут тег: связь действует, обе стороны на новых ревизиях |

- [ ] **Step 2: `_write_revision(…, links: bool = True)`** — `if not plan.new and links: _hide_outdated_links(…)`. Остальные вызовы не меняются.
- [ ] **Step 3: `link_review.carry`** по решению 5; в `tags` после шага 5 задачи 3: `carry(…)`, затем `out["links_retired"] += link_review.reconcile(conn, atoms=[atom_id])["hidden"]`.
- [ ] **Step 4: commit** — `feat(tags): keep reviewed links across a tag rename when the quote stays`; push; checks.

---

### Task 5: Автор записи не меняется от переименования

**Files:**
- Modify: `amemo/authorship.py` (`text_revision_sql`, `text_agent_sql`, `text_head`), `amemo/check/__init__.py` (`_owner`), `amemo/sync.py` (`queue_units`, `resend`)
- Test: `tests/test_tags_neutral.py` (новый)

- [ ] **Step 1: тесты.** Падают до реализации: после переименования автор текущей ревизии — человек.

| Тест | Что утверждает |
|---|---|
| `test_person_edit_of_a_model_draft_keeps_its_status_after_a_rename` | модель пишет черновик с `#yfxer` (`check.submit`, статус `draft`, пункт `semantic`); человек переименовывает тег; человек правит запись (`check.submit` с `record_id` и `base_revision`): статус `draft`, открытый пункт очереди есть на новой ревизии |
| `test_model_edit_of_its_own_record_does_not_wait_after_a_rename` | та же запись; правка той же моделью: `review_state` новой ревизии `none`, пункта `edit` нет |
| `test_model_edit_of_a_person_note_still_waits` | заметка человека; переименование; правка моделью — `pending` и пункт `edit` (правило не ослаблено) |
| `test_deviation_is_not_confirmed_by_a_rename` | черновик-отклонение модели; переименование; мелкая правка человеком: исходная запись не `superseded` |
| `test_renamed_model_draft_is_published_as_the_model_record` | фикстура `two`: черновик модели в личном кристалле, переименование, `sync.publish`, обмен: на сервере агент пакета записи — модель, статус не `verified`; `sync.resend` ставит единицу того же агента |

- [ ] **Step 2: `authorship`** — функции решения 4.
- [ ] **Step 3: `check._owner`** — `SELECT coalesce({authorship.text_agent_sql(f"r.{target}_id", "r.n")}, c.agent) FROM {target}_current r JOIN changeset c ON c.id = r.changeset_id WHERE r.{target}_id = %s` (пустой ответ функции — агент текущей ревизии, как сейчас).
- [ ] **Step 4: `sync.queue_units` и `sync.resend`** — в выборке `cs.agent` → `coalesce({authorship.text_agent_sql("c.atom_id", "c.n")}, cs.agent)`; `c.changeset_id` остаётся (это только группа и id единицы).
- [ ] **Step 5: commit** — `feat(tags): keep the author of a record through a tag rename revision`; push; checks.

---

### Task 6: Отмены видят сквозь переименование

**Files:**
- Modify: `amemo/records.py` (`revert`), `amemo/merges.py` (`_why_not`)
- Test: `tests/test_tags_neutral.py`

- [ ] **Step 1: тесты.** Падают до реализации: отмена пакета агента пропускает запись (`changed_later`), отмена объединения — `edited_later`, отмена пакета переименования проходит.

| Тест | Что утверждает |
|---|---|
| `test_agent_batch_reverts_after_a_rename` | пакет модели создаёт 3 записи с `#yfxer` и правит одну существующую; переименование; `records.revert` пакета: `retired` — 3, `restored` — 1, `skipped` пуст; у восстановленной записи тело до пакета |
| `test_real_later_edit_still_blocks_the_revert` | после пакета запись правил человек, затем переименование: `skipped` с `changed_later` |
| `test_rename_changeset_is_not_reverted` | `records.revert` пакета `amem.tags/1` — `RecordError` с текстом `rename the tag back`; ревизий и смен статуса нет |
| `test_record_merge_is_undone_after_a_rename` | объединение записей, переименование тега остающейся, `merges.undo` проходит |

- [ ] **Step 2: `records.revert`.** После чтения пакета: `check_report->>'format' == authorship.TAG_REPORT` — `RecordError("the changeset … is a tag rename: rename the tag back in Settings instead")`. Условие «запись правили позже» — `authorship.text_head(conn, record_id)` вместо текущей ревизии: пропуск, если ревизия текста — не ревизия пакета.
- [ ] **Step 3: `merges._why_not`** — номер ревизии текста вместо `current[0]` в сравнении с `survivor_after`.
- [ ] **Step 4: commit** — `feat(tags): let batch revert and merge undo see through a tag rename`; push; checks.

---

### Task 7: Каталист, карточка и дубликаты не замечают переименования

**Files:**
- Modify: `amemo/enrichment.py` (`_human_head`), `amemo/profile.py` (агент кандидата), `amemo/duplicates.py` (`_person_hands`), `amemo/merges.py` (`author_b` в `merge`), `amemo/service/capture_work.py` (`next_capture`), `amemo/maintenance/scan.py` (`changed`)
- Test: `tests/test_tags_neutral.py` (помощники — из `tests/test_enrichment.py`, `test_profile_card.py`, `test_duplicates_auto.py`, `test_capture_work.py`, `test_maintenance_scan.py`)

- [ ] **Step 1: тесты.** Падают до реализации: каждое место видит человека или новое время.

| Тест | Что утверждает |
|---|---|
| `test_wording_edit_is_still_refused_for_a_model_note` | правка формулировки записи модели после переименования — `not_human_revision` |
| `test_card_still_says_the_value_is_by_a_model` | в карточке `by` у значения записи модели — `model` |
| `test_rename_is_not_a_person_touch_for_duplicates` | `duplicates._touched_by_person` ложно для записи, которую писали только модели и у которой переименован тег |
| `test_merge_reason_still_names_the_author_of_the_text` | объединение записи, чей тег переименован: причина пакета называет модель-автора |
| `test_rename_does_not_wake_the_linker` | обход включён, контрольная точка после всех записей: после переименования `capture_work.next_capture` — `None` |
| `test_scan_window_skips_a_renamed_record` | `scan.changed` в окне после контрольной точки не отдаёт запись, у которой в окне только ревизия переименования; отдаёт запись, у которой в окне и правка текста, и переименование, с номером текущей ревизии |

- [ ] **Step 2: правки.**
  - `_human_head`: `text_agent_sql("c.atom_id", "c.n")`.
  - `profile`: `c.agent` → `coalesce(text_agent_sql("r.atom_id", "r.n"), c.agent)`.
  - `_person_hands`: в условие по ревизиям — `AND coalesce(c.check_report->>'format', '') <> 'amem.tags/1'` (константа — из `authorship`).
  - `merges.merge`: `author_b` — `text_agent_sql`.
  - `next_capture`: то же условие по пакету ревизии.
  - `scan.changed`: `JOIN atom_revision h ON h.id = coalesce({text_revision_sql("c.atom_id", "c.n")}, c.id)`; время `t` — из `h.recorded_at` и `h.reviewed_at`; в ответе по-прежнему `c.n`.
- [ ] **Step 3: commit** — `feat(tags): keep Catalyst, the card and duplicates blind to a tag rename`; push; checks.

---

### Task 8: HTTP, доступ, контракт

**Files:**
- Modify: `amemo/api.py` (`tags_rename`), `amemo/service/http_v1.py` (обработчик `rename_tag`, маршрут рядом с `Route(f"{API}/tags", …)`), `amemo/service/access.py`, `amemo/service/problems.py`
- Modify: `docs/api/http-v1.openapi.yaml` и копия; `web/src/api/schema.d.ts`
- Test: `tests/test_service_tags.py`, `tests/test_team_service.py` (`test_rule_totals`)

- [ ] **Step 1: тесты.** Падают до реализации: адреса нет (404 или 405).

| Тест | Что утверждает |
|---|---|
| `test_rename_and_merge_by_the_person` | `start(person=True)`: `POST /tags/rename {"from": "yfxer", "to": "научка"}` — 200 по контракту; при существующем `Научка` — 409 `tag_exists`, в теле `target == {"tag": "Научка", "count": n}`; с `{"to": "Научка", "merge": true}` — 200, `merged` истинно |
| `test_refusals` | 400 (нет `from`, `merge` не булево), 404 `tag_not_found`, 422 `tag_invalid`, подтверждение другой цели — снова 409 |
| `test_only_the_person_of_the_app` | без cookie (`start()`), с cookie и `X-Amemo-Agent`, служба с токенами — 403 `person_required`; записи не изменились |
| `test_team_server_does_not_offer_it` | сервер команды (фикстура `world` из `tests/test_team_service.py`): администратор — 403 `off_in_team` |
| `test_cloud_chat_does_not_reach_it` | облачный порт — 404 (помощник из `tests/test_cloud_access.py`) |
| `test_library_refuses_a_model` | `api.tags_rename(…, agent="model:x")` — `api.Forbidden` |

- [ ] **Step 2: `api.tags_rename(conn, source, to, *, agent, merge=None)`** — `person:` или `Forbidden`; `_str` обоих имён (нет — `BadRequest`); `_bool(merge, "merge", default=False)`; `tags.rename`.
- [ ] **Step 3: обработчик**

```python
async def rename_tag(request: Request) -> JSONResponse:
    session.person_only(request, "renaming a tag")
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.tags_rename(
        conn, body.get("from"), body.get("to"), agent=request.state.agent, merge=body.get("merge"))))
```

- [ ] **Step 4: `problems.py`** — `TAG = {"not_found": (404, "tag_not_found"), "exists": (409, "tag_exists"), "invalid": (422, "tag_invalid")}`; `TagError` → `Problem(status, code, message, **({"target": exc.target} if exc.target else {}))`, раньше общего `ValueError`; класс — в кортеж `handle`. `CODE_TITLES`: `tag_exists` — «The tag already exists», `tag_not_found` — «No such tag», `tag_invalid` — «The tag name is not allowed».
- [ ] **Step 5: `access.py`** — строка и причина по решению 6; `test_rule_totals` — `off` на одну больше.
- [ ] **Step 6: контракт** — `POST /tags/rename` (`operationId: renameTag`, тело `{from, to, merge}`, `additionalProperties: false`), схема `TagRenameResult` (`from`, `to`, `merged`, `changed`, `links_retired`, `skipped[]: {why: enum [pending, invalid, team], count, crystal?}`); в описании `Problem` — «target у tag_exists». Копия и типы.
- [ ] **Step 7: commit** — `feat(api): rename a tag over HTTP for the person of the local app only`; push; checks.

---

### Task 9: Web — запросы и образец

**Files:**
- Modify: `web/src/api/queries/index.ts` (`q.tagsAll`), `web/src/mocks/handlers.ts` (`all` у `/tags`), `web/src/mocks/node.ts`, `web/src/mocks/browser.ts`
- Create: `web/src/api/queries/tags.ts`, `web/src/mocks/tags.ts`
- Test: `web/src/mocks/tags.test.ts` (новый)

- [ ] **Step 1: тест.** Падает до реализации: модуля `api/queries/tags` нет.
  - `q.tagsAll()` отдаёт все теги образца по одному разу; ключ запроса — `["tags", { all: true }]`.
  - `tagApi.rename("метрология", "metrology")` меняет `db.records[].tags` и `db.views[*].payload.tags`, ответ проходит `checkResponse` (`mocks/contract`).
  - Имя существующего тега в другом регистре без `merge` — `ApiError` с `code === "tag_exists"` и `extra.target`; с `merge: true` и написанием цели — 200.
- [ ] **Step 2: `q.tagsAll`** — `queryOptions({ queryKey: ["tags", { all: true }], queryFn: async () => data(await api.GET("/tags", { params: { query: { all: true } } })), staleTime: 30_000 })`.
- [ ] **Step 3: `tagApi`** — `rename: async (from: string, to: string, merge = false) => data(await api.POST("/tags/rename", { body: { from, to, merge } }))` (образец — `api/queries/crystals.ts`).
- [ ] **Step 4: образец** — `handlersTags` в `web/src/mocks/tags.ts`: `POST /api/v1/tags/rename` по правилам решения 2 (сравнение без регистра — `toLocaleLowerCase`), `db.save()`; массив — в `node.ts` и `browser.ts`.
- [ ] **Step 5: commit** — `feat(web): read all tags and call the tag rename in queries and mocks`; push; checks.

---

### Task 10: Web — раздел «Теги»: список и поиск

**Files:**
- Create: `web/src/features/settings/TagsSection.tsx`, `TagsSection.test.tsx`
- Modify: `web/src/features/settings/SettingsView.tsx`, `SettingsView.test.tsx`, `web/src/i18n/ru.json`, `en.json`

- [ ] **Step 1: тесты.** Падают до реализации: компонента нет, раздела в навигации нет.
  - `TagsSection.test.tsx`: список назван «Теги», строки по алфавиту (`Intl.Collator`, `sensitivity: "base"`, `numeric: true` — написания одного имени рядом), в строке `#имя` и «N записей»; поиск «#мет» и «МЕТ» оставляет `#метрология`; нет совпадений — «Такого тега нет»; пустой ответ — «Тегов пока нет. Напишите #тег в заметке.»; 600 тегов — 500 строк и «Показаны первые 500 из 600. Уточните поиск.»; ошибка загрузки — «Повторить»; карандаш «Переименовать #метрология» есть при `session.local`, нет у модели, у входа по токену и на сервере команды (`local: false`).
  - `SettingsView.test.tsx`: в навигации кнопка «Теги» между «Виды атомов» и «Кристаллы»; поиск по настройкам «хэштег» и «объединить» находит раздел.
  - `src/i18n/keys.test.ts` остаётся зелёным.
- [ ] **Step 2: строки.** Все ключи `tags.*` и `error.code.tag_*` из таблицы спецификации — в оба файла в этой задаче.
- [ ] **Step 3: раздел в `useSections`** — сразу после раздела `kinds`:

```tsx
    {
      id: "tags",
      icon: "hash",
      title: t("tags.title"),
      items: [
        {
          id: "tags",
          label: t("tags.title"),
          hint: `${t("crystals.rename")} ${t("tags.merge_do")} ${t("tags.hint")}`,
          wide: true,
          render: () => <TagsSection />,
        },
      ],
    },
```
- [ ] **Step 4: `TagsSection`** — `useQuery(q.tagsAll())`, `useQuery(q.session())`; поле `<input className="fld" type="search" aria-label={t("tags.search")} placeholder={t("tags.search")}>`; `<ul className="crylist" aria-label={t("tags.title")}>`; строка — `cryrow` (`cryrow__main`: `#имя` в `cryrow__name` с `title`; `cryrow__acts`: `cryrow__count` с `t("records.count", { count })`, `IconButton icon="pencil"` с `label={t("tags.rename", { tag })}`). Стили — `../crystals/crystals.css`; новых классов нет, пока снимки не покажут нужду.
- [ ] **Step 5: commit** — `feat(web): add the Tags section to Settings with a searchable list`; push; checks.

---

### Task 11: Web — правка имени в строке и итог

**Files:**
- Modify: `web/src/features/settings/TagsSection.tsx`, `TagsSection.test.tsx`

- [ ] **Step 1: тесты.** Падают до реализации: карандаш ничего не открывает.
  - Карандаш открывает поле «Новое имя тега #метрология» с именем, фокус в поле; Esc закрывает правку, окно настроек не получает Esc (`stopPropagation`), фокус — на карандаше строки.
  - Имя без изменений и Enter — запроса нет.
  - «два слова» — `role="alert"` «Только буквы, цифры, _ и -. Нужна хотя бы одна буква.», «Сохранить» выключена; имя существующего тега `проект/кампус` — ошибки нет, «Сохранить» включена.
  - Enter с новым именем — `POST /tags/rename` с `merge: false`; после ответа `role="status"` «#метрология → #metrology. Изменено записей: N», поиск очищен, фокус на карандаше строки `#metrology`.
  - Ответ с `skipped` — строки «Ждут вашего решения в проверке, тег остался: 3» и «„Команда“ — командный кристалл, тег остался: 2»; каждая — ссылка на `/records` с `tag=<старое имя>`, нажатие закрывает окно настроек (`settingsWindow.close()`); `links_retired: 2` — строка «Снято связей Каталиста: 2. В их цитатах был этот тег.»; `changed: 0` — «#метрология: ничего не изменено».
  - 404 — правка закрыта, список перечитан, «Тега #метрология уже нет»; 500 — правка остаётся, под ней текст ошибки; после любого ответа вызван `invalidateQueries` без ключа.
- [ ] **Step 2: реализация.** Строка правки — `cryrow cryrow--edit`: `#`, `input.cryrow__field` (`maxLength={80}`, `aria-invalid`, `aria-describedby`), `IconButton icon="check"` (`crystals.save`), `IconButton icon="cross"` (`crystals.cancel`) — как `editRow` в `CrystalsSection`. Проверка имени на клиенте: `/^(?=[\p{N}_-]*\p{L})[\p{L}\p{N}_-]+$/u` и длина; пропускается, если `knownSpelling(tags, name)` из `../write/tagPool` нашёл тег. Блок итога — между поиском и списком (`crystals-set__status`). Обновление — `qc.invalidateQueries()` в `finally`.
- [ ] **Step 3: commit** — `feat(web): rename a tag in its row and show what changed`; push; checks.

---

### Task 12: Web — подтверждение объединения

**Files:**
- Create: `web/src/features/settings/TagMergeDialog.tsx`
- Modify: `web/src/features/settings/TagsSection.tsx`, `TagsSection.test.tsx`

- [ ] **Step 1: тесты.** Падают до реализации: на 409 показывается ошибка в строке, окна нет.
  - Ответ 409 `tag_exists` с `target: { tag: "Научка", count: 12 }` открывает `alertdialog` «Объединить #yfxer с #Научка?» с текстом «Записи с #yfxer (7) получат #Научка.» и «Разделить обратно будет нельзя.»; фокус на «Отмена».
  - «Объединить» шлёт `{ from: "yfxer", to: "Научка", merge: true }`; после 200 окно закрыто, итог показан.
  - Повторный 409 с другой целью меняет заголовок окна на новую цель, окно остаётся открытым.
  - «Отмена» и Esc закрывают окно, правка в строке остаётся, запроса нет; пока идёт запрос, окно не закрывается.
- [ ] **Step 2: окно** — разметка и классы `MergeDialog.tsx` этого же каталога (`ModalOverlay`, `Modal className="modal crymerge"`, `Dialog role="alertdialog"`, `crymerge__text`, `crymerge__warn`, `crymerge__actions`), без выбора цели. Кнопки: `crystals.cancel` (первая, `autoFocus`), `tags.merge_do`.
- [ ] **Step 3: commit** — `feat(web): confirm a tag merge with the target the service names`; push; checks.

---

### Task 13: Web — запомненный фильтр следует за тегом

**Files:**
- Create: `web/src/features/settings/tagState.ts`, `tagState.test.ts`
- Modify: `web/src/features/settings/TagsSection.tsx`

- [ ] **Step 1: тесты.** Падают до реализации: модуля нет.
  - `renamed(["a", "yfxer", "научка"], "yfxer", "научка")` → `["a", "научка"]`; списка без старого имени функция не меняет (тот же объект).
  - `followRename("yfxer", "научка")` переписывает `localStorage["amemo.map.scope"].tag` через `savedScope` и `saveScope` (`features/map/prefs.ts`); хранилище, которое бросает, ничего не ломает.
  - В `TagsSection.test.tsx`: открыт `/records?tag=yfxer`; после переименования с `changed > 0` в адресе `tag=научка` (замена записи истории, `replace: true`); при `changed: 0` адрес и хранилище не тронуты.
- [ ] **Step 2: реализация.** `tagState.ts` — `renamed`, `followRename`; в `TagsSection` после 200 с `changed > 0`: `followRename(result.from, result.to)` и `navigate({ to: ".", search: (s) => (s.tag?.includes(from) ? { ...s, tag: renamed(s.tag, from, to) } : s), replace: true })`.
- [ ] **Step 3: commit** — `feat(web): carry the remembered tag filter over a rename`; push; checks.

---

### Task 14: Сквозные тесты

**Files:**
- Modify: `web/e2e/settings.spec.ts`
- Create: `web/e2e/service/tag-rename.spec.ts`

- [ ] **Step 1: образец (`settings.spec.ts`).** «Настройки → Теги»: переименование тега образца, строка итога; объединение с существующим тегом через окно; ширина 390 — `document.documentElement.scrollWidth <= clientWidth` в списке, в правке и с открытым окном; `AxeBuilder` по `.setview__body` в светлой и тёмной теме без нарушений; тот же проход с `amemo.locale = "en"` находит «Tags» и «Merge».
- [ ] **Step 2: служба (`service/tag-rename.spec.ts`).** Заметка «#aaa проверка тегов» через поле главной; в `localStorage` — фильтр карты `{ tag: ["aaa"] }`; «Настройки → Теги», поиск «aaa», карандаш, `bbb`, Enter; итог «#aaa → #bbb. Изменено записей: 1»; страница записи: в свойствах `#bbb`, в тексте `#bbb проверка тегов`, `GET /api/v1/records/{ref}` — `payload.tags == ["bbb"]`; `amemo.map.scope` — `{ tag: ["bbb"] }`; вторая заметка с `#ccc`, `ccc` → `bbb`: окно, «Объединить», у обеих записей `bbb`.
- [ ] **Step 3: commit** — `test(web): cover tag rename and merge end to end`; push; checks (`web`, задание e2e против службы).

---

### Task 15: Сцены ui-review и просмотр снимков

**Files:**
- Modify: `web/tools/ui-review.mjs`

- [ ] **Step 1: сцена настроек.** В карту заголовков сцены `12-settings` — `[t("tags.title")]: "tags"`.
- [ ] **Step 2: новая сцена `50-tag-settings`** (номер — следующий свободный на `main` в день работы; сегодня последний — `49-clear-pairs`). `page.route` подменяет `/api/v1/tags?all=true` (40 тегов: кириллица и латиница, два написания одного имени, длинное имя, имя с `/`) и `POST /api/v1/tags/rename`. Снимки: `50-tags-list`, `50-tags-search`, `50-tags-no-match`, `50-tags-rename`, `50-tags-invalid`, `50-tags-merge-dialog`, `50-tags-result` (итог, две строки причин, строка о связях), `50-tags-empty`, `50-tags-tip` (подсказка карандаша, только компьютер). В замеры снимка — рамки поля, блока итога и окна.
- [ ] **Step 3: commit** — `test(web): add ui-review scenes for the Tags section`; push; checks.
- [ ] **Step 4: просмотр.** `gh run download <run> -n ui-review` (все четыре папки: светлая и тёмная, компьютер и телефон); каждый снимок `12-settings-*-tags` и `50-tags-*` открыть и посмотреть. Что проверять: один разделитель между строками; имя не обрезано и не наезжает на число; строка правки в одну линию на телефоне; блок итога над списком; окно не шире экрана; нет горизонтальной прокрутки; тёмная тема читается. Найденное — исправить отдельным коммитом `fix(web): …` и повторить просмотр.

---

### Task 16: Бюджеты сборки

**Files:**
- Modify: `web/.size-limit.json` (только если `npm run size` в `web.yml` красный)

- [ ] **Step 1:** прочитать вывод шага `npm run size` последнего прогона `web`. Зелёный — задача закрыта без коммита.
- [ ] **Step 2:** красный — по решению 7: предел упавшей записи = измеренное значение, округлённое вверх до 0,5 kB; причина — в `name` записи. Числа «было — стало» — в описание PR.
- [ ] **Step 3: commit** — `build(web): set the bundle budgets to the measured sizes with the Tags section`; push; checks.

---

### Task 17: Список программы и описание PR

**Files:**
- Modify: `docs/superpowers/specs/2026-12-14-amemo-crystals-program-status.md`

- [ ] **Step 1:** строка в разделе «5. Интерфейс» со следующим свободным номером: «Теги: список в настройках, переименование и объединение» — «В работе (PR #N)» — «командные кристаллы не входят; после слияния — „В main“, „Готово“ — после выпуска»; строка в таблице «Спецификации».
- [ ] **Step 2: описание PR** (`gh pr edit --body`), по-английски: что человек делает в «Настройки → Теги»; что меняется в записи; служебная ревизия и одиннадцать мест, где её читают; связи Каталиста; что не меняется (`pending`, `invalid`, `team`); чего в работе нет (командные кристаллы, отмена, удаление тега); известный предел действий «только человек» на своей машине; запись встаёт наверх списка с сегодняшним временем; бюджеты «было — стало»; ссылка на просмотренный артефакт ui-review.
- [ ] **Step 3: commit** — `docs(spec): add tag management to the program status list`; push; checks.
- [ ] **Step 4:** все проверки зелёные — доложить: номер PR, что видно на снимках, что осталось. **PR остаётся черновиком. Не сливать, не выпускать.**

---

## Самопроверка плана по спецификации

| Раздел спецификации | Задачи |
|---|---|
| Что видит и делает человек; интерфейс; строки; доступность; телефон | 10, 11, 12, 15 |
| Правила имён | 2, 3 |
| Что переписывается в записи | 2 |
| Как это пишется | 3, 4 |
| Служебная ревизия | 3 (пометка), 5, 6, 7 |
| Записи, которые не меняются | 3, 11 |
| Кто может | 8, 10 |
| Синхронизация и командные кристаллы | 3 (`team`), 5 (публикация), 8 (сервер команды) |
| HTTP | 1, 8 |
| Что помнит браузер; данные | 9, 13 |
| Журнал; что всё же меняется | без кода; описание PR — 17 |
| Проверка | 1–15 |
| Бюджеты; правило готовности | 16, 17 |
