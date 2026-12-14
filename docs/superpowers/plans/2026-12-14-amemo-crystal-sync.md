# Синхронизация командного кристалла — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** копия командного кристалла в своём amemo сходится с сервером команды: изменения сервера приходят по
непрерывному журналу, новые записи участника уходят пакетами, правки существующих записей идут через сервер, а
правка от устаревшей ревизии становится ожидающей решения ревизией с пунктом «расхождение» — ничей текст не теряется.

**Architecture:** сервер ведёт журнал `sync_log` (номер выдаётся при фиксации под одной рекомендательной блокировкой)
и отдаёт по нему документы формата `amem.sync/1` (`GET /sync/changes`); клиент проверяет порцию целиком и применяет её
в одной транзакции вместе со сдвигом отметки. Новые записи без сети пишутся локально и уходят `POST /sync/push`:
сервер проверяет их тем же `check.submit` от имени владельца токена, с теми же id. Правки существующих записей
клиент пересылает на обычный `POST /submit` сервера. Локальный триггер `amemo_sync_guard` не даёт ни одному пути,
кроме применения порции и своей очереди неотправленного, менять записи подключённого кристалла.

**Tech Stack:** PostgreSQL 16+ (plpgsql, отложенные триггеры, рекомендательные блокировки), psycopg 3, Starlette,
anyio, pytest (тестовый PostgreSQL в CI), OpenAPI 3.1 + `npm run api:types`.

Спецификация: `docs/superpowers/specs/2026-12-14-amemo-crystal-sync-design.md` (раздел «Спорные решения» принят
владельцем). Связанные: `2026-12-13-amemo-person-identity-design.md`, `2026-12-13-amemo-crystals-design.md`,
`2026-12-13-amemo-team-crystal-service-design.md`, план `2026-12-14-amemo-team-crystal-service.md`.

---

## Решения, принятые до задач

1. **Синхронизируется основной кристалл сервера** (`team.crystal`: id = base_id сервера). В своём amemo он —
   строка `crystal` с тем же id; записи копии — атомы с `atom.crystal` = этот id. Другие кристаллы сервера (их
   может создать администратор) не передаются; связь из командной записи в другой кристалл сервера в копию не
   приходит (известное ограничение).
2. **Журнал — указатели, документы — состояние.** Строка `sync_log` говорит «изменилось X», документ строится из
   текущего состояния сервера при чтении. Документы применяются как «вставить, если нет; сверить неизменяемое;
   перенести изменяемое» — повторное применение ничего не меняет.
3. **Порция замкнута.** Сервер добавляет в порцию всё, на что ссылаются её документы (пакеты, люди, запись ревизии,
   объекты источников), даже если их строки журнала были раньше. Порция никогда не режет одну транзакцию сервера
   (кроме транзакции длиннее `TX_MAX` = 5000 строк журнала — тогда документы всё равно замкнуты).
4. **Push — только новое.** Единица отправки (unit) — локальный пакет: новые записи (каждая — своей текущей
   ревизией, с её id и номером) и новые связи. Правки существующих на сервере записей, смена статуса, решения
   проверки — только со связью, через обычные адреса сервера (`/submit`, `/review/items/{id}/resolve`).
5. **Неотправленное = не известное серверу.** Локальная таблица `sync_known` — id записей и связей, которые
   сервер знает (их принесла порция или сервер принял push). Командная запись не из `sync_known` — «не отправлено».
6. **Локальный сторож — триггер.** Любая вставка или изменение атома, ревизии, связи, пункта очереди, журнала
   статусов и папок, источника записи подключённого кристалла проходит, только если транзакция объявила
   `amemo.sync = 'apply'` (применение порции) или `amemo.sync = 'local'` и запись ещё не известна серверу.
   Иначе — исключение `amemo_sync: …` (SQLSTATE `P0001`, текст с приставкой), служба отвечает 409
   `team_remote`. Так ни Катализ, ни разбиение, ни перенос папки не перепишут копию в обход сервера.
7. **Время у своих принятых ревизий.** Сервер ставит своё время (`recorded_at`, `created_at` пакета, статус и
   отчёт проверки). В копии автора его ревизии и пакеты остаются со своим временем и своим агентом: сверка
   ревизии при получении — по (id, запись, номер, content_hash), остальное у уже существующей ревизии не
   переписывается. Статус записи и решения проверки переносятся с сервера всегда.
8. **Пересылка с теми же id.** Push несёт id пакета, записи, ревизии, номер ревизии и id связей. Сервер не
   принимает id, который уже занят чем-то другим, и никогда не перезаписывает ревизию.
9. **Отклонённая запись остаётся у автора** в копии командного кристалла (спорное решение 5) с причиной из отчёта
   сервера. Исправить — новая локальная ревизия (она ещё не известна серверу, сторож её пускает), затем «отправить
   снова» (новая единица с новым id). Ранние локальные ревизии неотправленной записи на сервер не уходят и
   остаются в истории только у автора (**отступление**: спецификация говорит «прежние ревизии едут как история» —
   передавать непроверенные ревизии на сервер небезопасно, а проверять их по отдельности значит отклонять
   исправленную запись за старую ошибку).
10. **Ключ уникален внутри кристалла** (спорное решение 2): `UNIQUE (crystal, key)`. Если порция приносит ключ,
    который в том же кристалле занят неотправленной записью, ключ-проекция неотправленной записи снимается
    (`atom.key = NULL`, тело ревизии не трогается), сервер её всё равно отклонил бы; запись видна по id, её
    ревизия с ключом цела.
11. **Файлы.** `object_version.digest` перестаёт быть уникальным (согласовано с координатором): одно содержимое
    может принадлежать личному объекту и объекту сервера с разными id. Свои загрузки, подборки и перенос из
    других программ по-прежнему находят существующий объект по digest под `OBJECTS_LOCK`; второй объект с тем же
    digest создаёт только применение порции (id сервера) и push на сервере (id участника). По тому же правилу
    уникальные индексы адреса страницы сайта (`object_web_url`) и названия переписки (`object_message_name`) стали
    обычными: `objects._without_file` по-прежнему находит существующий объект явным поиском под `OBJECTS_LOCK`.
12. **Выключение синхронизации** удаляет копию только по подтверждению, только когда неотправленного нет (отправлено
    или перенесено в личный кристалл), и не удаляет запись копии, на которую ссылается личная (связь, «о чём»,
    «выведено из», молекула…): такие записи-якоря остаются в кристалле, кристалл помечается выключенным
    (**отступление** от спорного решения 1: якоря читаются, иначе личная связь осталась бы без цели).
13. **Удаление копии** — в одной транзакции с `ALTER TABLE … DISABLE TRIGGER` неизменяемых таблиц и включением их
    обратно в той же транзакции (так делает миграция 0029); другие сессии ждут блокировку таблиц до фиксации.
    Триггеры неизменяемости не ослабляются ни для какого другого пути.
14. **Расхождение разрешает любой участник** (спорное решение 3): «принять» — ждущая ревизия становится текущей
    (если с тех пор вышла ещё одна ревизия — её тело записывается новой ревизией поверх, ждущая помечается
    принятой); «отклонить» — ревизия declined; «объединить» — участник пишет объединённый текст новой ревизией и
    отклоняет пункт. Пункт `divergence` не закрывается сам как устаревший (`close_stale` его пропускает): иначе
    следующая правка молча сняла бы вопрос.
15. **Словари, шаблоны, пакеты** не передаются: запись вида, которого у участника нет, хранится и показывается
    кодом вида (известное ограничение).
16. **Модель участника отправляет от своего имени.** Единица, пакет которой локально записала модель, уходит с
    заголовком `X-Amemo-Agent` её имени: сервер применяет те же правила, что к `POST /submit` (статус черновика,
    `model_taken`). Пакет человека уходит без заголовка.
17. **Синхронизация включена по умолчанию** (`remote.add` ставит `sync = true`, копию заводит первый обмен —
    `sync.exchange` → `sync.enable`; сети в `remote.add` не нужно). `amemo remote remove` отзывает токен и забывает
    подключение; записи копии остаются в своём кристалле и больше не охраняются (сторож смотрит на `remote`).
18. **Подключение заново после восстановления сервера** (`remove`, затем `add`): первый обмен отмечает то, что сервер
    знает, а остальные записи кристалла отправляет как новые — так записи, которых сервер после восстановления не
    имеет, возвращаются на сервер (только текущей ревизией).
19. **Импорт подборки** сверяет ключ консервативно: занятый в любом кристалле ключ остаётся столкновением, как
    прежде (`bundle.py` → `lookup.by_key` без кристалла).

---

## (a) Формат обмена `amem.sync/1`

Все ответы и тела — JSON, UTF-8. Версия — поле `format` верхнего уровня. Клиент, получивший `format`, отличный от
`amem.sync/1`, не читает тело дальше: состояние связи `format_newer`, обмен остановлен.

### Порция: `GET /api/v1/sync/changes?after=N&mark=M&limit=L`

```json
{"format": "amem.sync/1", "base": "<uuid сервера>", "crystal": "<uuid кристалла>",
 "after": 120, "next": 187, "mark": "<uuid строки 187>", "more": true,
 "documents": [ ... ]}
```

- `after` — отметка клиента (0 — с начала), `mark` — отметка строки `after` (обязательна при `after > 0`).
  Строки `after` нет или отметка другая — **409 `cursor_unknown`** (сервер восстановлен из копии или журнал не тот).
- `limit` — строк журнала, 1…1000 (по умолчанию 500); ответ дотягивает последнюю транзакцию до конца (до
  `TX_MAX` строк).
- `next`/`mark` — новая отметка; `more` — есть строки после `next`.

### Документы (поле `type`), в порядке применения

Клиент сортирует документы порции по этому порядку (внутри вида — как пришли) и применяет все в одной транзакции.

1. `person` — `{type, uid, name}`.
2. `changeset` — `{type, id, agent, person, reason, state, created_at, check_report}`; `check_report` ≤ 256 КБ
   (больше — `null`).
3. `object` — `{type, id, kind, original_name, media_type, format_puid, url, retrieved_at, created_at,
   versions: [{n, digest, size, recorded_at}]}`. Путей (`object_path`) нет: это папки устройства.
4. `folder` — `{type, path, created_at}`.
5. `record` — `{type, id, crystal, kind, status, status_changed_at, created_at, folder,
   status_log: [{id, status, agent, reason, changed_at}], folder_log: [{id, folder_from, folder_to, agent,
   changed_at}]}` — журналы — последние 50 строк записи (ранние пришли раньше).
6. `revision` — `{type, id, record, n, schema_version, payload, content_hash, changeset, valid_from, valid_to,
   recorded_at, review_state, reviewed_by, reviewed_at, verbatim, sources: [{id, position, object_id,
   object_version, selectors, quote, edition_id, role, verdict, page, anchor, checked_at}]}`.
7. `link` — `{type, id, rel, src, dst, note, qualifiers, confidence, changeset, agent, created_at, retired_at,
   retired_by}`.
8. `review` — `{type, id, record, revision, reason, state, changeset, details, created_at, created_by,
   claimed_by, claimed_until, closed_at, verification: null | {id, method, outcome, confidence, agent, note,
   created_at}}`.

`agent` везде — имя агента на сервере (`person:…`/`model:…`); клиент сопоставляет его с локальным (ниже).

### Проверка порции клиентом (до транзакции)

- `format`, `base` = `remote.base`, `crystal` = `remote.crystal`, `after` = своя отметка; иначе — отказ порции.
- Документов ≤ 20 000, тело ответа ≤ 64 МБ, `payload` ревизии ≤ 1 МБ, строки ≤ 100 000 знаков.
- Каждый id — UUID; `record.crystal` = `remote.crystal`; `revision.record`, концы `link`, `review.record` — атомы
  этой порции или уже известные (`sync_known`) **этого** кристалла; атом другого кристалла (личный) — отказ.
- `content_hash` ревизии пересчитывается (`canon.content_hash(payload)`) и должен совпасть.
- Значения перечислений (`review_state`, `state`, `reason`, `rel`, статусы) — из тех же списков, что CHECK таблиц.
- Нарушение — порция не применяется, отметка не двигается, состояние связи `conflict` с текстом причины.

### Сопоставление агентов

Агент `person:x` сервера с человеком `uid`: если локальная строка `person` с `agent = 'person:x'` есть и её `uid`
другой (это сам участник или другой человек) — локальный агент `person:x.<первые 8 знаков uid>`; иначе `person:x`.
`model:…` — как есть. Строка `agent` создаётся при надобности; `changeset.person` — всегда `uid` сервера.

### Push: `POST /api/v1/sync/push`

```json
{"format": "amem.sync/1", "base": "<uuid>", "crystal": "<uuid>",
 "units": [{"id": "<uuid пакета>", "reason": "…", "model": null | "model:x",
            "records": [{"id": "<uuid атома>", "revision": "<uuid ревизии>", "n": 1, "payload": {…}}],
            "links": [{"id": "<uuid>", "rel": "…", "src": "atm:<uuid>", "dst": "atm:<uuid>", "note": …,
                       "qualifiers": …, "confidence": …}],
            "objects": [{"id": "<uuid>", "kind": "file", "original_name": "…", "media_type": "…",
                         "versions": [{"n": 1, "digest": "sha256:…", "size": 10}]}]}]}
```

Ответ: `{"format", "units": [{"id", "state": "accepted" | "rejected", "replayed": bool, "report": {…} | null,
"records": [{"id", "revision", "status"}]}]}`. Ограничения: единиц ≤ 50, записей в единице ≤ 200, связей ≤ 500,
тело ≤ 16 МБ. Содержимое файлов — заранее `PUT /api/v1/sync/objects/{digest}` (тело — байты, ≤ 256 МБ, сервер
сверяет sha256), только для объектов, на которые ссылаются источники ревизий этой единицы.

### Прочее

- `GET /api/v1/sync/state` → `{format, base, crystal, last, mark, role}`.
- `GET /api/v1/sync/objects/{digest}` → байты версии файла, на которую ссылается источник ревизии командного
  кристалла; клиент сверяет sha256 перед тем, как положить файл в своё хранилище.

---

## (b) Журнал изменений сервера

**Таблица.** `sync_log (seq bigint PRIMARY KEY, tx xid8 NOT NULL, mark uuid NOT NULL, kind text NOT NULL,
ref uuid NOT NULL, at timestamptz NOT NULL DEFAULT now())`; последовательность `sync_seq` (`CACHE 1` — с кэшем
сеансы получали бы номера пачками не по порядку). `mark` — `gen_random_uuid()`: не идентификатор записи, а
отпечаток строки для проверки отметки клиента (так восстановление из копии видно, даже если номера совпали).

**Кто пишет.** Отложенные триггеры ограничения (`CREATE CONSTRAINT TRIGGER … DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW`) на `atom`, `atom_revision`, `link`, `review_item`, `person`, `object_version`, `source` (UPDATE
вердикта), `status_log`, `folder_log` зовут `amemo_sync_note(kind)`. Отложенный триггер срабатывает при COMMIT,
после всех операторов транзакции. Функция: вне режима команды (`meta.team` нет) — ничего; иначе
`pg_advisory_xact_lock(SYNC_LOCK)` и `INSERT INTO sync_log (seq = nextval('sync_seq'), tx = pg_current_xact_id(),
…)`. `ref` — id атома (для `atom`, `status_log`, `folder_log`), ревизии (`atom_revision`, `source`), связи,
пункта, человека (`uid`), объекта.

**Почему чтение «после N» ничего не пропускает.** Пусть читатель увидел строку с номером `s`, записанную
транзакцией T2. Любой номер `s' < s` выдан транзакции T1, которая держала `SYNC_LOCK` раньше T2; блокировка
транзакции снимается только после того, как её фиксация стала видимой (PostgreSQL: `ProcArrayEndTransaction` в
`CommitTransaction` раньше освобождения блокировок), а T2 получила номер, только взяв блокировку. Значит, T1 к
моменту выдачи `s` уже либо зафиксирована и видна каждому снимку, который видит T2, либо откачена (тогда её
номеров не будет никогда). Чтение порции идёт одним снимком (`REPEATABLE READ, READ ONLY`): если в нём есть `s`,
в нём есть все зафиксированные `s' < s`. Пропусков в номерах (откаты) клиент не ждёт — он читает `seq > N`.

**Одновременные писатели.** Писатели работают параллельно до COMMIT; на COMMIT они выстраиваются в очередь на
`SYNC_LOCK` только на время вставки строк журнала. Взаимной блокировки нет: держатель `SYNC_LOCK` больше ничего не
ждёт (вставка в `sync_log` берёт только `RowExclusiveLock`, которую никто не держит сильнее), а все прочие
блокировки транзакции взяты раньше. Других отложенных триггеров в схеме нет (проверено: `grep DEFERRABLE amemo/sql`
пуст). Цена — сериализация фиксаций на сервере команды, приемлемая для команды.

**Проверка в тестах:** два соединения: A вставляет запись и не фиксирует; B вставляет и фиксирует; читатель
читает после 0 — видит B (или ничего, если A уже держит блокировку — тогда B ждёт); A фиксирует; читатель после
своей отметки видит A. И нагрузочный: 8 потоков по 30 записей, читатель в цикле — объединение прочитанного равно
множеству всех записей, номера в ответах строго растут.

---

## (c) Таблицы и колонки: что синхронизируется

Список построен перебором `CREATE TABLE`/`ALTER TABLE` всех миграций 0001–0036; тест `tests/test_sync_tables.py`
сверяет его со схемой (`information_schema.tables` + колонки) и падает на таблице или колонке без строки в
`amemo.sync_schema.TABLES`.

| Таблица | Как | Документ |
|---|---|---|
| `atom` | id, kind (проекция — пересчитывается), status, status_changed_at, created_at, folder, crystal — **синхр.**; key — **выводится** (`_refresh`) | `record` |
| `atom_revision` | все колонки — **синхр.** | `revision` |
| `source` | все колонки — **синхр.** (id сервера) | `revision.sources` |
| `revision_verbatim` | **синхр.** | `revision.verbatim` |
| `atom_about`, `atom_derived`, `atom_property`, `edition` | **выводятся** из тела ревизии (`records._project_atom`, `_refresh`) | — |
| `link` | все колонки — **синхр.** | `link` |
| `status_log` | **синхр.** (строки с id сервера) | `record.status_log` |
| `folder_log` | **синхр.** | `record.folder_log` |
| `folder` | path, created_at — **синхр.**; created_by — локальный агент службы синхронизации | `folder` |
| `changeset` | id, agent (сопоставленный), person, reason, state, created_at, check_report — **синхр.**; activity — **не покидает** | `changeset` |
| `person` | uid, name — **синхр.**; agent — **не покидает** (локальное имя) | `person` |
| `agent` | **выводится** (создаётся по сопоставлению) | — |
| `review_item` | все колонки — **синхр.** | `review` |
| `verification` | **синхр.** | `review.verification` |
| `object` | все колонки — **синхр.** | `object` |
| `object_version` | все колонки — **синхр.**; содержимое — по `GET /sync/objects/{digest}` со сверкой sha256 | `object.versions` |
| `object_path` | **не покидает** (папки устройства) | — |
| `object_text`, `object_status`, `task` | **выводятся/локальные**: разбор текста делает каждое устройство | — |
| `crystal` | id, name — при подключении из ответа сервера; дальше имя **не синхр.** (известное ограничение); retired_at, merged_into — локальные | — |
| `crystal_log` | **не покидает** (журнал действий своего устройства) | — |
| `import_history` | **не синхр.**: подборки на сервере команды — у администратора; история импорта остаётся в базе, куда импортировали (известное ограничение) | — |
| `search_document`, `search_code`, `embedding`, `embedding_model` | **выводятся** локально | — |
| `retrieval`, `retrieval_item`, `atom_use` | **не покидают** (журнал запросов, полезность) | — |
| `submit_receipt` | **не покидает** (идемпотентность своей службы) | — |
| `concept`, `template`, `template_active`, `pack`, `kind_alias` | **не синхр.** (словари — свои у каждой установки) | — |
| `kind_pin`, `kind_event`, `derived_op`, `derived_part`, `molecule`, `molecule_member`, `molecule_event`, `enrich_proposal`, `enrich_review`, `link_run`, `link_proposal`, `link_review`, `link_veto` | **не покидают**: на сервере выключены (OWN/RUN/CAT); локально сторож не даёт им менять командные записи | — |
| `maintenance_state`, `maintenance_run`, `run_credential`, `keeper_account`, `agent_chat_turn` | **не покидают** | — |
| `activity` | **не покидает** | — |
| `meta` | **не покидает** (кроме base_id сервера в ответах) | — |
| `member`, `access_token`, `invitation`, `access_log`, `member_model` | **не покидают** сервер | — |
| `remote` | **не покидает** устройство (в копию тоже не попадает: `backup.NO_DATA`) | — |
| `sync_log` (новая, сервер) | **не покидает** (строки читаются как документы) | — |
| `sync_known`, `sync_outbox` (новые, клиент) | **не покидают**; `sync_outbox` — в `backup.NO_DATA` | — |
| `schema_migrations` | **не покидает** | — |

**Изменения хранения в 0036:** `atom.key` — `UNIQUE (crystal, key)` вместо `UNIQUE (key)`; `object_version.digest` —
обычный индекс вместо `UNIQUE`; внешний ключ `object_text.digest → object_version.digest` снят; причина пункта
`divergence`; новые колонки `remote` (ниже); `sync_log`, `sync_known`, `sync_outbox`; триггеры журнала и сторожа.

**`object_text` без внешнего ключа.** Строки создаёт только `objects.text` (кэш текста по digest) — как прежде.
Удаляет их только `objects.text` при перечитывании и `sync.purge`, и тот удаляет строки только того digest,
которого не осталось ни у одной версии. Тест: два объекта с одним содержимым, удаление копии одного — текст
второго на месте.

**Хранилище файлов** раскладывает файлы по id объекта (OCFL): два объекта с одним содержимым — две копии на диске.
Каждая копия кладётся `store.add_version` со сверкой sha256 (`_copy` сверяет хэш), чтение файла с сервера —
тоже со сверкой; поэтому проверка по хэшу покрывает обе.

**Поиск по ключу** (ключ теперь не уникален в базе):

| Место | Поведение при одинаковом ключе в двух кристаллах |
|---|---|
| `records.resolve(conn, ref, crystal=None)` | сначала кристалл `crystal`, затем основной, затем наименьший id |
| `records.resolve_ref` / `_resolve_payload` в `commit` | `crystal` — кристалл новых записей пакета или правимой записи |
| `lookup.by_key` | основной, затем наименьший id; `crystal=` — сначала он |
| `lookup.py` (список по `rec.key = ANY(…)`) | возвращает все записи с этим ключом — это фильтр списка |
| `records._refresh` (`UPDATE atom SET key`) | конфликт — только внутри кристалла: `the key … is already taken by another record in this crystal` |
| `bundle.py` (сверка ключа при импорте) | как прежде: занятый в любом кристалле ключ — столкновение (решение 19) |
| `migrate/` | записи переноса — в новом кристалле, ключи сверяются внутри него |
| уникальные индексы | `atom_crystal_key` (crystal, key) — единственный по ключу |

---

## (d) Состояния

### Локальная запись командного кристалла

```
             создать без сети / опубликовать
                     │
                     ▼
               ┌──────────┐  push: сервер принял          ┌──────────┐
               │ unsent   │──────────────────────────────▶│ accepted │ (в sync_known; правки — через сервер)
               └──────────┘                               └────┬─────┘
                 │  ▲  ▲ новая локальная ревизия                 │ правка онлайн, база устарела
   push:         │  │  └───────────────┐                       ▼
   проверка      ▼  │ «отправить снова» │                ┌──────────┐ решение пункта
   отклонила ┌──────────┐───────────────┘                │ diverged │──────────────▶ accepted
             │ rejected │── перенести в личный ──▶ (личная запись)  └──────────┘
             └──────────┘
```

- `unsent` — атом подключённого кристалла не в `sync_known`, последней единицы с ним нет или она `unsent`/`sent`.
- `sent` (подсостояние `unsent`) — единица ушла, ответа нет; повтор — та же единица (тот же id).
- `accepted` — сервер ответил `accepted` (или порция принесла запись): id — в `sync_known`.
- `rejected` — ответ `rejected`; причина — `sync_outbox.reason` (замечания отчёта). Новая локальная ревизия
  оставляет запись `rejected` до «отправить снова», которое создаёт новую единицу (`unsent`).
- `diverged` — у записи есть ждущая ревизия с открытым пунктом `divergence`, пакет которой — этого человека
  (выводится из данных, колонки нет).

### Связь (колонка `remote.sync_state`)

| Состояние | Как входит | Как выходит |
|---|---|---|
| `in_sync` | обмен удался | любой сбой ниже |
| `offline` | нет связи, 5xx, тайм-аут | следующий удачный обмен |
| `revoked` | 401, или 403 `forbidden` на `/sync/state` | только `amemo remote add` заново (новый токен) |
| `other_server` | `base` сервера ≠ `remote.base` | только подключить заново |
| `history_changed` | 409 `cursor_unknown` (сервер восстановлен, журнал другой) | только подключить заново |
| `format_newer` | `format` ответа ≠ `amem.sync/1` | обновление amemo |
| `conflict` | порция не прошла проверку или не применяется | следующий удачный обмен (после исправления сервера или обновления) |

Во всех состояниях, кроме `in_sync`/`offline`, фоновый обмен этого кристалла пропускается; копия читается.
В `revoked` новые записи в кристалл запрещены (сторож: `remote.sync_state = 'revoked'` → и `local` отказ).

---

## (e) Роли новых маршрутов

Строки добавляются в `amemo/service/access.py: HTTP` (запрет по умолчанию сохраняется).

| Маршрут | Роль | Читатель | Участник | Исключённый / отозванный |
|---|---|---|---|---|
| `GET /api/v1/sync/state` | READER | base, последний номер, свою роль | то же | 401 |
| `GET /api/v1/sync/changes` | READER | все записи, ревизии, связи, очередь командного кристалла — то же, что `GET /records`, `/history`, `/review/items` | то же | 401 |
| `GET /api/v1/sync/objects/{digest}` | READER | файлы источников ревизий командного кристалла — то же, что `/objects/{id}/versions/{n}/content` | то же | 401 |
| `PUT /api/v1/sync/objects/{digest}` | MEMBER | 403 | положить файл во временную папку загрузок сервера (до 24 ч), объект не создаётся | 401 |
| `POST /api/v1/sync/push` | MEMBER | 403 | новые записи и связи — через `check.submit` от своего имени (как `POST /submit`) | 401 |

Локальные маршруты (в режиме команды выключены — `DEV`: это устройство участника):
`POST /api/v1/crystals/{id}/sync`, `POST /api/v1/crystals/{id}/publish`. Итоги `test_rule_totals`:
`reader` +3, `member` +2, `off` +2.

Что push **не** может: выбрать человека (человек — владелец токена, модель — по правилам `X-Amemo-Agent`:
`access.team_model` + `access.model_owner`), писать в другой кристалл (`crystal` тела ≠ командный — 400), задать
статус или решение проверки (полей нет; статус ставит проверка), перезаписать ревизию (id занят иначе — единица
`rejected` с `id_taken`), сослаться из командной записи на запись другого кристалла (`cross_crystal`).

---

## (f) Сбои, которые проверяют тесты

Тесты: `tests/test_sync_e2e.py` — сервер (служба в процессе, база `pg`), два клиента (базы `pg2`, `pg3`),
транспорт `tests/sync_support.py: AppTransport`, который умеет `cut` (нет связи), `drop_answer` (сервер выполнил,
ответ потерян), `repeat` (отправить запрос дважды), `delay`.

| Случай | Тест |
|---|---|
| обрыв между приёмом push сервером и ответом | `test_push_answer_lost_then_resent_is_replayed` — запись одна, id те же |
| тот же push дважды | `test_same_push_twice_creates_nothing_new` — число пакетов, ревизий, строк журнала не растёт |
| порция применена дважды | `test_same_batch_applied_twice_changes_nothing` — снимок всех таблиц копии одинаков |
| порция оборвана посередине | `test_failure_inside_a_batch_rolls_back_rows_and_cursor` (ошибка на N-м документе — ни строк, ни отметки) |
| две правки одной ревизии | `test_two_edits_of_one_revision_diverge_and_keep_both_texts` + принять / отклонить / объединить |
| клиент без сети во время восстановления сервера | `test_server_restored_from_backup_stops_exchange_and_keeps_copy` (`history_changed`, копия цела) |
| часы расходятся | `test_client_clock_ahead_does_not_reorder_history` (время сервера в документах, порядок по номеру) |
| участник исключён с неотправленным | `test_removed_member_keeps_unsent_records_and_cannot_write_new_ones` (`revoked`, записи читаются, новые запрещены) |
| другой сервер | `test_other_base_stops_exchange` |
| формат новее | `test_newer_format_stops_exchange` |
| журнал при одновременных записях | `test_log_misses_nothing_under_concurrent_writers` |
| отклонённая проверкой запись | `test_rejected_record_stays_with_reason_then_fixed_and_resent` |
| связь командной на личную | `test_team_to_personal_link_refused_before_sending` (клиент и сторож), `test_a_link_outside_the_team_crystal_is_refused` (сервер) |
| чужие документы | `test_pulled_document_for_a_personal_record_is_refused` (порция с id личной записи — `conflict`, ничего не тронуто) |
| неверное содержимое файла | `test_file_with_wrong_hash_is_not_stored` |
| одинаковый ключ | `test_same_key_in_personal_and_team_crystal`, `test_same_key_lives_in_two_crystals_and_resolution_prefers_the_crystal` |
| все таблицы и колонки размечены | `tests/test_sync_tables.py` |
| выключение | `test_disable_removes_copy_only_after_unsent_is_moved_and_keeps_anchors` |
| сторож | `test_guard_refuses_local_edits_of_known_team_records` |

**Не проверяются тестами:** настоящая сеть и TLS (транспорт в процессе); `TX_MAX` при транзакции больше 5000
строк журнала (проверяется только замкнутость документов на маленьком пороге); одновременный push одной единицы с
двух устройств одного участника (единицы разных устройств имеют разные id).

---

## Файлы

- Create: `amemo/sql/0036_crystal_sync.sql` — всё изменение схемы.
- Create: `amemo/sync_schema.py` — классификация таблиц (c) для теста.
- Create: `amemo/sync_docs.py` — сервер: чтение журнала и построение документов; push.
- Create: `amemo/sync.py` — клиент: транспорт, проверка и применение порции, очередь, push, включение и
  выключение, публикация, обмен.
- Create: `amemo/service/http_sync.py` — маршруты `/sync/*` сервера и локальные `/crystals/{id}/sync|publish`.
- Modify: `amemo/records.py` (resolve с кристаллом, заданные id ревизии и пакета), `amemo/check/__init__.py`
  (расхождение, заданные id), `amemo/review.py` (`divergence`), `amemo/objects.py` (поиск по digest),
  `amemo/lookup.py`, `amemo/api.py` (маршрутизация записи в командный кристалл, поля `GET /crystals`),
  `amemo/service/access.py`, `amemo/service/app.py` (фоновый обмен), `amemo/service/problems.py` (409
  `team_remote`), `amemo/remote.py` (включение синхронизации при подключении), `amemo/backup.py` (`NO_DATA`),
  `amemo/cli/commands/remote.py`, `amemo/cli/commands/crystals.py`, `docs/api/http-v1.openapi.yaml` (+ копия),
  `web/src/api/schema.d.ts`, `docs/team-server.md`, `tests/test_db.py`, `tests/test_team_service.py`.
- Tests: `tests/sync_support.py`, `tests/test_sync_schema.py`, `tests/test_sync_log.py`, `tests/test_sync_server.py`,
  `tests/test_sync_divergence.py`, `tests/test_sync_client.py`, `tests/test_sync_e2e.py`, `tests/test_sync_tables.py`,
  `tests/test_sync_service.py`.

---

## Задачи

Каждая задача — тест сначала, затем код, коммит `git commit -F <файл>`, push, `gh pr checks 175 --watch`.

### Task 1: Ключ внутри кристалла, digest без уникальности, причина `divergence`

**Files:** Create `amemo/sql/0036_crystal_sync.sql`; Modify `amemo/records.py`, `amemo/lookup.py`,
`amemo/objects.py`, `amemo/review.py`, `amemo/bundle.py`; Test `tests/test_sync_schema.py`, `tests/test_db.py`.

- [ ] **Step 1: тесты**

```python
def test_same_key_lives_in_two_crystals(kb):
    other = crystals.create(kb, "Команда", agent=PERSON)["id"]
    a = records.commit(kb, [records.Item("atom", fact_payload(key="kb14"))], agent=BOT)
    b = records.commit(kb, [records.Item("atom", fact_payload(key="kb14"))], agent=BOT, crystal=other)
    assert records.resolve(kb, "atm:kb14")[1] == a.revisions[0].record_id                 # основной первым
    assert records.resolve(kb, "atm:kb14", crystal=other)[1] == b.revisions[0].record_id


def test_key_is_still_unique_inside_one_crystal(kb):
    records.commit(kb, [records.Item("atom", fact_payload(key="kb14"))], agent=BOT)
    with pytest.raises(records.RecordError, match="already taken"):
        records.commit(kb, [records.Item("atom", fact_payload(key="kb14"))], agent=BOT)


def test_ingest_of_known_content_returns_the_existing_object(kb, store, tmp_path):
    f = tmp_path / "a.txt"; f.write_text("x")
    first = objects.ingest(kb, store, f, agent=BOT)
    assert objects.ingest(kb, store, f, agent=BOT).object_id == first.object_id


def test_text_of_shared_content_survives_removing_one_object(kb, store, tmp_path):
    # второй объект с тем же digest вставляется как при применении порции; удаление первого (sync.purge_objects)
    # не трогает object_text, пока digest есть у второго
    ...
```

- [ ] **Step 2:** миграция (начало `0036_crystal_sync.sql`):

```sql
ALTER TABLE atom DROP CONSTRAINT atom_key_key;
CREATE UNIQUE INDEX atom_crystal_key ON atom (crystal, key) WHERE key IS NOT NULL;
ALTER TABLE object_text DROP CONSTRAINT object_text_digest_fkey;
ALTER TABLE object_version DROP CONSTRAINT object_version_digest_key;
CREATE INDEX object_version_digest ON object_version (digest) WHERE digest IS NOT NULL;
ALTER TABLE review_item DROP CONSTRAINT review_item_reason_check;
ALTER TABLE review_item ADD CONSTRAINT review_item_reason_check CHECK (reason IN ('semantic', 'warning',
    'high_risk', 'semantic_doubt', 'edit', 'source_changed', 'audit', 'calibration', 'imported', 'divergence'));
```

(имена ограничений сверить `\d atom`, `\d object_version`, `\d object_text` на базе после 0035; список причин —
по последней миграции, менявшей CHECK.)

- [ ] **Step 3:** `records.resolve(conn, ref, crystal=None)` — `ORDER BY (crystal = %s) DESC, (crystal =
  amemo_main_crystal()) DESC, id LIMIT 1`; `commit` передаёт кристалл пакета (новые — `crystal`, правки — кристалл
  правимой записи) в `_resolve_payload` → `resolve_ref`; `_refresh` — текст ошибки «in this crystal»;
  `lookup.by_key` — то же упорядочение; `objects.ingest`/`ingest_named`/импорт подборки — `WHERE digest = %s
  ORDER BY object_id LIMIT 1` под `OBJECTS_LOCK` (как было); `review.REASONS` + `divergence`.
- [ ] **Step 4:** `tests/test_db.py: MIGRATIONS` + `0036_crystal_sync.sql`.
- [ ] **Step 5:** коммит `feat(sync): make keys unique per crystal and file content shareable between objects`.

### Task 2: Журнал изменений сервера

**Files:** Modify `amemo/sql/0036_crystal_sync.sql`; Create `amemo/sync_docs.py` (`SYNC_LOCK`, `read_log`);
Test `tests/test_sync_log.py`.

- [ ] **Step 1: тесты** — строк журнала нет без режима команды; в режиме команды запись даёт строки `atom`,
  `revision`, `person`; номера растут; `test_log_misses_nothing_under_concurrent_writers` (как в (b)); строка
  незафиксированной транзакции не видна, а её номер больше любого уже прочитанного.
- [ ] **Step 2: SQL**

```sql
CREATE SEQUENCE sync_seq CACHE 1;
CREATE TABLE sync_log (
    seq  bigint PRIMARY KEY,
    tx   xid8 NOT NULL,
    mark uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('atom', 'revision', 'link', 'review', 'person', 'object')),
    ref  uuid NOT NULL,
    at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sync_log_tx ON sync_log (tx);

CREATE FUNCTION amemo_sync_note() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    kind text := TG_ARGV[0];
    ref uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team') THEN
        RETURN NULL;
    END IF;
    ref := CASE TG_TABLE_NAME
        WHEN 'status_log' THEN NEW.record_id WHEN 'folder_log' THEN NEW.record_id
        WHEN 'source' THEN NEW.atom_revision_id WHEN 'person' THEN NEW.uid
        WHEN 'object_version' THEN NEW.object_id ELSE NEW.id END;
    PERFORM pg_advisory_xact_lock(7020378912966311943);          -- SYNC_LOCK: «amemo» + 7
    INSERT INTO sync_log (seq, tx, mark, kind, ref)
    VALUES (nextval('sync_seq'), pg_current_xact_id(), gen_random_uuid(), kind, ref);
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER atom_sync AFTER INSERT OR UPDATE ON atom
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION amemo_sync_note('atom');
-- то же: atom_revision ('revision'), link ('link'), review_item ('review'), person ('person'),
-- object_version ('object', только INSERT), source ('revision', только UPDATE), status_log ('atom', INSERT),
-- folder_log ('atom', INSERT)
CREATE TRIGGER sync_log_immutable BEFORE UPDATE OR DELETE ON sync_log
    FOR EACH ROW EXECUTE FUNCTION amem_forbid_change();
```

(`SYNC_LOCK` = `0x616D656D00000007`; в Python — `sync_docs.SYNC_LOCK`.)

- [ ] **Step 3:** `sync_docs.read_log(conn, after, limit)` — в `REPEATABLE READ READ ONLY`: строки `seq > after`
  по порядку, `LIMIT limit`; затем строки с `tx` последней строки (не больше `TX_MAX`); вернуть строки и `more`.
- [ ] **Step 4:** коммит `feat(sync): keep a gapless-in-order change log on a team server`.

### Task 3: Документы `amem.sync/1` на сервере

**Files:** Modify `amemo/sync_docs.py` (`changes`, `build_documents`); Test `tests/test_sync_server.py`.

- [ ] **Step 1: тесты** — `changes(conn, after=0)` в режиме команды отдаёт `person`, `changeset`, `record`,
  `revision` записи; ревизия с источником — ещё `object`; связь — `link` и обе записи; документы порции замкнуты
  (каждая ссылка — на документ порции или раньше отданный); чужой кристалл сервера не попадает; `after` с неверной
  `mark` — `SyncError(code="cursor_unknown")`; повторный вызов с тем же `after` — те же документы.
- [ ] **Step 2:** построители документов — по одному SQL на вид (`WHERE id = ANY(%s)`), `record` только для атомов
  командного кристалла, ссылки достраиваются до замыкания (ревизии → записи, пакеты; пакеты → люди; источники →
  объекты; связи → записи концов; пункты → ревизии). Порядок — (a).
- [ ] **Step 3:** коммит `feat(sync): build amem.sync/1 documents from the change log`.

### Task 4: Маршруты чтения на сервере

**Files:** Create `amemo/service/http_sync.py`; Modify `amemo/service/app.py`, `amemo/service/access.py`,
`docs/api/http-v1.openapi.yaml` (+ копия), `web/src/api/schema.d.ts`, `tests/test_team_service.py`.

- [ ] **Step 1: тесты** — читатель получает `/sync/state` и `/sync/changes`; без токена — 401; отозванный — 401;
  `/sync/objects/{digest}` — байты файла командной ревизии и 404 для digest, которого нет у командной ревизии;
  `test_rule_totals` с новыми итогами; маршруты вне режима команды — 404 `not_team`.
- [ ] **Step 2:** маршруты, строки `access.HTTP`, контракт (схемы `SyncState`, `SyncChanges`, `SyncDocument`,
  `SyncPush`, `SyncPushed`), `cd web && npm run api:types`.
- [ ] **Step 3:** коммит `feat(sync): serve the change log, state and files to readers`.

### Task 5: Расхождение на сервере

**Files:** Modify `amemo/check/__init__.py`, `amemo/review.py`, `amemo/api.py` (`_submit` передаёт
`on_stale="diverge"` в режиме команды); Test `tests/test_sync_divergence.py`.

- [ ] **Step 1: тесты** — две правки от ревизии 1: первая — текущая (n=2), вторая — n=3 `pending` и пункт
  `divergence` с `details.base_revision=1, current_revision=2`; `resolve(confirmed)` делает n=3 текущей;
  `resolve(refuted)` — n=3 `declined`, текущая n=2; после ещё одной правки (n=4) пункт открыт, «принять» пишет
  тело n=3 новой ревизией n=5 и отмечает n=3 принятой; оба текста читаются (`lookup.history`); личная база
  (не режим команды) — по-прежнему `revision_stale`.
- [ ] **Step 2:** `check.submit(..., on_stale="reject" | "diverge")`: в `_write` при несовпадении базы и
  `diverge` — `p.pending = True`, `p.diverged = (base, current)`, статус прежний; `_reasons` — `("divergence",
  {"base_revision": …, "current_revision": …})` вместо `edit`; `review.close_stale` и `review._stale` не трогают
  `divergence` (кроме закрывающих статусов записи); `review._apply` для `divergence` — как в решении 14.
- [ ] **Step 3:** коммит `feat(sync): keep a stale edit on a team server as a pending revision with a divergence item`.

### Task 6: Push на сервере

**Files:** Modify `amemo/records.py` (`Item.revision_id`, `Item.n`, `commit(changeset_id=…)`),
`amemo/check/__init__.py` (`submit(preset=…)`), `amemo/sync_docs.py` (`push`), `amemo/service/http_sync.py`;
Test `tests/test_sync_server.py`.

- [ ] **Step 1: тесты** — участник отправляет единицу из двух записей и связи: на сервере те же id атомов, ревизий,
  пакета, связи; человек пакета — владелец токена, хоть тело и пытается передать `person`/`status` (поля
  отвергаются схемой тела — 400); повтор той же единицы — `replayed: true`, строк не прибавилось; единица с
  нарушением проверки — `rejected` с отчётом, её повтор — тот же отказ; id ревизии, занятый другой ревизией, —
  `rejected` `id_taken`; связь на запись не командного кристалла — `rejected` `cross_crystal`; читатель — 403;
  `crystal` тела другой — 400; объект с файлом: без `PUT` содержимого — `rejected` `file_missing`, после —
  принят, файл в хранилище сервера сверен по sha256.
- [ ] **Step 2:** `records.commit` с `changeset_id` и у `Item` — `revision_id`/`n` (только для новых записей,
  UUIDv7, не заняты); `records.reject(..., changeset_id=…)`; `check.submit(preset=Preset(changeset, records,
  links))`; `sync_docs.push(conn, store, principal, body, model)` — по единице в своей транзакции,
  `pg_advisory_xact_lock(hashtextextended(unit_id))` против одновременного повтора.
- [ ] **Step 3:** коммит `feat(sync): accept new records and links from members with their ids`.

### Task 7: Схема клиента и сторож

**Files:** Modify `amemo/sql/0036_crystal_sync.sql`, `amemo/backup.py`, `amemo/service/problems.py`; Create
`amemo/sync.py` (`local_writes`, `applying` — контексты, ставящие `SET LOCAL amemo.sync`); Test
`tests/test_sync_client.py`.

- [ ] **Step 1: тесты** — запись в подключённый кристалл без `local_writes` — `SyncGuardError`; с ним — новая
  запись есть; правка известной серверу записи с `local_writes` — отказ; с `applying` — проходит; связь
  командная → личная — отказ всегда; связь личная → командная — проходит; в `revoked` новая запись — отказ;
  служба отвечает 409 `team_remote`.
- [ ] **Step 2: SQL**

```sql
ALTER TABLE remote
    ADD COLUMN base uuid,
    ADD COLUMN sync boolean NOT NULL DEFAULT false,
    ADD COLUMN cursor bigint NOT NULL DEFAULT 0 CHECK (cursor >= 0),
    ADD COLUMN cursor_mark uuid,
    ADD COLUMN sync_state text CHECK (sync_state IN ('in_sync', 'offline', 'revoked', 'other_server',
        'history_changed', 'format_newer', 'conflict')),
    ADD COLUMN sync_error text,
    ADD COLUMN synced_at timestamptz;
CREATE UNIQUE INDEX remote_crystal ON remote (crystal) WHERE crystal IS NOT NULL;

CREATE TABLE sync_known (
    remote uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    kind   text NOT NULL CHECK (kind IN ('atom', 'link')),
    ref    uuid NOT NULL,
    PRIMARY KEY (ref)
);
CREATE TABLE sync_outbox (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    remote      uuid NOT NULL REFERENCES remote (id) ON DELETE CASCADE,
    changeset   uuid NOT NULL REFERENCES changeset (id),
    records     uuid[] NOT NULL,
    revisions   uuid[] NOT NULL,
    links       uuid[] NOT NULL,
    state       text NOT NULL CHECK (state IN ('unsent', 'sent', 'accepted', 'rejected')),
    reason      jsonb,
    created_at  timestamptz NOT NULL DEFAULT now(),
    sent_at     timestamptz,
    answered_at timestamptz
);

CREATE FUNCTION amemo_sync_guard() RETURNS trigger LANGUAGE plpgsql AS $$ … $$;
-- BEFORE INSERT OR UPDATE на atom, atom_revision, link, review_item, status_log, folder_log, source:
-- кристалл записи строки → remote с этим crystal есть? нет — пропустить. Режим current_setting('amemo.sync', true):
-- 'apply' — пропустить; 'local' — пропустить, если sync_state <> 'revoked' и запись (и связь при UPDATE) не в
-- sync_known; иначе RAISE 'amemo_sync: …'. Связь: src командный, dst — атом другого кристалла → RAISE всегда.
```

- [ ] **Step 3:** `backup.NO_DATA` + `sync_outbox`, `sync_known` (они — про связь с сервером, которой копия не
  несёт); `problems`: `psycopg.errors.RaiseException` с текстом `amemo_sync:` → 409 `team_remote`.
- [ ] **Step 4:** коммит `feat(sync): guard the local copy of a team crystal against writes past the server`.

### Task 8: Получение изменений клиентом

**Files:** Modify `amemo/sync.py` (`Transport`, `UrlTransport`, `validate`, `apply_batch`, `pull`); Create
`tests/sync_support.py` (`AppTransport`, фикстуры `team_server`, `client_a`, `client_b`, третья схема `pg3`);
Test `tests/test_sync_client.py`, `tests/test_sync_e2e.py`.

- [ ] **Step 1: тесты** — запись участника A на сервере появляется у клиента B с тем же id, автором (uid) и
  историей; порция дважды — без изменений (снимок таблиц); ошибка на середине — ни строк, ни отметки; порция с id
  личной записи — `conflict`, личная запись не тронута; `content_hash` не тот — `conflict`; другой `base` —
  `other_server`; `format` новее — `format_newer`; 401 — `revoked`; `cursor_unknown` — `history_changed`; ключ
  неотправленной записи совпал с пришедшим — ключ-проекция снята, запись цела.
- [ ] **Step 2:** `apply_batch(conn, remote, batch)` — `validate` до транзакции; в транзакции `SET LOCAL
  amemo.sync = 'apply'`, `SELECT … FROM remote WHERE id = … FOR UPDATE`, отметка = `batch.after` (иначе ничего не
  делать), документы по порядку (a), `UPDATE remote SET cursor, cursor_mark, sync_state = 'in_sync', synced_at`.
  Ревизия вставляется теми же шагами, что `records._write_revision` (вынести `records.store_revision(conn, …)`:
  строка ревизии, `verbatim.store`, `_project_atom`, источники, `_refresh`, `search.refresh_record`).
- [ ] **Step 3:** `pull(conn, remote_name, transport)` — `/sync/state` (base, format), затем порции до `more =
  false`; файлы — `fetch_files` после порции: для каждой версии без содержимого в хранилище — `GET
  /sync/objects/{digest}`, сверка sha256, `store.add_version`.
- [ ] **Step 4:** коммит `feat(sync): pull team crystal changes into the local copy in one transaction per batch`.

### Task 9: Отправка неотправленного

**Files:** Modify `amemo/sync.py` (`queue_units`, `push`); Test `tests/test_sync_e2e.py`.

- [ ] **Step 1: тесты** — `test_push_answer_lost_then_resent_is_replayed`, `test_same_push_twice_creates_nothing_new`,
  `test_rejected_record_stays_with_reason_then_fixed_and_resent`, порция пришла раньше ответа на push — единица
  закрывается `accepted` без повторной отправки.
- [ ] **Step 2:** `queue_units` (одна транзакция): неотправленные записи и связи подключённого кристалла, которых нет
  в единице `unsent`/`sent`/`rejected` с той же ревизией, группируются по пакету текущей ревизии → новые единицы
  (`id` — id локального пакета, если он ещё не использован, иначе `uuid7()`); `push`: единицы `unsent`/`sent` по
  порядку создания → `sent` (фиксируется до запроса) → запрос → ответ в одной транзакции: `accepted` → строки
  `sync_known`, `rejected` → причина. Обрыв — единица остаётся `sent`, повтор — тот же id.
- [ ] **Step 3:** коммит `feat(sync): send unsent team records and links with safe retries`.

### Task 10: Запись в командный кристалл через свою службу

**Files:** Modify `amemo/api.py` (`submit`, `review_resolve`), `amemo/sync.py` (`forward`), `amemo/service/http_v1.py`
(передаёт транспорт); Test `tests/test_sync_service.py`.

- [ ] **Step 1: тесты** — новая запись в подключённый кристалл без сети: записана локально, «не отправлено»;
  правка известной записи без сети — 409 `needs_connection`; со связью — уходит на сервер с `base_revision`,
  ответ сервера, копия догоняет; решение пункта командной записи — на сервере; связь командной записи на личную —
  400 до отправки; смешанная пачка (личная и командная правка) — 400.
- [ ] **Step 2:** маршрутизация: пачка с правкой известной записи → `sync.forward(remote, "POST", "/api/v1/submit",
  body)` и `pull`; иначе в подключённый кристалл → `with sync.local_writes(conn)` + `_submit`, затем фоновый обмен.
- [ ] **Step 3:** коммит `feat(sync): route writes to a team crystal through the server or the local queue`.

### Task 11: Включение, выключение, публикация

**Files:** Modify `amemo/sync.py` (`enable`, `disable`, `purge`, `publish`), `amemo/remote.py` (`add` включает
синхронизацию: base из `/sync/state`, строка `crystal` с id сервера); Test `tests/test_sync_e2e.py`.

- [ ] **Step 1: тесты** — выключение с неотправленным — 409 `unsent_records`; с переносом в личный кристалл —
  копия удалена, перенесённые записи в личном кристалле, личная запись со связью на командную цела, командная
  запись-якорь на месте; без `confirm` — 400; `amemo remote remove` копию не удаляет; публикация личной записи —
  она в командном кристалле с тем же id и уходит при обмене; публикация записи со ссылкой на личную без
  `with_links` — 409 со списком цепочки; `with_links` — переносит цепочку, кроме записей о человеке.
- [ ] **Step 2:** `purge(conn, remote)` — одна транзакция: `ALTER TABLE … DISABLE TRIGGER USER` неизменяемых
  таблиц; удаление по атомам кристалла в точках сохранения (нарушение внешнего ключа — атом остаётся якорем);
  пакеты без ссылок; `object_text` без версий; `ENABLE TRIGGER USER`; `remote.sync = false`, `cursor = 0`.
- [ ] **Step 3:** коммит `feat(sync): enable, disable and publish into a team crystal without losing records`.

### Task 12: Служба: поля кристаллов, маршруты, фоновый обмен

**Files:** Modify `amemo/api.py` (`crystal_list`), `amemo/service/http_sync.py`, `amemo/service/app.py`
(`_sync_loop`), контракт и типы; Test `tests/test_sync_service.py`.

- [ ] **Step 1: тесты** — `GET /crystals`: у подключённого `remote: {name, url, role, sync, state, unsent,
  rejected, diverged, synced_at}`; `POST /crystals/{id}/sync` `{action: "now" | "enable" | "disable", confirm,
  move_to}`; `POST /crystals/{id}/publish {refs, with_links}`; фоновый обмен: после сбоя пауза растёт 30 → 60 → …
  → 900 с, после успеха — снова 30; остановка службы ждёт выхода цикла.
- [ ] **Step 2:** `_sync_loop(app)` — в группе задач lifespan вне режима команды: `anyio.to_thread.run_sync(sync.
  exchange_all, pool)`, пауза `next_delay(failures)`, отмена — через cancel scope группы.
- [ ] **Step 3:** коммит `feat(sync): expose sync state on crystals and exchange in the background`.

### Task 13: CLI и документация

**Files:** Modify `amemo/cli/commands/remote.py`, `amemo/cli/commands/crystals.py`, `docs/team-server.md`; Test
`tests/test_team_cli.py`.

- [ ] **Step 1: тесты** — `amemo remote sync NAME` выводит итог обмена; `amemo remote status` — таблица
  состояния, неотправленных, расхождений; `amemo remote sync NAME --off --confirm --move-to CRYSTAL`;
  `amemo crystal publish CRYSTAL REF... [--with-links]`.
- [ ] **Step 2:** коммит `feat(sync): add remote sync, remote status and crystal publish commands`.

### Task 14: Сквозные сбои

**Files:** Test `tests/test_sync_e2e.py` — все строки таблицы (f), которых ещё нет.

- [ ] коммит `test(sync): cover restore, clocks, removal and concurrent writers end to end`.
