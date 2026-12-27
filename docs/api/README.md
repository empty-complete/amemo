# HTTP-контракт amemo v1

`http-v1.openapi.yaml` — контракт между службой amemo (подпроект 4) и веб-интерфейсом (подпроект 5, `web/`).
Спецификация — `docs/superpowers/specs/2026-11-06-amemo-subproject-5-web-ui-design.md`, разд. 6.

- **Реализует** служба: отдаёт контракт по `/api/v1/openapi.json`, её тесты сверяют ответы со схемами.
- **Потребляет** веб-UI: типы генерируются из файла (`cd web && npm run api:types`), CI проверяет свежесть (`npm run api:check`), фикстуры моков проверяются схемами (`web/tests/contract.test.ts`).
- **Менять** — только правкой этого файла в PR, который проходит обе стороны. Линтер: `npx @redocly/cli lint docs/api/http-v1.openapi.yaml --config docs/api/redocly.yaml`.
- **Ошибки** — `application/problem+json` (RFC 9457): `type`, `title`, `status`, `detail`, `code`; отказ проверки — ещё `issues` (`CheckIssue`). 401 — нужен вход, 403 — только чтение, 409 — пункт уже решён, 422 — отказ проверки, 503 — база недоступна.
- **Агент записи** служба берёт из сессии (`person:…`); UI его не передаёт.
- **Вход** — `Authorization: Bearer`, только если служба его потребовала; локальная служба работает без входа. Ключ доступа приложения (`POST /cloud-access/keys`) годится только для `/mcp`: по адресам этого контракта ответ — 403.

## Изменения

- **Часть B веб-интерфейса (чтение).** `ObjectView.cited_by` — массив `ObjectCitation` (запись, версия, место, цитата, итог сверки) вместо подписей; у `ObjectView` — `pages` (из кэша текста, `null`, пока текст не извлекался) и `sheets` (только xlsx/xlsm); путь `GET /objects/{id}/versions/{n}/sheet` (ячейки листа, не больше 10 000, иначе 413); у `RecordView` — `about` и `ancestors` с подписями; фильтр `about` у `GET /records`.
- **Часть C веб-интерфейса (небо).** `GET /graph` возвращает окрестность `ref` или обзор базы без центра. Числовой `limit` для обоих вариантов — от 1 до 1000, по умолчанию 300. Главная без центра запрашивает `GET /graph?limit=all` и получает одним ответом все узлы выбранного обзора, включая изолированные, и рёбра между ними. Данные читаются в одном снимке с обычными правами и таймаутом графа. С `ref` значение `all` даёт 400. У обзора `GraphResult.ref` равен `null`, поле `total` содержит число узлов под фильтром, у `GraphNode` есть `pending` и `degree`.
- **Часть D веб-интерфейса (запись человека).** `GET /templates` (`TemplateView` с формой `FormField[]`, телом и виджетами), `PUT/DELETE /packs/mine/templates/{code}` («Мои виды», `TemplateDraft`), `GET/POST /objects` (поиск и загрузка файла), `GET/POST /tasks` (задачи агентам). `/submit` (`Proposal`, `LinkProposal`) и папки вносит служба (часть 4a).
- **Часть F веб-интерфейса (подборки).** У `POST /bundles/export` — `with_packs` (пакеты, в том числе «Мои виды», едут с подборкой; в библиотеке — `bundle.export(with_packs=True)`) и `title` для отчёта антологии (`amemo.anthology.export`).
- **Часть 4a службы (папки, `null`, массивы).** Пути записи папок: `POST /folders` (201 `Folder`, 409 `folder_exists`, 422 `folder_invalid`), `DELETE /folders/{path}` (204; непустая — 409 `folder_not_empty`), `PATCH /folders/{path}` (`FolderRenamed`); `{path}` — путь целиком в `encodeURIComponent`. `ChangeEvent.type` — ещё `folder` с `from`/`to`; `changes` — массив отличий (`path`, `before`, `after`). Могут быть `null`: `Session.base_name`, `Base.name`, `SearchHit.matches[].source_rank`, `SourceView.verdict`, `ObjectVersionView.digest` и `size` (сайт, переписка), `Backup.created_at`; `ObjectView.original_name` необязателен (страница сайта). `Imported.warnings` и `collisions` — массивы строк. `SearchResult.embedding_coverage` — доля (0–1). У `VocabEntry` описаны `definition` и `family`. Копия контракта — в пакете службы (`amemo/service/http-v1.openapi.yaml`): тест службы сверяет её с этим файлом байт в байт, поэтому правка здесь — вместе с `cp docs/api/http-v1.openapi.yaml amemo/service/`. Описаны поля, которые служба уже отдаёт: времена и `reason` у `ChangeEvent`, `agent` и `created_at` у `LinkView`, `claimed_until` у `ReviewItem`, `retrieved_at` и `format_puid` у `ObjectView`, `page`, `anchor`, `edition`, `checked_at` у `SourceView`, `rule`, `when` и `rank` у `CardField`; служебные хэши тела наружу не уходят. Тест службы сверяет ответы строго — поле вне контракта — расхождение; `Problem` открыт для расширений RFC 9457. Ошибки: 416 `range_not_satisfiable` у файла версии, 503 `store_unavailable` — не подключено хранилище копий; у `/search` и `/similar` по тексту отказ модели — не 503, а `semantic: unavailable` с причиной в `channels.reasons.vector`.
- **Часть 4a службы (очередь, запись).** `POST /review/items/{id}/resolve`: исход — ещё `partial` и `uncertain`, поле `confidence` (0–1) — их даёт модель, которая решает только пункты `semantic`; человек — `confirmed` или `refuted`. `ReviewItemView`: `current` и `proposed` — у `edit` и `imported` (`proposed.changes` — отличия от текущей), `versions` — у `source_changed`. `ReviewStats`: ещё `now`, `days`, `changesets`, `audit` (`verdicts` — итоги сверки источников). `GET /review/stats`: `days` до 36500. Тело `/submit` описано схемами `Proposal` (`target` — `atom` или `entity`; `record_id` — UUID правки или `null`) и `LinkProposal` (поля `LinkPayload` схемы v1: `rel`, `src`, `dst`, `note`, `qualifiers`, `confidence`), с примером. `Submitted.warnings` — предупреждения службы в форме `CheckIssue` (`private_removed`: скрытое в `<private>` вырезано); у 422 `check_rejected` — `issues` (у каждого `ref` — `@имя`, `proposals[i]` или `links[i]` — и `path` поля), `changeset_id` и `warnings`. Тело записи — не больше 1 МиБ (413 `too_large`). Папки создаёт, удаляет и переименовывает только человек (`person:`), модель — 403 `forbidden`; переносить запись (`PATCH /records/{ref}/folder`) вправе и модель.
- **a20, отбор.** Параметр `author` (`/records`, `/search`, `/similar`, `/folders`, `/graph`) и `scope` (`/graph/roles`, `/graph/roles/bridge`) берут одно или несколько значений: `mine`, `agents`, `keeper`, `others`, id автора; прежнее одно значение понимается как раньше. У `/records` — `project`, один или несколько. У `Selection` — `crystals`, `projects`, `authors`, `tags_mode`. `POST /bundles/count` — сколько записей возьмёт экспорт, без файла; о личных записях ответ говорит только владельцу базы. Отказы экспорта: `bundle_empty` и `bundle_blocked` (`blocked`, `records`), с `leave_out: true` мешающие записи остаются дома и названы в `summary.left`; ненайденные файлы — `summary.missing_files` и `missing_names`.
- **a20, «Новое».** `GET /needs` — вопросы, на которые может ответить только этот человек: `items` (закрытый список видов — имена полей `NeedValues`, у каждого свои `values`), `count` для меню, облачные кристаллы с непрочитанным, `failed` — чей первый обмен не прошёл, `done` — сколько сделал Каталист. Слов в ответе нет, их даёт экран. С четырёх вопросов одного рода — одна строка, вопросы в `items`; `late: true` ждёт за «Ещё». `POST /needs/{key}` — `{answer}` → `{undo}`; 409 `already` (с `who`) — решено раньше, `changed` — вопрос уже другой. `POST` и `DELETE /needs/{key}/later`, `POST /needs/{key}/seen`, `POST /needs/answers/{id}/undo` — «Вернуть»: изменённое после ответа остаётся и названо в `skipped` (`changed_since`). `GET /catalyst/done` — что Каталист сделал за 30 дней, `/seen` и `/undo`; на сервере команды выключено. Всё — только человеку, программе 403. На сервере команды участник получает лишь то, что адресовано ему; своя служба приносит эти строки обменом, а ответ отправляет на тот сервер, где вопрос задан. Сервер 0.1.0a19 отвечает на `/needs` 404 — вопросов от него нет.
- **Часть 4a службы (подборки).** `POST /bundles/export` — подборка (`bundle.export`) или антология (`anthology: true`, `amemo.anthology.export`; `title` — заголовок отчёта; `with_packs` у антологии — 400); `summary` — `counts`, имена `packs`, `with_files`, `with_packs`, `selection`; `report` — ссылка на отчёт или `null`. `/download` — zip, `attachment`; `/report` — HTML, `inline`, CSP `sandbox` без скриптов. `/inspect` — multipart с полем `file`, `Origin` обязателен, до 4 ГиБ (413 `too_large`). `/import` — `dry_run` по умолчанию `true`, настоящий импорт — только человек (403 `forbidden`). Подборка и загрузка — того, кто их сделал (токена или агента): чужая — 404, как несуществующая; живут сутки. Отказ библиотеки (`BundleError`) — 422 с её кодом (`bundle_invalid`, если кода нет); путей на диске в сообщениях нет, только имена файлов. Токен только для чтения может экспортировать, посчитать отбор, проверить загрузку и сделать пробный импорт; настоящий импорт с ним — 403 `read_only`. Статика `/ui` в общей службе отдаётся без входа, API — по токену. `VocabEntry.unit` у `/vocab/property` — единица UCUM по умолчанию из словаря или `null`.
- **Часть 4a службы (запуск).** Новые коды problem+json (в контракте — ответ `default`): 408 `body_timeout` — тело записи шло дольше предела (30 с тишины или 120 с целиком); 503 `timeout` — тяжёлый запрос (`/graph`) дольше 15 с; 507 `quota_exceeded` — подборки и загрузки владельца заняли больше `AMEMO_STATE_QUOTA` (по умолчанию 10 ГиБ).
- **Отказы по праву (403).** `forbidden` — действие только для человека: папки создаёт, удаляет и переименовывает `person:`; модель переносит запись только в существующую папку (иначе 404 `folder_not_found`). `review_forbidden` — очередь: модель решает только `semantic` и не свой пакет, пункт вручную ставит человек, захваченный другим пункт не решить. `read_only` — токен без права записи. Ключ тела с меткой `<private>` — 400 (скрытое в имени поля не вырезать); `note` у `resolve` и `enqueue` — после `private.strip`; `report` ответа `/submit` — с метками `proposals[i]`/`links[i]`, как в `records` и 422.
- **Часть 4d службы (формы, свои виды, загрузка, задачи).** Пути части D веба реализованы без правки контракта. Новые коды problem+json: 409 `template_exists` — код своего вида занят пакетом из файла; 409 `template_in_use` — у удаляемого вида есть записи; 422 `template_invalid` — черновик вида не прошёл проверку пакета, неверный код или семья (`issues` в форме `CheckIssue`, `path` — путь в черновике); 409 `object_path_taken` — по пути загрузки лежит другой файл (файл на диске не тронут; тот же файл — 200 с `ObjectView`); 503 `docs_unavailable` — загрузка без папки документов (`AMEMO_DOCS`); 409 `task_closed` — задача уже закрыта или отменена; 409 `task_claimed` — задачу держит другой агент; 422 `bundle_pack_conflict` — свой вид подборки с тем же кодом и другим содержимым (у `dry_run` — в `collisions`). Закрыть не взятую задачу — 400 `bad_request`. `GET /tasks` — от новых к старым, без `state` — только незакрытые (`open`, `claimed`). Загрузка содержимого, которое уже есть у объекта по другому пути, — 200 (новой версии нет); слишком длинное имя — 400. Свои виды правит и удаляет только человек (модель — 403 `forbidden`); загружать файлы и ставить задачи могут человек и модель, токен только для чтения — 403 `read_only`.
- **Часть 4 переделки интерфейса (хранитель).** `GET /chat/providers` — провайдеры агентов (`AgentProvider`: `id`, `name`, `client`, `installed`, `account.state` — `signed_in`, `api_key`, `signed_out`, `missing`, `unknown`; `account.label` — адрес почты или `null`), только для владельца; `?refresh=true` перечитывает состояние входа. `GET /chat/providers/{provider}/models` — модели подключённого провайдера (`ProviderModels`: `source` — `cli`, `api` или `aliases`; `models[]` — `id`, `label`, `exact`); 404 `not_found` — провайдера нет в списке, 409 `executor_missing` или `auth_required` — не установлен или нет входа, 503 `models_unavailable` — провайдер не ответил. `PUT /chat/agents` принимает псевдоним Claude (`claude-code:opus`) и сохраняет точный идентификатор, который вернул один короткий запуск (503 `model_unresolved`, если он не определился). У `ChatAgents` нет `clients`, есть `independent_review`. `MaintenanceStatus`: новое `independent_review`, нет `unsupported_executors`; `MaintenanceExecutor.source` — ещё `keeper` (проверяет сам хранитель). `PUT /maintenance` принимает `independent_review`, менять его может только владелец. `LinkView.review_class` — ещё `reviewed`.

## Link review (machine links)

A model never writes a semantic link directly: `/submit` rejects machine links of the six semantic relations with
`machine_link_requires_review`. A linker run proposes a link between two exact atom revisions, a separate reviewer
run judges it, and the service publishes it when both runs are finished and are two different runs
(`link_review.gate`). By default one keeper does both runs on the same model. Every applied review stores
`independent` — whether the two runs had two different observed exact models (`amemo/maintenance/attest.py`).
When the owner turns on `independent_review` («Проверять другой моделью», `PUT /maintenance`), publication also
requires that independence, as before. Implementation: `amemo/link_review.py`, `amemo/link_review_claims.py`,
migrations `0014_link_review.sql` (tables `link_run`, `link_proposal`, `link_review`, `link_veto`) and
`0028_keeper_review.sql` (`independent`, `independent_review`).

**Proposal.** `rel` is one of `answers`, `refines`, `example_of`, `depends_on`, `contradicts`, `see_also`; each end
is `{ref, revision, quote, start, end}` over `revision_text` of that revision (every language slot of label,
summary, body and description, `<private>` parts removed). The same relation on the same revisions is stored once;
symmetric relations (`contradicts`, `see_also`) are stored with ordered ends.

A link starts in a record of an own crystal. A record of a connected cloud crystal may only be its other end: a
symmetric relation is turned round for that, a directed one that would start there is refused with 409 `cloud_record`.

**States** (`link_proposal.state`):

| State | Meaning |
|---|---|
| `pending` | Waiting for a verdict or for the gate; `pending_reason` says why it waits |
| `published` | Accepted by a review in a separate run on current revisions; `link_id` is the active link |
| `rejected` | The review in a separate run rejected it |
| `countered` | The reviewer replaced it with a counter-proposal (`origin = counter`, `parent_id` points back) |
| `stale` | An end got a new current revision, or the published link was reverted or retired (`pending_reason`: `stale_revision`, `replaced`, …) |
| `withdrawn` | The owner withdrew the relation (`owner_withdrawn`), or the link was not made and is not tried again: it would start in a cloud record (`cloud_record`), the database did not take it (`not_written`), its reason said nothing (`placeholder_reason`) |

`pending_reason` while waiting: `run_incomplete` (a run has no finished runner record), `same_run` (the proposal and
its review came from one run), `reviewer_unavailable` (no review ran), `access_changed` (an end is no longer readable
by the run), `external_link` (the link of another program stands there: no model is asked again while it does). Only
with `independent_review` on: `model_unattested` (a model could not be observed for one run) and `same_model` (both
runs used the same exact model or model family). Verdicts are `accept`, `reject` and `counter`; a verdict is immutable
and takes effect only at the gate. Waiting never creates an owner task.

**Routes.** `GET/POST /link-proposals`, `GET /link-proposals/{id}`, `POST /link-proposals/{id}/resolve`,
`POST /link-proposals/{id}/release`, `POST /link-reviews/claim`, `GET /link-changes` are for the one-run
credentials of linker and reviewer runs (the same operations are the `amemo_link_*` MCP tools).
`POST /links/{id}/withdraw`, `GET /link-vetoes` and `POST /link-vetoes/{id}/restore` are for the owner (`person:`).

**`LinkView.review_class`.** `manual` — a person's link; `accepted` — a machine link published after a review in a
separate run on a different observed model (also every decision made before 0028); `reviewed` — a machine link
published after a review in a separate run on the same or an unconfirmed model; `unknown` — any other machine link
(legacy or imported, without a review record). `accepted` and `reviewed` both count in the graph projection.

**Withdrawal and restore.** Withdrawing retires the active link of that relation between the two permanent atom ids
(whoever wrote it), closes its open and published proposals — and those of `see_also` between the same pair — and
records a veto. While the veto is active no proposal, bundle import or re-index brings the relation back on any
revision. Restoring lifts the veto only; the relation returns after a new proposal and review, or when the owner
writes it by hand.

**Backup.** The four tables are counted in the backup manifest from `0014_link_review.sql`
(`backup.COUNTED_SINCE`), so restore verification compares their row counts like the core tables.
