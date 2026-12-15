# Работа команды: привязка проекта, виды записей, «Новое» — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** агент в привязанном репозитории пишет решения в командный кристалл, а личное — в личный; отклонение от
проекта записывается одной формой и выводит исходную запись из оборота только по решению человека; участник видит,
что сделали без него, а отметка «прочитано» одна на все его устройства.

**Architecture:** пакет `team` (вид `deviation` и его шаблон) рядом с ядром; миграция `0038_team_work.sql`
(`crystal_kinds`, `read_mark`, `remote.news`, индекс `sync_log (ref, seq)`); модули `amemo/team_kinds.py` (список
разрешённых и личных видов, проверка, вывод записи из оборота отклонением), `amemo/news.py` («Новое» и отметка),
`amemo/binding.py` (`.amemo.toml`, привязка, текст правил агенту и сводка); маршруты `GET/PUT
/crystals/{id}/kinds`, `GET /crystals/{id}/news`, `POST /crystals/{id}/read`; инструмент MCP `amemo_news`; параметр
`crystal` у `amemo_submit`, `amemo_search`, `amemo_similar`; CLI `amemo project bind|show`, `amemo news`,
`amemo crystal kinds`; команда плагина `/amemo:news`.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, MCP SDK, pytest; web — только `openapi-typescript`
(новых экранов нет). Спецификация: `docs/superpowers/specs/2026-12-14-amemo-team-work-design.md` (раздел «Спорные
решения» владелец принял). Связанные: crystals, person-identity, team-crystal-service, crystal-sync и их планы.

**Тесты в этом репозитории запускаются только в GitHub Actions.** Шаг «проверить» каждой задачи — `git push` и
`gh pr checks --watch`; висят и не стартуют — закрыть и переоткрыть PR. Номер миграции — 0038: `feat/provider-models`
занял 0037 (`0037_agent_effort.sql`); перед каждым push — `git fetch` и сверка номеров в main и этих ветках.

---

## Решения до задач

### (a) Где читается файл привязки и кем

- **Всё — на устройстве участника.** Хук плагина — инструмент `amemo_hook` своей службы участника (на сервере
  команды он выключен, `access.TOOLS`), прямая установка — команда `amemo hook СОБЫТИЕ` на той же машине. Оба
  зовут `hooks.session_start(conn, cwd, env, …)`; тот зовёт `binding.resolve(conn, hooks.project_root(cwd))` и
  `binding.session_text(...)`. Сервер команды файл не видит и о привязке не знает: он получает только записи в
  командный кристалл (push или `/submit`) с их видами — и проверяет их сам (b–d).
- **Файл `.amemo.toml` — недоверенный вход** (`binding.read`): ищется только в корне git (`hooks.project_root`, тот же
  поиск, что у проекта по имени папки), не по символической ссылке и не за корнем (`resolve()` должен лежать в корне);
  не больше 4 КиБ; TOML; ключи — только `crystal` (UUID кристалла, `crystals.as_id`) и `name` (строка до 80 знаков,
  только для показа, в текст агенту идёт экранированной `hooks._safe`); лишний ключ, другой тип, неверный id —
  привязки нет и строка в `hooks.log`, агенту — ничего про файл (строже: кривой файл не перенаправляет записи).
- **Действует ли привязка** (`binding.resolve` → `Binding(crystal, name, state)`):
  - `bound` — кристалл есть в этой базе, не влит (`retired_at IS NULL`) и человек в нём пишет: личный кристалл этой
    базы — да; подключённый командный (`remote`) — роль `member` или `admin`, связь не `revoked`/`detached`;
  - `read_only` — подключён, но роль `reader` (или связь отозвана): записи — в личный;
  - `missing` — такого кристалла нет: строка спецификации «проект привязан к кристаллу, которого у вас нет».
- **Плагин (служба, `/mcp`):** `amemo_hook` при тексте начала сессии запоминает привязку в памяти процесса
  `Runtime.bind(caller.session, crystal)` — по той же метке сессии MCP, по которой уже запоминаются открытые записи
  (`runtime.opened`): хуки `mcp_tool` и инструменты агента идут одним подключением MCP. `amemo_submit` без `crystal`
  берёт `runtime.bound(caller.session)`; её нет — основной личный (`None`). Запоминается только `bound`.
  При записи привязка проверяется ещё раз (`binding.writable`): роль могли понизить между хуком и записью — тогда
  запись в личный кристалл не идёт молча, а отказ `binding_read_only` с причиной (строже: агент узнаёт об этом).
- **Прямая установка (`amemo hook` + `amemo mcp`):** запомнить привязку негде (хук — отдельный процесс). Текст
  хука говорит передать `crystal="<id>"` в `amemo_submit` для записей проекта; без него запись идёт в личный.
- **Кристалл не подключён / только чтение:** агент получает одну строку (вариант текста `missing`/`read_only`) и
  ничего не запоминается — записи идут в личный кристалл.
- **Явный `crystal` у `amemo_submit` главнее привязки**, но и он проверяется `binding.writable` (запись в
  подключённый кристалл с ролью `reader` — отказ `forbidden` локально, не только на сервере).

### (b) Вид и обязательные поля через шаблоны

- Виды `decision`, `question`, `note` уже есть в ядре (`core/vocab/kind.yaml`), ядро не меняется. Пакет `team`
  (`amemo/packs/team`, версия 1.0.0, `requires: {core: ">=2.0.0"}`) добавляет вид `deviation` (семья `work`) и шаблон
  `deviation`; `packs.discover()` отдаёт `[CORE_PACK, TEAM_PACK, …]`, имя `team` занято как и `core`.
- **Отклонение** (шаблон `deviation@1.0.0`, `extends: [has_label]`, `high_risk: [always]`):
  - «было» — обязательная исходящая связь `supersedes` (`links.required: [{rel: supersedes}]`) к записи или к атому
    документа; проверяет `level1._check_required` (связь в пачке или уже в базе) — замечание `link_required`;
  - «не прошло» — `body` (`required`, `violation`, сообщение «What did not work and why: body»);
  - «решили» — `description` (`required`, `violation`, «What was decided and done: description»);
  - «к чему относится» — `about` (`required`, `violation`).
  `label` и `summary_plain` обязательны у любого атома (`has_label`). Неполное отклонение — пакет отклонён
  (`422 check_rejected` с `issues`), записи нет.
- **Решение и вопрос:** «к чему относится» — обычное поле `about` (не обязательно: спецификация требует обязательности
  только у трёх частей отклонения). Вопрос закрыт, когда есть действующая связь `answers` от решения к нему; поля
  состояния нет — оно выводится, событие «вопрос закрыт» — появление такой связи.

### (c) Разрешённые виды кристалла

- **Хранение:** таблица `crystal_kinds (crystal PK → crystal, allowed text[], personal text[], changed_at,
  changed_by)`. Строки нет — `team_kinds.effective`: у кристалла сервера команды (`meta.team`) и у подключённой копии
  (`remote.crystal`) — умолчание `DEFAULT_ALLOWED = (decision, deviation, question, note)` и `DEFAULT_PERSONAL =
  (person,)`; у личного кристалла — ограничений нет.
- **Кто меняет:** `PUT /crystals/{id}/kinds` `{allowed, personal}` — на сервере администратор (только человек),
  в своём amemo — человек службы для своего кристалла; для подключённой копии запрос уходит на сервер
  (`sync.forward`, ответ сервера, копия получает список следующим обменом и сразу же — из ответа). Каждый код — вид из
  словаря базы (`concept.scheme = 'kind'`, спорное решение 3: администратор выбирает из установленных); `allowed` не
  пуст; `personal` всегда содержит `DEFAULT_PERSONAL` (их убрать нельзя — строже). `GET /crystals/{id}/kinds` —
  администратор (как в спецификации).
- **Доставка участникам — поле `kinds` в `GET /sync/state`** формата `amem.sync/1`: `{"allowed": [...],
  "personal": [...], "changed_at": …}`. Правило версии: добавлено необязательное поле в ответ, документов и их
  порядка нет новых → `format` остаётся `amem.sync/1`; прежний клиент поле не читает и работает как раньше (его
  запись чужого вида отклонит сервер при push — единица `rejected` с причиной, видно в `amemo remote status`); новый
  клиент без поля (прежний сервер) держит умолчание. Клиент пишет строку `crystal_kinds` копии в `sync._state`.
  Классификация (`sync_schema.TABLES`): `crystal_kinds` — `synced`, документ `state.kinds`, колонки
  `crystal/allowed/personal/changed_at` — `synced`, `changed_by` — `local`.
- **Проверка** — в `check.submit` до записи (`team_kinds.check(conn, batch, crystal, agent, report)`, уровень 1):
  новая запись или правка, меняющая вид, в кристалл с ограничением — вид не из `allowed` → `kind_not_allowed`
  (violation, текст называет разрешённые). Правка записи без смены вида — без замечания (иначе сужение списка
  запрещало бы чинить старые записи). Та же функция работает на сервере (push, `/submit`, MCP) и на устройстве
  (`api.submit` в копию без сети): отказ локальный, той же причиной. `sync.publish` (перенос личной записи в
  командный кристалл) проверяет виды тем же правилом до переноса.

### (d) Личные виды

- `DEFAULT_PERSONAL = ("person",)` — «вид записи о человеке» в словаре ядра — это `person`. Список хранится в
  `crystal_kinds.personal` (b), доходит участникам так же; умолчание из него не убирается.
- Проверка в той же `team_kinds.check`: агент модели (`model:…`) пишет в командный кристалл (сервер команды —
  любой его кристалл; устройство — подключённая копия) запись вида из `personal` — новую или правку — →
  `personal_kind` (violation): «records of kind person stay in the personal crystal; a model does not write them
  into a team crystal». На устройстве — до записи в копию; на сервере — в `check.submit` того же push или `/submit`.
  Человек вправе (если вид разрешён).

### (e) «Новое» и отметка

- **Отметка** — `read_mark (crystal, person, seq, at, PK (crystal, person))`. Командный кристалл: строка на сервере,
  `person` — uid участника, `seq` — номер `sync_log`; одна на все устройства (устройства ходят на сервер по своим
  токенам одного человека). Личный кристалл: строка в своей базе, `person` — uid человека службы, `at` — время.
- **События сервера** (`news.server_events`, один снимок REPEATABLE READ): строки `sync_log` с `seq > mark` командного
  кристалла, без повторов по `ref`:
  - `created` — ревизия с `n = 1`, у которой первая строка журнала (`min(seq)` по `ref`) после отметки; вид записи —
    `decision`, `deviation`, `question` (по умолчанию) или любой (`all`);
  - `superseded` — строка `status_log` записи со статусом `superseded`, `changed_at` не раньше самой ранней строки
    журнала этой записи после отметки с запасом в одну секунду (время строки берёт код и бывает чуть раньше начала
    транзакции; номер транзакции не годится — push пишет в точке сохранения). Событие у самой отметки может
    повториться, но не теряется;
  - `divergence` — пункт `review_item` с причиной `divergence`, открытый, первая строка журнала после отметки;
  - `question_closed` — связь `answers` к записи вида `question` от записи `decision`, первая строка журнала после
    отметки, не выведенная;
  - при `all` — ещё `created` любых видов.
  Автор события: `created` и `question_closed` — `changeset.person` и `changeset.agent` пакета; `superseded` —
  `status_log.agent` (человек, принявший отклонение), его uid — `person.agent`; `divergence` — пакет ждущей
  ревизии. **Своё** — uid автора = uid читающего (его модели пишут с его uid — тоже своё); такие события не
  показываются. Автор неизвестен (агент программы) — событие показывается.
- **Что видно:** только записи, которые сейчас в этом кристалле (`atom.crystal`), их текущая подпись; читатель
  сервера читает любую запись командного кристалла (`GET /records/{ref}` — reader), поэтому событие не раскрывает
  больше, чем он может открыть. Записей других кристаллов сервера в «Новом» этого кристалла нет.
- **Тема:** `topic` — полнотекстовый отбор по `search_document` записи (`lang.tsquery`), без журнала поиска.
- **Личные кристаллы:** те же события по своим данным с `at > mark.at` (журнала нет).
- **Отметка двигается только** `POST /crystals/{id}/read` `{"up_to": cursor}` (cursor — из ответа `news`; без него —
  текущий конец), вперёд, никогда назад; только человек (`person=True` в таблице; модель — 403). `GET …/news`,
  `amemo_news`, сводка хука и `GET /crystals` отметку не двигают.
- **Устройство и командный кристалл:** `GET/POST` идут на сервер (`sync.forward`). Сводке хука и счётчику
  `GET /crystals` сеть не нужна: после каждого обмена служба кладёт ответ `GET /crystals/{id}/news?limit=5` в
  `remote.news` (кэш, `{unread, events, cursor, fetched_at}`; прежний сервер без маршрута — `null`). После
  `read` кэш обновляется сразу.
- **Сводка агента:** в привязанном проекте (`bound` или `read_only`) — «Since last time, the crystal "X" has N new:»
  и до пяти строк `- <вид> atm:<id> "<подпись>" by <имя>`; раз за сессию (метка `news-<session>` в
  `AMEMO_STATE/hooks`, рядом с метками напоминаний); новых нет — ничего.

### (f) Роли новых маршрутов и инструментов

| Маршрут / инструмент | Роль | Где проверяется |
|---|---|---|
| `GET /api/v1/crystals/{id}/kinds` | admin (только человек) | Guard → access.decide |
| `PUT /api/v1/crystals/{id}/kinds` | admin (только человек) | Guard → access.decide |
| `GET /api/v1/crystals/{id}/news` | reader | Guard → access.decide |
| `POST /api/v1/crystals/{id}/read` | reader (только человек) | Guard → access.decide |
| `amemo_news` | reader | mcp._Server.call_tool → access.tool_refusal |

Итоги `test_rule_totals`: HTTP reader 47 → 49, admin 27 → 29; MCP reader 13 → 14. `mcp.TOOLS` — 35 (тест
`test_mcp` закреплён). `amemo_news` только читает.

### (g) Отклонение выводит исходную запись из оборота

- Делает это **тот, кто сделал отклонение проверенным** (`verified`), и только в этот момент, в той же транзакции:
  - человек записал отклонение сам (`check._write`, статус `verified`) — статус ставит он;
  - модель записала отклонение — шаблон `high_risk: [always]` даёт `needs_review` и пункт `high_risk`; решать его
    вправе только человек (`review.MODEL_REASONS = {semantic}`); подтверждение (`review._apply` → `verified`) выводит
    исходную запись от имени этого человека. Пока человек не подтвердил — отклонение не принято, исходная запись не
    меняется.
- `team_kinds.supersede(conn, deviation, agent=…, at=…)`: цели — действующие связи `supersedes` из отклонения к
  записям того же кристалла, вид не из семьи `object` (документ не «заменяется» — связь остаётся, статус нет), статус
  не `rejected`/`deprecated`/`superseded`; `records.set_status_locked(..., 'superseded', reason="superseded by
  deviation atm:<id>")`. Связь — та самая «было»; запись не удаляется, цепочка видна в её связях.
- **Модель не выводит из оборота ничего:** правки модели проверенного отклонения — `pending`, их подтверждение
  статуса не меняет (перехода в `verified` нет); связь `supersedes`, добавленная позже к уже принятому отклонению,
  ничего не выводит (строже; известный предел). На устройстве в копии командного кристалла вывод не делается
  (сторож копии и так не дал бы) — его делает сервер при приёме push или решении пункта, копия получает статус
  обменом.

## Отступления и выбранное строже

1. Список разрешённых видов действует на **все** виды, и на виды-объекты (`project`, `document`, …): узлы для «к
   чему относится» в командном кристалле появляются, когда администратор добавит их виды. Строже спецификации,
   которая говорит о видах записей; записано здесь и в `docs/team-server.md`.
2. Список проверяется у новых записей и при смене вида правкой; правка старой записи того же вида проходит.
3. `personal` не может потерять `person`.
4. `GET /crystals/{id}/kinds` — администратор; участники получают список с синхронизацией.
5. Связь `supersedes`, добавленная к уже принятому отклонению, ничего не выводит из оборота.
6. Сводка хука и счётчик командного кристалла на устройстве — из кэша последнего обмена (`remote.news`).
7. Импорт подборки и перенос из других программ (администратор) видов не сверяют — это действия администратора,
   который и задаёт список (известный предел).
8. **Push: связь — в единице своего начала** (найдено при реализации, доработано после проверки, M3). Синхронизация
   отправляла записи и связи одного локального пакета разными единицами, и сервер проверял отклонение без его связи
   `supersedes` (`link_required`). Теперь связь уходит в ту единицу, где запись её начала, если её конец в той же
   единице или уже известен серверу; остальные связи — своими единицами, как прежде. Так отклонение и в пакете больше
   200 записей уходит со своей связью, а связь, которую сервер отвергнет, не отклоняет записи чужой единицы.
9. Описание шаблона `deviation` — короткое: оно показывается в меню выбора вида; кнопка «Настроить виды» в этом меню
   закреплена внизу прокрутки (правка CSS, не новый экран).
10. Запись в подключённый кристалл с ролью `reader` или отозванной связью теперь отказывает в `api.submit`
    (`403 forbidden` с причиной), раньше её останавливал сторож копии (`409 team_remote`); сторож остался страховкой.

## После проверки PR #185 (15 декабря 2026)

Независимая проверка: 3 высоких, 4 средних, 3 низких. По каждой — тест, который падал на прежнем коде, и исправление
отдельным коммитом.

- **H1. Вывод из оборота — один раз, при переходе в `verified`.** Прежде `supersede` звали после каждой пачки
  человека и каждого подтверждённого пункта, поэтому правка принятого отклонения или подтверждение пункта аудита
  выводили и цели связей `supersedes`, добавленных позже (моделью тоже), от имени этого человека, и снова выводили
  запись, которую человек вернул. Теперь: `check._write` — только если статус до пачки не `verified` (`_Plan.before`);
  `review._apply` — только если статус до решения не `verified`; цели — связи, действующие в этот момент (их и видел
  принимающий); запись, которую это отклонение уже выводило (строка `status_log` с его причиной), больше не
  выводится им никогда. Связь, добавленная позже, ничего не выводит: человек меняет статус записи сам.
- **H2. Обновление не сужает виды.** 0038 (`amemo_seed_crystal_kinds`, и `team.init` на базе с записями): кристалл
  сервера команды, в котором уже есть записи, получает список «умолчание + все виды, что в нём есть», с
  `changed_by = amemo-upgrade` и `upgraded_at` (видно администратору в `GET /crystals/{id}/kinds`). Новая запись
  push, созданная на устройстве раньше `upgraded_at` (её id — UUIDv7 со временем), за вид не отклоняется. Копия на
  устройстве, чей сервер списка не прислал (прежний выпуск), по виду не ограничена; правило личных видов для модели
  остаётся (строже, чем «не ограничивать вовсе»: личное не уходит в команду и со старым сервером).
- **H3. Доверие к привязке** (решение владельца). Таблица `project_trust (root, crystal)` своего устройства;
  `amemo project trust` и `amemo project bind` человека подтверждают, `amemo project untrust` отзывает; другой
  кристалл в файле — вопрос заново; агентская личность (`CLAUDECODE`, `CODEX_*`, `AMEMO_AS_MODEL`, `--agent model:`)
  — отказ; инструмента MCP нет. До подтверждения — состояние `untrusted` и строка агенту (текст `UNTRUSTED`).
- **M1.** Привязку помнит только клиент со своей сессией (`Mcp-Session-Id` или процесс `amemo mcp`); клиент без
  неё получает текст прямой установки. Новый текст начала сессии без действующей привязки её забывает. Ответ
  `amemo_submit` называет кристалл новых записей (`crystal`).
- **M2.** Поставляемый пакет `team` уступает пакету установки с именем `team` (AMEMO_PACKS или поставленному
  подборкой) и пакету или своему виду, который уже вводит `deviation` (вид, шаблон или его `applies_to`): он не
  загружается, в журнал — предупреждение.
- **M3.** См. отступление 8.
- **L1.** `amemo news --read` отказывает, пока показано не всё (отметка — до конца).
- **L2.** Отозванная или отключённая связь: кэш `remote.news` очищается, счётчик — `null`, сводки нет (сводка — только
  у `bound`).
- **L3.** Имя кристалла — отдельной строкой данных после правил (`NAMED`), первая строка — только id.

### Известные пределы (итог)

1. **Модель с токеном человека без `X-Amemo-Agent` (M4, прежний предел, шире).** Она действует как человек: пишет
   личные виды в командный кристалл, принимает отклонения (и выводит записи), двигает отметку, с токеном
   администратора меняет списки видов. Привязку она не подтверждает (N2: только приложение под сессией человека). Роль
   токена не превышается. Исправление — токены плагина с моделью-принципалом — вне этой работы.
2. Проверка видов видит только вид: личные сведения в `note` командного кристалла останавливает правило агенту, а не
   проверка.
3. Импорт подборки и перенос (администратор) видов не сверяют.
4. (снято, N1) Льготы по времени записи больше нет.
5. (снято, N2) Ключ доверия — путь, который получил хук; запрос и решение идут по нему, CLI его не выдаёт.
6. Участник, ни разу не отмечавший «прочитано», видит всю историю кристалла как новое; событие смены статуса у самой
   отметки может повториться.

### Правила, которые CI не проверяет

- «Связь, которую сервер отвергнет, не отклоняет записи чужой единицы» (M3): проверено правило раскладки (связь в
  единице начала только при известном конце); отвергнуть связь при известном сервере конце нынешний сервер не даёт
  без подмены ответа — тест строил бы сам себе ответ сервера.
- Свой вид базы (`packs/mine`) с кодом `deviation` (M2): путь тот же, что у пакета пользователя (`reserved` в
  `load_packs`), тест — с пакетом из AMEMO_PACKS; завести свой вид в тесте без службы долго.

## Текст правил агенту (английский, `binding.rules_text`)

```
This project is bound to the amemo crystal "{name}" ({id}).
Rules for amemo records in this project:
1. Decisions, deviations, open questions and notes about the project go to the project crystal.
2. Facts about the user (preferences, habits, personal notes) and anything the user calls "only for me" go to the personal crystal ({personal}).
3. If you did something differently from what the project records say, write a deviation.
4. A project record never links to a personal record. If it needs one, show the user what would have to be published and ask.
5. Never publish personal records yourself.
A deviation is kind deviation: body says what did not work and why, description says what was decided and done, about names what it concerns, and a supersedes link points to the record or document it departs from.
```

и одна строка способа записи: плагин — `amemo_submit writes to the project crystal by default; pass crystal="{personal}" for personal records.`;
прямая установка — `Pass crystal="{id}" to amemo_submit for project records; without it records go to the personal crystal.`
Не подключён — `This project is bound to the amemo crystal {id}, which you do not have. Records go to your personal crystal.`;
только чтение — `This project is bound to the amemo crystal "{name}" ({id}), which you can only read. Records go to your personal crystal.`
Тест сверяет каждую строку дословно (`tests/test_binding.py`).

## Файлы

- Create: `amemo/packs/team/{pack.yaml,vocab/kind.yaml,templates/deviation.yaml}`, `amemo/sql/0038_team_work.sql`,
  `amemo/team_kinds.py`, `amemo/news.py`, `amemo/binding.py`, `amemo/cli/commands/project.py`,
  `amemo/cli/commands/news.py`, `amemo/agents/plugin/commands/news.md`.
- Modify: `amemo/packs.py`, `amemo/check/__init__.py`, `amemo/review.py`, `amemo/api.py`, `amemo/sync.py`,
  `amemo/sync_docs.py`, `amemo/sync_schema.py`, `amemo/service/{access,http_v1,mcp}.py`, `amemo/agents/{hooks,hook_tool}.py`,
  `amemo/cli/commands/{__init__,crystals}.py`, `docs/api/http-v1.openapi.yaml` (+ копия в службе),
  `web/src/api/schema.d.ts`, `docs/team-server.md`, `README.md`, `tests/test_db.py`, `tests/test_mcp.py`,
  `tests/test_team_service.py`, `tests/sync_support.py`.
- Tests: `tests/test_team_kinds.py`, `tests/test_news.py`, `tests/test_binding.py`, `tests/test_team_work_e2e.py`.

## Задачи

Каждая задача: тест сначала, затем код, `git commit -F <файл>` (Conventional Commits, английский), `git push`,
`gh pr checks --watch`.

### Task 1: Пакет `team` и шаблон отклонения

- [ ] Тест `tests/test_team_kinds.py::test_the_team_pack_is_shipped_and_loaded`: `packs.discover()[1].name == "team"`,
  после `db.prepare` есть `concept (kind, deviation)` и `template_active (deviation)`.
- [ ] Тесты `test_a_deviation_without_a_part_is_refused` (по одному без `body`, `description`, `about`, связи
  `supersedes` — `check_rejected` с `field_required`/`link_required`) и `test_a_complete_deviation_is_written`.
- [ ] Код:

```yaml
# amemo/packs/team/pack.yaml
name: team
version: 1.0.0
title: Командный кристалл
description: >-
  Виды записей командного кристалла: отклонение от проекта (deviation) и его шаблон. Решение, открытый вопрос и
  заметка — виды ядра.
license: MIT
requires: {core: ">=2.0.0"}
```

```yaml
# amemo/packs/team/templates/deviation.yaml
code: deviation
version: 1.0.0
target: atom
applies_to: deviation
extends: [has_label]
high_risk: [always]
fields:
  - {path: body, required: true, severity: violation, message: {ru: "…", en: "What did not work and why: body is empty."}}
  - {path: description, required: true, severity: violation, message: {en: "What was decided and done: description is empty."}}
  - {path: about, required: true, severity: violation, message: {en: "What the deviation concerns: about is empty."}}
links:
  required: [{rel: supersedes, severity: violation}]
```

`packs.discover()`: `TEAM_PACK = Path(__file__).with_name("packs") / "team"`, `taken = {"core", "team", …}`.

### Task 2: Миграция 0038 и классификация таблиц

- [ ] `tests/test_db.py::MIGRATIONS` + `0038_team_work.sql`; `test_sync_tables` проходит с новыми строками.
- [ ] SQL:

```sql
CREATE TABLE crystal_kinds (
    crystal    uuid PRIMARY KEY REFERENCES crystal (id) ON DELETE CASCADE,
    allowed    text[] NOT NULL CHECK (cardinality(allowed) BETWEEN 1 AND 200),
    personal   text[] NOT NULL CHECK (cardinality(personal) <= 200),
    changed_at timestamptz NOT NULL DEFAULT now(),
    changed_by text);
CREATE TABLE read_mark (
    crystal uuid NOT NULL REFERENCES crystal (id) ON DELETE CASCADE,
    person  uuid NOT NULL,
    seq     bigint NOT NULL DEFAULT 0 CHECK (seq >= 0),
    at      timestamptz NOT NULL DEFAULT '-infinity',
    PRIMARY KEY (crystal, person));
ALTER TABLE remote ADD COLUMN news jsonb;
CREATE INDEX sync_log_ref ON sync_log (ref, seq);
```

### Task 3: Разрешённые и личные виды, проверка

- [ ] Тесты: `test_a_kind_outside_the_list_is_refused_on_the_server` (`/submit` вида `fact` — 422
  `kind_not_allowed`), `…_on_the_device_offline` (копия, транспорт оборван — `api.submit` отказывает той же причиной),
  `test_a_model_cannot_write_a_person_record_into_a_team_crystal` (сервер `/mcp` и устройство), `test_a_person_may`
  (после разрешения `person`), `test_a_personal_crystal_is_not_restricted`.
- [ ] `amemo/team_kinds.py`: `DEFAULT_ALLOWED`, `DEFAULT_PERSONAL`, `Rules(allowed, personal, team)`,
  `effective(conn, crystal) -> Rules | None`, `check(conn, batch, *, crystal, agent, report)` — вызов из
  `check.submit` после `level1.check`.

### Task 4: Маршруты и CLI видов, доставка синхронизацией

- [ ] Тесты: `GET/PUT /crystals/{id}/kinds` — администратор да, участник 403, модель 403; неизвестный вид — 400;
  без `person` в `personal` — `person` добавлен; участник после обмена получает список (`crystal_kinds` копии), прежний
  клиент (без поля) — обмен идёт; `amemo crystal kinds ID --allow …`.
- [ ] `api.crystal_kinds(conn, id)`, `api.crystal_kinds_set(conn, id, allowed, personal, agent)` (копия —
  `sync.forward`), `sync_docs.state(...)["kinds"]`, `sync._state` пишет строку копии; `access.HTTP` + 2 строки.

### Task 5: Отклонение выводит запись из оборота

- [ ] Тесты: человек пишет отклонение со связью «было» — исходная `superseded`, в `status_log` агент человека;
  модель пишет — `needs_review`, исходная прежняя; человек подтверждает пункт — `superseded`; модель пытается решить
  пункт `high_risk` — `forbidden`; документ (семья `object`) статус не меняет; на устройстве: участник-модель пишет
  отклонение, обмен, человек на сервере подтверждает, обмен — в копии `superseded`.
- [ ] `team_kinds.supersede`; вызовы в `check._write` (новая/изменённая запись вида `deviation` со статусом
  `verified`, не в копии) и `review._apply` (переход в `verified`).

### Task 6: «Новое» на сервере и локально

- [ ] Тесты: событие другого участника видно, своё — нет; модель другого — видно, своя — нет; `news` не двигает
  отметку; `read` двигает, вперёд; два устройства одного человека — одна отметка; тема отбирает; заметка — только с
  `all`; `superseded`, `divergence`, `question_closed`; читатель видит, `read` модели — 403; запись, перенесённая в
  другой кристалл, не видна.
- [ ] `amemo/news.py`: `events(conn, crystal, *, person, all, topic, limit)`, `read(conn, crystal, *, person, up_to)`;
  `api.crystal_news`, `api.crystal_read` (копия — `sync.forward`); маршруты; `GET /crystals` — `unread`;
  `remote.news` после обмена.

### Task 7: Привязка, правила агенту, сводка

- [ ] Тесты `tests/test_binding.py`: точный текст (каждый вариант); недоверенный файл (лишний ключ, большой, ссылка
  наружу, неверный id, не в корне git) — привязки нет; `missing`, `read_only`; сводка не больше пяти строк и раз за
  сессию; `amemo hook SessionStart` и `amemo_hook` дают один текст.
- [ ] `amemo/binding.py`; `hooks.session_start(conn, cwd, env, *, session=None, remembered=False)`.

### Task 8: MCP

- [ ] Тесты через `mcp`: без `crystal` в привязанной сессии — в кристалл проекта; явный `crystal` — в него; без
  привязки — личный; модель и запись `person` в командный — отказ; `amemo_news` не двигает отметку; `TOOLS` — 35.
- [ ] `Runtime.bind/bound`; параметр `crystal` у `amemo_submit`, `amemo_search`, `amemo_similar`; `amemo_news`.

### Task 9: CLI и плагин

- [ ] `amemo project bind CRYSTAL [--name] [--force]` (пишет `.amemo.toml` в корень git, только кристалл этой базы),
  `amemo project show`, `amemo news [CRYSTAL] [--topic] [--all] [--read]`; `/amemo:news [topic]`.

### Task 10: API-типы и документация

- [ ] `docs/api/http-v1.openapi.yaml` (+ копия), `npm run api:types`; `docs/team-server.md`, `README.md`.

## Повторная проверка (15 декабря 2026, на 188853c)

Закрыты H1, H2, M1, M2, L1, L2; частично H3 и M3; новые — по тесту, который падал на прежнем коде, и коммиту.

- **N2 (высокая). Доверие к привязке — только в приложении, человеком под своей сессией.** Модель с оболочкой
  запускала `env -u CLAUDECODE amemo project trust`, а инструкции репозитория могли ей это велеть; проверка, которую
  процесс делает о себе, человека от модели не отличает, ответ терминалу даёт и псевдотерминал. Теперь: хук,
  встретив неподтверждённую привязку, пишет запрос `project_trust` (`pending`; корень — ровно в виде, который получил
  хук: путь клиента через `hostpath`, без `resolve`; кристалл, имя, время). `GET /api/v1/projects` — список ждущих и
  доверенных; `POST /api/v1/projects/decide` (`trust`, `decline`, `withdraw`) — только запрос с cookie человека этого
  запуска (`session.Guard` пишет `cookie_person`), без `X-Amemo-Agent`; на сервере команды оба маршрута выключены
  (`DEV`, итог off +2). Настройки, раздел кристаллов: блок «Проекты» (путь, кристалл, «ждёт вас»; доверять,
  отклонить; отозвать); строка состояния — пункт внимания со щитом и числом ждущих, ведёт туда же; `?settings=storage`
  открывает раздел (ссылка из `amemo project trust --open`). `bind` и `trust` ставят запрос, `trust` говорит, где
  подтвердить; `untrust` отзывает доверие ко всем репозиториям кристалла из файла (отзыв только строже, путь CLI
  может отличаться). Текст агенту `UNTRUSTED` называет приложение. Тесты: ключ в виде WSL-пути службы Windows
  (`hostpath.local(..., windows=True)`), переименованная папка и символическая ссылка, маршрут без cookie, с
  заголовком агента и на сервере команды, CLI без признаков агента ничего не выдаёт. Сцена ui-review `41-projects`.
- **N1 (средняя). Льготы по времени записи нет.** Время id задаёт устройство и подделывается; обновление уже разрешило
  виды, что были в кристалле. Запись вида вне списка, вставшая в очередь до обновления, отклоняется с причиной и
  остаётся у автора (правится, выносится в личный кристалл).
- **N3 (средняя). Связь к записи, стоящей в очереди раньше, — со своим началом.** Отклонение без сети к решению,
  тоже ещё не отправленному, уходило без своей связи `supersedes` и отклонялось. Теперь связь едет со своим началом,
  если её конец — в другой единице этого же обмена или в прежней ещё не принятой; единицы — в порядке очереди
  (`created_at` — свой момент у каждой). Единица, которая ссылается на запись отклонённой единицы, не уходит и хранит
  причину `depends_on_rejected`.
- **N4 (низкая).** `amemo news --read-all` отмечает всё новое, и больше 100 событий.
- **L3 (остаток).** Тексты `READ_ONLY` и `UNTRUSTED` называют кристалл по id; имя — отдельной строкой данных.

Остаётся (низкое, принято): отклонение, прошедшее через `verified` дважды (человек сам снял статус и снова принял),
выводит цели связей, добавленных в промежутке, — это два действия человека; свой вид `deviation` (когда пакет `team`
уступил) выводит из оборота без `high_risk: [always]` — выводит по-прежнему только проверка человеком.

## Третья проверка (15 декабря 2026)

- **P1 (известный предел, рядом с M4).** Служба выдаёт cookie человека любому запросу, который называет себя своей
  страницей (`Sec-Fetch-Site: same-origin`); процесс, работающий от имени пользователя, так получает cookie и
  подтверждает проект. Подтверждение в приложении останавливает агента, который работает через интерфейсы amemo
  (MCP, CLI, хуки), и инструкцию репозитория, которая велит ими воспользоваться; программу, которая нарочно
  изображает браузер, — нет. Выдача cookie только странице (не `/api/v1/session`) лишь подняла бы усилие и сломала бы
  разработку с dev-сервером — не сделана.
- **P2.** Блок «Проекты» показывает путь целиком (с переносами) и время запроса; ждущих не больше 20, старые выпадают;
  отклонённый запрос снова не показывается.
- **P3.** `amemo project untrust` отзывает доверие только к этому репозиторию; `--all` — ко всем репозиториям кристалла.
