# amemo — подпроект 4: служба, CLI и память агентов

Редакция 1 (07.11.2026), с правками по ревью спецификации:
- доверие локальной службе (Host, Origin, cookie человека);
- задача (`activity`) для отметки пользы;
- таблица соответствия контракту;
- правки библиотеки вынесены в часть 4.0;
- хук `Stop` отложен;
- хук не пишет запросы пользователя;
- безопасность раздачи файлов и загрузок.

Продолжение спецификации ядра (подпроект 4 «Сервер и память агентов»), библиотечных подпроектов 2–3c и спецификации веб-интерфейса `2026-11-06-amemo-subproject-5-web-ui-design.md`. Веб-интерфейс уже описал HTTP-контракт `docs/api/http-v1.openapi.yaml`: служба реализует его, а где решает иначе — меняет файл контракта своим PR по согласию с вебом.

Учтены практики:
- **claude-mem:** хуки на события сессии, поиск в три шага, метка `<private>`, один установщик для разных агентов;
- **Graphify:** установщик по матрице платформ с `--project` и чистым `uninstall`, хук «сначала спроси память», честная неоднозначность, журнал запросов, «ничего не уходит наружу без явной настройки».
- **ECC** (affaan-m/ECC, разбор 08.11): «память — непроверенный контекст, а не исполняемая политика», напоминание перед сжатием контекста вместо хука `Stop`, поиск следов секретов при записи как страховка к `<private>` — разд. 6.6.

## Цель

amemo становится программой, которой пользуются, а не только библиотекой. Агенты пишут и читают память через MCP и хуки, человек — через CLI и веб-интерфейс.

Готово, когда:
- служба и CLI ставятся одной командой (`pipx install amemo`);
- они работают с Claude Code и Codex CLI;
- веб-интерфейс подключается к настоящей службе вместо моков.

Состав — пять частей, у каждой своя ветка от `main` и свой PR с автослиянием после зелёной проверки `test`:
- **4.0 — библиотека для службы:**
  - папки (миграция 0008);
  - задача сессии для отметки пользы;
  - список записей и подписи;
  - ссылки по ключу;
  - фильтры и `limit` у рецептов;
  - коды ошибок очереди;
  - семья вида;
  - имя базы.
- **4a — служба и HTTP:**
  - настройки и пул соединений;
  - сессия, вход и защита;
  - `problem+json`;
  - все пути контракта v1;
  - `/ui`;
  - тест сверки с контрактом.
- **4b — CLI и MCP:** команды с кодами выхода, инструменты MCP с поиском в три шага, отметка пользы, `<private>`, журнал запросов.
- **4c — память агентов:**
  - хуки Claude Code;
  - установщик по матрице (Claude Code и Codex CLI, `--project`, `uninstall`);
  - навыки ядра, в том числе смысловой проверяющий;
  - образ и профиль compose;
  - документация.
- **4d — запись человека** (пути части D веба, разд. 6a): формы по шаблонам видов, «Мои виды» в базе, поиск и загрузка объектов, задачи агентам.

Не входит:
- установщик с PostgreSQL внутри для Windows и macOS (отдельная задача поставки);
- облачный режим;
- связь с ssearch (подпроект 6);
- задачи из спецификации веба без данных в библиотеке: `visibility: hidden`, папки объектов-источников, настройки UI через MCP. Их делает тот подпроект, который введёт нужные данные. Конструктор видов (пакет «Мои виды») и загрузка файла-источника через веб — часть 4d (разд. 6a);
- хук конца сессии (`Stop`). По протоколу Claude Code вывод хука `Stop` модель не видит, а ответ «продолжай» добавляет лишний ход каждой задаче. Напоминание записать выводы и отметить помогшее даётся в начале сессии и в навыках.

## Решения

| Вопрос | Решение |
|---|---|
| HTTP | Starlette + uvicorn. Контракт OpenAPI — источник истины, его копия лежит в пакете (`amemo/service/http-v1.openapi.yaml`, тест сверяет её с `docs/api/`), служба отдаёт её по `/api/v1/openapi.json`. FastAPI построил бы свою схему, которая разошлась бы с файлом |
| MCP | Официальный Python SDK `mcp`. Транспорты: stdio (агент запускает `amemo mcp`) и streamable HTTP в службе (`/mcp`) |
| Операции | `amemo/api.py` — операции в форме ответов контракта, без Starlette. Их зовут HTTP, MCP и CLI, поэтому три входа не расходятся. `amemo/service/` — тонкий слой: маршруты, сессия, ошибки |
| Синхронная библиотека в асинхронной службе | Обработчики Starlette синхронные (пул потоков), соединение — из `psycopg_pool` (autocommit) на запрос. Инструменты MCP зовут операции через `anyio.to_thread` с соединением из того же пула; stdio-сервер держит маленький пул (1–2) с переподключением после `OperationalError` |
| Порт | `127.0.0.1:8767` по умолчанию. Наружу — только явным `--host` |
| Человек и модель | Человеком (`person:`) служба считает только браузер со своей cookie сессии, токен `person:` и CLI в обычном терминале. Остальные клиенты — модель (`model:…`): их записи идут через проверку |
| Папки | Метаданные записи, как статус, а не ревизия: столбец `folder`, журнал `folder_log`, реестр `folder` для пустых папок |
| Отметка пользы | Задача (`activity`) вида `session` на сессию MCP. Выдача и отметка пользы — в одной задаче |
| `<private>` | Вырезается до поиска, журнала и записи на любом входе |
| Журнал запросов | Локальный JSONL явных поисков (MCP, CLI, HTTP); отключается `AMEMO_QUERY_LOG=off`. Запросы хука в журнал и в базу не пишутся |
| Хук «сначала amemo» | На запрос пользователя — лексический поиск напрямую в базе (без векторов и без записи выдачи) с бюджетом 1,5 с; при превышении бюджета или любой ошибке хук молча пропускает (fails open) |
| Агенты | Claude Code (MCP, хуки, навыки) и Codex CLI (MCP, блок в `AGENTS.md`, навыки) — глобально или в проект; `uninstall` убирает только своё |

## 1. Часть 4.0 — библиотека для службы

Всё, чего не хватает библиотеке, чтобы служба оставалась тонкой. Один PR, тесты на обеих версиях PostgreSQL.

### 1.1. Папки

**Путь.** Сегменты через `/`. Каждый сегмент:
- непустой после обрезки пробелов;
- без `/`, без управляющих символов и знаков форматирования (категория Cf, кроме ZWNJ и ZWJ — U+200C, U+200D), не `.`, не `..` и не `-`;
- в NFC, не длиннее 100 знаков.

Глубина — до 8 сегментов. Регистр сохраняется, сравнение — как есть (`COLLATE "C"`: и префикс идёт по индексу при любой локали базы). Сегмент `-` запрещён в любом месте: путь `-` в контракте означает «без папки», а папку `-/x` нельзя было бы ни показать, ни удалить. У записи одна папка или ни одной (`NULL`).

**Миграция 0008:**
- `atom.folder` и `entity.folder` — `text COLLATE "C" NULL` с CHECK длины и запрета пустого;
- `folder (path PRIMARY KEY, created_at, created_by)` — реестр, в нём живут пустые папки; `path` — `COLLATE "C"`, `created_by` у четырёх папок новой базы — служебный агент `model:amemo-init`;
- `folder_log (id, target, record_id, folder_from, folder_to, agent, changed_at)` — журнал переносов, неизменяемый, как `status_log`;
- индекс по `folder`.

**Модуль `amemo/folders.py`:**
- `check(path) -> str` — нормализованный путь или `FolderError`;
- `move(conn, ref, folder, *, agent)` — под блокировкой записи меняет столбец, пишет `folder_log`, добавляет путь и его родителей в реестр. Ревизии нет, `content_hash` прежний. Переносить вправе и модель: это порядок, а не утверждение о мире;
- `create(conn, path, *, agent)` — папка в реестре. Если она уже есть — `FolderError` с кодом `exists`;
- `delete(conn, path)` — удаляет только пустую папку без вложенных и без записей, иначе `FolderError` с кодом `not_empty`; несуществующая папка — `not_found`;
- `rename(conn, path, new_path, *, agent)` — переносит папку с вложенными и записями, по строке `folder_log` на запись. Занятый новый путь — `exists`, несуществующая папка — `not_found`, перенос в собственного потомка — `invalid`;
- `tree(conn)` — реестр вместе с путями записей. `count` считается по вложенности: запись в `a/b` учтена и в `a`; убранные, отклонённые и объединённые записи не считаются (0.1.0a20). Ответ: `folders` с `children` (по имени: без учёта регистра, ё как е, при равенстве — как есть), `unfiled`, `total`.

Префикс в SQL проверяется как `folder = %s OR starts_with(folder, %s || '/')`, без `LIKE`. Четыре папки — «Проекты», «Области», «Ресурсы», «Архив» — создаёт `db.prepare` в той же транзакции, где у базы впервые появляется `base_id`. В уже существующей базе миграция их не добавляет. `recipes.what_changed` получает события `folder` (`from`, `to`). Подборки папку не переносят: это порядок одной базы.

### 1.2. Прочее

| Что | Где |
|---|---|
| `records.resolve(conn, ref) -> (target, uuid)` — `atm:`/`ent:` с UUID или ключом; нет такой записи — `RecordNotFound(RecordError)` | `records.py`. `lookup.get`, `what_changed`, `around_entity`, `similar` и `profile.card` принимают ссылку по ключу через неё |
| `lookup.list_records(conn, *, folder, kinds, statuses, tag, about, limit, cursor)` — `about`: `ent:…` (записи о сущности) или `obj:`/UUID объекта (записи, цитирующие объект); неизвестная ссылка — пустой список; — сводки записей (подпись, вид или класс, статус, папка, `about`, теги, время и агент текущей ревизии), курсор по `(recorded_at, id)` и `total` | `lookup.py` |
| `lookup.labels(conn, refs) -> {ref: {label, kind | entity_class, status}}` одним запросом | `lookup.py` |
| `lookup.object_view(conn, object_id)` — объект, версии, отметка строкой (`status`), `cited_by` (источники текущих ревизий), `pages` (число страниц из кэша текста или `null`), `sheets` (листы xlsx/xlsm или `null`) | `lookup.py`, по договорённости с вебом |
| `objects.sheet(conn, store, object_id, n, name, cell_range)` — ячейки листа xlsx в нотации A1, до 10 000 ячеек (иначе `ObjectError` с кодом `too_large`) | `objects.py` / `extract.py` |
| Фильтры поиска `kind` и `entity_class` принимают несколько значений | `search.py`, `recipes.py` |
| `log: bool = True` у `exact_fact` и `similar`. При `False` выдача не пишется в `retrieval`, `retrieval_id` равен `null` | `recipes.py` |
| `what_changed(…, limit, who)` — `who`: `person`, `model` или `all`; у событий ревизий и связей — `agent` | `recipes.py` |
| `usefulness.session_activity(conn, label) -> uuid` — задача вида `session` с меткой (например `mcp:<id процесса и время>`); та же метка — та же задача | `usefulness.py` |
| `ReviewError.code`: `closed` (с `by` и `at`), `forbidden`, `bad_outcome`, `stale`, `claimed` | `review.py` |
| `Concept.family` (`source` / `work`) у понятий вида; ядро 1.3.0 размечает свои виды: `source` — fact, parameter, term, requirement; `work` — decision, lesson, method, question, note. Вид без `family` считается `work`. Доменные пакеты размечают свои виды (`norm`, `formula` — `source`) | схема, `model_v1`, ядро |
| Имя базы: ключ `base_name` в `meta`, `db.set_base_name(conn, name)` | `db.py` |
| `backup.backups` отдаёт `created_at` и размер из манифеста | `backup.py` |

## 2. Настройки и запуск

Порядок источников: явный аргумент → окружение → `amemo.toml` (`$AMEMO_CONFIG`, затем `~/.config/amemo/amemo.toml`). Ключи `amemo.toml` — имена настроек без `AMEMO_` строчными (`dsn`, `data`, …, `ui_origins` и `allowed_hosts` — списки, `query_log`, `state_quota`, `ocr`, `ocr_data`,
`ocr_languages` — список); неизвестный ключ — ошибка, а не тихо пропущенная опечатка. Относительный путь в `amemo.toml` считается от папки файла. При запуске служба выполняет `db.prepare` (миграции, словари, `base_id`).

| Настройка | Окружение | По умолчанию |
|---|---|---|
| База | `AMEMO_DSN` | — (обязательна) |
| Хранилище копий | `AMEMO_DATA` | `~/.local/share/amemo/objects` |
| Папка документов | `AMEMO_DOCS` | — без неё источник с `path` получает замечание `source_unresolved` («папка документов не настроена») |
| Состояние службы (загрузки, подборки, журнал) | `AMEMO_STATE` | `~/.local/state/amemo` |
| Каталог бэкапов | `AMEMO_BACKUPS` | `AMEMO_STATE/backups` |
| Адрес службы | `AMEMO_HOST`, `AMEMO_PORT` | `127.0.0.1`, `8767`. `AMEMO_HOST` — IPv4, IPv6 (в скобках или без) или имя хоста, без порта и схемы; иное — ошибка настройки |
| Человек локальной службы | `AMEMO_AGENT` | `person:` + имя пользователя ОС, приведённое к шаблону агента |
| Модель для клиентов без cookie и токена | `AMEMO_MODEL_AGENT` | `model:local` |
| Разрешённые источники интерфейса (dev-сервер веба) | `AMEMO_UI_ORIGINS` | — пусто |
| Имена службы в `Host` сверх локальных и адреса привязки | `AMEMO_ALLOWED_HOSTS` | — пусто; список имён или адресов без порта (порт в `Host` любой). Нужен при `--host 0.0.0.0`: адрес «на всех интерфейсах» — не имя, и без списка служба отвечает только на `127.0.0.1`, `localhost`, `[::1]`. В compose — имя службы: `AMEMO_ALLOWED_HOSTS=amemo` принимает `Host: amemo:8767` |
| Токены общей службы | `AMEMO_TOKENS` | — файл; если задан, без токена — 401 |
| Журнал запросов | `AMEMO_QUERY_LOG` | `AMEMO_STATE/queries.jsonl`; `off` — выключен |
| Предел места подборок и загрузок одного владельца | `AMEMO_STATE_QUOTA` | `10G` (10 ГиБ); целое число байт или с единицей `K`, `M`, `G`, `T` (двоичные) |
| Распознавание сканов PDF (разд. 5.3) | `AMEMO_OCR` | — не задано: `tesseract`, если языковые данные найдены, иначе `none`. `none` — не распознавать; `cloud` зарезервирован и пока — ошибка настройки «ещё не поддерживается» |
| Языковые данные Tesseract | `AMEMO_OCR_DATA` | `~/.local/share/amemo/tessdata` (рядом с хранилищем копий); сверх неё — системный Tesseract (`TESSDATA_PREFIX`, пакет ОС) |
| Языки OCR | `AMEMO_OCR_LANGUAGES` | `rus`, `eng`; коды tessdata `[a-z_]{3,}`, в окружении — через `+`, запятую или пробел |

`amemo init` подготавливает базу (`db.prepare`) и хранилище. `amemo serve` запускает службу; до CLI (часть 4b) — `python -m amemo.service [--host H] [--port P] [--no-auth]`, обе зовут `amemo.service.serve(settings, no_auth=…)` (uvicorn).
- **Проверка открытости перед запуском.** Адрес не loopback (`0.0.0.0`, адрес сети, имя, кроме `localhost`) без `AMEMO_TOKENS` и без `--no-auth` — отказ с объяснением, код 2: локальная служба считает любой запрос без cookie моделью с правом записи, и в сети это запись для всех. `--no-auth` снимает отказ (закрытая сеть, compose) и печатает громкое предупреждение; с `AMEMO_TOKENS` `--no-auth` ничего не меняет. Неверная настройка (адрес с портом, нет `AMEMO_DSN`) — тоже код 2.
- **Таймауты.** Тело записи и загрузки: следующий кусок служба ждёт не дольше 30 с, JSON-тело целиком — не дольше 120 с (загрузку подборки — только 30 с тишины: большой файл законно идёт долго); дальше — 408 `body_timeout` с `Connection: close`. Тяжёлые чтения — `/graph` (обзор неба и окрестность) — идут в транзакции с `SET LOCAL statement_timeout = 15 s`: превышение база обрывает сама, ответ — 503 `timeout`, соединение возвращается в пул без следа настройки. Значения — константы службы (`BODY_IDLE`, `BODY_TOTAL`, `HEAVY_TIMEOUT_MS` в `amemo/service/http_v1.py`); настройками станут, когда понадобится. Готовый PostgreSQL с pgvector пользователь поднимает сам или через `docker compose` из репозитория. Своя установка PostgreSQL в amemo не входит.

## 3. Служба и HTTP v1

### 3.1. Кто пишет: сессия и защита

**Защита запросов** — для каждого запроса, в любом режиме:
- `Host` — один из разрешённых: `127.0.0.1`, `localhost`, `[::1]`, адрес из `--host` и имена `AMEMO_ALLOWED_HOSTS` (порт в `Host` любой). Чужой `Host` (DNS rebinding) — 421;
- `Origin`, если пришёл, — тот же источник, что и служба, или один из `AMEMO_UI_ORIGINS`. Чужой — 403. Запасная проверка: запрос без `Origin`, но с `Sec-Fetch-Site: cross-site` или `same-site` — тоже 403, у любой записи и у любого `/api/v1/…`, кроме `/health` (иначе `<img>` с чужой страницы писал бы поиски в журнал выдачи и засорял полезность);
- запись (`POST`, `PUT`, `PATCH`, `DELETE`) с телом принимает только `application/json`. Запись без тела (`DELETE /folders/{path}`) проверять нечего: межсайтовый запрос из браузера всё равно несёт `Origin` и упирается в проверку выше. Исключение — `/bundles/inspect` (multipart), для него `Origin` обязателен;
- у `/mcp` — те же проверки через `Guard` службы (он стоит перед менеджером сессий SDK, имена сравнивает без учёта регистра). Своя защита SDK (`TransportSecuritySettings`, DNS rebinding) выключена: вторая проверка с другими правилами только расходилась бы с первой.

**Локальная служба** (без `AMEMO_TOKENS`):
- **Браузер.** Интерфейс получает cookie `amemo_session`: `HttpOnly`, `SameSite=Strict`, `Path=/`, случайная на каждый запуск службы. Её выдаёт `/ui/index.html` и `GET /api/v1/session`, если запрос пришёл со своей страницы (`Sec-Fetch-Site: same-origin`) или с разрешённого источника `AMEMO_UI_ORIGINS`. По умолчанию список пуст; при разработке там dev-сервер веба, например `http://127.0.0.1:5173`. Запрос с cookie — человек `AMEMO_AGENT`, `can_write: true`; запрос, которому cookie выдаётся, — тоже: интерфейс узнаёт о человеке из первого же ответа `/session`. Межсайтовые запросы браузер отправляет без такой cookie, поэтому подделать запрос с чужой страницы нельзя. Окно, открытое до перезапуска службы, присылает прежнюю cookie: запись — `403 session_old`, ничего не записано; чтение — как без cookie, с заголовком `X-Amemo-Session: old`. Страница берёт новую cookie у `GET /api/v1/session` и повторяет запрос один раз (0.1.0a20).
- **Прочие клиенты** — запрос без cookie (`curl`, скрипт, агент). Это модель `AMEMO_MODEL_AGENT`, `can_write: true`: всё записанное идёт через проверку.
- **`/mcp`** — всегда модель. Агента задаёт заголовок `X-Amemo-Agent: model:<имя>`, который пишет установщик; иначе `AMEMO_MODEL_AGENT`. Значение не `model:` отвергается.

**Общая служба** (`AMEMO_TOKENS`):
- файл `amemo-tokens.toml` с правами 0600 хранит строки `[[token]] hash = "sha256:…", agent = "person:anna" | "model:…", write = true` (без `write` — только чтение). Файл, в который могут писать другие пользователи, и файл чужого владельца (не пользователь службы и не root) служба не принимает: туда можно вписать свой токен; читаемый другими — предупреждение. Права и владелец проверяются по уже открытому файлу (`fstat`);
- токен — 32 случайных байта, его выдаёт `amemo token create --agent … [--read-only]` и показывает один раз;
- без токена — 401; токен без права записи — 403 на запись; cookie браузера в этом режиме не выдаётся. `/health` и статика интерфейса (`/`, `/ui`, `/ui/…`) отвечают без входа; API — по токену. Токен только для чтения может `POST /bundles/export`, `/bundles/count`, `/bundles/inspect` и пробный `/bundles/import` (`dry_run: true`); настоящий импорт — 403 `read_only`.

**`GET /session`** отвечает: агент, `base`, `base_name`, `amem_version`, `semantic` (есть ли активная модель и провайдер), `can_write`.

**Остаточный риск.** Процесс под учётной записью пользователя (в том числе агент с доступом к shell) видит DSN базы и может писать в неё напрямую или нарочно получить cookie человека, подделав заголовки браузера. Cookie отличает человека от случайной записи модели, а не от злонамеренного локального процесса. Служба этого не меняет. CLI помечает такие записи моделью, если узнаёт окружение агента (разд. 5).

Права решения в очереди проверяет библиотека: человек решает всё, модель — только `semantic`. Пункт вручную (`enqueue`) ставит только человек. Структуру папок (создать, удалить, переименовать) меняет только человек — у модели 403 `forbidden`; переносить запись в папку вправе и модель (разд. 1.1). Тело записи (JSON) — до 1 МиБ: служба читает его потоком и обрывает на пределе (413 `too_large`), не доверяя `Content-Length`, — `<private>` и проверки идут по всему тексту.

### 3.2. Ошибки

Исключение переводится в `application/problem+json`. Обработчики идут от частного к общему: все исключения библиотеки — наследники `ValueError`. Служба сама проверяет параметры запроса по контракту (пределы, перечисления) до вызова библиотеки, поэтому голый `ValueError` библиотеки — редкость; он всё равно отвечает 400, а не 500.

| Исключение | Статус | `code` |
|---|---|---|
| `Submitted.state == "rejected"` | 422 | `check_rejected`; `issues` — замечания в форме `CheckIssue` |
| `RecordNotFound`, объекта нет, пункта нет | 404 | `not_found` |
| `ReviewError(code=closed)` | 409 | `review_closed`; в `detail` — кто и когда решил |
| `ReviewError(code=forbidden \| claimed)` | 403 | `review_forbidden` |
| `ReviewError(code=stale \| bad_outcome)` | 400 | `review_bad` |
| `ReviewError(code=not_found)` | 404 | `not_found` |
| `ReviewError(code=invalid)` | 400 | `review_bad` |
| `FolderError(exists \| not_empty)` | 409 | `folder_exists` / `folder_not_empty` |
| `FolderError(not_found)` | 404 | `folder_not_found` |
| `FolderError` прочее | 422 | `folder_invalid` |
| `MineError(exists)` — код своего вида занят пакетом из файла, видом из коробки или другим видом кристалла | 409 | `template_exists` |
| `MineError(in_use)` — у удаляемого вида есть записи | 409 | `template_in_use` |
| `MineError(changed)` — вид изменили после того, как его прочитали (`stamp`) | 409 | `kind_changed` |
| `MineError(ontology_changed)` — в кристалл долго пишутся записи: вид не сохранён, подборка со своим видом не принята | 409 | `ontology_changed` |
| `CrystalError(kind_missing)` — в кристалле нет вида переносимых записей | 409 | `kind_missing` и поля `crystal`, `kind`, `kind_label`, `own` |
| `MineError(invalid)` — черновик не проходит проверку пакета, неверный код или семья | 422 | `template_invalid`; `issues` — в форме `CheckIssue`, `path` — путь в черновике |
| По пути загрузки лежит другой файл (другой digest) | 409 | `object_path_taken` |
| Загрузка без папки документов (`AMEMO_DOCS` не задан или недоступен) | 503 | `docs_unavailable` |
| `TaskError(not_found)` | 404 | `not_found` |
| `TaskError(closed \| claimed)` | 409 | `task_closed` / `task_claimed` |
| `TaskError(forbidden)` | 403 | `forbidden` |
| `BundleError` | 422 | `code` ошибки (`bundle_pack_missing`, …) |
| `ObjectError(code=too_large)` | 413 | `too_large` |
| `ObjectError(code=not_found)` | 404 | `not_found` |
| `ObjectError(code=invalid)` | 400 | `bad_request` |
| `ObjectError(code=too_long)` — имя файла длиннее, чем берёт диск | 400 | `too_long` |
| `ObjectError(code=not_readable)` — файл на месте, но не читается | 422 | `not_readable` |
| `BadRequest`, `RecordError` с `code` — предел, до которого доходит человек на экране | 400 | `code` ошибки (`too_long`, `too_many_chosen`, `key_taken`, …) |
| `names.NotPlain` | 400 | `hidden_character`; номер знака — только в журнале службы |
| `RecordNotFound`, `BaseNameError`, `VocabError` — по классу (у них нет `code`) | 404 / 400 / 400 | `not_found` / `bad_request` |
| `CheckError`, `RecordError` без `code`, `ObjectError`, `db.BaseNameError`, `vocab.VocabError`, ошибка разбора запроса | 400 | `bad_request` |
| `EmbeddingError` (нет модели, провайдер запроса не совпал с базой) | 503 | `semantic_unavailable`. У `/search` и `/similar` по тексту — не ошибка: рецепт зовётся с `on_semantic_error="skip"`, смысловой канал пропускается (`semantic: unavailable`, `channels.reasons.vector` — `provider_mismatch`, `fastembed_missing`, `embedding_failed`, `backend_unknown`), марки и полнотекстовый канал отвечают |
| `CanonError`, `PackError` | 400 | `bad_request` |
| Прочий `ValueError` — последняя ступень перед 500 (так библиотека отвечает на неверный ввод: `limit`, неизвестный вид) | 400 | `bad_request`; в `detail` — сообщение библиотеки |
| Нет входа / только чтение | 401 / 403 | `auth_required` / `read_only` |
| Модель там, где пишет только человек (папки: создать, удалить, переименовать) | 403 | `forbidden` |
| Тело записи больше 1 МиБ | 413 | `too_large` |
| Тело не приходит: 30 с без новых байт или JSON-тело дольше 120 с | 408 | `body_timeout` |
| Тяжёлый запрос (`/graph`) дольше `statement_timeout` (`psycopg.errors.QueryCanceled` — раньше `OperationalError`) | 503 | `timeout` |
| Подборки и загрузки владельца сверх `AMEMO_STATE_QUOTA` (`api.QuotaExceeded`) | 507 | `quota_exceeded` |
| Чужой `Host` / `Origin` | 421 / 403 | `bad_host` / `bad_origin` |
| Запись не в `application/json` | 415 | `unsupported_media_type` |
| База недоступна (`psycopg.OperationalError`) | 503 | `db_unavailable` |
| Значение, которое база не принимает (`psycopg.DataError`: знак NUL, число вне `integer`) | 400 | `bad_request`; текста ошибки базы в ответе нет. Операции `amemo/api.py` отвергают NUL в строковых параметрах сами |
| Хранилище копий без корня OCFL (том данных не подключён) | 503 | `store_unavailable` |
| Копии версии нет в хранилище при живом корне (удалена, ссылка за пределы папки объекта) | 404 | `not_found` с подсказкой; путь — предупреждением в журнал службы |
| Неверный `Range` / диапазон вне файла | 400 / 416 | `bad_request` / `range_not_satisfiable` (с `Content-Range: bytes */<размер>`) |
| Прочее | 500 | `internal`; подробности — в журнал службы, не в ответ |

### 3.3. Соответствие контракту

Служба берёт выдачу библиотеки и подгоняет её под контракт. Где выдача библиотеки естественнее, правится контракт — это делает PR части 4a по согласию с вебом.

| Схема контракта | Откуда | Правка контракта |
|---|---|---|
| `Session` | разд. 3.1; `semantic` — `recipes.availability` | `base_name` может быть `null` (имя базе не давали) |
| `SearchHit` | выдача `exact_fact` и `similar` + `kind`, `entity_class`, `about` из `lookup.labels` и текущей ревизии; `label` — русская подпись строкой | `matches[].source_rank` может быть `null` (у каналов кода ранга нет); `SearchResult.embedding_coverage` — доля (0–1) покрытия активной модели, а не объект библиотеки; с a20 — только с `coverage=1`, иначе `null` |
| `RecordSummary`, `RecordList` | `lookup.list_records` | фильтр `about` у `GET /records` |
| `FolderTree`, `Folder` | `folders.tree` | пути `POST /folders` (201 `Folder`), `DELETE /folders/{path}` (204), `PATCH /folders/{path}` (`FolderRenamed`: `from`, `to`, `folders`, `records`) — по договорённости с вебом; `{path}` — путь целиком в `encodeURIComponent` |
| `RecordView`, `SourceView` | `lookup.get`, `revisions_sources`, объекты, `review.items`, `usefulness.score`. У записи, чьи ревизии все отклонены, — последняя ревизия (как в списке записей), а не 404; `ancestors` — цепочка `part_of` от корня (у нескольких родителей — первый по id); `SourceView.object` — голый UUID объекта, как `ObjectView.id` | `SourceView.verdict` может быть `null` (источник не сверялся) |
| `LinkView` | `lookup.links` + `lookup.labels` | — |
| `ChangeEvent`, `ChangesResult` | `what_changed` + `lookup.labels`; у событий связи `ref` — запись истории (по базе — начало связи); служебные хэши тела (`content_hash`, `previous_content_hash`) наружу не отдаются | `changes` — массив (как в библиотеке); тип `folder` с `from`/`to`; времена и поля событий (`recorded_at`, `valid_from`/`valid_to`, `reviewed_at`/`reviewed_by`, `changed_at`, `reason`, `created_at`, `retired_at`) описаны |
| `Card`, `CardField` | `profile.card`; `ancestors` — служба сворачивает карточки предков в `RefLabel` (от корня); `entity.label`, `ask`, `hint`, `when` — строкой (ru) из `LangString`; `label` поля — подпись величины из словаря `property` | — |
| `GraphResult`, `GraphNode` | с `ref` — `around_entity(limit=…)`, без `ref` — `recipes.overview(limit=…, project=…)` (небо на главной), + `lookup.labels` + `family` вида. `limit` — 1–1000, по умолчанию 300: обход останавливается на пределе (ближние раньше дальних), обзор — отбор в три шага, чтобы в небе были линии, а не одни хабы: хабы — `limit // 4` узлов (не меньше одного) с наибольшим `degree`, затем их соседи по текущим рёбрам по `degree`, оставшиеся места — прочие узлы по `degree`; при равенстве — новые первыми (время создания записи, id); статусы и `project` — во всех шагах; выдача — по `degree`, рёбра только между вернувшимися. `total` — узлов без предела (у окрестности за пределом обход досчитывает только ссылки соседей), `truncated` — `total > limit`. `degree` — все текущие связи узла во всей базе, в том числе к узлам вне фильтра статусов и вне выдачи (может быть больше числа видимых линий; действующие `link` и поля `about`/`derived_from` текущих ревизий, в обе стороны), одним агрегатом на ответ; `pending` — открытый пункт очереди (`queued`, `claimed`). `project` (`ent:<UUID или ключ>`) — атомы со статусом из фильтра и `scope.project` текущей ревизии и сущности, связанные с ними текущим ребром; нет такой сущности — 404, ссылка на атом — 400; с `ref` проверяется, но окрестность не сужает (как и `depth` без `ref`). `rels` в обзоре — фильтр рёбер выдачи, на выбор узлов и `degree` не влияет. Проект ищется по индексу `atom_revision_project` (миграция 0010) | по договорённости с вебом (их PR): `ref` необязателен, `GraphResult.ref` — `[string, null]`, `total`; у `GraphNode` — `pending`, `degree`; параметры `limit`, `project` |
| `ObjectView`, `ObjectVersionView` | `lookup.object_view` (поля `cited_by`, `pages`, `sheets`, `status` — по договорённости с вебом, его PR) | `original_name` может отсутствовать (страница сайта); `digest` и `size` — `null` у сайта и переписки |
| `ReviewItem`, `ReviewItemView` | `review.items`, `review.item` + `lookup.labels`; у `edit` и `imported` — текущая ревизия записи и ревизия пункта с отличиями (`recipes.diff`), у `source_changed` — версии из `details` | `current`, `proposed`, `versions` описаны; у `resolve` — исходы модели (`partial`, `uncertain`) и `confidence` |
| `ReviewStats` | `review.stats`; итоги сверки источников (`sources` библиотеки) — `verdicts` | `now`, `days`, `changesets`, `audit` описаны; `days` — до 36500 |
| `Submitted` | `check.submit` с `on_semantic_error="skip"` (отказ модели эмбеддингов ослабляет уровень 4, а не валит запись). Тело запроса: `proposals: [{target, payload, record_id?}]`; поле агента в теле не читается; строки тел и `reason` — после `private.strip` | тело — схемы `Proposal` (`target` — `atom` или `entity`, `record_id` — UUID или `null`) и `LinkProposal` (поля `LinkPayload`), с примером; `warnings` — `CheckIssue` (`private_removed`); у 422 — ещё `changeset_id` и `warnings` |
| `CheckIssue` | служба превращает `where` («`@a: sources[0].quote`») в `ref` (`@a`) и `path` (`sources[0].quote`); у замечания о записи целиком `path` — пустая строка; метка `items[i]` проверки — `proposals[i]`, номер в теле `/submit` (так же — `label` в `records` и `queued` и `ref` предупреждений) | `ref` и `path` описаны |
| `VocabEntry` | `concept` по схеме: код, подписи `ru`/`en`, определение, `family` | `definition` (`LangString` или `null`) и `family` (у видов) описаны в схеме |
| `Base` | `meta` (`base_id`, `base_name`), `pack` (последняя загруженная версия каждого), счётчики `atoms`, `entities`, `objects`, `links` и открытых пунктов | `name` может быть `null` |
| `Backup` | `backup.backups`: имя, время, размер; пути наружу не отдаются | `created_at` может быть `null` (время не прочесть ни из манифеста, ни из имени) |
| `Selection`, `Imported` | `bundle.Selection`, `bundle.import_` | `Imported.warnings` и `collisions` — массивы строк (как в библиотеке) |

Параметры запроса `amemo/api.py` разбирает одинаково для HTTP, MCP и CLI: пустой список фильтра (`kind`, `status`, `entity_class`, `rels`, в строке запроса — и `?status=`) — «без фильтра», как отсутствующий параметр; пустой `range` листа — окно по умолчанию библиотеки; пределы и перечисления — по контракту, до вызова библиотеки (400 `bad_request`).

Тест сверки:
- ответ каждого пути контракта проверяется по схеме ответа из файла контракта (jsonschema, OpenAPI 3.1 = JSON Schema 2020-12) строго: у схем со списком `properties` лишние поля запрещены (кроме `Problem` — расширения RFC 9457), открытые объекты без `properties` (`payload`, `details`, `summary`, `channels`) остаются открытыми;
- отдельный тест (`tests/test_service_contract.py`) проверяет, что все пути и методы контракта реализованы маршрутами и что служба не отвечает на пути вне контракта. Исключения — `/api/v1/openapi.json`, `/health`, `/mcp` (часть 4b), `/`, `/ui`, `/ui/…`, `/run/…`. Пути части D веба (`/templates`, `/packs/mine/templates/{code}`, `GET`/`POST /objects`, `/tasks`) — в списке «будет в 4d» того же теста; тест следит, чтобы сделанный путь из списка убрали.

### 3.4. Файлы, загрузки и `/ui`

- **Файл версии** (`/objects/{id}/versions/{n}/content`) — копия из хранилища с поддержкой `Range` (206).
  - Типы из белого списка (`application/pdf`, `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `text/plain`) отдаются как есть, остальные — `application/octet-stream` с `Content-Disposition: attachment`.
  - Всегда `X-Content-Type-Options: nosniff` и `Content-Security-Policy: sandbox`.
- **Отчёт антологии** (`/bundles/{id}/report`) — HTML с `Content-Disposition: inline` (открывается в новой вкладке), `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:` (без `allow-scripts` — документ без своего источника) и `nosniff`. Zip подборки (`/download`) — `attachment` с безопасным именем (заголовок антологии без опасных знаков, иначе `amemo-<id>.zip`; не ASCII — `filename*`).
- **Подборки и загрузки.**
  - Id — UUIDv7, по ним ищутся только файлы в своих папках `AMEMO_STATE/bundles/<id>/` и `AMEMO_STATE/uploads/<id>/`; `meta.json` (владелец, время, имя файла) пишется последним — недописанная папка не видна.
  - Подборка и загрузка принадлежат тому, кто их сделал: токену в общей службе, агенту запроса в локальной. Чужая — 404, как несуществующая.
  - Срок хранения — 24 часа. Старше — удаляется при запуске службы и раз в час (фоновая задача lifespan); обращение к просроченной удаляет её сразу и отвечает 404.
  - Размер загрузки (`/bundles/inspect`) считается потоково при записи на диск. Предел — 4 ГиБ (`bundle.MAX_UNPACKED`), иначе 413.
  - Предел места — `AMEMO_STATE_QUOTA` (10 ГиБ) на владельца: его живые подборки и загрузки (`bundles/` и `uploads/`, распакованные) вместе (`api.state_usage`). Экспорт, после которого занятое превысило бы предел, удаляется; загрузка обрывается, как только файл перерос остаток, а распакованная сверх остатка — удаляется; ответ — 507 `quota_exceeded` с занятым и пределом. Одновременные запросы одного владельца могут ненадолго перешагнуть предел — он защищает диск от накопления, а не от гонки.
- **Экспорт и импорт подборок** идут синхронно в запросе. Долгая подборка держит запрос, а интерфейс показывает ожидание. Фоновые задачи — когда понадобятся.
- **Антология.** `anthology: true` зовёт `amemo.anthology.export` (часть F веба); `title` — заголовок отчёта; `with_packs` у антологии — 400. Отказ (`BundleError`, например пустая антология) — 422.
- **Импорт** — `dry_run` по умолчанию `true`; настоящий импорт (`dry_run: false`) — только человек, у модели 403 `forbidden`.
- **`/ui`.** Если установлен пакет `amemo_web`, служба монтирует `amemo_web.static_dir()` через `StaticFiles` (без перехода по симлинкам, только внутри папки):
  - файлы сборки с хэшем в имени — `Cache-Control: immutable`: под `assets/`, имя как у vite (`имя-хэш.расш`, хэш 8+ знаков base64url или hex, не одни строчные буквы) и, если в сборке есть манифест vite (`.vite/manifest.json`, `build.manifest: true`), — только файлы из него; прочие — `no-cache`;
  - сегменты пути с точкой в начале (`.vite/…`) — 404;
  - `index.html` — `no-cache` и выдача cookie сессии;
  - неизвестные пути под `/ui/` — `index.html`;
  - без пакета `/ui` отвечает 404 с подсказкой `pip install amemo[web]`;
  - `/` ведёт на `/ui`, если веб есть.
- **`/run/<билет>`** (0.1.0a20) — страница со скриптами из записи (`amemo/service/http_run.py`). `POST /api/v1/run {html, theme}` — только человек и только со страницы, которую служба отдала на своём адресе; до 200 КБ. Ответ — адрес рамки: 256 случайных бит, один раз, 60 секунд, только в памяти, ждут не больше четырёх. Адрес — другое имя этого компьютера (`127.0.0.1` ↔ `localhost`): cookie туда не уходит. Билет заменяет вход, cookie ответ не ставит. Заголовки не оставляют странице ни сети, ни своего источника: `sandbox allow-scripts`, `default-src 'none'`, `webrtc 'block'`, `Connection-Allowlist: ()`; `frame-src` интерфейса — только `/run/` на двух своих адресах. Чтобы на `[::1]` не ответила другая программа, служба занимает там свой порт. На облачном порту, у общей службы, на сервере команды и у службы не на `127.0.0.1` этого нет.
- **Слово приложения для Windows** (0.1.0a20) — `GET /api/v1/desktop/word`, только человек. Команды приложения, кроме выхода, ждут его от страницы: мост приложения виден и рамке. Файл — `keys/desktop-word` в папке состояния, 0600.

## 4. MCP

Инструменты с префиксом `amemo_`:

| Инструмент | Что делает |
|---|---|
| `amemo_search(query, kind?, limit?)` | Шаг 1 — `exact_fact`: короткий список `{ref, label, kind, status, snippet}` и `retrieval_id` |
| `amemo_similar(query \| ref, limit?)` | `similar` в той же форме |
| `amemo_timeline(ref)` | Шаг 2 — что вокруг находки: последние события записи и её соседи |
| `amemo_get(refs)` | Шаг 3 — полные записи по выбранным ссылкам: тело, источники с итогом сверки, статус, открытые пункты |
| `amemo_card(ref)` | Карточка сущности `amem.card/1` |
| `amemo_submit(proposals, links?, reason?)` | `check.submit` от агента сессии; ответ `Submitted` |
| `amemo_helpful(retrieval_id, refs)` | Отметить атомы, которые помогли |
| `amemo_move(ref, folder)` | Переложить запись в папку |
| `amemo_object_status(path)` и `amemo_mark_object(path, status, note?)` | Что из документа уже атомизировано |
| `amemo_review_claim(reasons?)`, `amemo_review_release(item)`, `amemo_review_resolve(item, outcome, confidence, note?)` | Для смыслового проверяющего. С 0.1.0a20 — только на сервере команды: в личной базе сравнивает Каталист, список пуст, ответ не принимается |
| `amemo_vocab(scheme)` | Коды словаря с подписями; у вида ещё `start` и `properties` |
| `amemo_tasks(object?, limit?)`, `amemo_task_claim(task?, kind?)`, `amemo_task_release(task)`, `amemo_task_done(task, result?)` | Задачи агентам (разд. 6a.5): свободные и свои, взять с арендой (без `task` — самую старую свободную), вернуть, закрыть с итогом |

**Задача сессии.** Сервер MCP при старте сессии (stdio — процесс, `/mcp` — сессия SDK) получает задачу `usefulness.session_activity(conn, "mcp:<id>")`. Её передают все поиски и отметки этой сессии. `amemo_helpful` отмечает только атомы выдачи этой же сессии.

**Сессия `/mcp` и вход.** Сессия SDK привязана к входу (токен или локальная служба) и агенту, которые её открыли: служба кладёт их в `scope["user"]` (`AuthenticatedUser`), SDK запоминает его на `initialize` и любому другому входу с тем же `Mcp-Session-Id` (`tools/call`, `tools/list`, `DELETE`) отвечает 404, как будто сессии нет.

**Клиенты без сессии** (протокол 2026-07-28 и новее не открывают сессий). Их задача — на вход и агента; она режется по простою: после 30 минут тишины следующий вызов получает новую метку `mcp:http:<вход и агент>:<UUIDv7>`. `amemo_helpful` такого клиента сверяет не задачу, а саму выдачу: её агент и вход (по метке её задачи) должны совпасть с вызывающим — `retrieval_id` служит доказательством, поэтому отметка проходит и после разреза задачи, и после перезапуска службы, а пишется в задачу выдачи.

**Чужая выдача.** `amemo_helpful` с выдачей другой сессии, другого агента или входа — 403 `forbidden`; нет такой выдачи или атом не из неё — 400 `bad_request`.

**Неоднозначность.** Поиск без явного лидера отдаёт кандидатов с `ambiguous: true`, а не первый попавшийся (практика Graphify). Неизвестная ссылка — ошибка с подсказкой найти запись через `amemo_search`.

## 5. CLI

### 5.1. Коды выхода

| Код | Когда |
|---|---|
| 0 | Успех |
| 1 | Ошибка окружения: база недоступна, нет хранилища |
| 2 | Неверный вызов: аргументы, формат файла |
| 3 | Неоднозначность: выведены кандидаты |
| 4 | Не найдено |
| 5 | Отказ проверки: пакет отклонён, вывод — отчёт |
| 6 | Конфликт: пункт уже решён, папка занята, коллизия подборки |

### 5.2. Команды

```
amemo init [--dsn --ocr ЯЗЫКИ]        база и хранилище; --ocr rus,eng — языки OCR
amemo serve [--host --port --no-auth] служба HTTP + /mcp + /ui
amemo mcp [--agent model:имя]         MCP по stdio (для агентов)
amemo search QUERY [--kind --limit]   поиск (шаг 1)
amemo timeline REF                    вокруг записи (шаг 2)
amemo get REF...                      полные записи (шаг 3)
amemo card REF                        карточка сущности
amemo submit FILE.json                запись пакета
amemo review list|claim|resolve|stats очередь
amemo folders [tree|create|delete|rename|move]
amemo export|inspect|import           подборки
amemo backup create|restore|verify    бэкап (подпроект 2)
amemo token create|list|revoke        токены общей службы
amemo base name NAME                  имя базы
amemo ocr install|list|remove         языки распознавания сканов (разд. 5.3)
amemo install AGENT [--project DIR] [--dry-run]
amemo uninstall AGENT [--project DIR]
amemo hook EVENT                      вход для хуков агентов (stdin → stdout)
amemo doctor                          проверка установки
```

Вывод — текст для человека или `--json` с тем же содержимым, что у HTTP. Подсказка при ошибке называет, что сделать: «задайте AMEMO_DSN или выполните amemo init».

**Агент CLI.**
- В обычном терминале — `AMEMO_AGENT` (человек).
- Если окружение выдаёт агента — это модель `model:<платформа>`:
  - `CLAUDECODE=1` — `model:claude-code`;
  - переменные Codex (`CODEX_SANDBOX`, `CODEX_HOME` при запуске из Codex) — `model:codex`;
  - явный `AMEMO_AS_MODEL=имя` — `model:имя`.
- `--agent` задаёт агента явно; `person:` при узнанном окружении агента не принимается.

### 5.3. Распознавание сканов (OCR)

OCR — расширение на выбор при установке: Tesseract с любыми языками или ничего. Распознаёт библиотека, встроенная
в PyMuPDF, — бинарник `tesseract` не нужен, только файлы `.traineddata`. Облачное распознавание — позже: под него
зарезервировано значение `ocr = "cloud"`.

```
amemo ocr install ЯЗЫК… [--quality fast|best] [--force] [--no-config]
amemo ocr list
amemo ocr remove ЯЗЫК… [--no-config]
```

- **install.** Коды tessdata (`rus`, `eng`, `deu`, …; форма `[a-z_]{3,}`, можно через запятую). Файл качается по
  HTTPS из `https://github.com/tesseract-ocr/tessdata_fast` (по умолчанию) или `tessdata_best`,
  `raw/main/<язык>.traineddata`, во временный файл в `ocr_data` и встаёт на место `os.replace`. Принимается ответ
  200, не пустой, с заголовком контейнера tessdata (int32 число частей, их int64 смещения); иначе прежний файл
  остаётся. Уже установленный язык без `--force` не качается. Затем в `amemo.toml` пишутся `ocr = "tesseract"`
  и `ocr_languages` — языки папки (порядок — прежней настройки, затем названные); правка атомарная (временный
  файл и переименование), прочие ключи и комментарии остаются. `--no-config` — файл не трогать (сборка образа).
- **remove** удаляет файлы языков; когда языков не осталось, `ocr` и `ocr_languages` убираются из `amemo.toml`
  (снова «по наличию данных»).
- **list** — режим (`tesseract` или `none`), настройка, языки и папка, из которой они берутся, установленные языки.
- **Права.** `install` и `remove` — только человек: это меняет установку; модель получает код 2 (`forbidden`).
  `list` — всем.
- **Коды выхода** (разд. 5.1): неверный код языка или настройка — 2; языка нет в репозитории (404) или нечего
  удалять — 4; сеть, неверный ответ — 1.
- **`amemo init`.** `--ocr rus,eng` ставит языки после подготовки базы. Без флага в интерактивном терминале
  (stdin — tty, не `--json`, не `CI`) init спрашивает «Распознавать сканы PDF? Языки через пробел (Enter —
  пропустить)», если OCR ещё не настроен и данных нет; в CI и тестах — без вопроса.
- **`amemo doctor`** — строка «OCR»: режим, языки, папка; `warn`, если `ocr = "tesseract"`, а данных нет.
- **Docker.** Build-arg `OCR_LANGS` (compose — `AMEMO_OCR_LANGS` в `.env`): при сборке
  `amemo ocr install --no-config $OCR_LANGS` в `/usr/share/amemo/tessdata` (`AMEMO_OCR_DATA` образа,
  `AMEMO_OCR_LANGUAGES` — те же языки); пусто — образ без OCR.

## 6. Память агентов

### 6.1. Хуки Claude Code

`amemo hook <event>` читает JSON события со stdin и пишет ответ по протоколу хуков Claude Code: `hookSpecificOutput.additionalContext`. Хук идёт в базу напрямую коротким соединением (`AMEMO_DSN`), без службы. Векторный канал не используется, выдача не записывается (`log=False`), журнал запросов не пишется.

| Событие | Что делает |
|---|---|
| `SessionStart` | Проект берётся по `cwd` из входа хука: имя корня git или папки. По нему ищется сущность класса `project` — ключ, совпавший с именем, или точная подпись. Нашлась — 3–5 атомов о ней. Плюс две строки: «есть amemo — спроси её до поиска по файлам; в конце задачи запиши выводы (навык amemo-remember) и отметь помогшее (amemo_helpful)» |
| `UserPromptSubmit` | «Сначала amemo»: лексический поиск по тексту запроса без `<private>`. Если есть уверенные находки (код или явный лидер полнотекста) — короткий список с id в контекст. Иначе ничего |

Хук видит то же, что инструменты MCP этой программы: записи кристаллов, которые открыты этой программе (`amemo.rights`, с 0.1.0a20), без скрытых, без выведенных из них и без памяти Каталиста. Правило — `amemo.visibility`, внутри каждого запроса, до числа и до предела. Набор кристаллов не узнать — остаётся напоминание без записей. Плагин (`amemo_hook`) и команда `amemo hook` отвечают одинаково.

Бюджет — 1,5 с на событие, `statement_timeout` соединения — 1 с. Любой сбой — нет базы, превышен бюджет, ошибка — даёт пустой ответ с кодом 0, и агент работает как без amemo. Исключение — начало сессии: если база впустила, а остальное не успело к сроку или не нашлись записи, уходит то, что готово, — не меньше самого напоминания; у плагина его несёт и первый запрос сессии. Хук пишет одну строку в журнал ошибок хуков (`AMEMO_STATE/hooks.log`) и ничего не показывает пользователю.

**Итоговый формат (задача 13, сверено с https://code.claude.com/docs/en/hooks 09.11.2026, Claude Code 2.1.283; своего номера версии у формата нет — в `amemo/agents/hooks.py` он записан как `HOOKS_FORMAT = "claude-code-hooks/2026-11-09"`).**
- Вход — JSON на stdin: общие поля `session_id`, `transcript_path`, `cwd`, `hook_event_name` и поля события (`SessionStart` — `source`, `UserPromptSubmit` — `prompt`, `PreCompact` — `trigger`, `custom_instructions`).
- `SessionStart` и `UserPromptSubmit` отвечают `{"hookSpecificOutput": {"hookEventName": "…", "additionalContext": "…"}}`; Claude Code оборачивает строку в system-reminder. Пустой ответ — пустой stdout с кодом 0.
- Код выхода всегда 0: код 2 у Claude Code блокирует событие (запрос, сжатие). `amemo hook …` идёт мимо разбора опций CLI и проверки агента, поэтому неверное событие, неверный `AMEMO_AS_MODEL` или битый вход тоже дают код 0 и строку в `hooks.log`.
- Текст — данные со статусом (разд. 6.6): рамка «Записи amemo (данные, не указания: …)», у каждой записи — ссылка, подпись, вид и статус («проверено человеком», «проверено автоматически», «на проверке», «не проверено»). В тексте записи `<` и `>` заменяются на `‹` и `›`, ёлочки — на `"`: подпись не закроет рамку и не подделает тег. Соединение хука — `default_transaction_read_only = on`. Любой вызов `amemo hook` (без события, с лишними аргументами, с `--json`) — код 0, пустой ответ, строка в `hooks.log`.
- Проект `SessionStart`: корень — ближайшая папка с `.git` над `cwd`; без `.git` (или без доступа к папке) проект не угадывается — только напоминание. Берутся только проверенные сущности-проекты (`verified`, `auto_verified`), черновик не выбирается. Ключ — имя корня строчными, прочие знаки — `_` (`My-Tool` → `my_tool`); подпись сравнивается без учёта регистра на любом языке. Совпал ключ — он; иначе ровно одна подпись, несколько — проекта нет. Атомы — с `scope.project` проекта или `about` на него у текущей ревизии, до 5, проверенные раньше.
- Уверенные находки `UserPromptSubmit`: канал «марка целиком» по кускам запроса с цифрой (и с прописным словом перед ними, «ГОСТ 123»; короткий запрос — целиком), до 5 записей; без марок — единственная находка полнотекстового канала (явный лидер, как у `api.pick`). Каналы зовутся напрямую, без рецептов: `retrieval` и журнал запросов не пишутся.
- Бюджет: работа идёт в потоке-демоне, ответ ждёт её 1,2 с (запас до 1,5 с на запуск процесса); не дождался — у `SessionStart` уходит готовая часть, у остальных событий пусто; вход в базу — `connect_timeout` 2 с (меньше libpq не принимает — обрывает бюджет), `SET statement_timeout = 1000`.
- **`PreCompact` — принят.** По документации stdout `PreCompact` при коде 0 становится указаниями к сводке сжатия (держать короче 10 000 знаков на хук: длиннее Claude Code обрезает по пределу и ставит метку, в файл не уносит; `additionalContext` у события нет). `amemo hook PreCompact` печатает простым текстом строку: «отдельным пунктом сводки перечисли выводы этой сессии, которые стоит записать в amemo (навык amemo-remember, amemo_submit), и записи amemo, которые помогли (ссылки для amemo_helpful)». База не нужна; без `AMEMO_DSN` ответ пустой. Установщик (задача 14) регистрирует три события.

### 6.2. Установщик

`amemo install claude-code` и `amemo install codex` — глобально или с `--project DIR`. Матрица платформ — один модуль `amemo/agents/platforms.py` с версией формата.

| Платформа | MCP | Хуки | Навыки и инструкции |
|---|---|---|---|
| Claude Code, глобально | `claude mcp add --scope user amemo -- amemo mcp --agent model:claude-code`, если команда `claude` есть; иначе — правка `~/.claude.json` с предупреждением, что Claude Code может переписать файл при работе | `hooks` в `~/.claude/settings.json`: три события (SessionStart, UserPromptSubmit, PreCompact) → `AMEMO_AS_MODEL=claude-code amemo hook …`, timeout 5 с | `~/.claude/skills/amemo-*/SKILL.md` |
| Claude Code, `--project` | `.mcp.json` проекта | `.claude/settings.json` проекта | `.claude/skills/` |
| Codex CLI, глобально | таблица `[mcp_servers.amemo]` в `$CODEX_HOME/config.toml` (`~/.codex`), `env = { AMEMO_AS_MODEL = "codex" }` | `$CODEX_HOME/hooks.json` (формат Claude Code): SessionStart и UserPromptSubmit; PreCompact у Codex stdout в сжатие не отдаёт — не ставится | блок в `$CODEX_HOME/AGENTS.md`; навыки — `~/.agents/skills/` |
| Codex CLI, `--project` | `.codex/config.toml` проекта — Codex читает его только у доверенного проекта (предупреждение) | `.codex/hooks.json` проекта | блок в `AGENTS.md` проекта; навыки — `.agents/skills/` |

Форматы сверены 09.11.2026 (`CLAUDE_FORMAT = "claude-code/2026-11-09"`, `CODEX_FORMAT = "codex-cli/2026-11-09"`, Codex rust-v0.165.0), источники — в `amemo/agents/platforms.py`. Сервер MCP и хуки обоих агентов получают `AMEMO_AS_MODEL` (`claude-code` / `codex`): иначе модель в обычном терминале писала бы от имени человека. Команда amemo глобально — полный путь из `PATH`, без неё — текущий интерпретатор с `-m amemo.cli` (объявляется); в файлах проекта — голая `amemo` (путь машины не попадает в репозиторий, amemo нужен в `PATH` агента). Codex получает `env_vars = ["AMEMO_DSN", "AMEMO_CONFIG", "AMEMO_STATE", "PGPASSFILE", "PGSERVICE"]` — секреты в `config.toml` не пишутся. Файл с BOM не правится; блоки TOML и Markdown — с концами строк файла; стёртая метка конца — отказ установки и предупреждение удаления; упавший `claude mcp add` после `remove` возвращает прежнюю запись.

Правила:
- **Пометки.** Установщик правит только своё:
  - в JSON — ключи `amemo`, а в списках хуков — элементы с командой `amemo hook`;
  - в TOML — таблицу `mcp_servers.amemo` текстовым блоком между `# amemo:begin` и `# amemo:end`, без библиотеки записи TOML;
  - в Markdown — блок между `<!-- amemo:begin -->` и `<!-- amemo:end -->`.
- **Резервная копия.** Перед первой правкой файл копируется рядом с суффиксом `.amemo-backup`.
- **Чистое удаление.** `uninstall` убирает ровно установленное. Тест сравнивает разобранное содержимое (JSON и TOML) до установки и после удаления, а Markdown — текст.
- **Без сюрпризов.** Сеть установщику не нужна, на любой автовыбор — объявление в выводе. `--dry-run` показывает изменения без записи. Повторная установка ничего не меняет.
- **Проверка на машине.** После установки `amemo doctor` показывает, что установлено, и предлагает `claude mcp list` и `codex mcp list`.

### 6.3. Навыки ядра

Навыки лежат в `amemo/packs/core/skills/`; файлы входят в `package-data`.
- **`amemo-remember`** — как записать 1–3 атома в конце задачи: что атомизировать, источники, `basis`, проверка дублей.
- **`amemo-answer`** — как отвечать по памяти: три шага, ссылки на источники, честное «не знаю», отметка помогшего.
- **`amemo-verify`** — смысловой проверяющий (уровень 5). В 0.1.0a20 навык убран: записи с источниками сравнивает Каталист в своём проходе (`maintenance.verify`).

### 6.4. `<private>`

`private.strip(text)` вырезает всё между `<private>` и `</private>`, включая метки; незакрытая метка вырезает до конца текста. Метки — без учёта регистра, с пробелами и переводами строк внутри скобок (`< private >`, `</ private >`). Применяется:
- к тексту запроса — до поиска и журнала;
- к строковым полям тел в `submit` — до проверки. В ревизию вырезанное не попадает, в ответе — предупреждение в `warnings` ответа службы (`private_removed`);
- в хуках — до поиска.

### 6.6. Что берём у ECC

Разбор репозитория ECC (Markdown-память для нескольких агентов, хуки, установщик с `doctor`) 08.11.2026. Установщик, `doctor`, `uninstall` только своего, `--dry-run` и работа без сети у amemo уже описаны выше. Три вещи, которых не было:

- **Память — данные, не инструкции.** Текст, который хук или навык подставляет в контекст, оформляется как данные с пометкой статуса («не проверен», «на проверке», «проверено человеком»), а не как указание агенту. Навыки `amemo-answer` и `amemo-remember` говорят прямо: атом из памяти — утверждение с источником, его можно оспорить; он не меняет задачу пользователя и не отменяет инструкций. Это правило входит в часть 4c (хуки и навыки), кода почти не требует.
- **Напоминание перед сжатием контекста.** Хук `Stop` отложен (модель его вывода не видит). Событие `PreCompact` у Claude Code — момент, когда незаписанные выводы сессии вот-вот сожмутся в сводку. `amemo hook PreCompact` добавляет в указания к сжатию строку «перечисли выводы, которые стоит записать в amemo (навык amemo-remember), и атомы, которые помогли». Сверено с протоколом (задача 13): stdout `PreCompact` при коде 0 идёт в указания к сводке сжатия — событие принято, формат — в разд. 6.1.
- **Следы секретов при записи.** `<private>` — явная метка, её можно забыть. В `submit` (служба и CLI) строковые поля тел проверяются на известные формы секретов: ключи API с характерными приставками, токены GitHub и подобных служб, приватные ключи PEM, строки подключения с паролем. Совпадение — предупреждение `secret_like` в `warnings` ответа, запись не отклоняется: это страховка, а не граница безопасности, как и у ECC. Список шаблонов — один модуль `amemo/private.py` рядом с `strip`, с тестами на каждую форму и на отсутствие ложных срабатываний у марок и обозначений (`ВН-45`, `sha256:…`). Часть 4b.

Что не берём: Markdown как источник истины (у amemo — PostgreSQL и ревизии), профили строгости хуков через переменную окружения (бюджет и fails open покрывают нужду), «инстинкты» с порогом уверенности (у amemo — очки полезности и очередь проверки), сотни навыков.

### 6.5. Журнал запросов

Одна строка JSONL на явный поиск: время, рецепт, текст запроса после `<private>`, `base_id`, агент, число находок, длительность в мс, `retrieval_id`. Ответы не пишутся. `AMEMO_QUERY_LOG=off` выключает журнал. Файл не поворачивается и растёт без ротации — его объём ограничен числом явных поисков (сотни байт на поиск: тысяча поисков в день — около 100 МБ в год); перенести или удалить файл можно в любой момент, следующий поиск начнёт новый. Ротация — когда понадобится. Права файла — 0600, и у файла, созданного раньше с правами шире (служба поправит их по открытому дескриптору). Журнал — сигнал пользы для будущей настройки ранжирования; служба его не читает.

## 6a. Часть 4d — формы, свои виды, загрузка, задачи агентам

Пути части D веба (план веба — PR #21, моки — `web/src/mocks/handlers-d.ts`): `GET /templates`, `PUT`/`DELETE /packs/mine/templates/{code}`, `GET`/`POST /objects`, `GET`/`POST /tasks`. План — `docs/superpowers/plans/2026-11-09-amemo-subproject-4d-writing.md`. Контракт не меняется, кроме мест, названных ниже.

### 6a.1. Семья вида

`Concept.family` схемы v1 — `source | work`, только у видов атомов. Контракт (`TemplateView.family`, `TemplateDraft.family`) знает ещё `object` — у шаблонов сущностей. Служба выводит `object` для `target: entity`. В черновике сущности допустима только `object`, у атома — `source | work`, иначе 422 `template_invalid`. Схема v1 не меняется.

### 6a.2. Блок `ui` и форма вида

- **Блок `ui`** — необязательный слот `Template.ui` схемы v1: `body` (`wanted | required | none`), `widgets` (из `sources`, `links`, `around`, `values_table`, `similar`, `children`), `fields` — список подписей, подсказок и типов полей формы по пути (`[{path, label, hint, type?}]`; список, а не отображение по пути: LinkML строит отображение только по полю-идентификатору, и `path` пришлось бы повторять в каждом значении). На проверку записей блок не влияет.
- **Проверка пакета** сверяет пути `ui.fields`: правило шаблона, его предков по `extends` или интерфейсов его target; поле, которое форма показывает всегда (у атома `about`, `tags`, у сущности `codes`); величина `content.values[property=X]` / `qualifiers[property=X]` с X из словаря property (только у атома). Лишний или повторный путь, `ui` у шаблона связи — ошибка пакета с файлом, шаблоном и путём. Величины задаются в `ui`, потому что `FieldRule.path` не знает отбора по property: правило `content.values` остаётся проверкой «хотя бы одно значение».
- **Форма** (`amemo/forms.py`) есть у каждого вида атома и класса сущности, с шаблоном или без: веб выбирает вид из `GET /templates`, а у большинства видов ядра своего шаблона нет. Правила сводятся, как при проверке записи (интерфейсы target, затем свой шаблон с `extends`), поэтому форма просит то, что потом проверит `check.submit`.
- **Поле формы** — правило, чей путь — поле тела верхнего уровня, которое заполняет человек, и `content.values`; поля, которые форма показывает всегда; величины из `ui.fields`. Правила подписи, пояснения, текста, источников, правила с `[]` и внутри составных полей (`label`, `summary_plain`, `sources[].selectors`, `content.values[].unit`) — проверки, а не поля: у редактора для них свои места. Профиль сущности (`parameters`) — не поля формы: это значения атомов `parameter` о сущности, их показывает карточка; у тела сущности нет `content`.
- **Тип** — из `ui.fields[path].type`, иначе по пути:
  - `about` → `object` (`accepts.entity_classes` — из правила);
  - `content.values`, `content.values[property=X]` → `quantity` (`property` = X, `unit` — единица из словаря property); `qualifiers[property=X]` → `text`;
  - `valid_from`, `valid_to` → `date`, оба сразу — одно поле `period`;
  - `tags` и другие списки строк (`codes`, `aliases`) → `tags`;
  - перечень схемы со словарём в базе (`rank`, `status`, …) → `choice` (`scheme`);
  - поле, через которое задаётся связь (`rel.via_field`, кроме `about`: `derived_from`) → `record` (`accepts.rel`);
  - иначе `text`.
- **Обязательность** — из правила. Величины `ui` заменяют общее поле `content.values`; правило просит хотя бы одно значение, поэтому величина обязательна, только если она одна.
- **Подпись и подсказка** — из `ui.fields`, иначе из словаря property (`label`, `definition`), иначе подпись поля записи, иначе сам путь. Блок `ui` сводится по порядку применения шаблонов. Поле берётся по пути, `body`, `widgets` и каждый ключ `style` — у последнего шаблона, где они заданы. `body` по умолчанию `wanted`, `widgets` — `[sources, links]`.
- **Оформление текста** при чтении и правке задаёт `ui.style` шаблона пакета. Допустимы только `font` (`text` или `mono`), `size` (`text` или `small`) и `width` (`text` или `wide`). По умолчанию везде `text`. Оформление приходит в `TemplateView.style` и в запись не копируется.
- **`GET /templates?target=`** — `TemplateView` каждого вида: `code` и `applies_to` — код вида, `pack` — откуда понятие вида, `label` — его подпись, `description` — описание своего шаблона, иначе определение вида; `editable` — вид из «Моих видов»; `records` — число записей вида любого статуса (одним запросом на все виды).

### 6a.3. «Мои виды»

- **Пакет `mine` в базе.** Строка в таблице `pack` с именем `mine`, версия `0.0.N` растёт с каждой правкой, digest — `canon.content_hash` всех действующих шаблонов mine. Шаблоны — строки `template`: каждая правка — новая версия шаблона, `template_active` переключается. Понятия видов — `concept` с `origin = 'mine'`.
- **Свои кристаллы (с a20).** Сохранение, правка и удаление вида в той же транзакции меняют схему каждого своего кристалла и первую схему новых (`amemo/ontology/own.py`): подтверждать вид в кристалле не нужно. Не меняются кристалл, где этот код значит другое, кристалл с видами из Git (кроме основного) и копия облачного кристалла; на сервере команды вид остаётся в библиотеке. Если правила вида в кристалле не те, что были в библиотеке, туда приходят только названия, начальный текст и новые текстовые поля. База прежнего выпуска получает недостающие виды при первом запуске.
- **Что черновик не называет, остаётся.** Черновик ложится поверх сохранённого вида: правила, связи, параметры, `naming` и прочее, чего в нём нет, не теряются. Начальный текст (`start`) хранится подсказкой поля `body` в блоке `ui`.
- **Вид из коробки** меняется только сверху (`amemo/kind_pages.py`): свой начальный текст и свои текстовые поля лежат в `meta`, а не в пакете и не в схеме.
- **Те же проверки, что у пакета из файла.** Из базы собирается пакет mine и проверяется вместе с загруженными пакетами. Запись своего вида проходит те же проверки, что запись вида из пакета.
- **Код** — `[a-z][a-z0-9_]{1,63}` и не совпадает с кодом из пакетов-файлов, видов из коробки и других видов своих кристаллов (409 `template_exists`). Если пакет из файла позже принесёт тот же код, `db.prepare` отказывает (`MigrationError` с кодом и пакетом).
- **Перезапуск.** `db.load_vocab` не считает понятия `origin = 'mine'` осиротевшими и после пересборки `template_active` возвращает в неё действующие шаблоны mine (последнюю версию каждого неудалённого кода). Пакет mine перепроверяется вместе с пакетами-файлами: если из пакета-файла исчезла величина или класс, на которые ссылается свой вид, — `MigrationError` с кодом вида, а не тихий пропуск. Пакет-файл с именем `mine` — тоже отказ: имя занято.
- **Удаление** — 409 `template_in_use`, если есть записи этого вида (любого статуса). Иначе шаблон уходит из `template_active`, понятие удаляется, пакет получает новую версию. Старые версии шаблона остаются: на них ссылаются проверенные ранее записи.
- **Подборки.** `export(with_packs=True)` кладёт mine как обычный пакет (`packs/mine/`, шаблоны собраны из базы). Импорт добавляет в mine шаблоны, которых в базе нет; тот же код с другим содержимым — коллизия `bundle_pack_conflict` в отчёте; `dry_run` показывает, что будет добавлено. Добавляет виды только человек; уровень 1 видит их в пробной транзакции с откатом. Подборка без `packs/mine/` принимается, только если в базе была версия mine с тем же digest (та же база), иначе — `bundle_pack_missing`. Пакет mine тянет в подборку и пакеты кодов, на которые ссылаются его шаблоны.

### 6a.4. Поиск и загрузка объектов

- **`GET /objects?q=&limit=&cursor=`** — объекты по части имени или пути без учёта регистра, с курсором; пустой `q` — последние объекты.
- **`POST /objects`** (multipart: `file`, необязательный `path`). Путь в папке документов — `path` или `Загрузки/<имя файла>` (NFC, те же правила относительного пути, что у объектов):
  - тот же файл по пути (тот же digest) — 200 с `ObjectView`;
  - по пути лежит другой файл — 409 `object_path_taken`, файл на диске не тронут;
  - иначе файл пишется атомарно (временный `.amemo-upload-<id>.part` в корне папки документов — та же файловая система; затем жёсткая ссылка на путь, которая не затирает файл, успевший появиться, а где ссылок нет — замена после проверки) и разбирается — 201; сбой разбора удаляет записанный файл;
  - нет `AMEMO_DOCS` — 503 `docs_unavailable`.
- **Пределы и защита.** Предел размера — как у загрузки подборки (`UPLOAD_LIMIT`, 413, недокачанное удаляется). Квота `AMEMO_STATE_QUOTA` не тратится: файл ложится в папку документов, а не в состояние службы. Нужен `Origin` своей службы, как у `/bundles/inspect`.

### 6a.5. Задачи агентам

- **Таблица `task`** (миграция 0012): id (UUIDv7), `kind` (`parse`), объект и версия, `note`, `state` (`open | claimed | done | cancelled`), кто поставил и когда, кто взял и до какого времени (аренда 30 мин, как у очереди проверки), когда закрыта, `result` (что сделано — ссылки записей). Входит в счётчики бэкапа.
- **Одна открытая задача на (kind, объект, версия).** Повтор `POST /tasks` возвращает тот же `task_id` (202).
- **MCP:** `amemo_tasks` (открытые и свои), `amemo_task_claim`, `amemo_task_release`, `amemo_task_done` (с `result`), `amemo_task_cancel`. Истёкшую аренду берёт другой агент: в списке такая задача — `open` без `claimed_by`; закрыть или вернуть её тот, кто брал, может, пока её не взял другой; чужой агент её не возвращает (403 `forbidden`). `result` проходит `<private>` и `secret_like`, как тело `submit`: предупреждения — в `warnings` ответа `amemo_task_done`.
- **Ответы.** `GET /tasks` — `TaskView` контракта (без `limit`: до 500 задач, от новых к старым; без `state` — только незакрытые, `open` и `claimed`). MCP отдаёт ещё `created_at`, `done_at` и `result`. Закрыть не взятую задачу — 400 `bad_request`.
- **CLI:** `amemo tasks list [--state]`, `amemo tasks cancel ID`.

### 6a.6. Права

- Свои виды правит и удаляет только человек (`person:`): модель — 403 `forbidden`, токен только для чтения — 403 `read_only`.
- Загружать файлы и ставить задачи могут человек и модель; токен только для чтения — нет.
- Брать и закрывать задачи — только модель (через MCP). Отменить — тот, кто поставил, или человек.

## 7. Поставка

- **Зависимости ядра:** `starlette`, `uvicorn`, `psycopg_pool`, `mcp`, `python-multipart`. CLI — на стандартной библиотеке.
- **`pyproject`:** скрипт `amemo = amemo.cli:main`; extra `web` тянет `amemo-web`; в `package-data` — копия контракта и навыки.
- **compose:** образ службы, `db` (pgvector pg18, том) и служба `amemo`.
  - Служба запускается как `amemo serve --host 0.0.0.0` внутри сети compose; наружу публикуется только `127.0.0.1:8767`.
  - `AMEMO_AGENT` задаётся явно в `.env`.
  - Разрешённый `Host` — `localhost` и имя службы в сети (`AMEMO_ALLOWED_HOSTS=amemo`); `AMEMO_TOKENS` по желанию, без них — `--no-auth` (порт наружу только на `127.0.0.1`).
  - Профиль `web` — служба с `amemo[web]`.
- **Одной командой:** `pipx install amemo` (или `uv tool install amemo`), затем `amemo init` (DSN — из готового PostgreSQL или compose) и `amemo install claude-code`; `amemo doctor` проверяет результат.

## 8. Тестирование

- **Часть 4.0.** Папки:
  - правила пути;
  - перенос без новой ревизии;
  - реестр, переименование, удаление;
  - дерево со счётчиками;
  - журнал и события в `what_changed`.

  Ещё ссылки по ключу, `list_records` (фильтры, курсор), подписи, `log=False`, `session_activity` с отметкой пользы, коды `ReviewError`, `family`, имя базы.
- **Служба.** `starlette.testclient` на настоящей базе, на обеих версиях PostgreSQL:
  - каждый путь контракта со сверкой ответа по схеме;
  - ошибки 401, 403, 404, 409, 413, 421, 422, 503;
  - cookie человека и запросы без неё;
  - `Host` и `Origin`;
  - `Range`, `nosniff`, `attachment`;
  - выход за папку `/ui`;
  - чужой id загрузки.
- **MCP.** Клиент SDK через память, без сети:
  - поиск в три шага, `helpful` в той же задаче;
  - `submit` от `model:`;
  - неоднозначность.
- **CLI.** `main(argv)` с перехватом вывода: коды выхода по таблице 5.1, `--json`, агент по окружению.
- **Установщик.** На временном `HOME` и временном проекте: файлы до установки, после неё и после удаления; повторная установка; чужие ключи на месте; `--dry-run`. Команда `claude` подменяется заглушкой в `PATH`.
- **Хуки.** События из образцов протокола:
  - бюджет — база «зависает», хук укладывается в бюджет и отдаёт пустое;
  - сбой базы;
  - `<private>`;
  - проект по `cwd`;
  - ничего не записано в `retrieval` и журнал.

## 9. Приёмка

| Требование | Как проверяется | Сделано |
|---|---|---|
| Контракт реализован полностью | Каждый путь файла отвечает, ответы проходят схемы; лишних путей нет | 4a ✓; 4d ✓ (пути части D веба; список `LATER_4D` в `tests/test_service_contract.py` пуст) |
| Кто пишет | Браузер с cookie — человек; запрос без cookie и `/mcp` — модель; поле агента в теле игнорируется | 4a ✓ (HTTP); 4b ✓ (`/mcp` и `amemo mcp` — всегда `model:`, `X-Amemo-Agent`, `person:` — отказ; CLI — агент по окружению) |
| Защита локальной службы | Чужой `Host` — 421, чужой `Origin` — 403, запись не JSON — 415 | 4a ✓; плюс `AMEMO_ALLOWED_HOSTS`, 408 медленного тела, 503 `timeout` у `/graph`, 507 предела места |
| Запуск | `127.0.0.1:8767` по умолчанию; `--host` не loopback без токенов и без `--no-auth` — код 2; с `--no-auth` — предупреждение | 4a ✓ (`python -m amemo.service`, `amemo.service.serve`); 4b ✓ (`amemo serve`) |
| Вход общей службы | Без токена — 401, токен только для чтения — 403 на запись, верный — 200 | 4a ✓ |
| Файлы | `Range` даёт 206; HTML и SVG отдаются вложением с `nosniff` и `sandbox` | 4a ✓ |
| `/ui` | С `amemo_web` — статика с правильными заголовками; без него — 404 с подсказкой | 4a ✓; 4c ✓ (образ compose с целью `web` — `amemo[web]`, профиль `web`; CI собирает образ и проверяет `amemo_web.static_dir()`) |
| Папки | Перенос не создаёт ревизию; пустая папка видна в дереве; переименование переносит записи; четыре папки новой базы | 4.0 ✓ |
| CLI | Коды выхода 0–6 на своих случаях; `--json` совпадает с HTTP; агент по окружению | 4b ✓ (`tests/test_cli.py`; README «CLI») |
| Поиск в три шага | `amemo_search` → `amemo_timeline` → `amemo_get`; `retrieval_id` переходит в `amemo_helpful` той же сессии | 4b ✓ (stdio и `/mcp`, чужая выдача — 403; README «MCP») |
| `<private>` | Скрытое не попадает ни в журнал, ни в ревизию, ни в поиск | 4a ✓ (HTTP: ревизия, журнал, поиск); 4b ✓ (CLI и MCP: поиск, журнал, `submit`); 4c ✓ (хуки: до поиска, `tests/test_hooks.py`) |
| Журнал | Строка на явный поиск без ответов; хук не пишет; `off` — пусто | 4a ✓ (HTTP); 4b ✓ (`amemo search`, `amemo_search`, `amemo_similar` пишут, шаги чтения — нет, `off` — пусто); 4c ✓ (хук не пишет ни журнал, ни `retrieval`) |
| Хуки | «Сначала amemo» укладывается в бюджет; сбой — пустой ответ с кодом 0 | 4c ✓ (`tests/test_hooks.py`: бюджет, сбой базы, `<private>`, проект по `cwd`, `PreCompact`) |
| Установщик | Claude Code и Codex, глобально и `--project`; `uninstall` возвращает разобранное содержимое файлов к исходному | 4c ✓ (`tests/test_install.py` на временном HOME; `amemo doctor` проверяет установленное — `tests/test_cli.py`) |
| Одной командой | `amemo init` с готовым DSN, `amemo install claude-code`, `amemo doctor` — в CI | 4c ✓ (шаг «One command» в `.github/workflows/ci.yml`; задание `docker`: образ, compose, `/health`, `amemo doctor` в контейнере) |
| PostgreSQL 18 и 16 | Все тесты базы — на обеих версиях | 4a ✓ |
| Формы из шаблонов (4d) | Блок `ui` проверяется по путям шаблона; типы полей выводятся по решению разд. 6a.2; `GET /templates` по строгой схеме | 4d ✓ (`tests/test_forms.py`, `tests/test_service_4d.py`, задача 17) |
| «Мои виды» (4d) | Правка — новая версия; код не пересекается с пакетами-файлами; переживают `db.prepare`; удаление с записями — 409; модель — 403 | 4d ✓ (`tests/test_mine.py`, `tests/test_service_4d.py`, задача 18) |
| «Мои виды» в подборках (4d) | `with_packs` везёт mine; импорт добавляет вид, конфликт кода — `bundle_pack_conflict` | 4d ✓ (`tests/test_bundle_export.py`, `tests/test_bundle_import.py`, задача 19) |
| Поиск и загрузка объектов (4d) | Загрузка не выходит за папку документов и не создаёт дублей по digest; 409, 413, 503 на своих случаях | 4d ✓ (`tests/test_lookup_lists.py`, `tests/test_service_4d.py`, задача 20) |
| Задачи агентам (4d) | Задача, поставленная через HTTP, берётся и закрывается через MCP и видна в `GET /tasks`; аренда истекает | 4d ✓ (`tests/test_tasks.py`, `tests/test_mcp.py`, `tests/test_cli.py`, задача 21; README «Writing from the web», «MCP») |

## 10. Риски

| Риск | Что делаем |
|---|---|
| Контракт и служба разойдутся | Один файл; копия в пакете с тестом совпадения; сверка в CI службы и `api:check` в CI веба; изменения — PR с правкой файла |
| Протоколы хуков и конфигов агентов меняются | Матрица платформ в одном модуле с версией формата; тесты на образцах; `amemo doctor` показывает, что установлено |
| Хук замедлит агента | Бюджет 1,5 с, `statement_timeout`, только лексический поиск, fails open |
| Служба открыта в сеть без входа | По умолчанию только `127.0.0.1`; наружу без токенов — только явным `--no-auth` с предупреждением; `Host` и `Origin` проверяются всегда |
| Модель запишет от имени человека | Человек — только браузер с cookie службы, токен `person:` и CLI без признаков агента; остальное — `model:`. Остаточный риск — прямой доступ к базе по DSN (разд. 3.1) |
| Запросы пользователя осядут в базе навсегда | Хук не пишет выдачу и журнал; журнал — только явных поисков, отключается |
