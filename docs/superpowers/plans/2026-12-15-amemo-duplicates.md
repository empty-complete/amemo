# Дубликаты записей: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Две действующие записи одного вида об одной вещи не появляются (агенту — отказ, человеку — подсказка), уже существующие пары находятся обходом Каталиста и попадают в очередь проверки, а объединение — одно действие человека или Каталиста, видно в истории и отменяется.

**Architecture:** Словарь видов говорит, какие виды называют вещь (`Concept.naming`). `amemo/names.py` приводит названия и сравнивает их (признаки 1–3). Производная таблица `record_name` (строится вместе с поиском) даёт кандидатов одним запросом по индексу. Проверка записи (уровень 4) отклоняет вещь агента с тем же названием и пишет объявленное «это другая вещь» в `distinct_pair`. `amemo/merges.py` объединяет пару одним пакетом изменений: новая ревизия остающейся записи, статус `superseded` второй, связи выводятся и создаются заново, связь `merged_into` — переадресация; строка `record_merge` хранит всё для отмены. `amemo/duplicates.py` — кандидаты, пары во всём кристалле, автоматическое объединение и решение «это разные». Обход обслуживания вызывает `duplicates.scan`; владелец запускает его и сам: `amemo duplicates scan`.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, MCP SDK, pytest; web — React 19, HeroUI v3, TanStack Router/Query, openapi-typescript, vitest, Playwright (сцены ui-review). Спецификация: `docs/superpowers/specs/2026-12-15-amemo-duplicates-design.md` (раздел «Спорные решения» принят владельцем: «Каталист должен такое чистить»). Правила текстов: `2026-12-14-amemo-interface-audit-design.md`.

**Тесты в этом репозитории запускаются только в GitHub Actions** (`ci.yml`: ruff, pytest на PostgreSQL 18, `gen_schema --check`, задание `upgrade` с проверкой версий пакетов и обновлением баз всех выпусков; `web.yml`: biome, `api:check`, tsc, vitest, e2e; `ui-review.yml`: снимки). Шаг «проверить» в каждой задаче — `python3 tools/check_commits.py --revs origin/main..HEAD`, `git push`, `gh pr checks 197 --watch`. Если запуски висят и не стартуют — закрыть и переоткрыть PR. Локально запускается только генератор схемы `tools/gen_schema.py` (это не тест).

---

## Решения там, где спецификация оставила выбор

Где был выбор, взят вариант, который не может потерять или приписать не тому чужой текст.

### 1. Вид, который называет вещь

Новое необязательное поле понятия словаря `naming` (перечисление `NamingRule` схемы): `thing` — признаки 1–2, `person` — признаки 1–3, `none` — вид не называет вещь. Поля нет — значение выводится из семьи: `family: object` → `thing`, иначе `none` (`amemo/vocab.py: naming`). Так базы, где словарь ещё старый, и свои виды семьи object (`origin mine`, `agent`) сразу работают, ничего не ломая: старые понятия без поля читаются как прежде, поле только добавляется.

Пакет `core` 2.0.0 → **2.1.0** (содержимое для базы меняется — `tools/check_pack_versions.py` и задание `upgrade` это требуют): `person` — `naming: person`; `term` (семья source) — `naming: thing`; `edition` — `naming: none` (редакции разных документов называются одинаково: «Редакция 2016»); новый вид связи `merged_into` («объединена с» / «merged into»; пара `atom>atom`, не симметричная). Остальные виды семьи object (`project`, `document`, `organization`, `place`, `software`, `topic`, `artifact`) — `thing` по умолчанию. Заметки, факты, решения, мысли — `none`.

### 2. Приведение названий и признаки

`names.norm(s)`: NFKC → `casefold()` → «ё» → «е» → любой знак, который не буква и не цифра (категории Unicode L*, N*), — пробел → пробелы схлопываются, края обрезаются. Названия записи — значения `label` на всех языках; другие названия — `aliases`.

- **Признак 1 `same_name`:** приведённое название одной записи равно приведённому названию другой (любые языки).
- **Признак 2 `other_name`:** приведённое название одной равно приведённому другому названию (`aliases`) другой. Другие названия между собой не сравниваются: «Саша» у двух людей — не повод.
- **Признак 3 `initials`** (только `naming: person`, у обоих имён не больше 4 слов): есть общее слово длиной от 2 знаков («фамилия»), а остальные слова совместимы по порядку: у пары слов одна первая буква и либо одно из них — инициал (1 знак), либо они равны. Лишние слова длинного имени и пустой остаток («Пальчиковский») — совместимы.
- **Признак 4** (смысл) — только подсказка Каталиста в обходе (задача 14), без действия.

| Запись 1 | Запись 2 | Вид | Итог |
|---|---|---|---|
| Пальчиковский В.В. | Пальчиковский В.В. | person | признак 1 |
| Пальчиковский В.В. | пальчиковский в. в. | person | признак 1 |
| Пальчиковский В.В. | В.В. Пальчиковский | person | признак 3 |
| Пальчиковский В.В. | Пальчиковский | person | признак 3 |
| Пальчиковский Владимир Викторович | Пальчиковский В.В. | person | признак 3 |
| Иван Петров | Петров Иван | person | признак 3 |
| Алёна Фёдорова | Алена Федорова | person | признак 1 |
| John Smith | J. Smith | person | признак 3 |
| Smith, John | John Smith | person | признак 3 |
| J. R. R. Tolkien | Tolkien | person | признак 3 |
| ООО «Ромашка» | ООО Ромашка | organization | признак 1 |
| СП 20.13330 | «СП 20.13330» (другое название) | document | признак 2 |
| Иванов И.П. | Иванов И.С. | person | не совпадают |
| John Smith | Jane Smith | person | не совпадают |
| Петров | Петрова | person | не совпадают |
| Smith | Smithson | person | не совпадают |
| Иванов Иван | Иван Сидоров | person | не совпадают |
| Пальчиковский В.В. | В.В. Пальчиковский | organization | не совпадают (признак 3 — только люди) |
| Совещание 12.12 | Совещание 12.12 | note | не дубликат по названию (заметка) |
| Редакция 2016 | Редакция 2016 | edition | не дубликат (`naming: none`) |

### 3. Проверка при записи

Место — **уровень 4** (дубли), первым каналом, до текстового и векторного: вещь с тем же названием отклоняется, не дожидаясь эмбеддинга. Новый код замечания `same_thing`. Кандидаты — действующие записи (`draft`, `needs_review`, `auto_verified`, `verified`) того же вида и того же кристалла по `record_name` (один запрос по индексу на запись пачки вида-вещи; записи других видов запроса не делают — обычная запись заметки не медленнее), плюс записи этой же пачки. Пары из `distinct_pair` и объявленные в предложении (`distinct_from`) пропускаются.

Важность: `check.submit(..., same_thing="refuse")` и агент — модель → **violation**, пакет отклонён; иначе — **warning**. `refuse` передаёт только `api._submit` (MCP `amemo_submit`, HTTP `POST /submit`) для агентов `model:`. Человек (`person:`) никогда не отклоняется: замечание в ответе, подсказка в интерфейсе — до записи. Импорт, перенос заметок, синхронизация (`sync_docs.push`) и подборки остаются на `warn`: запись, уже принятая у участника или в другой базе, не теряется на сервере. Предупреждение у записи модели — пункт очереди с причиной `duplicate` (задача 9) вместо общего `warning`.

Текст отказа агенту (проверяется дословно, `tests/test_duplicates_check.py`):

```
Not written: this person has the same name as atm:<UUID> "Пальчиковский В.В." (same name). Do not create a second record of one thing: add what is new to atm:<UUID> (an edit with "record_id": "atm:<UUID>" and "base_revision": 1) or refer to it in about or a link. If it is a different person, submit this proposal again with "distinct_from": [{"ref": "atm:<UUID>", "reason": "<how they differ>"}].
```

Признак в скобках: `same name`, `one name is another name of the other`, `same surname with compatible initials`. Кандидатов несколько — перечислены через «; », в `details.candidates` — `[{ref, label, rule, revision}]`.

### 4. «Это другая вещь» и где хранится причина

Агент добавляет к предложению `distinct_from: [{"ref": "atm:…", "reason": "…"}]` (причина 3–500 знаков, иначе нарушение `schema`). Объявление пишется в таблицу `distinct_pair` (пара упорядочена `a < b`, `reason`, `agent`, `changeset_id`, время; строка неизменяемая) в транзакции записи и в отчёт пакета (`changeset.check_report`: замечание `same_thing` важности `info` с `declared`). Решение человека «Это разные» в очереди пишет ту же таблицу с причиной, которую человек ввёл, или `"marked different in review"`. Пара из `distinct_pair` больше не предлагается: ни проверкой, ни обходом, ни подсказкой при вводе.

### 5. Объединение: что пишется

Одно действие — один пакет изменений (`changeset`, причина `merge atm:B into atm:A`, агент — кто объединил):

1. **Остающаяся запись A** получает новую ревизию с объединённым текстом, если он отличается от текущего (тело A — основа; названия B, не совпавшие после приведения, — в `aliases`; другие названия — объединение; `summary_plain` и `body` по языкам — текст A, затем через пустую строку текст B, если его там ещё нет; `tags`, `codes`, `about` (без A и B), `sources` (без повторов) — объединение). Человек правит названия, другие названия и текст до подтверждения; модель (автоматическое объединение) — только предложенный вариант. Статус A не меняется.
2. **Вторая запись B** получает статус `superseded` (журнал статусов, причина `merged into atm:A`). Ни одна ревизия не переписывается и не удаляется.
3. **Связи.** Каждая действующая связь B выводится из оборота этим пакетом и создаётся заново с A вместо B: тот же вид, заметка, уверенность; `link.agent` — автор исходной связи (утверждение его), `changeset_id` — пакет объединения (действие — объединившего). Связь между A и B не переносится (петля). Если у A уже есть такая же действующая связь — связь B выводится, новая не создаётся (повтор схлопнут). Опубликованное решение проверки связи B снимается (`link_proposal.state = stale`, причина `merged`).
4. **Переадресация** — новая связь `merged_into` B → A (агент — объединивший). Её не может записать агент через `amemo_submit` (уровень 1, `link_not_allowed`).
5. **Ссылки «о чём» и упоминания** в телах ревизий не переписываются. Они читаются через переадресацию: `records.resolve(..., follow=True)` ведёт ключ и UUID B на A (ссылки новых тел, концы новых связей, `amemo_get` агента); список «о чём A» (`lookup.list_records(about=…)`, карточка `profile`, фильтр поиска `about`) включает записи о B; `lookup.labels` у B отдаёт `merged_into`. Страница B в интерфейсе показывает саму B (история цела) с полосой «Объединена с: A».
6. **Очередь.** Открытые пункты B закрываются (`close_stale`: статус `superseded`); открытые пункты `duplicate`, где B или A — пара, закрываются `done` (по этому решению) или `obsolete`.
7. **`record_merge`** — строка: остающаяся, вторая, кристалл, вид, пакет объединения, номер ревизии A до и после, прежний статус B, перенесённые связи `[{from, to, how: moved|collapsed|dropped}]`, `auto`, признак (`rule`), агент, время; при отмене — `undone_at`, `undone_by`. Строку меняет только отмена и только раз (триггер).

Объединяются только две действующие записи одного вида и одного кристалла, не командной копии (`remote.crystal`): копию меняет только сервер команды.

### 6. Отмена

`merges.undo(merge_id)` — новым пакетом: ревизия A с телом ревизии «до» (как `records.revert`, с точными знаками `verbatim.overlay`), прежний статус B, связь `merged_into` выводится, созданные объединением связи выводятся, исходные связи B создаются заново (если такой действующей ещё нет). Отмена возможна, пока: объединение не отменено; текущая ревизия A — та, что записало объединение (или «до», если текст не менялся), и у A нет ждущих ревизий новее; A действующая и не объединена дальше; B всё ещё `superseded` с этой переадресацией. Иначе — `RecordError` с кодом `merge_not_undoable` и причиной (`edited_later`, `merged_again`, `already_undone`, `status_changed`). Отменённая пара больше не объединяется автоматически (условие ж ниже), но обход снова ставит её в очередь.

### 7. Автоматическое объединение — условия (у каждого свой тест, `tests/test_duplicates_auto.py`)

а. Настройка `maintenance_state.auto_merge` включена (по умолчанию `false` — изменено после рецензии; «Каталист объединяет явные дубликаты»). На сервере команды (`team.initialised`) — никогда, настройка не читается.
б. Один кристалл, не командная копия.
в. Один вид, `naming` не `none`.
г. Признак 1 (одно приведённое название). Признаки 2 и 3 — только в очередь.
д. Ни одной записи не касался человек: у каждой ревизии обеих записей агент пакета — `model:`; ни одна ревизия не принята или отклонена человеком (`reviewed_by` `person:`); в журнале статусов нет агента `person:`; статус не `verified`.
е. Обе действующие, у обеих нет ждущих ревизий (`pending`).
ж. Пары нет в `distinct_pair`, и эта пара (в любом порядке) не объединялась раньше с отменой.
з. Тексты не противоречат: нет действующей связи `contradicts` между ними; одна величина (`content.values[].property`) — одно значение и единица; `edition_of`, `valid_from`, `valid_to` не различаются; если в текстах обеих есть числа, числа одной — подмножество чисел другой (`check.numbers.atom_numbers`).

Остающаяся — более старая (`created_at`, затем `id`). Агент — `model:catalyst`, `record_merge.auto = true`; в ленте изменений — пакет с причиной `Catalyst merged an obvious duplicate: atm:B into atm:A`. Записи владельца (`Пальчиковский В.В.`, обе `model:cowork`, ревизия 2 — `model:amemo-migration`) условиям подходят.

### 8. Причина очереди и «это разные»

Новая причина `review_item.reason = 'duplicate'` (перечисление схемы, CHECK, `review.REASONS`, только человек). Пункт стоит на более новой записи пары (`record_id`, её текущая ревизия), `details`: `{"pair": "atm:A", "rule": "same_name|other_name|initials|meaning", "why": "…" (у признака 4 — фраза Каталиста), "same": […поля…], "differs": […поля…]}`. Действия: «Объединить» (`POST /merges` с `review_item` — пункт `done`), «Это разные» (`POST /duplicates/distinct` — строка `distinct_pair`, пункт `done`), «Позже» (ничего на сервере: пункт остаётся, интерфейс переходит к следующему). Один открытый пункт на ревизию и причину (индекс `review_item_open`): вторая пара той же записи придёт следующим обходом.

### 9. Роли на сервере команды и синхронизация

| Действие | Читатель | Участник | Администратор |
|---|---|---|---|
| `GET /duplicates/candidates`, `GET /merges/preview` | да | да | да |
| `POST /merges` — объединить (только человек) | — | да | да |
| `POST /duplicates/distinct` — «это разные» (только человек) | — | да | да |
| `POST /merges/{id}/undo` — отменить (только человек) | — | своё | любое |
| автоматическое объединение, обход | выключено (Каталист выключен на сервере команды) |

Это строки «писать записи и связи», «проверять черновики моделей» и «отменять пакет изменений: свой / любой» таблицы ролей — права не расширяются. MCP-инструментов объединения нет (агенты объединять не могут; Каталист — только своим обходом в личном кристалле).

Синхронизация: объединение на сервере команды — обычные синхронизируемые данные: ревизия A (`revision`), статус B (`record` через `status_log`), выведенные и новые связи, связь `merged_into` (`link`), пакет (`changeset`). У участников B становится `superseded`, связи переведены, переадресация работает — без нового формата обмена. `record_merge` и `distinct_pair` — `local`: решения и отмена делаются там, где запись меняется (сервер команды для командного кристалла, своя база для личного); `tests/test_sync_tables.py` это фиксирует. Своя копия командного кристалла не объединяется локально (`merge_in_team_copy`), и обход её пропускает. `record_name` — `derived`.

### 10. Обход и данные владельца

`duplicates.scan(conn, agent, auto)` проходит все кристаллы кроме командных копий: пары признаков 1–3 внутри вида и кристалла (одним запросом по `record_name`), без пар из `distinct_pair` и без уже открытых пунктов; подходящие под условия раздела 7 объединяет (если `auto`), остальные ставит пунктами `duplicate`. Вызывается из `maintenance.runner.run_once` до запуска агентов (работает и без подключённого Каталиста) и командой `amemo duplicates scan [--no-merge] [--json]`. Владелец: обновиться, затем `amemo duplicates scan` (или дождаться обхода по расписанию). Увидит: в выводе — «объединено N, в очереди M»; в интерфейсе — на странице `Пальчиковский В.В.` полосу «Объединена с…» у второй записи с кнопкой «Отменить», в очереди проверки — пары с причиной «дубликат».

---

## Файлы

- Создать: `amemo/names.py` (приведение, признаки), `amemo/duplicates.py` (кандидаты, пары, автоматическое объединение, «разные»), `amemo/merges.py` (объединение, предложение текста, отмена), `amemo/sql/0039_duplicates.sql`, `amemo/cli/duplicates.py`, тесты `tests/test_names.py`, `tests/test_record_name.py`, `tests/test_duplicates_check.py`, `tests/test_merges.py`, `tests/test_merge_redirect.py`, `tests/test_merge_undo.py`, `tests/test_duplicates_scan.py`, `tests/test_duplicates_auto.py`, `tests/test_duplicates_http.py`, `tests/test_duplicates_sync.py`, `tests/test_duplicates_skills.py`; web: `web/src/features/review/DuplicatePair.tsx`, `web/src/features/record/MergeDialog.tsx`, `web/src/features/record/MergedBar.tsx`, `web/src/features/write/SameNameHint.tsx`, `web/src/api/queries/duplicates.ts`.
- Изменить: `amemo/schema/amemo_v1.yaml` (+ `model_v1.py`, `amemo_v1.schema.json` генератором), `amemo/packs/core/pack.yaml`, `vocab/kind.yaml`, `vocab/rel.yaml`, `amemo/vocab.py`, `amemo/search.py`, `amemo/sync_schema.py`, `amemo/check/__init__.py`, `amemo/check/level1.py`, `amemo/check/level4.py`, `amemo/records.py` (`resolve(follow)`), `amemo/lookup.py`, `amemo/profile.py`, `amemo/api.py`, `amemo/review.py`, `amemo/maintenance/runs.py`, `amemo/maintenance/runner.py`, `amemo/service/http_v1.py`, `amemo/service/access.py`, `amemo/service/mcp.py` (описание `distinct_from`), `amemo/cli/__init__.py`, `docs/api/http-v1.openapi.yaml`, навыки `amemo/packs/core/skills/amemo-remember/SKILL.md` и `amemo-link/SKILL.md`, web: `reasons.ts`, `ReviewItem.tsx`, `RecordPage.tsx`, `NewRecord.tsx` / поле записи, `i18n/ru.json`, `en.json`, моки, `web/tools/ui-review.mjs`.

Номер миграции (после рецензии): **0042** — на `main` появилась 0041_chat_threads, в ветках заняты 0038 и 0040. Прежний текст: на `main` последняя — 0036; `feat/provider-models` занимает 0037, `feat/team-work` и `feat/catalyst-chat-v2` — 0038. Берётся **0039**; перед каждым push — `git fetch` и проверка номеров в `main` и открытых ветках.

---

### Task 1: Словарь — `naming`, код `same_thing`, причина `duplicate`, вид связи `merged_into`

**Files:**
- Modify: `amemo/schema/amemo_v1.yaml` (enum `NamingRule`, слот `naming` у `Concept`, `CheckCode.same_thing`, `ReviewReason.duplicate`); `amemo/model_v1.py`, `amemo/schema/amemo_v1.schema.json` — `python tools/gen_schema.py`
- Modify: `amemo/packs/core/pack.yaml` (2.1.0), `amemo/packs/core/vocab/kind.yaml`, `amemo/packs/core/vocab/rel.yaml`
- Modify: `amemo/vocab.py` (`naming`, `namings`)
- Test: `tests/test_naming_vocab.py`

- [ ] **Step 1: тест**

```python
"""Какие виды называют вещь (Concept.naming): поле словаря, а без него — по семье вида."""
from amemo import db, vocab


def test_core_kinds_say_how_they_name(pg):
    db.prepare(pg)
    assert vocab.naming(pg, "person") == "person"
    assert vocab.naming(pg, "organization") == "thing"      # семья object без поля
    assert vocab.naming(pg, "term") == "thing"              # семья source, поле задано
    assert vocab.naming(pg, "edition") == "none"
    assert vocab.naming(pg, "note") == "none"
    assert vocab.naming(pg, "fact") == "none"


def test_kind_without_the_field_follows_its_family(pg):
    db.prepare(pg)
    pg.execute("UPDATE concept SET data = data - 'naming' WHERE scheme = 'kind' AND code = 'person'")
    assert vocab.naming(pg, "person") == "thing"


def test_merged_into_is_a_directed_link(pg):
    db.prepare(pg)
    data = pg.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = 'merged_into'").fetchone()[0]
    assert data["pairs"] == ["atom>atom"] and data["symmetric"] is False
```

- [ ] **Step 2: схема.** В `amemo_v1.yaml` рядом с `KindFamily`:

```yaml
  NamingRule:
    description: >-
      Как вид называет вещь (Concept.naming, спецификация 2026-12-15-amemo-duplicates-design): thing — две действующие
      записи вида с одним названием или названием, равным другому названию, — дубликат; person — ещё и фамилия с
      совместимыми инициалами; none — вид не называет вещь. Без поля: семья object — thing, остальные — none.
    permissible_values:
      thing: {annotations: {label_ru: "вещь", label_en: "thing"}}
      person: {annotations: {label_ru: "человек", label_en: "person"}}
      none: {annotations: {label_ru: "не называет вещь", label_en: "none"}}
```

слот `naming: {description: …, range: NamingRule}` у `Concept`; в `CheckCode`:

```yaml
      same_thing:
        annotations: {label_ru: "та же вещь", label_en: "same thing", definition_ru: "Запись вида, который называет вещь, с тем же названием, что у действующей записи этого вида в кристалле (признаки 1–3)."}
```

в `ReviewReason`: `duplicate: {annotations: {label_ru: "дубликат", label_en: "duplicate", definition_ru: "Две записи одного вида, похоже, об одной вещи."}}`. Затем `.venv/bin/python tools/gen_schema.py`.

- [ ] **Step 3: пакет.** `pack.yaml`: `version: 2.1.0`, в описание — «у видов — naming». `kind.yaml`: `naming: person` у `person`, `naming: thing` у `term`, `naming: none` у `edition`. `rel.yaml`:

```yaml
- code: merged_into
  label:
    ru: объединена с
    en: merged into
  definition:
    ru: A — дубликат B, объединённый с ней; обращение к A ведёт на B. Пишет только объединение записей.
  inverse_label:
    ru: поглотила
  pairs:
  - atom>atom
  symmetric: false
```

- [ ] **Step 4: `vocab.naming`**

```python
NAMINGS = ("thing", "person", "none")


def naming(conn: psycopg.Connection, kind: str) -> str:
    """Как вид называет вещь (Concept.naming): thing, person или none; без поля — thing у семьи object, иначе none.
    Нет такого вида — none: проверка дубликатов не отказывает из-за словаря."""
    row = conn.execute("SELECT data->>'naming', data->>'family' FROM concept WHERE scheme = 'kind' AND code = %s",
                       (kind,)).fetchone()
    if row is None:
        return "none"
    if row[0] in NAMINGS:
        return row[0]
    return "thing" if row[1] == "object" else "none"
```

- [ ] **Step 5: commit** — `feat(vocab): say which kinds name a thing and add the merged_into link`; push; `gh pr checks --watch` (задание `upgrade` проверяет версию пакета).

### Task 2: Приведение названий и признаки 1–3

**Files:** Create `amemo/names.py`; Test `tests/test_names.py`

- [ ] **Step 1: тест — таблица раздела 2 целиком**

```python
import pytest
from amemo import names

MATCH = [
    ("Пальчиковский В.В.", "Пальчиковский В.В.", "person", "same_name"),
    ("Пальчиковский В.В.", "пальчиковский в. в.", "person", "same_name"),
    ("Пальчиковский В.В.", "В.В. Пальчиковский", "person", "initials"),
    ("Пальчиковский В.В.", "Пальчиковский", "person", "initials"),
    ("Пальчиковский Владимир Викторович", "Пальчиковский В.В.", "person", "initials"),
    ("Иван Петров", "Петров Иван", "person", "initials"),
    ("Алёна Фёдорова", "Алена Федорова", "person", "same_name"),
    ("John Smith", "J. Smith", "person", "initials"),
    ("Smith, John", "John Smith", "person", "initials"),
    ("J. R. R. Tolkien", "Tolkien", "person", "initials"),
    ("ООО «Ромашка»", "ООО Ромашка", "thing", "same_name"),
]
DIFFERENT = [
    ("Иванов И.П.", "Иванов И.С.", "person"), ("John Smith", "Jane Smith", "person"),
    ("Петров", "Петрова", "person"), ("Smith", "Smithson", "person"), ("Иванов Иван", "Иван Сидоров", "person"),
    ("Пальчиковский В.В.", "В.В. Пальчиковский", "thing"),
]


@pytest.mark.parametrize("a, b, naming, rule", MATCH)
def test_names_that_match(a, b, naming, rule):
    assert names.rule({"label": {"ru": a}}, {"label": {"ru": b}}, naming) == rule
    assert names.rule({"label": {"ru": b}}, {"label": {"ru": a}}, naming) == rule


@pytest.mark.parametrize("a, b, naming", DIFFERENT)
def test_names_that_do_not_match(a, b, naming):
    assert names.rule({"label": {"ru": a}}, {"label": {"ru": b}}, naming) is None


def test_label_equal_to_another_name():
    doc = {"label": {"ru": "Свод правил 20.13330"}, "aliases": ["СП 20.13330"]}
    assert names.rule({"label": {"ru": "СП 20.13330"}}, doc, "thing") == "other_name"


def test_aliases_are_not_compared_with_each_other():
    a = {"label": {"ru": "Александр Ильин"}, "aliases": ["Саша"]}
    b = {"label": {"ru": "Александра Петрова"}, "aliases": ["Саша"]}
    assert names.rule(a, b, "person") is None


def test_none_naming_never_matches():
    assert names.rule({"label": {"ru": "Совещание"}}, {"label": {"ru": "Совещание"}}, "none") is None


def test_keys_cover_full_names_and_words():
    assert names.keys({"label": {"ru": "В.В. Пальчиковский"}, "aliases": ["Вадим"]}) == {
        "n:в в пальчиковский", "n:вадим", "w:пальчиковский", "w:вадим"}
```

(`n:` — приведённое название целиком, `w:` — слова от 2 знаков у названий до 4 слов.)

- [ ] **Step 2: реализация**

```python
"""Названия записей для поиска дубликатов (спецификация 2026-12-15-amemo-duplicates-design, разд. «Что считается
дубликатом»): приведение, ключи для таблицы record_name и признаки 1–3 пары записей."""
from __future__ import annotations

import unicodedata

NAME_WORDS = 4          # у имени не больше слов: длинная подпись — не имя, признак 3 к ней не применяется
RULES = ("same_name", "other_name", "initials")


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).casefold().replace("ё", "е")
    text = "".join(ch if unicodedata.category(ch)[0] in "LN" else " " for ch in text)
    return " ".join(text.split())


def labels(payload: dict) -> list[str]:
    label = payload.get("label")
    values = label.values() if isinstance(label, dict) else []
    return [n for n in dict.fromkeys(norm(v) for v in values if isinstance(v, str)) if n]


def aliases(payload: dict) -> list[str]:
    return [n for n in dict.fromkeys(norm(a) for a in payload.get("aliases") or [] if isinstance(a, str)) if n]


def keys(payload: dict) -> set[str]:
    """Ключи record_name: n:<название целиком> для названий и других названий, w:<слово> для слов от 2 знаков
    у имён до NAME_WORDS слов — по ним находятся кандидаты признака 3."""
    out = set()
    for name in labels(payload) + aliases(payload):
        out.add(f"n:{name}")
        words = name.split()
        if len(words) <= NAME_WORDS:
            out.update(f"w:{w}" for w in words if len(w) >= 2)
    return out


def _compatible(rest_a: list[str], rest_b: list[str]) -> bool:
    for x, y in zip(rest_a, rest_b):
        if x[0] != y[0] or (len(x) > 1 and len(y) > 1 and x != y):
            return False
    return True


def same_person(a: str, b: str) -> bool:
    """Признак 3: общее слово от 2 знаков (фамилия) и совместимые по порядку остальные слова."""
    wa, wb = a.split(), b.split()
    if not wa or not wb or len(wa) > NAME_WORDS or len(wb) > NAME_WORDS:
        return False
    for s in {w for w in wa if len(w) >= 2} & {w for w in wb if len(w) >= 2}:
        rest_a, rest_b = list(wa), list(wb)
        rest_a.remove(s)
        rest_b.remove(s)
        if _compatible(rest_a, rest_b):
            return True
    return False


def rule(a: dict, b: dict, naming: str) -> str | None:
    """Самый сильный признак пары тел одного вида: same_name, other_name, initials или None."""
    if naming not in ("thing", "person"):
        return None
    la, lb = labels(a), labels(b)
    if set(la) & set(lb):
        return "same_name"
    if set(la) & set(aliases(b)) or set(lb) & set(aliases(a)):
        return "other_name"
    if naming == "person" and any(same_person(x, y) for x in la for y in lb):
        return "initials"
    return None
```

- [ ] **Step 3: commit** — `feat(records): normalise names and match initials for duplicates`; push; checks.

### Task 3: Миграция 0039 и проекция `record_name`

**Files:** Create `amemo/sql/0039_duplicates.sql`; Modify `amemo/search.py` (`refresh_record` и `rebuild_search` пишут `record_name`, `PROJECTION` + 1), `amemo/sync_schema.py`; Test `tests/test_record_name.py`

- [ ] **Step 1: тест**

```python
from amemo import db, records, search


def test_record_name_follows_the_current_revision(pg):
    db.prepare(pg)
    made = records.commit(pg, [records.Item("atom", {"ref": "@p", "kind": "person",
                                                     "label": {"ru": "Пальчиковский В.В."}})], agent="model:t")
    rid = made.revisions[0].record_id
    keys = {k for (k,) in pg.execute("SELECT key FROM record_name WHERE record_id = %s", (rid,))}
    assert "n:пальчиковский в в" in keys and "w:пальчиковский" in keys
    records.commit(pg, [records.Item("atom", {"kind": "person", "label": {"ru": "Иванов"}}, rid)], agent="model:t")
    keys = {k for (k,) in pg.execute("SELECT key FROM record_name WHERE record_id = %s", (rid,))}
    assert keys == {"n:иванов", "w:иванов"}


def test_rebuild_fills_record_name(pg):
    db.prepare(pg)
    records.commit(pg, [records.Item("atom", {"ref": "@p", "kind": "person", "label": {"ru": "Петров"}})],
                   agent="model:t")
    pg.execute("DELETE FROM record_name")
    search.rebuild_search(pg)
    assert pg.execute("SELECT count(*) FROM record_name").fetchone()[0] == 2
```

- [ ] **Step 2: миграция** (комментарии — по-русски):

```sql
-- Дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план 2026-12-15-amemo-duplicates).

-- 1. Названия текущих ревизий для поиска кандидатов (amemo/names.py: keys) — производная, как search_code.
CREATE TABLE record_name (
    record_id  uuid NOT NULL REFERENCES atom (id),
    key        text NOT NULL CHECK (key ~ '^[nw]:'),
    PRIMARY KEY (record_id, key)
);
CREATE INDEX record_name_key ON record_name (key);

-- 2. «Это другая вещь»: объявление агента при записи и решение человека в очереди. Пара упорядочена, неизменна.
CREATE TABLE distinct_pair (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    a             uuid NOT NULL REFERENCES atom (id),
    b             uuid NOT NULL REFERENCES atom (id),
    reason        text NOT NULL CHECK (length(reason) BETWEEN 3 AND 500),
    agent         text NOT NULL REFERENCES agent (id),
    changeset_id  uuid REFERENCES changeset (id),
    created_at    timestamptz NOT NULL,
    CHECK (a < b),
    UNIQUE (a, b)
);
CREATE TRIGGER distinct_pair_immutable BEFORE UPDATE OR DELETE ON distinct_pair
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER distinct_pair_no_truncate BEFORE TRUNCATE ON distinct_pair
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- 3. Объединение двух записей: всё для отмены. Меняется только отметка отмены, один раз.
CREATE TABLE record_merge (
    id               uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    crystal          uuid NOT NULL REFERENCES crystal (id),
    kind             text NOT NULL,
    survivor         uuid NOT NULL REFERENCES atom (id),
    retired          uuid NOT NULL REFERENCES atom (id),
    changeset_id     uuid NOT NULL REFERENCES changeset (id),
    survivor_before  integer NOT NULL,
    survivor_after   integer NOT NULL,
    retired_status   text NOT NULL,
    moved            jsonb NOT NULL CHECK (jsonb_typeof(moved) = 'array'),
    auto             boolean NOT NULL,
    rule             text NOT NULL CHECK (rule IN ('same_name', 'other_name', 'initials', 'meaning', 'chosen')),
    agent            text NOT NULL REFERENCES agent (id),
    created_at       timestamptz NOT NULL,
    undone_at        timestamptz,
    undone_by        uuid REFERENCES changeset (id),
    CHECK (survivor <> retired),
    CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
CREATE UNIQUE INDEX record_merge_live ON record_merge (retired) WHERE undone_at IS NULL;
CREATE INDEX record_merge_survivor ON record_merge (survivor);

CREATE FUNCTION amemo_record_merge_undo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amemo: объединение нельзя удалить — только отменить';
    END IF;
    IF (to_jsonb(NEW) - 'undone_at' - 'undone_by') IS DISTINCT FROM (to_jsonb(OLD) - 'undone_at' - 'undone_by')
       OR OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL THEN
        RAISE EXCEPTION 'amemo: у объединения меняется только отметка отмены, один раз';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER record_merge_immutable BEFORE UPDATE OR DELETE ON record_merge
    FOR EACH ROW EXECUTE FUNCTION amemo_record_merge_undo();
CREATE TRIGGER record_merge_no_truncate BEFORE TRUNCATE ON record_merge
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- 4. Причина очереди «дубликат».
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning', 'high_risk',
    'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence', 'duplicate'));

-- 5. Настройка «Каталист объединяет явные дубликаты» — включена.
ALTER TABLE maintenance_state ADD COLUMN auto_merge boolean NOT NULL DEFAULT true;
```

(Имя функции запрета — то, что даёт `0013_rename_amemo.sql`: `amemo_forbid_change`.)

- [ ] **Step 3: `search.refresh_record`** — после `search_code`: `DELETE FROM record_name WHERE record_id = %s`, затем `INSERT … ON CONFLICT DO NOTHING` по `names.keys(payload)`; при отсутствии текущей ревизии — только удаление. `rebuild_search` — `DELETE FROM record_name`. `PROJECTION` +1: база после обновления перестроит поиск и заполнит `record_name` (`db.prepare → search.ensure_projection`).
- [ ] **Step 4: `sync_schema.TABLES`** — `"record_name": (DERIVED, None)`, `"distinct_pair": (LOCAL, None)`, `"record_merge": (LOCAL, None)`; у `maintenance_state` правила колонок нет (local).
- [ ] **Step 5: commit** — `feat(db): add the record name projection and the merge and distinct tables`; push; checks (`test_sync_tables`, `test_sql_schema` сверяют CHECK с перечислением).

### Task 4: Кандидаты — `duplicates.candidates`

**Files:** Create `amemo/duplicates.py`; Test `tests/test_duplicates_candidates.py`

- [ ] **Step 1: тест**

```python
from amemo import db, duplicates, records

def put(pg, label, kind="person", agent="model:cowork", key=None):
    body = {"kind": kind, "label": {"ru": label}, **({"key": key} if key else {})}
    return records.commit(pg, [records.Item("atom", body)], agent=agent).revisions[0].record_id

def test_same_kind_same_crystal_live_only(pg):
    db.prepare(pg)
    a = put(pg, "Пальчиковский В.В.", key="palchikovsky_vv")
    put(pg, "Пальчиковский В.В.", kind="organization")
    found = duplicates.candidates(pg, {"kind": "person", "label": {"ru": "В. В. Пальчиковский"}})
    assert [(c["ref"], c["rule"]) for c in found] == [(f"atm:{a}", "initials")]
    records.set_status(pg, "atom", a, "deprecated", agent="person:o")
    assert duplicates.candidates(pg, {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}) == []

def test_note_has_no_candidates(pg):
    db.prepare(pg)
    put(pg, "Совещание", kind="note")
    assert duplicates.candidates(pg, {"kind": "note", "label": {"ru": "Совещание"}}) == []
```

- [ ] **Step 2: реализация**

```python
LIVE = ("draft", "needs_review", "auto_verified", "verified")

def candidates(conn, payload: dict, *, crystal=None, exclude=(), limit: int = 10) -> list[dict]:
    """Действующие записи того же вида в кристалле (None — основной), совпавшие с телом по признакам 1–3:
    [{ref, record_id, label, kind, rule, revision}] от сильного признака к слабому. Вид не называет вещь — []."""
    kind = payload.get("kind")
    naming = vocab.naming(conn, kind) if isinstance(kind, str) else "none"
    keys = sorted(names.keys(payload))
    if naming == "none" or not keys:
        return []
    rows = conn.execute(
        "SELECT DISTINCT a.id, c.payload, c.n FROM record_name k JOIN atom a ON a.id = k.record_id "
        "JOIN atom_current c ON c.atom_id = a.id WHERE k.key = ANY(%s) AND a.kind = %s AND a.status = ANY(%s) "
        "AND a.crystal = coalesce(%s, amemo_main_crystal()) AND NOT a.id = ANY(%s::uuid[]) ORDER BY a.id",
        (keys, kind, list(LIVE), crystal, [str(x) for x in exclude])).fetchall()
    out = []
    for record_id, body, n in rows:
        rule = names.rule(payload, body, naming)
        if rule is not None:
            out.append({"ref": f"atm:{record_id}", "record_id": record_id, "label": lang.pick(body.get("label")),
                        "kind": kind, "rule": rule, "revision": n})
    out.sort(key=lambda c: (names.RULES.index(c["rule"]), str(c["record_id"])))
    return out[:limit]


def distinct(conn, a, b) -> bool:
    lo, hi = sorted([str(a), str(b)])
    return conn.execute("SELECT 1 FROM distinct_pair WHERE a = %s AND b = %s", (lo, hi)).fetchone() is not None
```

(`lang.pick` — существующий выбор строки на языке интерфейса; candidates фильтрует и `distinct_pair` с каждой записью из `exclude`-источника — у новой записи id ещё нет, поэтому фильтр делает вызывающий.)

- [ ] **Step 3: commit** — `feat(records): find live records of the same thing by name`; push; checks.

### Task 5: Проверка записи — `same_thing`, `distinct_from`

**Files:** Modify `amemo/check/__init__.py` (`Proposal.distinct_from`, параметр `same_thing`, отказ после уровня 4, запись `distinct_pair`, причина `duplicate`), `amemo/check/level1.py` (форма `distinct_from`; связь `merged_into` в пакете — `link_not_allowed`), `amemo/check/level4.py` (канал имён), `amemo/api.py` (`_submit`: `distinct_from`, `same_thing="refuse"` у `model:`), `amemo/service/mcp.py` (описание поля); Test `tests/test_duplicates_check.py`

- [ ] **Step 1: тест — случай владельца и дословный текст**

```python
OWNER = {"kind": "person", "label": {"ru": "Пальчиковский В.В."}}

def test_agent_second_person_with_other_key_is_refused(pg, store):
    db.prepare(pg)
    first = api.submit(pg, store, None, agent="model:cowork", proposals=[
        {"target": "atom", "payload": {**OWNER, "key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер."}}}])
    ref = first["records"][0]["ref"]
    with pytest.raises(api.CheckRejected) as e:
        api.submit(pg, store, None, agent="model:cowork", proposals=[
            {"target": "atom", "payload": {**OWNER, "key": "palchikovsky", "summary_plain": {"ru": "Подписал акт."}}}])
    [issue] = [i for i in e.value.issues if i["code"] == "same_thing"]
    assert issue["severity"] == "violation"
    assert issue["message"] == (
        f'Not written: this person has the same name as {ref} "Пальчиковский В.В." (same name). Do not create a '
        f'second record of one thing: add what is new to {ref} (an edit with "record_id": "{ref}" and '
        f'"base_revision": 1) or refer to it in about or a link. If it is a different person, submit this proposal '
        f'again with "distinct_from": [{{"ref": "{ref}", "reason": "<how they differ>"}}].')

def test_declared_distinct_is_written_with_its_reason(pg, store): ...   # запись проходит, distinct_pair.reason, info в отчёте
def test_person_is_never_refused(pg, store): ...                          # agent person:o — warning, запись есть, пункта нет
def test_two_notes_with_one_title_are_not_duplicates(pg, store): ...      # kind note — ни violation, ни same_thing
def test_same_batch_twice_is_refused(pg, store): ...                       # два человека в одной пачке — нарушение у второго
def test_import_path_only_warns_and_queues_duplicate(pg, store): ...       # check.submit без same_thing → warning + пункт duplicate
def test_agent_cannot_write_merged_into(pg, store): ...                    # links=[{rel: merged_into}] → link_not_allowed
def test_ordinary_note_does_not_query_record_name(pg, store, monkeypatch): ...  # duplicates.candidates не зовётся для note
```

(каждый тест — полный код в файле; здесь — их предмет.)

- [ ] **Step 2: уровень 4** — `level4.check(..., same_thing="warn", agent=None)` первым шагом зовёт `_names(conn, batch, report, mode)`: для каждой записи вида-вещи — `duplicates.candidates(conn, payload, crystal=item.crystal, exclude=[свои и правимые пачкой])` минус `distinct_from` предложения и `distinct_pair` с `record_id` правки; плюс сравнение с предыдущими записями пачки (`names.rule`). Найдено и объявлено — `report.add(4, "info", "same_thing", …, declared=[…])`; найдено и не объявлено — `violation` при `mode == "refuse"`, иначе `warning`; `details.candidates = [{ref, label, rule, revision}]`. Текст — `_message(kind, cands)` из раздела 3 (несколько — через «; »).
- [ ] **Step 3: `check.submit`** — `same_thing: str = "warn"`; после `level4.check`: `if report.has_violations(): return _reject(...)` (до транзакции; вектор не считается, если нарушение уже есть: канал имён — первым, при нарушении векторный канал пропускается). В `_write` после `records.commit`: для каждого `distinct_from` — `INSERT INTO distinct_pair … ON CONFLICT (a, b) DO NOTHING`. В `_reasons`: у не-человека с `same_thing` warning — `("duplicate", {"pair": первый кандидат, "rule": …})` вместо `warning`.
- [ ] **Step 4: `api._submit`** — читает `proposal.get("distinct_from")` (список `{ref, reason}`; иначе `BadRequest`), передаёт `same_thing="refuse" if agent.startswith("model:") else "warn"`.
- [ ] **Step 5: commit** — `feat(check): refuse an agent's second record of the same thing`; push; checks.

### Task 6: Объединение — `merges.merge` и предложенный текст

**Files:** Create `amemo/merges.py`; Test `tests/test_merges.py`

- [ ] **Step 1: тест — случай владельца**

```python
def test_owner_pair_merges_into_one_live_record(pg):
    db.prepare(pg)
    a = put(pg, OWNER | {"key": "palchikovsky_vv", "summary_plain": {"ru": "Главный инженер проекта."}})
    b = put(pg, OWNER | {"key": "palchikovsky", "summary_plain": {"ru": "Подписал акт приёмки."}})
    note = put(pg, {"kind": "note", "label": {"ru": "Встреча"}, "about": [f"atm:{b}"]})
    link_note_b = link(pg, "see_also", note, b)
    m = merges.merge(pg, a, b, agent="person:owner")
    cur = lookup.get(pg, "atom", a)
    assert cur["summary_plain"]["ru"] == "Главный инженер проекта.\n\nПодписал акт приёмки."
    assert status(pg, b) == "superseded" and status(pg, a) != "superseded"
    assert retired_at(pg, link_note_b) is not None
    assert active_links(pg, note) == [("see_also", note, a)]
    assert active_links(pg, b) == [("merged_into", b, a)]
    assert len(lookup.history(pg, "atom", b)) == 1                     # ревизии B не тронуты
    assert m["changeset_id"] == changeset_of_revision(pg, a, cur["revision"])

def test_duplicated_links_collapse(pg): ...       # у A и B see_also к C → у C одна связь с A, moved.how = collapsed
def test_link_between_the_two_is_dropped(pg): ... # A see_also B → выведена, новой нет, moved.how = dropped
def test_kept_link_author_and_merge_changeset(pg): ...  # новая связь: agent — автор исходной, changeset — объединения
def test_other_kind_or_crystal_is_refused(pg): ...       # RecordError merge_kind / merge_crystal
def test_retired_record_is_refused(pg): ...              # merge_retired
def test_person_text_replaces_the_proposal(pg): ...      # text={label, aliases, summary_plain} — в ревизии A
def test_open_duplicate_items_of_the_pair_close(pg): ... # пункт duplicate → done
```

- [ ] **Step 2: `proposal(conn, a, b) -> dict`** — тело A + названия B в `aliases`, объединённые `aliases`, `tags`, `codes`, `about` (без A, B), `sources` (без повторов по `object`, `object_version`, `selectors`), `summary_plain` и `body` по языкам: текст A, затем `\n\n` и текст B, если приведённый текст B не входит в приведённый текст A. Пересчитанные поля верхнего уровня, кроме названных, берутся из A.

- [ ] **Step 3: `merge(conn, survivor, retired, *, agent, text=None, auto=False, rule="chosen", review_item=None)`** (в одной транзакции):

```python
def merge(conn, survivor, retired, *, agent: str, text: dict | None = None, auto: bool = False,
          rule: str = "chosen", review_item=None) -> dict:
    """Объединить retired с survivor одним пакетом (план, разд. 5). Ответ: id объединения, changeset_id, ссылки,
    revision (номер ревизии A после), moved."""
    records._require_autocommit(conn)
    a, b = records.as_uuid(survivor, "survivor"), records.as_uuid(retired, "retired")
    if a == b:
        raise MergeError("a record cannot be merged with itself", code="merge_self")
    with conn.transaction():
        records._ensure_agent(conn, agent)
        last = records._lock_many(conn, sorted([("atom", a), ("atom", b)], key=lambda p: p[1]))
        at = max(records._now(), last)
        rows = {r[0]: r for r in conn.execute(
            "SELECT id, kind, crystal, status FROM atom WHERE id = ANY(%s::uuid[])", ([str(a), str(b)],))}
        _check_pair(conn, rows, a, b)            # есть обе, один вид, один кристалл, не копия, обе действующие
        cs = records._new_changeset(conn, agent=agent, activity=None, state="approved", check_report=None, at=at,
                                    reason=(f"Catalyst merged an obvious duplicate: atm:{b} into atm:{a}" if auto
                                            else f"merge atm:{b} into atm:{a}"))
        before = _current_n(conn, a)
        body = proposal(conn, a, b) if text is None else _with_text(proposal(conn, a, b), text)
        plan = records._Planned(records.Item("atom", body, a), a, f"atm:{a}", new=False)
        records._prepare_body(conn, plan, {})
        rev = records._write_revision(conn, plan, cs, agent, "merge", at)
        retired_status = rows[b][3]
        records.set_status_locked(conn, "atom", b, "superseded", agent=agent, reason=f"merged into atm:{a}", at=at)
        moved = _move_links(conn, a, b, cs, at)
        _write_redirect(conn, a, b, cs, agent, at)
        _close_items(conn, a, b, review_item, at)
        merge_id = uuid7()
        conn.execute("INSERT INTO record_merge (id, crystal, kind, survivor, retired, changeset_id, survivor_before, "
                     "survivor_after, retired_status, moved, auto, rule, agent, created_at) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                     (merge_id, rows[a][2], rows[a][1], a, b, cs, before, rev.n, retired_status, Jsonb(moved), auto,
                      rule, agent, at))
        for record_id in (a, b):
            records._refresh(conn, "atom", record_id)
            search.refresh_record(conn, "atom", record_id)
            review.close_stale(conn, "atom", record_id, at=at)
    return {"id": str(merge_id), "changeset_id": str(cs), "survivor": f"atm:{a}", "retired": f"atm:{b}",
            "revision": rev.n, "moved": moved}
```

`_move_links`: `SELECT … FROM link WHERE retired_at IS NULL AND (src_atom = b OR dst_atom = b) ORDER BY id FOR UPDATE` (после `_lock_published`); для каждой — `UPDATE link SET retired_at, retired_by = cs`; другой конец — A → `dropped`; есть действующая такая же у A (`records._active_link` с учётом симметрии) → `collapsed` (`to` — её id); иначе `INSERT` копии с A вместо B, `agent` исходной, `changeset_id = cs` → `moved`. `records._unpublish(conn, retired_ids, "merged", at)`. `_write_redirect` — `INSERT INTO link (…, rel = 'merged_into', src_atom = b, dst_atom = a, agent, changeset_id = cs)`.

- [ ] **Step 4: commit** — `feat(records): merge two records of one thing in one changeset`; push; checks.

### Task 7: Переадресация

**Files:** Modify `amemo/records.py` (`merged_into`, `resolve(..., follow=False)`, `resolve_ref` с `follow=True`), `amemo/lookup.py` (`labels` — `merged_into`; `list_records(about=)` — семья объединённых), `amemo/profile.py`, `amemo/search.py` (фильтр `about`), `amemo/api.py` (`record`: `merged_into`, `merged_from`; MCP `amemo_get` — по переадресации, `redirected_from`); Test `tests/test_merge_redirect.py`

- [ ] **Step 1: тест**

```python
def test_key_and_id_of_the_retired_record_lead_to_the_survivor(pg): # resolve('atm:palchikovsky', follow=True) == a
def test_page_of_the_retired_record_shows_it_with_the_bar(pg):        # api.record(b): ref b, merged_into.ref == a
def test_agent_get_follows_the_redirect(pg):                          # api.get_for_agent(b) → a, redirected_from == b
def test_records_about_the_retired_record_are_about_the_survivor(pg): # lookup.list_records(about=a) содержит note
def test_new_reference_to_the_retired_key_points_at_the_survivor(pg): # submit about: ["atm:palchikovsky"] → atm:a
def test_labels_of_the_retired_record_name_the_survivor(pg):          # lookup.labels([b])[b]["merged_into"]["ref"]
```

- [ ] **Step 2: `records.merged_into(conn, record_id) -> uuid | None`** — `SELECT dst_atom FROM link WHERE rel = 'merged_into' AND src_atom = %s AND retired_at IS NULL`; `resolve(..., follow)` — до 8 шагов (цепочки не бывает: входящие `merged_into` переносятся как любые связи, но предел защищает от цикла). `lookup.merged_family(conn, a) -> list[uuid]` — A и все, чья действующая `merged_into` ведёт на A; списки «о чём» используют `= ANY(...)`.
- [ ] **Step 3: commit** — `feat(records): lead the retired record's key and id to the survivor`; push; checks.

### Task 8: Отмена объединения

**Files:** Modify `amemo/merges.py` (`undo`, `undoable`); Test `tests/test_merge_undo.py`

- [ ] **Step 1: тест**

```python
def test_undo_returns_links_text_and_status(pg):   # всё как до: связи B снова действуют (новые id), A — прежний текст
def test_undo_stops_after_the_survivor_is_edited(pg):  # правка A → MergeError merge_not_undoable, why edited_later
def test_undo_twice_is_refused(pg):                    # already_undone
def test_undo_after_a_later_merge_of_the_survivor_is_refused(pg):  # A объединена с C → merged_again
def test_undo_is_one_changeset_in_history(pg):         # один новый пакет, причина "undo merge …"
```

- [ ] **Step 2: реализация** — как раздел 6: блокировка A и B, проверки, новый пакет `undo merge atm:B into atm:A`, ревизия A с телом ревизии `survivor_before` (`verbatim.overlay`, `legacy_entities.as_atom_payload`), статус B ← `retired_status`, вывод `merged_into` и связей `moved[].to` с `how = moved`, повторное создание исходных связей (копия строки `from`: вид, концы, заметка, уверенность, агент), `UPDATE record_merge SET undone_at, undone_by`. `undoable(conn, merge_id) -> (bool, why)` — то же условие без записи, для интерфейса.
- [ ] **Step 3: commit** — `feat(records): undo a merge while the survivor is unchanged`; push; checks.

### Task 9: Очередь — причина `duplicate`, «это разные»

**Files:** Modify `amemo/review.py` (`REASONS`, `HUMAN_REASONS`), `amemo/duplicates.py` (`mark_distinct`, `queue_pair`), `amemo/api.py` (`review_item` отдаёт пару: обе записи с полями для сравнения — `pair: {left, right, same, differs}`); Test `tests/test_duplicates_review.py`

- [ ] **Step 1: тест** — пункт `duplicate` создаётся `queue_pair` на более новой записи, `details.pair` — старшая; модель не захватывает его (`review.claim` модели не видит); `mark_distinct(a, b, agent="person:o", reason=None, review_item=…)` пишет `distinct_pair` с причиной `marked different in review`, пункт `done`, `candidates` больше пару не дают; объединение из пункта закрывает его `done`.
- [ ] **Step 2: реализация** — `queue_pair(conn, older, newer, rule, *, agent, why=None)` — `insert_item(conn, "atom", newer, current_revision(newer), "duplicate", details=…)`, где `same`/`differs` — список полей (`label`, `aliases`, `summary_plain`, `body`, `tags`, `about`, `sources`), равных или различных у пары.
- [ ] **Step 3: commit** — `feat(review): add the duplicate reason and remember pairs that differ`; push; checks.

### Task 10: Обход — пары во всём кристалле и автоматическое объединение

**Files:** Modify `amemo/duplicates.py` (`pairs`, `auto_ok`, `scan`), `amemo/maintenance/runs.py` (`auto_merge` в `set_flags`), `amemo/maintenance/runner.py` (вызов до агентов, итог `duplicates` в результате прохода), `amemo/api.py` (`maintenance` GET/PUT — поле `auto_merge`); Create `amemo/cli/duplicates.py`; Test `tests/test_duplicates_scan.py`, `tests/test_duplicates_auto.py`

- [ ] **Step 1: тесты условий раздела 7** — по одному тесту на а–з:

```python
def test_a_setting_off_only_queues(pg): ...
def test_a_team_server_never_merges(pg): ...
def test_b_other_crystal_is_not_a_pair(pg): ...
def test_c_other_kind_is_not_a_pair(pg): ...
def test_d_initials_only_queue(pg): ...
def test_e_record_edited_by_a_person_is_not_merged(pg): ...
def test_e_record_verified_by_a_person_is_not_merged(pg): ...
def test_f_pending_revision_blocks(pg): ...
def test_g_distinct_pair_is_skipped(pg): ...
def test_g_undone_pair_is_not_merged_again(pg): ...
def test_h_contradicting_numbers_queue(pg): ...
def test_h_contradicts_link_queues(pg): ...
def test_owner_pair_is_merged_and_can_be_undone(pg): ...  # оба model:cowork, ревизия 2 model:amemo-migration
def test_two_notes_with_one_title_are_not_found(pg): ...
def test_scan_is_idempotent(pg): ...                       # второй проход — ни новых пунктов, ни объединений
```

- [ ] **Step 2: `pairs(conn, crystal)`** — `SELECT k1.record_id, k2.record_id FROM record_name k1 JOIN record_name k2 ON k1.key = k2.key AND k1.record_id < k2.record_id JOIN atom a1 … JOIN atom a2 … WHERE a1.kind = a2.kind AND a1.crystal = a2.crystal AND оба действующие` (ключи `w:` только у видов `person`), затем `names.rule` по текущим телам. `scan(conn, *, agent=CATALYST, auto=None)` — `auto` по умолчанию из `maintenance_state.auto_merge` и `not team.initialised(conn)`; кристаллы — кроме `remote.crystal`; по паре: `distinct` или открытый пункт — пропуск; `auto_ok` — `merges.merge(..., auto=True, rule="same_name")`; иначе `queue_pair`. Ответ: `{"pairs": n, "merged": [...], "queued": [...], "skipped": n}`.
- [ ] **Step 3: CLI** — `amemo duplicates scan [--no-merge] [--json]`: печатает «Pairs found: N. Merged: M (undo on the record page). Queued for review: K.»
- [ ] **Step 4: commit** — `feat(maintenance): find duplicate pairs and merge obvious ones`; push; checks.

### Task 11: HTTP, права, OpenAPI

**Files:** Modify `amemo/service/http_v1.py` (маршруты), `amemo/service/access.py` (строки таблицы, `own_merge`), `docs/api/http-v1.openapi.yaml` (и копия службы, если её сверяет тест), `amemo/api.py` (`merge_preview`, `merge`, `merge_undo`, `duplicates_candidates`, `mark_distinct`); Test `tests/test_duplicates_http.py`, `tests/test_team_access.py` (строки появились)

- [ ] **Step 1: тест** — `GET /api/v1/duplicates/candidates?kind=person&label=…` → `{"items": [...]}`; `GET /api/v1/merges/preview?survivor=…&retired=…` → тело и `same`/`differs`; `POST /api/v1/merges` `{survivor, retired, text?, review_item?}` → 201; `POST /api/v1/merges/{id}/undo`; `POST /api/v1/duplicates/distinct` `{a, b, reason?, review_item?}`; на сервере команды читатель — 403 на запись, модель участника (`X-Amemo-Agent`) — 403, участник — 201, отмена чужого объединения участником — 403, администратором — 200.
- [ ] **Step 2: access.py**

```python
    ("GET", f"{V}/duplicates/candidates"): R, ("GET", f"{V}/merges/preview"): R,
    ("POST", f"{V}/merges"): _r(MEMBER, person=True), ("POST", f"{V}/duplicates/distinct"): _r(MEMBER, person=True),
    ("POST", f"{V}/merges/{{id}}/undo"): _r(MEMBER, person=True, scope="own_merge"),
```

`own_merge` — как `own_changeset`: `record_merge.agent` — агент вошедшего или роль администратора.
- [ ] **Step 3: commit** — `feat(api): merge, undo, mark different and list same-name records over HTTP`; push; checks.

### Task 12: Синхронизация — объединение на сервере команды доходит до участника

**Files:** Test `tests/test_duplicates_sync.py` (на `sync_support`)

- [ ] **Step 1: тест** — сервер команды с двумя людьми одного имени (записаны до проверки или через `warn`), участник подключён и получил их; на сервере `merges.merge` от участника; `sync.pull` у участника → B `superseded`, `merged_into` B → A действует, связи переведены, `records.resolve(..., follow=True)` у участника ведёт на A; отмена на сервере → после `pull` B снова действующая. Своя копия: `merges.merge` в кристалле `remote.crystal` → `MergeError merge_in_team_copy`; `duplicates.scan` у участника копию не трогает.
- [ ] **Step 2: если применение порции не принимает что-то из этого** (например, связь `merged_into` нового вида) — исправить в `sync.py`, не меняя формат `amem.sync/1`.
- [ ] **Step 3: commit** — `test(sync): a merge on a team server reaches every member`; push; checks.

### Task 13: Тексты навыков

**Files:** Modify `amemo/packs/core/skills/amemo-remember/SKILL.md`, `amemo/packs/core/skills/amemo-link/SKILL.md`, `amemo/service/mcp.py` (описание `amemo_submit`); Test `tests/test_duplicates_skills.py`

- [ ] **Step 1: тест — дословно**

```python
REMEMBER = ("Before you create a person, an organization or another named thing, search for its name with "
            "`amemo_search` and reuse the record you find.")
REFUSED = ("- `same_thing` — the batch was refused: a live record of this kind already has this name. Add what is new to "
           "that record, or refer to it. Only if it is a different thing, submit again with `distinct_from` and a reason "
           "that says how they differ.")
LINK = ("Do not merge notes about the same thing: name a group as a section")
LINK_RECORDS = ("Two records of one named thing (the same person, organization or object) are a duplicate, not a group: "
                "propose them with `amemo_duplicate_propose` and one sentence why.")

def test_remember_skill_says_search_before_creating():
    text = (SKILLS / "amemo-remember" / "SKILL.md").read_text(encoding="utf-8")
    assert REMEMBER in text and REFUSED in text

def test_link_skill_keeps_notes_whole_but_not_duplicates():
    text = (SKILLS / "amemo-link" / "SKILL.md").read_text(encoding="utf-8")
    assert LINK in text and LINK_RECORDS in text
```

(`amemo_duplicate_propose` появляется в задаче 14; если задача 14 не сделана, вторая фраза говорит «report the pair in your summary» и тест — её.)
- [ ] **Step 2: commit** — `docs(skills): search before creating a named thing and tell duplicates from groups`; push; checks.

### Task 14: Признак 4 — предложение пары Каталистом

**Files:** Modify `amemo/service/mcp.py` (инструмент `amemo_duplicate_propose(a, b, why)` только для прогона `linker`), `amemo/duplicates.py` (`propose`: оба действующие, один вид и кристалл, вид-вещь, нет в `distinct_pair` → `queue_pair(rule="meaning", why=…)`); Test `tests/test_duplicates_propose.py`

- [ ] **Step 1: тест** — пункт с `rule = "meaning"` и `why`; разные виды — отказ; пара из `distinct_pair` — отказ без пункта; сессия не `linker` — отказ доступа.
- [ ] **Step 2: commit** — `feat(maintenance): let Catalyst propose a duplicate pair it is sure of`; push; checks.

### Task 15: Web — пара в очереди проверки

**Files:** Modify `web/src/api/schema.d.ts` (`npm run api:types`), `web/src/features/review/reasons.ts` (`duplicate: "copy"` — иконка пары), `ReviewItem.tsx` (для `duplicate` — `<DuplicatePair>`), `web/src/i18n/ru.json`, `en.json`, моки `web/src/mocks/*` (пункт `duplicate`, `/merges`, `/duplicates/*`); Create `web/src/features/review/DuplicatePair.tsx`, `web/src/api/queries/duplicates.ts`; Test `DuplicatePair.test.tsx`

Карточка пары: две колонки (на телефоне — одна под другой), у каждой — название, вид, кто записал и когда, описание; совпавшие поля — приглушённые, различающиеся — выделены. Действия — кнопки с иконкой и подсказкой: «Объединить» (`merge`, открывает `MergeDialog` с предложенным текстом), «Это разные» (`split`), «Позже» (`clock`). Если карточка записи из чата (`feat/catalyst-chat`) уже на `main` — колонки — её компонент; иначе — строка записи списка (`features/records`).

Строки (ru / en): «Дубликат» / “Duplicate”; «Похоже, это одна запись» / “These look like one record”; «Объединить» / “Merge”; «Это разные» / “Different”; «Позже» / “Later”; «Совпадает» / “Same”; «Различается» / “Differs”.

- [ ] Тест vitest: пункт `duplicate` показывает обе записи и три действия; «Это разные» шлёт `POST /duplicates/distinct` и убирает пункт.
- [ ] commit — `feat(web): show a duplicate pair in the review queue with three actions`; push; checks.

### Task 16: Web — «Объединить с…» и полоса объединённой записи

**Files:** Create `web/src/features/record/MergeDialog.tsx`, `MergedBar.tsx`; Modify `RecordPage.tsx` (пункт меню «Ещё»: «Объединить с…»; полоса), i18n, моки; Test `MergeDialog.test.tsx`

Диалог: поиск записей **того же вида** (`GET /records?kinds=<вид>&q=`), выбор второй; переключатель «Остаётся: эта / та» (по умолчанию — более старая); поля названия, других названий и текста с предложенным вариантом (`GET /merges/preview`), их можно править; «Объединить». Полоса на заменённой: «Объединена с: <название>» (ссылка) и, если `undoable`, кнопка «Отменить»; у остающейся после свежего объединения — «Объединено с: <название> · Отменить».

Строки: «Объединить с…» / “Merge with…”; «Остаётся» / “Keep”; «Объединённый текст» / “Merged text”; «Объединена с:» / “Merged into:”; «Отменить» / “Undo”; «Нельзя отменить: запись уже правили» / “Cannot undo: the record was edited since”.

- [ ] Тест vitest: пикер предлагает только записи того же вида; правленый текст уходит в `POST /merges`; полоса показывает «Отменить» только при `undoable`.
- [ ] commit — `feat(web): merge a record with another from its page and show the merged bar`; push; checks.

### Task 17: Web — похожие записи под полем записи

**Files:** Create `web/src/features/write/SameNameHint.tsx`; Modify поле записи (`NewRecord.tsx` / быстрый ввод, где выбирается вид-вещь), i18n; Test `SameNameHint.test.tsx`

Когда вид — вещь (`naming` из `GET /vocab/kind`) и название не пустое, через 300 мс после ввода — `GET /duplicates/candidates`; найденное — под полем: «Уже есть: <название> (вид) · Открыть»; запись не блокируется («Создать новую» — обычная кнопка записи).

Строки: «Уже есть» / “Already here”; «Открыть» / “Open”.

- [ ] Тест vitest: ввод «Пальчиковский В.В.» показывает подсказку; вид `note` — запроса нет.
- [ ] commit — `feat(web): hint at records of the same thing under the capture field`; push; checks.

### Task 18: Сцены ui-review и просмотр снимков

**Files:** Modify `web/tools/ui-review.mjs` (сцены `review-duplicate`, `record-merge-dialog`, `record-merged-bar`, `capture-same-name`), `.github/workflows/ui-review.yml` или `tools/seed_sample.py` (пара людей с одним названием и одно объединение в образце)

- [ ] Сцены в обеих темах и на телефоне; после CI — `gh run download` артефакта ui-review и просмотр каждого снимка; найденное — исправить, повторить.
- [ ] commit — `test(web): add ui-review scenes for duplicates`; push; checks; скачать и посмотреть снимки.

---

## После рецензии PR #197

Рецензия: 1 критическое, 3 высоких, 5 средних, 4 низких замечания. Каждое — своим коммитом с тестом.

- **C1** — объединяет модель только проверенные записи (verified, auto_verified) без открытых пунктов очереди и без
  ждущих ревизий; модель пункты не закрывает; статус остающейся — не выше меньшего; отмена его возвращает
  (`merges._check_model_merge`, `record_merge.survivor_status`). Записи, созданные или правленные человеком, Каталист
  по-прежнему не трогает (требование задачи), статус verified от проверяющей модели — не касание человека.
- **H1** — `auto_merge` выключен по умолчанию (и на обновлённой базе); обход только предлагает; явная пара —
  `duplicates.clear_blocker` (условия — в спецификации); группа в очереди (`GET /duplicates/clear`,
  `POST /duplicates/clear/merge`, `amemo duplicates clear --merge`), переключатель в настройках Каталиста.
- **H2** — `merges.FIELD_RULES` для каждого поля `AtomPayload` (тест сверяет со схемой); разные одиночные значения —
  `merge_choice_required` и выбор в окне; окно показывает `changes` и `left`; пакет объединения называет автора
  перенесённого текста.
- **H3** — `distinct_from` только у новой записи, только для записи, которую назвала проверка, причина — предложение
  от 4 слов, без заглушек; утверждение модели предлагается человеку один раз; снятие —
  `POST /duplicates/distinct/{id}/withdraw`, на странице записи и в очереди.
- **M1** — ссылки пишутся как названы; переадресация — только от заменённой записи, выводится, как только запись
  перестала быть заменённой; цикла нет.
- **M2** — `POST /records/{ref}/merge/undo` пересылается серверу команды для своей копии; полоса и переадресация
  агенту на копии — по синхронизированным связям merged_into.
- **M3** — объединение запоминает закрытые пункты (`record_merge.closed_items`), отмена ставит их заново.
- **M4** — названия только у видов, которые называют вещь (слова — у людей), обход соединяет по виду и кристаллу,
  пропускает предложенные пары, читает тела одним запросом и останавливается после 2000 пар, сообщая об этом; целые
  названия проверяются без предела, предел по словам имени сообщается.
- **M5** — подборка со связями merged_into загружается.
- **L1** — вышедшие версии изменить нельзя: у них документы объединения откладываются (копия не останавливается, пока
  отложенных меньше 10 000). С этой версии статус копии говорит `needs_update` и просит обновиться, если документы
  отложены из-за неизвестного кода. Обход на сервере команды не идёт.
- **L2** — знаки-диакритики остаются в слове. **L3** — Каталист объединяет под `model:amemo-catalyst`.
- **L4** — известное ограничение: пакет пользователя со своим видом связи `merged_into` больше не загружается
  (код занят ядром); `_older_core` принимает любое более старое ядро.

Что CI не проверяет и почему:
- время обхода на большой базе: в CI нет базы реального размера; проверено устройство запроса (соединение по виду,
  ключи только у видов-вещей, предел и сообщение — `test_m4_the_scan_stops_after_its_limit_and_says_so`);
- участник со старым выпуском и новый сервер: выпущенный клиент в CI вместе с сервером этой ветки не запускается;
  проверено, что эта версия просит обновиться (`tests/test_duplicates_older_member.py`).

После первого обхода владелец увидит в «Проверке» группу явных пар (его два «Пальчиковский В.В.» в ней, если у них
есть общая папка, проект или источник; иначе — отдельной парой) и кнопку «Объединить N пар»; сами записи не
объединятся, пока он не нажмёт или не включит «Каталист объединяет явные дубликаты».

## Где неверное объединение ещё возможно

- Явная пара — две разные вещи с одним названием и общим проектом или папкой, никем не тронутые: их объединит
  групповое действие человека или включённый Каталист. Защита — отмена каждой пары (пока остающуюся не правили).
- Объединение человеком переносит текст модели в ревизию от имени человека; пакет объединения называет автора
  перенесённого текста, но ревизия — человека.
- Признак 3 намеренно широк для подсказки: «Пальчиковский» совпадает с любым «Пальчиковский X.Y.». Агент получает отказ и должен объявить `distinct_from`; человек — только подсказку. Автоматически по признаку 3 ничего не объединяется.
- Человек может объединить что угодно одного вида; отмена — пока остающуюся не правили. После правки — только вручную: новой правкой и восстановлением статуса.
- Участник со старой версией amemo (пакет `core` 2.0.0) не знает вида связи `merged_into`: порция с объединением у него не применится, пока он не обновится.

## После перепроверки (D1–D5)

- [x] D1 — явная пара не явна, если записи ссылаются на разные файлы (источники, вложения, obj: в «о чём»), о разном
  («о чём»), или люди входят в разные организации (part_of); у документов, изданий и людей одна папка — не свидетельство.
- [x] D3 — величины ключуются по свойству вместе с уточнениями; остаются все различные; спор — только одно свойство с
  одними уточнениями и разным значением (тест с тремя значениями).
- [x] D2 — у каждой пары группы: вид, первая строка описания, папка, когда создана, сколько источников; ссылка
  «Сравнить» на пункт очереди; «Убрать из группы» — пара остаётся в очереди отдельно.
- [x] D4 — имена model:amemo-… отклоняются и в своём amemo (X-Amemo-Agent у /mcp, AMEMO_AS_MODEL, --agent). Проверено:
  перенесённые программой записи (первая ревизия от model:amemo-migration и подобных) считались записями модели —
  теперь это записи человека, Каталист их сам не объединяет. Запись модели-клиента, которую потом правила миграция,
  остаётся записью модели.
- [x] D5 — группа отдаёт отпечаток пары (пункт и текущие ревизии и папки обеих); объединяются ровно показанные пары по
  {item, version}; пустой список — ничего; изменившаяся пара — 409 clear_changed до любого объединения.
- [x] Слияние main: миграция 0042 (в main последняя 0041; 0043 занята веткой catalyst-review), ядро 2.1.0 рядом с
  пакетом team 1.0.0, итоги таблицы ролей пересчитаны.

## После второй перепроверки (E1, E2 и заметки)

- [x] E1 — свидетельство связью — только same_as; любая другая прямая связь между записями пары (supersedes, see_also,
  part_of, refines…) делает пару не явной (`linked:<вид>`), её предлагают по одной.
- [x] E2 — спор величины называется свойством с уточнениями (`content.values[load@temperature=20Cel]`), каждый
  выбирается отдельно; выбор выбывающей при двух её значениях одного ключа оставляет оба.
- [x] external_ids — один ключ с разными значениями закрывает явную пару.
- [x] `amemo duplicates clear --merge` — показывает пары и спрашивает человека; без терминала — только с `--yes`;
  агенту — отказ и с `--yes`.
- [x] Слияние main (PR #188): группа, обе отмены и снятие «это разные» в своей службе — через session.person_only;
  на сервере команды решает таблица ролей. Миграция 0042, итоги ролей: none 7, reader 52, member 16, admin 29,
  off 73.
