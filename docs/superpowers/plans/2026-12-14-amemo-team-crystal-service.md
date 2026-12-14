# Team Crystal Service: Invitations and Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сервер команды хранит один командный кристалл; люди получают доступ по приглашениям, у каждого — роль (читатель, участник, администратор) и токен на устройство; права проверяются в одном месте, всё, чего нет в таблице прав, запрещено.

**Architecture:** Миграция `0033_team.sql` — таблицы `member`, `access_token`, `invitation`, `access_log` и `remote` (подключённые кристаллы в своём amemo). `amemo/team.py` — данные и их целостность (режим команды в `meta.team`, приглашения, вход по токену, роли, последний администратор под одной рекомендательной блокировкой). `amemo/service/access.py` — **единственное место решений**: таблица `HTTP` (метод и шаблон пути маршрута Starlette → наименьшая роль) и таблица `TOOLS` (инструмент MCP → роль), проверки по данным (`own_changeset`, `may_invite`, `may_revoke`, `may_see_all`), адрес клиента за прокси и ограничение частоты. `session.Guard` в режиме команды находит маршрут так же, как маршрутизатор, берёт его строку и отказывает, если строки нет; `mcp._Server.call_tool` делает то же для инструментов. `amemo/service/http_team.py` — `/api/v1/join`, `/api/v1/team/*`, страница `/join`. CLI — `amemo team …` (сервер) и `amemo remote …` (участник). Развёртывание — `docker-compose.team.yml` с Caddy, документ `docs/team-server.md`.

**Tech Stack:** Python 3.12, PostgreSQL 18, psycopg 3, Starlette, MCP SDK 2.3, pytest; web — TypeScript, TanStack Router, openapi-typescript; Docker Compose, Caddy 2.10. Спецификация: `docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md` (раздел «Спорные решения» владелец принял; решения 14 декабря 2026 года о приглашении устройства и о `meta.team` дописаны в спецификацию в этой ветке).

**Тесты в этом репозитории запускаются только в GitHub Actions** (`ci.yml`: ruff и pytest на PostgreSQL 18, проверка compose; `web.yml`: biome, `api:check`, tsc, vitest, e2e). Шаг «проверить» в каждой задаче — `git push` и `gh pr checks --watch`. Если запуски висят и не стартуют — закрыть и переоткрыть PR.

---

## Решения там, где спецификация оставила выбор

Везде, где был выбор, взят более строгий вариант. Решения, которые добавляют хранимые данные сверх спецификации, согласованы с владельцем (14 декабря 2026 года) и записаны в спецификацию.

1. **Пути API** — под `/api/v1`: `POST /api/v1/join`, `/api/v1/team/members…`, `/api/v1/team/invitations…`, `/api/v1/team/tokens…`, `/api/v1/team/log`. Ссылка приглашения — `https://<адрес>/join#<код>`: `GET /join` отвечает 307 на `/ui/join`; код остаётся во фрагменте и на сервер не уходит.
2. **Режим команды** — строка `meta` `team` = `{since}` (согласовано). `amemo team init` пишет её и создаёт первое приглашение администратора; повтор при живом администраторе или ждущем неистёкшем приглашении администратора нового не создаёт. Режим не выключается.
3. **Приглашение устройства** — `invitation.member` (согласовано). Обычное приглашение никогда не присоединяет к известному человеку: присланный `uid`, который в кристалле уже есть (участник или человек только из перенесённых записей), — `409 identity_taken`, только при верном коде, код не тратится. Приглашение устройства создаёт сам участник для себя (роль `reader` и выше, только человек) или администратор для любого — отдельное действие `device_invite_for_member` в журнале; участник видит его в `GET /team/tokens`. Срок по умолчанию — 24 часа.
4. **Исключённый участник** обратно по тому же `uid` не входит: обычное приглашение отвергнет его `uid`, а приглашение устройства для исключённого не создаётся. Вернуть его можно только новым человеком (без `uid`). Восстановление исключённого — отдельная работа.
5. **Секреты.** Токен — `amt_` и 256 бит (`secrets.token_urlsafe(32)`), код — 256 бит; в базе — `sha256:…`. Строка ищется по хэшу через индекс и сверяется ещё раз `hmac.compare_digest`. Неверный, неизвестный, истёкший и использованный код — один ответ `403 invitation_invalid` с одним текстом; ответ-отказ не раньше `JOIN_FLOOR` = 0,5 с от начала запроса.
6. **Приглашение действует, пока создатель вправе его выдать** (после рецензии, H1): исключение — все его неиспользованные приглашения истекают; понижение администратора — те, что выдаёт только администратор; `join` ещё раз сверяет создателя (`team._issuer_may`).
6a. **Токен проверяется по базе при каждом запросе, без кэша.** Требование «кэш — секунды» выполнено нулевым кэшем: отзыв, исключение и смена роли действуют на следующий запрос. `last_used_at` отмечается не чаще раза в минуту.
7. **Частота.** Отказы во входе — 10 за 5 минут с адреса, отказы в приглашении (`invitation_invalid`, `identity_taken`, `identity_mismatch`) — 10 за 10 минут; адрес IPv6 — сеть /64; дальше — `429` с `Retry-After` до конца окна. Верный токен проверяется **до** порога и не блокируется никогда; удачный вход по приглашению не считается (после рецензии, M2 и L4). В памяти процесса, не больше 65 536 адресов. Отказом во входе считается только предъявленный неверный токен (запрос без токена — нет: иначе страница, открытая до входа, сама исчерпала бы порог); он пишется в `access_log` сводкой (`access.RefusalBook`: одна строка на адрес /64 и действие за 10 минут, не больше 10 строк отказов в минуту, `suppressed_before` — сколько пропущено), а строки отказов старше 30 дней и сверх 20 000 последних служба удаляет (`team.prune_refusals`, миграция 0034 разрешает удалять только их; после рецензии, M3).
8. **Адрес клиента** — прямой собеседник; правый адрес `X-Forwarded-For` — только если собеседник входит в `AMEMO_TRUSTED_PROXIES` (новая настройка `trusted_proxies`: адреса и сети).
9. **Открытость.** Новая настройка `public_url` (`AMEMO_PUBLIC_URL`). В режиме команды служба на адресе не loopback без `https://` в `public_url` не запускается (`server.team_exposure`, и в `serve`, и в lifespan). `Host` — плюс имя из `public_url`; свой `Origin` в режиме команды — только `public_url` (и `AMEMO_UI_ORIGINS`), а не `scheme://host` запроса: за прокси схема у службы — http.
10. **Файл токенов** (сверка `meta.team` — на первом запросе и затем не чаще раза в секунду, после рецензии L6) читается теперь в lifespan после подготовки базы, а не в `create_app`: сначала нужно узнать, не включён ли режим команды. В режиме команды файл не читается, служба пишет об этом при запуске. Служба без режима команды раз в 5 с сверяет `meta.team`; если `amemo team init` выполнили при работающей службе, она отвечает `503 team_restart` до перезапуска.
11. **Человек службы** (`AMEMO_AGENT`) не может быть участником: новый участник получает свободное имя агента, отличное от `Settings.agent` (`person:ann-2`), а служба, у которой `Settings.agent` совпал с агентом участника, не запускается — иначе участнику достались бы права владельца локальной службы (`api.is_owner`, черновики, перенос папки по пути). Имя агента участника — из имени латиницей, иначе `person:member`, `person:member-2`.
12. **Модель участника.** Имена `model:amemo-…` и `model:member.…` в `X-Amemo-Agent` — 400 `bad_agent` (после рецензии, M1, L3); модель на `/mcp` без заголовка — `model:member.<имя агента участника>`. Решает `access.team_model`.
12a. **Модель участника** (`X-Amemo-Agent: model:…` на HTTP; на `/mcp` модель всегда) пишет от модели, владелец вызова (`identity.using`) — человек участника, поэтому в пакете есть и модель, и человек; записи модели — черновики. Действия администратора, управление командой (`/team/*`, в том числе свои устройства и приглашения) и отмена пакета — **только сам человек**: с `X-Amemo-Agent` — 403.
13. **Права там, где таблица ролей их не называет** (строже):
    - структура папок (создать, переименовать, удалить) — администратор (в таблице «раскладывать по папкам» — участник: это `PATCH /records/{ref}/folder` и `POST /records/move`, и только в существующие папки — перенос в несуществующий путь создал бы папку, `access.may_create_folders`; после рецензии, L1);
    - кристаллы внутри сервера (создать, перенести записи, влить) — администратор, как имя кристалла;
    - загрузка подборки (`/bundles/inspect`) и перенос из других программ (`/migrations…`) — администратор, как импорт; экспорт подборки и её скачивание — читатель (это чтение; скачивание — только своей, по токену);
    - состояние и проверка обновлений, список резервных копий — администратор;
    - `GET /team/members`, `GET /team/invitations`, `GET /team/log` — администратор;
    - `POST /objects` (файл в папку документов и его приём), `POST /tasks`, `POST /review/enqueue` — участник;
    - разбиение, группы, выбор вида записи, обогащение, отзыв и возврат связи — выключены: это решения владельца личного кристалла, у сервера команды владельца нет;
    - история проверки связей (`GET /link-proposals…`, `/link-vetoes`, `/link-changes`) и все пути ключей прогонов — выключены вместе с обслуживанием; ключ прогона (`amr_…`) в режиме команды не принимается вовсе;
    - `amemo_hook` — выключен: он читает файлы на машине службы (`transcript_path`), на сервере это диск сервера.
14. **Катализ и обслуживание выключены для всех** (`403 off_in_team` с причиной): чат и учётные записи хранителя — ключи провайдеров и общий счёт (спорное решение 3); обслуживание — проходы агентов Катализа с теми же ключами; диктовка и черновики — устройство локальной службы.
15. **Резервная копия.** Таблицы `member`, `access_token`, `invitation`, `access_log` входят в копию и в числа манифеста (`COUNTED_SINCE`); токены — только хэшами. **Восстановление копии токены не возвращает:** `_quiesce` отзывает все токены и делает все неиспользованные приглашения истёкшими (только `UPDATE` — числа манифеста сходятся). Иначе токен, отозванный после копии (потерянный ноутбук, исключённый участник), снова действовал бы. Это приемлемо: участники и роли остаются, администратор сервера выдаёт приглашения устройств (`amemo team invite --member UID`). Таблица `remote` (токены подключённых кристаллов в своём amemo, открытым текстом по спорному решению 5) в копию не попадает (`NO_DATA`).
16. **`amemo remote`** ходит к серверу только по https (http — только к адресу loopback); токен — в таблице `remote` локальной базы; `remove` пробует отозвать токен устройства на сервере и всё равно забывает запись.
17. **Фоновая работа Катализа** (`CaptureWork` — будит связыватель после записи человека) в режиме команды не запускается. Фильтр «мои» (`author=mine`) на HTTP считает «моим» участника запроса, а не человека службы.
18. **Страница приглашения** (`/ui/join`) — без оболочки приложения (оболочка шлёт запросы, которым нужен вход). Код берётся из фрагмента и сразу убирается из адресной строки и истории; токен сохраняется как «запомнить на этом устройстве» (можно снять) и показывается один раз; показывается `uid` для `amemo identity adopt`.

## Отступления от спецификации

- `invitation.member` и `meta.team` — хранимые данные сверх таблицы спецификации; согласованы с владельцем и дописаны в спецификацию.
- «Обслуживание» в таблице ролей — администратор; здесь оно выключено для всех (строже), потому что проход обслуживания — это агенты Катализа, а Катализ на сервере выключен.
- «Токен проверяется … с коротким кэшем» — кэша нет вовсе (строже).
- Таблица `remote` — в той же миграции 0033, что и таблицы сервера: и сервер, и своё amemo — одна программа.
- Раздел «Команда» в вебе и «Подключить кристалл» — не здесь (их делает работа по макетам); здесь только простая страница приглашения.

## Оставшиеся пределы (известные слабые места)

- Новичок может предъявить `uid` человека, которого в этом кристалле ещё нет: доказательства владения нет, первый вошедший держит его здесь.
- Токен устройства на машине участника лежит открытым текстом (в локальной базе и в `localStorage`/`sessionStorage` браузера); кто читает их, входит от имени участника до отзыва.
- Модель участника может выдать запись за человека, не прислав `X-Amemo-Agent` (спорное решение 4).
- Ограничение частоты — в памяти одного процесса; перезапуск его сбрасывает, распределённый перебор с многих адресов оно не останавливает (перебор 256-битного секрета и так бесполезен, но строки `access_log` от отказов растут).
- Отказ во входе пишет строку в `access_log`; при атаке с многих адресов журнал растёт без предела (строки не удаляются по построению).
- Оператор сервера с доступом к его терминалу может запустить обслуживание из CLI (`amemo maintain`): по сети оно выключено, на машине — дело оператора.
- Сравнение по хэшу в индексе базы — не постоянное время; это время поиска хэша, а не токена.
- Время ответа приглашения выровнено только для отказов (`JOIN_FLOOR`); успех отличим по времени — и по ответу.

## Маршруты HTTP и инструменты MCP: наименьшая роль в режиме команды

Таблица собрана перечислением маршрутов приложения (`create_app(...).routes`) и инструментов (`mcp.build(...)`), а не по памяти; её полноту держит `tests/test_team_service.py::test_every_route_of_the_service_has_a_rule` и `test_every_mcp_tool_has_a_rule`. «Guard» — `session.Guard._team_principal`; маршрута без строки нет — Guard отвечает 403, а тест падает.

Итоги HTTP: none — 6, reader — 44, member — 8, admin — 25, off — 49; всего 132.

| # | Метод | Путь | Модуль | Наименьшая роль | Где проверяется | Почему выключено |
|---|---|---|---|---|---|---|
| 1 | GET | `/health` | app | none | Guard: строка NONE |  |
| 2 | GET | `/api/v1/session` | http_v1 | reader | Guard → access.decide |  |
| 3 | GET | `/api/v1/search` | http_v1 | reader | Guard → access.decide |  |
| 4 | POST | `/api/v1/thought-suggestions` | http_v1 | reader | Guard → access.decide |  |
| 5 | GET | `/api/v1/similar` | http_v1 | reader | Guard → access.decide |  |
| 6 | GET | `/api/v1/crystals` | http_v1 | reader | Guard → access.decide |  |
| 7 | POST | `/api/v1/crystals` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 8 | PATCH | `/api/v1/crystals/{id}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 9 | POST | `/api/v1/crystals/{id}/atoms` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 10 | POST | `/api/v1/crystals/{id}/merge` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 11 | GET | `/api/v1/folders` | http_v1 | reader | Guard → access.decide |  |
| 12 | POST | `/api/v1/folders` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 13 | DELETE | `/api/v1/folders/{path:path}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 14 | PATCH | `/api/v1/folders/{path:path}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 15 | GET | `/api/v1/records` | http_v1 | reader | Guard → access.decide |  |
| 16 | POST | `/api/v1/records/move` | http_v1 | member | Guard → access.decide |  |
| 17 | GET | `/api/v1/records/{ref}` | http_v1 | reader | Guard → access.decide |  |
| 18 | GET | `/api/v1/records/{ref}/history` | http_v1 | reader | Guard → access.decide |  |
| 19 | GET | `/api/v1/records/{ref}/links` | http_v1 | reader | Guard → access.decide |  |
| 20 | GET | `/api/v1/link-proposals` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 21 | POST | `/api/v1/link-proposals` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 22 | GET | `/api/v1/link-proposals/{id}` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 23 | POST | `/api/v1/link-proposals/{id}/resolve` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 24 | POST | `/api/v1/link-proposals/{id}/release` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 25 | POST | `/api/v1/link-reviews/claim` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 26 | GET | `/api/v1/link-changes` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 27 | POST | `/api/v1/links/{id}/withdraw` | http_v1 | off | Guard → access.decide | только владелец личного кристалла |
| 28 | GET | `/api/v1/link-vetoes` | http_v1 | off | Guard → access.decide | ключи прогонов обслуживания |
| 29 | POST | `/api/v1/link-vetoes/{id}/restore` | http_v1 | off | Guard → access.decide | только владелец личного кристалла |
| 30 | PATCH | `/api/v1/records/{ref}/folder` | http_v1 | member | Guard → access.decide |  |
| 31 | GET | `/api/v1/records/{ref}/properties` | http_v1 | reader | Guard → access.decide |  |
| 32 | GET | `/api/v1/entities/{ref}/card` | http_v1 | reader | Guard → access.decide |  |
| 33 | GET | `/api/v1/graph` | http_v1 | reader | Guard → access.decide |  |
| 34 | GET | `/api/v1/graph/roles` | http_v1 | reader | Guard → access.decide |  |
| 35 | GET | `/api/v1/graph/roles/bridge` | http_v1 | reader | Guard → access.decide |  |
| 36 | GET | `/api/v1/changes` | http_v1 | reader | Guard → access.decide |  |
| 37 | GET | `/api/v1/objects` | http_v1 | reader | Guard → access.decide |  |
| 38 | POST | `/api/v1/objects` | http_v1 | member | Guard → access.decide |  |
| 39 | GET | `/api/v1/objects/{id}` | http_v1 | reader | Guard → access.decide |  |
| 40 | GET | `/api/v1/objects/{id}/versions/{n}/content` | http_v1 | reader | Guard → access.decide |  |
| 41 | GET | `/api/v1/objects/{id}/versions/{n}/text` | http_v1 | reader | Guard → access.decide |  |
| 42 | GET | `/api/v1/objects/{id}/versions/{n}/sheet` | http_v1 | reader | Guard → access.decide |  |
| 43 | GET | `/api/v1/review/queue` | http_v1 | reader | Guard → access.decide |  |
| 44 | GET | `/api/v1/review/items` | http_v1 | reader | Guard → access.decide |  |
| 45 | GET | `/api/v1/review/items/{id}` | http_v1 | reader | Guard → access.decide |  |
| 46 | POST | `/api/v1/review/items/{id}/resolve` | http_v1 | member | Guard → access.decide |  |
| 47 | POST | `/api/v1/review/enqueue` | http_v1 | member | Guard → access.decide |  |
| 48 | POST | `/api/v1/changesets/{id}/revert` | http_v1 | member (только человек; участник — свой, администратор — любой) | Guard → access.decide + access.own_changeset |  |
| 49 | GET | `/api/v1/review/stats` | http_v1 | reader | Guard → access.decide |  |
| 50 | GET | `/api/v1/tasks` | http_v1 | reader | Guard → access.decide |  |
| 51 | POST | `/api/v1/tasks` | http_v1 | member | Guard → access.decide |  |
| 52 | POST | `/api/v1/submit` | http_v1 | member | Guard → access.decide |  |
| 53 | GET | `/api/v1/drafts` | http_v1 | off | Guard → access.decide | устройство локальной службы |
| 54 | PUT | `/api/v1/drafts/{id}` | http_v1 | off | Guard → access.decide | устройство локальной службы |
| 55 | DELETE | `/api/v1/drafts/{id}` | http_v1 | off | Guard → access.decide | устройство локальной службы |
| 56 | GET | `/api/v1/vocab/{scheme}` | http_v1 | reader | Guard → access.decide |  |
| 57 | GET | `/api/v1/tags` | http_v1 | reader | Guard → access.decide |  |
| 58 | GET | `/api/v1/suggest` | http_v1 | reader | Guard → access.decide |  |
| 59 | GET | `/api/v1/templates` | http_v1 | reader | Guard → access.decide |  |
| 60 | PUT | `/api/v1/packs/mine/templates/{code}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 61 | DELETE | `/api/v1/packs/mine/templates/{code}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 62 | GET | `/api/v1/base` | http_v1 | reader | Guard → access.decide |  |
| 63 | GET | `/api/v1/backups` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 64 | GET | `/api/v1/updates` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 65 | PUT | `/api/v1/updates` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 66 | POST | `/api/v1/updates/check` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 67 | POST | `/api/v1/updates/install` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 68 | POST | `/api/v1/bundles/export` | http_v1 | reader | Guard → access.decide |  |
| 69 | POST | `/api/v1/bundles/inspect` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 70 | POST | `/api/v1/bundles/import` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 71 | GET | `/api/v1/bundles/{id}/download` | http_v1 | reader | Guard → access.decide |  |
| 72 | GET | `/api/v1/bundles/{id}/report` | http_v1 | reader | Guard → access.decide |  |
| 73 | POST | `/api/v1/migrations/inspect` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 74 | POST | `/api/v1/migrations` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 75 | GET | `/api/v1/migrations/{id}` | http_v1 | admin (только человек) | Guard → access.decide |  |
| 76 | GET | `/api/v1/openapi.json` | http_v1 | reader | Guard → access.decide |  |
| 77 | GET | `/api/v1/chat/agents` | http_chat | off | Guard → access.decide | Катализ |
| 78 | PUT | `/api/v1/chat/agents` | http_chat | off | Guard → access.decide | Катализ |
| 79 | GET | `/api/v1/chat/providers` | http_chat | off | Guard → access.decide | Катализ |
| 80 | GET | `/api/v1/chat/providers/{provider}/models` | http_chat | off | Guard → access.decide | Катализ |
| 81 | POST | `/api/v1/chat/providers/{provider}/accounts` | http_chat | off | Guard → access.decide | Катализ |
| 82 | PUT | `/api/v1/chat/providers/{provider}/accounts` | http_chat | off | Guard → access.decide | Катализ |
| 83 | DELETE | `/api/v1/chat/providers/{provider}/accounts/{account}` | http_chat | off | Guard → access.decide | Катализ |
| 84 | POST | `/api/v1/chat/providers/{provider}/login` | http_chat | off | Guard → access.decide | Катализ |
| 85 | DELETE | `/api/v1/chat/conversations/{slot}` | http_chat | off | Guard → access.decide | Катализ |
| 86 | GET | `/api/v1/chat/conversations/{slot}` | http_chat | off | Guard → access.decide | Катализ |
| 87 | POST | `/api/v1/chat/conversations/{slot}` | http_chat | off | Guard → access.decide | Катализ |
| 88 | POST | `/api/v1/chat/conversations/{slot}/turns/{turn_id:uuid}/apply` | http_chat | off | Guard → access.decide | Катализ |
| 89 | GET | `/api/v1/records/{ref}/derived` | http_derived | reader | Guard → access.decide |  |
| 90 | POST | `/api/v1/records/{ref}/split/preview` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 91 | POST | `/api/v1/records/{ref}/split` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 92 | POST | `/api/v1/splits/{id}/undo` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 93 | POST | `/api/v1/molecules` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 94 | GET | `/api/v1/molecules/{id}` | http_derived | reader | Guard → access.decide |  |
| 95 | PATCH | `/api/v1/molecules/{id}` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 96 | POST | `/api/v1/molecules/{id}/members/add` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 97 | POST | `/api/v1/molecules/{id}/members/remove` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 98 | POST | `/api/v1/molecules/{id}/dissolve` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 99 | POST | `/api/v1/molecules/{id}/restore` | http_derived | off | Guard → access.decide | только владелец личного кристалла |
| 100 | GET | `/api/v1/records/{ref}/kind` | http_enrichment | reader | Guard → access.decide |  |
| 101 | PUT | `/api/v1/records/{ref}/kind` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 102 | POST | `/api/v1/records/{ref}/kind/pin` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 103 | POST | `/api/v1/records/{ref}/kind/unpin` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 104 | GET | `/api/v1/enrichment/proposals` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 105 | POST | `/api/v1/enrichment/proposals/{id}/withdraw` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 106 | POST | `/api/v1/enrichment/proposals/{id}/rollback` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 107 | POST | `/api/v1/enrichment/proposals/{id}/accept` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 108 | POST | `/api/v1/enrichment/proposals/{id}/reject` | http_enrichment | off | Guard → access.decide | только владелец личного кристалла |
| 109 | GET | `/api/v1/speech` | http_speech | off | Guard → access.decide | устройство локальной службы |
| 110 | PUT | `/api/v1/speech` | http_speech | off | Guard → access.decide | устройство локальной службы |
| 111 | POST | `/api/v1/speech/models` | http_speech | off | Guard → access.decide | устройство локальной службы |
| 112 | POST | `/api/v1/speech/transcribe` | http_speech | off | Guard → access.decide | устройство локальной службы |
| 113 | GET | `/api/v1/maintenance` | maintenance_http | off | Guard → access.decide | Катализ |
| 114 | PUT | `/api/v1/maintenance` | maintenance_http | off | Guard → access.decide | Катализ |
| 115 | POST | `/api/v1/maintenance/run` | maintenance_http | off | Guard → access.decide | Катализ |
| 116 | GET | `/join` | http_team | none | Guard: строка NONE |  |
| 117 | POST | `/api/v1/join` | http_team | none | Guard: строка NONE + access.Limits.join |  |
| 118 | GET | `/api/v1/team/members` | http_team | admin (только человек) | Guard → access.decide |  |
| 119 | PATCH | `/api/v1/team/members/{uid}` | http_team | admin (только человек) | Guard → access.decide |  |
| 120 | DELETE | `/api/v1/team/members/{uid}` | http_team | admin (только человек) | Guard → access.decide |  |
| 121 | GET | `/api/v1/team/invitations` | http_team | admin (только человек) | Guard → access.decide |  |
| 122 | POST | `/api/v1/team/invitations` | http_team | reader (только человек) | Guard → access.decide + access.may_invite (http_team) |  |
| 123 | DELETE | `/api/v1/team/invitations/{id}` | http_team | admin (только человек) | Guard → access.decide |  |
| 124 | GET | `/api/v1/team/tokens` | http_team | reader (только человек) | Guard → access.decide + access.may_see_all для ?all (http_team) |  |
| 125 | DELETE | `/api/v1/team/tokens/{id}` | http_team | reader (только человек) | Guard → access.decide + access.may_revoke (http_team) |  |
| 126 | GET | `/api/v1/team/log` | http_team | admin (только человек) | Guard → access.decide |  |
| 127 | DELETE | `/mcp` | mcp | reader | Guard → access.decide; инструменты — mcp._Server.call_tool |  |
| 128 | GET | `/mcp` | mcp | reader | Guard → access.decide; инструменты — mcp._Server.call_tool |  |
| 129 | POST | `/mcp` | mcp | reader | Guard → access.decide; инструменты — mcp._Server.call_tool |  |
| 130 | GET | `/` | ui | none | Guard: строка NONE |  |
| 131 | GET | `/ui` | ui | none | Guard: строка NONE |  |
| 132 | GET | `/ui/{path:path}` | ui | none | Guard: строка NONE |  |

Итоги MCP: reader — 13, member — 11, off — 10; всего 34.

| # | Инструмент | Наименьшая роль | Где проверяется | Почему выключено |
|---|---|---|---|---|
| 1 | `amemo_browse` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 2 | `amemo_card` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 3 | `amemo_enrich_propose` | off | mcp._Server.call_tool → access.tool_refusal | Катализ (обогащение, заметки хранителя) |
| 4 | `amemo_enrich_queue` | off | mcp._Server.call_tool → access.tool_refusal | Катализ (обогащение, заметки хранителя) |
| 5 | `amemo_enrich_review` | off | mcp._Server.call_tool → access.tool_refusal | Катализ (обогащение, заметки хранителя) |
| 6 | `amemo_explore` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 7 | `amemo_explorer_view` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 8 | `amemo_get` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 9 | `amemo_graph_bridge` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 10 | `amemo_graph_roles` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 11 | `amemo_helpful` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 12 | `amemo_hook` | off | mcp._Server.call_tool → access.tool_refusal | читает файлы на машине службы |
| 13 | `amemo_keeper_note` | off | mcp._Server.call_tool → access.tool_refusal | Катализ (обогащение, заметки хранителя) |
| 14 | `amemo_link_changes` | off | mcp._Server.call_tool → access.tool_refusal | ключи прогонов обслуживания |
| 15 | `amemo_link_propose` | off | mcp._Server.call_tool → access.tool_refusal | ключи прогонов обслуживания |
| 16 | `amemo_link_review_claim` | off | mcp._Server.call_tool → access.tool_refusal | ключи прогонов обслуживания |
| 17 | `amemo_link_review_release` | off | mcp._Server.call_tool → access.tool_refusal | ключи прогонов обслуживания |
| 18 | `amemo_link_review_resolve` | off | mcp._Server.call_tool → access.tool_refusal | ключи прогонов обслуживания |
| 19 | `amemo_mark_object` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 20 | `amemo_move` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 21 | `amemo_object_status` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 22 | `amemo_review_claim` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 23 | `amemo_review_release` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 24 | `amemo_review_resolve` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 25 | `amemo_search` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 26 | `amemo_similar` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 27 | `amemo_submit` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 28 | `amemo_task_cancel` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 29 | `amemo_task_claim` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 30 | `amemo_task_done` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 31 | `amemo_task_release` | member | mcp._Server.call_tool → access.tool_refusal |  |
| 32 | `amemo_tasks` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 33 | `amemo_timeline` | reader | mcp._Server.call_tool → access.tool_refusal |  |
| 34 | `amemo_vocab` | reader | mcp._Server.call_tool → access.tool_refusal |  |

## Файлы

| Файл | Что делает |
|------|-----------|
| `amemo/sql/0033_team.sql` (новый) | `member`, `access_token`, `invitation`, `access_log` (только добавление), `remote` |
| `amemo/team.py` (новый) | режим команды, приглашения, вход по приглашению и по токену, роли, исключение, журнал |
| `amemo/settings.py` | `public_url`, `trusted_proxies` |
| `amemo/service/server.py` | `team_exposure`, `team_mode`, `exposure(..., team=)` |
| `amemo/service/access.py` (новый) | таблицы `HTTP` и `TOOLS`, решения, адрес клиента, ограничение частоты |
| `amemo/service/session.py` | Guard: режим команды, вход по токену участника, `owner` запроса, `503 team_restart` |
| `amemo/service/app.py` | режим входа в lifespan (`_access_mode`), `TeamProbe`, `owner(request)` из Guard, маршруты `http_team` |
| `amemo/service/http_team.py` (новый) | `/join`, `/api/v1/join`, `/api/v1/team/*` |
| `amemo/service/http_v1.py` | `Session.role`, человек участника в `Session.person` |
| `amemo/service/mcp.py` | проверка инструмента по `access.TOOLS`, агент и владелец вызова на сервере команды |
| `amemo/service/problems.py` | `TeamError` → problem+json, заголовки кодов |
| `amemo/remote.py` (новый), `amemo/cli/commands/team.py`, `amemo/cli/commands/remote.py` (новые), `amemo/cli/commands/__init__.py` | CLI |
| `amemo/backup.py` | числа таблиц доступа, `remote` в `NO_DATA`, отзыв токенов при восстановлении |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml`, `web/src/api/schema.d.ts` | контракт и типы веба |
| `web/src/routes/join.tsx` (новый), `web/src/routes/__root.tsx`, `web/src/routeTree.gen.ts`, `web/src/i18n/{en,ru}.json` | страница приглашения |
| `docker-compose.team.yml`, `deploy/team/Caddyfile`, `.env.team.example` (новые), `.gitignore`, `.github/workflows/ci.yml` | развёртывание |
| `docs/team-server.md` (новый) | требования, запуск, первый администратор, приглашения, копии, обновление, что пишется в журналы |
| `tests/test_db.py`, `tests/test_sql_schema.py`, `tests/test_team*.py` (новые), `tests/test_service_core.py`, `tests/test_service_contract.py`, `tests/test_vault_recovery.py` | проверки |

---

### Task 1: План и решения в спецификации

**Files:** Create `docs/superpowers/plans/2026-12-14-amemo-team-crystal-service.md`; Modify `docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md`.

- [ ] **Step 1: Спецификация.** Дописать решения 14 декабря 2026 года:

```diff
diff --git a/docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md b/docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md
index 7e87aad..69e1f5b 100644
--- a/docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md
+++ b/docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md
@@ -35,7 +35,7 @@
 |---------|-----------|
 | `member` | человек (`person.uid`), роль, когда принят, кем, когда исключён |
 | `access_token` | хэш токена, человек, название устройства, когда создан, когда использован последний раз, когда отозван |
-| `invitation` | хэш кода, роль, кто создал, срок действия, кем и когда использовано |
+| `invitation` | хэш кода, роль (или участник — у приглашения устройства), кто создал, срок действия, кем и когда использовано |
 | `access_log` | вход по приглашению, выдача и отзыв токена, смена роли, исключение, отказы во входе |
 
 Роли:
@@ -53,9 +53,18 @@
 - Исключённый участник теряет доступ сразу: его токены отзываются. Его записи остаются, с его именем.
 - Токен принадлежит человеку. Модель участника пишет по тому же токену с заголовком `X-Amemo-Agent`; в пакете
   остаются и модель, и человек. Записи модели, как и сейчас, черновики до проверки человеком.
+- Имена `model:amemo-…` (агенты самой программы — их пакеты без человека) и `model:member.…` в заголовке участнику
+  недоступны (400 `bad_agent`): пакет участника всегда несёт его человека. Модель участника без заголовка на `/mcp` —
+  `model:member.<имя агента участника>`; у разных участников эти имена разные.
+- Раскладывать по папкам — переносить записи в существующие папки. Перенос в несуществующий путь создаёт папку, поэтому
+  на сервере команды так может только администратор.
 - Токен проверяется по базе при каждом запросе (с коротким кэшем), поэтому отзыв действует без перезапуска.
 - Файл `amemo-tokens.toml` продолжает работать для службы без команды (один человек, свой сервер). Режим команды
   включается командой `amemo team init` и после этого файл не читается.
+- Режим команды хранится строкой `meta` с ключом `team` и временем включения (`since`); её пишет `amemo team init`,
+  и сам он не выключается никогда. `amemo team init` создаёт первое приглашение администратора и показывает его один
+  раз. Повторный `amemo team init` не создаёт нового приглашения администратора, пока есть неиспользованное
+  (и не истёкшее) приглашение администратора или хотя бы один администратор, — он сообщает состояние.
 
 ## Приглашение
 
@@ -72,6 +81,25 @@
 Идентификатор человека рождается у человека; сервер выдаёт его, только если участник пришёл без него
 (решение подпроекта 2).
 
+Идентификатор не секрет: любой читатель видит его в пакетах. Поэтому (решение владельца, 14 декабря 2026 года):
+
+- **Обычное приглашение никогда не присоединяет к уже известному человеку.** Присланный идентификатор, который в
+  этом кристалле уже есть (у участника или у человека, известного только по перенесённым записям), — отказ. Тому, у
+  кого нет верного кода, этот отказ неотличим от прочих отказов приглашения; с верным кодом ответ — 409
+  `identity_taken`, и код при этом не тратится.
+- **Второе устройство — приглашение устройства** (`invitation.member` — участник, для которого оно создано). Его
+  создаёт сам участник своим токеном (обычный путь) или администратор для любого участника — восстановление, когда
+  участник потерял все устройства. Приглашение устройства присоединяет к названному участнику и сохраняет его роль;
+  оно одноразовое и по умолчанию живёт 24 часа. Приглашение устройства, которое администратор создал для другого
+  участника, пишется в `access_log` отдельным действием с обоими людьми, и участник видит его в своём списке
+  устройств.
+- **Приглашение действует, пока его создатель вправе его выдать.** Исключение участника делает истёкшими все
+  неиспользованные приглашения, которые он создал; понижение администратора — те, что выдаёт только администратор
+  (свои устройства пониженный по-прежнему приглашает). При использовании сервер ещё раз сверяет создателя: он
+  действующий участник, и обычное приглашение или приглашение чужого устройства — только если он администратор.
+- **Оставшийся предел.** Новичок может предъявить идентификатор человека, которого в этом кристалле ещё нет:
+  доказательства владения идентификатором нет, и первый, кто вошёл с ним, держит его здесь.
+
 ## Что получает участник после этого подпроекта
 
 - Веб-интерфейс сервера в браузере: вход по токену, вся работа с командным кристаллом.
@@ -92,11 +120,18 @@ amemo.
 
 ## Защита
 
-- Ограничение частоты: отказы во входе и попытки принять приглашение считаются по адресу; после порога — задержка
-  и ответ 429.
+- Ограничение частоты: отказы во входе и отказы в приглашении считаются по адресу клиента (IPv6 — по сети /64);
+  после порога — ответ 429 с `Retry-After`. Верный токен проверяется раньше порога и не блокируется никогда;
+  удачный вход по приглашению не считается.
 - Код приглашения и токен — случайные 256 бит; в базе только хэши.
 - Запуск на сетевом адресе без HTTPS-адреса в `public_url` в режиме команды запрещён.
-- Отказы и действия с доступом пишутся в `access_log`; администратор видит его.
+- Отказы и действия с доступом пишутся в `access_log`; администратор видит его. Отказы — сводкой: не больше одной
+  строки на адрес и действие за 10 минут и не больше 10 строк отказов в минуту, число пропущенных — в следующей
+  строке. Строки отказов старше 30 дней и сверх последних 20 000 служба удаляет; строки входов, приглашений, токенов,
+  ролей и исключений не удаляются никогда.
+- Восстановление копии сервера отзывает все токены и делает истёкшими неиспользованные приглашения; состав и роли —
+  на момент копии, поэтому восстановление показывает их с временем копии, чтобы оператор повторил исключения и
+  понижения, сделанные после неё.
 - Резервная копия сервера содержит таблицы доступа; токены в ней — только хэшами.
 
 ## API и CLI
@@ -106,14 +141,18 @@ amemo.
 - `POST /join` — код, имя, идентификатор человека (если есть), название устройства → токен, участник, кристалл.
 - `GET /team/members`, `PATCH /team/members/{uid}` (роль), `DELETE /team/members/{uid}`.
 - `GET /team/invitations`, `POST /team/invitations`, `DELETE /team/invitations/{id}`.
-- `GET /team/tokens` (свои устройства), `DELETE /team/tokens/{id}`; администратор видит и отзывает любые.
+- `GET /team/tokens` (свои устройства и ждущие приглашения устройств для себя), `DELETE /team/tokens/{id}`;
+  администратор видит и отзывает любые. `POST /team/invitations` с `member` — приглашение устройства: участник —
+  для себя, администратор — для любого.
 - `GET /team/log`.
 - `Session` получает `role`.
 
-CLI сервера: `amemo team init`, `amemo team invite --role РОЛЬ [--days N]`, `amemo team members`,
+CLI сервера: `amemo team init`, `amemo team invite --role РОЛЬ [--days N]` и
+`amemo team invite --member UID [--hours N]` (приглашение устройства), `amemo team members`,
 `amemo team role UID РОЛЬ`, `amemo team remove UID`, `amemo team log`.
 
-CLI участника: `amemo remote add АДРЕС КОД [--name ИМЯ]`, `amemo remote list`, `amemo remote remove ИМЯ`.
+CLI участника: `amemo remote add АДРЕС [КОД] [--name ИМЯ]` (без кода — со стандартного ввода, чтобы он не
+попал в историю оболочки; переадресации клиент не выполняет, чтобы токен не ушёл на другой адрес), `amemo remote list`, `amemo remote remove ИМЯ`.
 
 ## Интерфейс
```

- [ ] **Step 2: Коммит, PR и CI.**

```bash
git add docs/superpowers/plans/2026-12-14-amemo-team-crystal-service.md docs/superpowers/specs/2026-12-13-amemo-team-crystal-service-design.md
git commit -F /tmp/msg   # docs(plan): add the team crystal service plan
git push -u origin feat/team-crystal
gh pr create --draft --base main --title "feat(team): team crystal service with invitations and roles" --body-file /tmp/pr.md
gh pr checks --watch
```

### Task 2: Миграция `0033_team.sql`

**Files:** Create `amemo/sql/0033_team.sql`; Modify `tests/test_db.py`, `tests/test_sql_schema.py`.

- [ ] **Step 1: Тесты.** `MIGRATIONS` += `"0033_team.sql"`; `PROTECTED` += `"access_log"`; перечни новых таблиц — в `NOT_ENUM`; новый тест — хэши, каскад `uid`, неизменяемый журнал:

```diff
diff --git a/tests/test_db.py b/tests/test_db.py
index 23e9a6e..669104a 100644
--- a/tests/test_db.py
+++ b/tests/test_db.py
@@ -18,7 +18,8 @@ MIGRATIONS = ["0001_core.sql", "0002_objects.sql", "0003_packs.sql", "0004_hub.s
               "0021_enrichment_definition.sql", "0022_kind_alias.sql", "0023_maintenance_run_id.sql",
               "0024_revision_clarity.sql", "0025_agent_chat.sql", "0026_keeper_turn.sql", "0027_keeper_grouping.sql",
               "0028_keeper_review.sql", "0029_objects_as_atoms.sql", "0030_keeper_accounts.sql",
-              "0031_person.sql", "0032_crystal.sql"]
+              "0031_person.sql", "0032_crystal.sql", "0033_team.sql",
+              "0034_access_log_refusals.sql"]
 
 
 def test_migration_files_are_listed():
@@ -40,7 +41,7 @@ def test_trigger_functions_are_renamed(pg):
                                       "AND pronamespace = current_schema()::regnamespace")}
     assert names == {"amemo_forbid_change", "amemo_revision_review", "amemo_link_retire", "amemo_source_check",
                      "amemo_review_item_check", "amemo_verbatim_revision",
-                     "amemo_changeset_person", "amemo_main_crystal"}
+                     "amemo_changeset_person", "amemo_main_crystal", "amemo_access_log_guard"}
 
 
 def test_migrate_needs_utf8_database():
@@ -182,7 +183,7 @@ def test_missing_migration_file_is_refused(pg, tmp_path, monkeypatch):
 
 PROTECTED = ["atom_revision", "link", "changeset", "status_log", "atom_about", "atom_derived",
              "template", "object", "object_path", "object_version", "object_status", "source",
-             "review_item", "verification", "import_history", "folder_log", "crystal_log"]
+             "review_item", "verification", "import_history", "folder_log", "crystal_log", "access_log"]
 
 
 @pytest.mark.parametrize("table", PROTECTED)
@@ -256,6 +257,46 @@ def test_changeset_person_is_the_only_column_that_changes(pg):
         pg.execute("INSERT INTO person (uid, agent) VALUES (%s, 'model:claude')", (ids.uuid7(),))
     pg.execute("INSERT INTO person (uid, name) VALUES (%s, 'гость')", (ids.uuid7(),))     # без агента — можно
 
+
+def test_team_tables_keep_only_hashes_and_follow_the_person(pg):
+    """0033: токены и приглашения — только sha256; участник, токен и приглашение идут за uid человека (adopt);
+    журнал доступа не меняется."""
+    db.migrate(pg)
+    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
+    first, second = ids.uuid7(), ids.uuid7()
+    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
+    pg.execute("INSERT INTO member (person, role) VALUES (%s, 'admin')", (first,))
+    pg.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, %s, %s, 'laptop')",
+               (ids.uuid7(), DIGEST, first))
+    pg.execute("INSERT INTO invitation (id, hash, member, expires_at) VALUES (%s, %s, %s, now() + interval '1 day')",
+               (ids.uuid7(), "sha256:" + "cd" * 32, first))
+    pg.execute("INSERT INTO access_log (action, actor) VALUES ('join', %s)", (first,))
+    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))
+    assert pg.execute("SELECT (SELECT person FROM member), (SELECT person FROM access_token), "
+                      "(SELECT member FROM invitation), (SELECT actor FROM access_log)").fetchone() == \
+        (second, second, second, first)
+    with pytest.raises(psycopg.errors.CheckViolation):
+        pg.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, 'secret', %s, 'x')",
+                   (ids.uuid7(), second))
+    with pytest.raises(psycopg.errors.CheckViolation):
+        pg.execute("INSERT INTO member (person, role) VALUES (%s, 'owner')", (ids.uuid7(),))
+    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице access_log запрещено"):
+        pg.execute("DELETE FROM access_log")
+    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице access_log запрещено"):
+        pg.execute("UPDATE access_log SET address = 'x'")
+
+
+def test_only_refusal_rows_of_the_access_log_are_deleted(pg):
+    """0034: строки отказов (sign_in_refused, join_refused) удаляются — их чистит служба; любые другие — нет."""
+    db.migrate(pg)
+    pg.execute("INSERT INTO access_log (action, address) VALUES ('sign_in_refused', '203.0.113.1'), "
+               "('join_refused', '203.0.113.2'), ('join', NULL), ('member_remove', NULL), ('token_revoke', NULL), "
+               "('role_change', NULL)")
+    assert pg.execute("DELETE FROM access_log WHERE action IN ('sign_in_refused', 'join_refused')").rowcount == 2
+    for action in ("join", "member_remove", "token_revoke", "role_change"):
+        with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице access_log запрещено"):
+            pg.execute("DELETE FROM access_log WHERE action = %s", (action,))
+
 DIGEST = "sha256:" + "ab" * 32
 NFD = unicodedata.normalize("NFD", "й.pdf")
```

```diff
diff --git a/tests/test_sql_schema.py b/tests/test_sql_schema.py
index 49c1992..ee4d34a 100644
--- a/tests/test_sql_schema.py
+++ b/tests/test_sql_schema.py
@@ -70,6 +70,11 @@ NOT_ENUM = {
     ("enrich_review", "outcome"),
     # Учётные записи хранителя с ключом API: у каких провайдеров они бывают.
     ("keeper_account", "provider"),
+    # Командный кристалл: роль участника и приглашения, действие журнала доступа, роль в подключённом кристалле.
+    ("member", "role"),
+    ("invitation", "role"),
+    ("access_log", "action"),
+    ("remote", "role"),
 }
 
 # поля записей схемы, которых нет в теле ревизии, → где они хранятся
```

- [ ] **Step 2: Миграция.**

```sql
-- Командный кристалл: участники, токены, приглашения, журнал доступа (спецификация
-- 2026-12-13-amemo-team-crystal-service-design, раздел «Люди, роли, токены»), и запись о подключённом кристалле
-- в своём amemo (remote). Режим команды включает amemo team init строкой meta 'team' (amemo/team.py): после неё
-- служба не читает файл токенов. id выдаёт только amemo/ids.py.

-- участник сервера — участник командного кристалла; исключённый остаётся строкой (его записи — с его именем)
CREATE TABLE member (
    person     uuid PRIMARY KEY REFERENCES person (uid) ON UPDATE CASCADE,
    role       text NOT NULL CHECK (role IN ('reader', 'member', 'admin')),
    joined_at  timestamptz NOT NULL DEFAULT now(),
    invited_by uuid REFERENCES person (uid) ON UPDATE CASCADE,
    removed_at timestamptz,
    removed_by uuid REFERENCES person (uid) ON UPDATE CASCADE,
    CHECK (removed_by IS NULL OR removed_at IS NOT NULL)
);
CREATE INDEX member_admin ON member (role) WHERE removed_at IS NULL;

-- токен — 256 случайных бит; хранится только sha256 (hash), сам токен показывается один раз
CREATE TABLE access_token (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    hash         text NOT NULL UNIQUE CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
    person       uuid NOT NULL REFERENCES member (person) ON UPDATE CASCADE,
    device       text NOT NULL CHECK (btrim(device) <> '' AND length(device) <= 200),
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    revoked_at   timestamptz,
    revoked_by   uuid REFERENCES person (uid) ON UPDATE CASCADE
);
CREATE INDEX access_token_person ON access_token (person) WHERE revoked_at IS NULL;

-- приглашение: код — 256 случайных бит, хранится sha256; одноразовое, со сроком. Обычное несёт роль нового
-- участника; приглашение устройства (member) — для уже принятого участника: его второе устройство, роль — его
CREATE TABLE invitation (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    hash       text NOT NULL UNIQUE CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
    role       text CHECK (role IN ('reader', 'member', 'admin')),
    member     uuid REFERENCES member (person) ON UPDATE CASCADE,
    created_by uuid REFERENCES person (uid) ON UPDATE CASCADE,       -- NULL — CLI сервера (amemo team)
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    used_by    uuid REFERENCES person (uid) ON UPDATE CASCADE,
    CHECK ((role IS NULL) <> (member IS NULL)),
    CHECK ((used_at IS NULL) = (used_by IS NULL)),
    CHECK (expires_at > created_at)
);

-- журнал доступа: только добавление. actor и person — uid без внешнего ключа: строка журнала не меняется и тогда,
-- когда amemo identity adopt меняет uid
CREATE TABLE access_log (
    id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at      timestamptz NOT NULL DEFAULT now(),
    action  text NOT NULL CHECK (action IN ('team_init', 'invite', 'device_invite', 'device_invite_for_member',
                                             'invitation_delete', 'join', 'join_device', 'join_refused',
                                             'token_revoke', 'role_change', 'member_remove', 'sign_in_refused')),
    actor   uuid,
    person  uuid,
    address text,
    detail  jsonb
);
CREATE INDEX access_log_at ON access_log (at);
CREATE TRIGGER access_log_immutable BEFORE UPDATE OR DELETE ON access_log
    FOR EACH ROW EXECUTE FUNCTION amemo_forbid_change();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON access_log
    FOR EACH STATEMENT EXECUTE FUNCTION amemo_forbid_change();

-- в своём amemo: подключённый командный кристалл (amemo remote add). Токен — открытым текстом в локальной базе,
-- как ключи Катализа (спорное решение 5); в резервную копию строки не попадают (amemo/backup.py: NO_DATA)
CREATE TABLE remote (
    id           uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    name         text NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9_.-]{0,62}$'),
    url          text NOT NULL,
    token        text NOT NULL,
    token_id     uuid,
    crystal      uuid,
    crystal_name text,
    role         text CHECK (role IN ('reader', 'member', 'admin')),
    member       uuid,
    added_at     timestamptz NOT NULL DEFAULT now(),
    checked_at   timestamptz,
    state        text
);
```

- [ ] **Step 3: Коммит и CI.** `git add amemo/sql/0033_team.sql tests/test_db.py tests/test_sql_schema.py`, `git commit -F` (`feat(team): add the tables of members, tokens, invitations and the access log`), `git push`, `gh pr checks --watch`.

### Task 3: `amemo/team.py` — данные команды

**Files:** Create `amemo/team.py`, `tests/test_team.py`.

- [ ] **Step 1: Тесты** (секреты — 256 бит и только хэши; init один раз; вход нового человека; чужой `uid` — отказ, код цел; неверные коды неотличимы; одноразовость; приглашение устройства; отзыв и исключение сразу; последний администратор, в том числе двумя соединениями под блокировкой; агент службы не достаётся участнику; защита таблиц):

```python
"""Командный кристалл на уровне базы (amemo/team.py): режим команды, приглашения, вход по токену, роли, последний
администратор (в том числе при двух одновременных соединениях), журнал доступа."""
import threading
import uuid

import psycopg
import pytest

from amemo import db, ids, identity, settings, team

pytest_plugins = ["test_service_write"]       # фикстура kb


def initialised(kb) -> dict:
    """Режим команды и первый администратор Анна: {code, admin, admin_token}."""
    made = team.init(kb)
    joined = team.join(kb, made["invitation"]["code"], name="Anna", device="laptop")
    return {"code": made["invitation"]["code"], "admin": uuid.UUID(joined["member"]["uid"]),
            "admin_token": joined["token"]}


def joined(kb, role: str, name: str, **kw) -> dict:
    made = team.invite(kb, role=role)
    return team.join(kb, made["code"], name=name, **kw)


def test_secrets_are_256_bits_and_only_hashes_are_stored(kb):
    world = initialised(kb)
    assert len(world["code"]) == 43 and world["admin_token"].startswith("amt_") and len(world["admin_token"]) == 47
    stored = kb.execute("SELECT hash FROM access_token UNION ALL SELECT hash FROM invitation").fetchall()
    assert stored and all(h.startswith("sha256:") for (h,) in stored)
    for table in ("access_token", "invitation", "access_log", "meta", "member", "person"):
        text = kb.execute(f"SELECT coalesce(string_agg(t::text, ' '), '') FROM {table} t").fetchone()[0]
        assert world["admin_token"] not in text and world["code"] not in text, table
    assert kb.execute("SELECT 1 FROM access_token WHERE hash = %s",
                      (settings.token_hash(world["admin_token"]),)).fetchone() is not None


def test_init_turns_team_mode_on_once_and_never_off(kb):
    assert not team.initialised(kb)
    first = team.init(kb)
    assert first["created"] and first["invitation"]["role"] == "admin" and team.initialised(kb)
    again = team.init(kb)                                      # ждёт неиспользованное приглашение — нового нет
    assert again["created"] is False and again["admin_invitations"] == 1 and "invitation" not in again
    team.join(kb, first["invitation"]["code"], name="Anna")
    assert team.init(kb)["created"] is False                   # есть администратор
    assert kb.execute("SELECT count(*) FROM invitation WHERE role = 'admin'").fetchone()[0] == 1
    assert [e["action"] for e in team.access_log(kb)["entries"]][-1] == "team_init"


def test_init_after_an_expired_admin_invitation_makes_a_new_one(kb):
    team.init(kb)
    kb.execute("UPDATE invitation SET created_at = now() - interval '9 days', expires_at = now() - interval '1 day'")
    assert team.init(kb)["created"] is True


def test_join_creates_a_person_member_and_token(kb):
    world = initialised(kb)
    ann = identity.find(kb, "person:anna")
    assert ann == {"uid": str(world["admin"]), "name": "Anna"}
    principal = team.authenticate(kb, world["admin_token"])
    assert (principal.person, principal.agent, principal.role) == (world["admin"], "person:anna", "admin")
    member = team.member(kb, world["admin"])
    assert member["role"] == "admin" and member["tokens"] == 1


def test_join_takes_the_presented_uid_of_a_new_person(kb):
    initialised(kb)
    mine = ids.uuid7()
    made = joined(kb, "member", "Boris", uid=str(mine))
    assert made["member"]["uid"] == str(mine) and made["member"]["role"] == "member"


def test_presented_uid_already_known_here_is_refused_and_the_code_is_kept(kb):
    world = initialised(kb)
    invitation = team.invite(kb, role="member")
    with pytest.raises(team.TeamError) as e:                   # чужой uid (администратора) — не присвоить
        team.join(kb, invitation["code"], name="Mallory", uid=str(world["admin"]))
    assert e.value.code == "identity_taken"
    agentless = ids.uuid7()                                     # человек, известный по перенесённым записям
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'гость')", (agentless,))
    with pytest.raises(team.TeamError, match="already known"):
        team.join(kb, invitation["code"], name="Mallory", uid=str(agentless))
    assert team.join(kb, invitation["code"], name="Boris")["member"]["role"] == "member"   # код не потрачен


def test_wrong_codes_are_indistinguishable(kb):
    world = initialised(kb)
    expired = team.invite(kb, role="member", hours=1)
    kb.execute("UPDATE invitation SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' "
               "WHERE id = %s", (expired["id"],))
    answers = set()
    for code in (world["code"], expired["code"], "x" * 43, "", None, 42, world["code"][:-1] + "A"):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, code, name="Eve", uid=str(world["admin"]))       # и с чужим uid — тот же ответ
        answers.add((e.value.code, e.value.status, str(e.value)))
    assert answers == {("invitation_invalid", 403, team.INVALID)}
    refused = [e for e in team.access_log(kb)["entries"] if e["action"] == "join_refused"]
    assert len(refused) == 7 and all(e["detail"] is None for e in refused)


def test_invitation_is_single_use(kb):
    initialised(kb)
    invitation = team.invite(kb, role="reader")
    team.join(kb, invitation["code"], name="Boris")
    with pytest.raises(team.TeamError, match=team.INVALID):
        team.join(kb, invitation["code"], name="Boris again")


def test_device_invitation_keeps_the_member_and_their_role(kb):
    world = initialised(kb)
    boris = joined(kb, "member", "Boris")
    uid = boris["member"]["uid"]
    device = team.invite(kb, member=uid, actor=uuid.UUID(uid))
    assert device["role"] is None
    expires = kb.execute("SELECT expires_at - created_at FROM invitation WHERE id = %s", (device["id"],)).fetchone()[0]
    assert expires.total_seconds() == team.DEVICE_HOURS * 3600
    second = team.join(kb, device["code"], name="ignored", uid=uid, device="phone")
    assert second["member"] == {**boris["member"]} and second["token"] != boris["token"]
    assert team.member(kb, uid)["tokens"] == 2
    other = team.invite(kb, member=uid, actor=world["admin"])         # восстановление администратором
    with pytest.raises(team.TeamError) as e:
        team.join(kb, other["code"], uid=str(world["admin"]))
    assert e.value.code == "identity_mismatch"
    actions = [(x["action"], x["actor"], x["person"]) for x in team.access_log(kb)["entries"]]
    assert ("device_invite", uid, uid) in actions
    assert ("device_invite_for_member", str(world["admin"]), uid) in actions
    pending = team.tokens(kb, person=uid)["device_invitations"]
    assert [p["id"] for p in pending] == [other["id"]] and pending[0]["created_by"] == str(world["admin"])


def test_revoked_token_and_removed_member_stop_at_once(kb):
    world = initialised(kb)
    boris = joined(kb, "member", "Boris")
    assert team.authenticate(kb, boris["token"]) is not None
    team.revoke_token(kb, boris["token_id"], actor=world["admin"])
    assert team.authenticate(kb, boris["token"]) is None
    carol = joined(kb, "member", "Carol")
    second = team.join(kb, team.invite(kb, member=carol["member"]["uid"])["code"])
    gone = team.remove(kb, carol["member"]["uid"], actor=world["admin"])
    assert gone["removed_at"] and gone["tokens"] == 0
    assert team.authenticate(kb, carol["token"]) is None and team.authenticate(kb, second["token"]) is None
    assert identity.find(kb, carol["member"]["agent"])["name"] == "Carol"        # записи и имя остаются


def test_last_admin_is_neither_removed_nor_demoted(kb):
    world = initialised(kb)
    for action in (lambda: team.remove(kb, world["admin"], actor=world["admin"]),
                   lambda: team.set_role(kb, world["admin"], "member", actor=world["admin"])):
        with pytest.raises(team.TeamError) as e:
            action()
        assert e.value.code == "last_admin"
    boris = joined(kb, "admin", "Boris")
    team.set_role(kb, world["admin"], "reader", actor=uuid.UUID(boris["member"]["uid"]))
    with pytest.raises(team.TeamError, match="last administrator"):
        team.remove(kb, boris["member"]["uid"], actor=None)


def test_two_connections_cannot_demote_the_last_two_admins_at_once(kb, dsn):
    """Два администратора, два соединения: каждое понижает другого. Блокировка изменений состава ставит их в
    очередь — второе видит, что администратор остался один, и получает last_admin."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "admin", "Boris")["member"]["uid"])
    other = db.connect(dsn)
    try:
        holder = db.connect(dsn)
        with holder.transaction():
            team._lock(holder)                               # первое соединение держит блокировку состава
            results = {}

            def demote(conn, who, key):
                try:
                    results[key] = team.set_role(conn, who, "member", actor=None)["role"]
                except team.TeamError as e:
                    results[key] = e.code
            first = threading.Thread(target=demote, args=(kb, world["admin"], "anna"))
            second = threading.Thread(target=demote, args=(other, boris, "boris"))
            first.start()
            second.start()
            first.join(0.5)
            second.join(0.5)
            assert results == {}                             # оба ждут блокировку
        first.join(10)
        second.join(10)
        holder.close()
    finally:
        other.close()
    assert sorted(results.values()) == ["last_admin", "member"]
    assert kb.execute("SELECT count(*) FROM member WHERE role = 'admin' AND removed_at IS NULL").fetchone()[0] == 1


def test_new_member_never_gets_the_agent_of_the_service_person(kb):
    initialised(kb)
    made = team.join(kb, team.invite(kb, role="member")["code"], name="Ann", reserved=frozenset({"person:ann"}))
    assert made["member"]["agent"] == "person:ann-2"
    russian = joined(kb, "reader", "Борис")
    assert russian["member"]["agent"] == "person:member"


def test_team_tables_are_guarded(kb):
    initialised(kb)
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице access_log запрещено"):
        kb.execute("UPDATE access_log SET action = 'join'")
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO invitation (id, hash, role, member, expires_at) VALUES (%s, %s, 'member', %s, "
                   "now() + interval '1 day')", (ids.uuid7(), "sha256:" + "0" * 64, ids.uuid7()))
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO access_token (id, hash, person, device) SELECT %s, 'plain', person, 'x' FROM member",
                   (ids.uuid7(),))


def test_owner_clash_is_found(kb):
    initialised(kb)
    assert team.owner_clash(kb, "person:anna") and not team.owner_clash(kb, "person:ann")


@pytest.mark.parametrize("how", ["remove", "demote"])
def test_invitations_of_a_removed_or_demoted_admin_stop_working(kb, how):
    """Исключение или понижение администратора делает его неиспользованные приглашения истёкшими (обычные и
    приглашения устройств других людей); пониженный сохраняет приглашение своего устройства."""
    world = initialised(kb)
    boris = joined(kb, "admin", "Boris")
    bid = uuid.UUID(boris["member"]["uid"])
    spare = team.invite(kb, role="admin", days=30, actor=bid)
    other = team.invite(kb, member=world["admin"], actor=bid)
    own = team.invite(kb, member=bid, actor=bid)
    if how == "remove":
        gone = team.remove(kb, bid, actor=world["admin"])
        assert gone["removed_at"]
    else:
        team.set_role(kb, bid, "reader", actor=world["admin"])
    for code in (spare["code"], other["code"]):
        with pytest.raises(team.TeamError) as e:
            team.join(kb, code, name="Boris again")
        assert e.value.code == "invitation_invalid"
    if how == "demote":
        assert team.join(kb, own["code"], uid=str(bid))["member"]["role"] == "reader"
    entry = next(e for e in team.access_log(kb)["entries"] if e["action"] in ("member_remove", "role_change"))
    assert entry["detail"]["invitations_expired"] == 2       # своё устройство исключённого удалено, а не истекло


def test_join_rechecks_the_issuer_even_when_the_invitation_was_not_expired(kb):
    """Защита при использовании: если строка приглашения пережила исключение создателя (например, восстановление
    копии), join всё равно отказывает — создатель больше не вправе его выдать."""
    world = initialised(kb)
    boris = uuid.UUID(joined(kb, "admin", "Boris")["member"]["uid"])
    spare = team.invite(kb, role="member", actor=boris)
    kb.execute("UPDATE member SET role = 'reader' WHERE person = %s", (boris,))    # мимо set_role
    with pytest.raises(team.TeamError, match=team.INVALID):
        team.join(kb, spare["code"], name="Eve")
    kb.execute("UPDATE member SET role = 'admin' WHERE person = %s", (boris,))
    assert team.join(kb, spare["code"], name="Eve")["member"]["role"] == "member"
    assert world["admin"] != boris


def test_two_connections_cannot_use_one_code_twice(kb, dsn):
    """Два соединения одновременно принимают одно приглашение: вход получает ровно одно."""
    initialised(kb)
    code = team.invite(kb, role="reader")["code"]
    other = db.connect(dsn)
    holder = db.connect(dsn)
    results = []
    try:
        with holder.transaction():
            team._lock(holder)

            def take(conn, name):
                try:
                    results.append(team.join(conn, code, name=name)["member"]["name"])
                except team.TeamError as e:
                    results.append(e.code)
            threads = [threading.Thread(target=take, args=(kb, "Vera")),
                       threading.Thread(target=take, args=(other, "Gleb"))]
            for t in threads:
                t.start()
            for t in threads:
                t.join(0.5)
            assert results == []
        for t in threads:
            t.join(10)
    finally:
        holder.close()
        other.close()
    assert sorted(r == "invitation_invalid" for r in results) == [False, True]
```

- [ ] **Step 2: Модуль.**

```python
"""Командный кристалл (спецификация 2026-12-13-amemo-team-crystal-service-design): режим команды, участники и роли,
приглашения, токены устройств, журнал доступа.

Один сервер — один командный кристалл: участник сервера — участник этого кристалла, права проверяются один раз, на
входе (amemo/service/access.py решает, кто что может; здесь — данные и их правила целостности).

Секреты. Токен — «amt_» и 256 случайных бит (secrets.token_urlsafe(32)), код приглашения — 256 случайных бит. Оба
показываются один раз; в базе — только sha256 (settings.token_hash). Найденная по хэшу строка сверяется ещё раз
hmac.compare_digest. Ни токен, ни код, ни заголовок Authorization не пишутся в журнал службы и в access_log.

Режим команды — строка meta 'team' ({since}), её пишет init и ничто её не снимает. init создаёт первое приглашение
администратора и показывает его один раз; повторный init нового приглашения не создаёт, пока есть неиспользованное
и не истёкшее приглашение администратора или действующий администратор, — он сообщает состояние.

Приглашение. Обычное (role) создаёт нового человека: присланный uid, которого в этом кристалле ещё нет, или новый
uid, выданный здесь (из браузера). Присланный uid, который в кристалле уже есть, — отказ identity_taken (только с
верным кодом; код при этом не тратится). Приглашение устройства (member) — второе устройство уже принятого участника:
участник тот же, роль его, новый токен; срок по умолчанию — сутки. Неверный, неизвестный, истёкший и использованный
код неотличимы: один код ошибки и одно сообщение (TeamError invitation_invalid), время выравнивает служба.

Приглашение действует, только пока его создатель вправе его выдать: исключение или понижение администратора делает
его неиспользованные приглашения истёкшими, а join при использовании ещё раз сверяет создателя (_issuer_may).

Последний администратор не исключается и не понижается: все изменения состава идут под одной транзакционной
рекомендательной блокировкой (_lock), поэтому две одновременные попытки не обходят проверку.
"""
from __future__ import annotations

import hmac
import secrets
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from . import crystals, db, identity, settings
from .ids import uuid7

ROLES = ("reader", "member", "admin")
TOKEN_PREFIX = "amt_"
INVITE_DAYS = 7               # срок обычного приглашения по умолчанию
DEVICE_HOURS = 24             # срок приглашения устройства по умолчанию
MAX_DAYS = 30                 # дольше приглашение не живёт
DEVICE_MAX = 200              # знаков в названии устройства
LAST_USED_EVERY = timedelta(seconds=60)    # отметка last_used_at — не чаще: запись на каждый запрос не нужна
LOCK_KEY = 0x616D656D6F7465           # «amemote»: блокировка изменений состава команды
LOG_LIMIT = 200
INVALID = "the invitation code is not valid"


class TeamError(ValueError):
    """Неверное действие с командой; code и status — для служб (problem+json), сообщение — для человека."""

    STATUS = {"not_initialised": 409, "invitation_invalid": 403, "identity_taken": 409, "identity_mismatch": 409,
              "last_admin": 409, "not_found": 404, "bad_request": 400, "forbidden": 403, "used": 409}

    def __init__(self, message: str, *, code: str):
        super().__init__(message)
        self.code = code
        self.status = self.STATUS.get(code, 400)


@dataclass(frozen=True)
class Principal:
    """Кто вошёл по токену: токен, человек (uid), его агент в кристалле, имя и роль."""
    token_id: uuid.UUID
    person: uuid.UUID
    agent: str
    name: str | None
    role: str


def rank(role: str | None) -> int:
    return ROLES.index(role) + 1 if role in ROLES else 0


def new_secret(prefix: str = "") -> str:
    """256 случайных бит в base64url (43 знака), с приставкой."""
    return prefix + secrets.token_urlsafe(32)


def digest(secret) -> str:
    """sha256 секрета (как в файле токенов); не строка — хэш пустой строки: время ответа то же."""
    return settings.token_hash(secret if isinstance(secret, str) else "")


def _lock(conn: psycopg.Connection) -> None:
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (LOCK_KEY,))


def _uid(value, what: str = "uid") -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value).strip())
    except (ValueError, AttributeError):
        raise TeamError(f"{what} {value!r}: a UUID is required", code="bad_request") from None


def _role(value) -> str:
    if value not in ROLES:
        raise TeamError(f"role {value!r}: one of {', '.join(ROLES)} is required", code="bad_request")
    return value


def _name(value) -> str:
    text = unicodedata.normalize("NFC", value).strip() if isinstance(value, str) else ""
    if not text or len(text) > identity.NAME_MAX or not text.isprintable():
        raise TeamError(f"the name: 1 to {identity.NAME_MAX} printable characters are required", code="bad_request")
    return text


def _device(value) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if not text:
        return "device"
    if len(text) > DEVICE_MAX or not text.isprintable():
        raise TeamError(f"the device name: up to {DEVICE_MAX} printable characters", code="bad_request")
    return text


def _log(conn, action: str, *, actor=None, person=None, address=None, detail=None) -> None:
    conn.execute("INSERT INTO access_log (action, actor, person, address, detail) VALUES (%s, %s, %s, %s, %s)",
                 (action, actor, person, address, Jsonb(detail) if detail is not None else None))


def log_refusal(conn: psycopg.Connection, action: str, *, address: str | None, detail: dict | None = None) -> None:
    """Отказ во входе или в приглашении — в журнал доступа, своей транзакцией. Секретов в detail нет."""
    with conn.transaction():
        _log(conn, action, address=address, detail=detail)


# --- режим команды ---

def initialised(conn: psycopg.Connection) -> bool:
    """Режим команды включён (amemo team init)? База без таблицы участников (до 0033) — нет."""
    if conn.execute("SELECT to_regclass('member')").fetchone()[0] is None:
        return False
    return conn.execute("SELECT 1 FROM meta WHERE key = 'team'").fetchone() is not None


def _require(conn) -> None:
    if not initialised(conn):
        raise TeamError("team mode is not initialised: run amemo team init on the server", code="not_initialised")


def state(conn: psycopg.Connection) -> dict:
    """Состояние режима: включён ли, с какого времени, сколько администраторов и ждущих приглашений администратора."""
    on = initialised(conn)
    if not on:
        return {"team": False, "since": None, "admins": 0, "admin_invitations": 0, "members": 0}
    since = conn.execute("SELECT value #>> '{since}' FROM meta WHERE key = 'team'").fetchone()[0]
    admins, members = conn.execute("SELECT count(*) FILTER (WHERE role = 'admin'), count(*) FROM member "
                                   "WHERE removed_at IS NULL").fetchone()
    pending = conn.execute("SELECT count(*) FROM invitation WHERE role = 'admin' AND used_at IS NULL "
                           "AND expires_at > now()").fetchone()[0]
    return {"team": True, "since": since, "admins": admins, "admin_invitations": pending, "members": members}


def init(conn: psycopg.Connection, *, days: int | None = None) -> dict:
    """Включить режим команды и создать первое приглашение администратора (код — в ответе, один раз). Режим уже
    включён и есть действующий администратор или ждущее приглашение администратора — ничего нового: состояние."""
    db.require_autocommit(conn)
    with conn.transaction():
        _lock(conn)
        if not initialised(conn):
            conn.execute("INSERT INTO meta (key, value) VALUES ('team', %s)",
                         (Jsonb({"since": datetime.now(timezone.utc).isoformat(timespec="seconds")}),))
            _log(conn, "team_init")
        now = state(conn)
        if now["admins"] or now["admin_invitations"]:
            return {**now, "created": False}
        made = _invite(conn, role="admin", member=None, expires=_expires(days, None), actor=None)
    return {**state(conn), "created": True, "invitation": made}


# --- приглашения ---

def _expires(days, hours) -> timedelta:
    if days is not None and hours is not None:
        raise TeamError("either days or hours, not both", code="bad_request")
    try:
        span = timedelta(hours=int(hours)) if hours is not None else timedelta(days=int(days)) if days is not None \
            else None
    except (TypeError, ValueError):
        raise TeamError("the invitation lifetime is an integer", code="bad_request") from None
    if span is not None and not timedelta(hours=1) <= span <= timedelta(days=MAX_DAYS):
        raise TeamError(f"the invitation lifetime: from 1 hour to {MAX_DAYS} days", code="bad_request")
    return span


def _invite(conn, *, role, member, expires: timedelta | None, actor) -> dict:
    code = new_secret()
    span = expires or (timedelta(hours=DEVICE_HOURS) if member is not None else timedelta(days=INVITE_DAYS))
    iid = uuid7()
    row = conn.execute(
        "INSERT INTO invitation (id, hash, role, member, created_by, expires_at) "
        "VALUES (%s, %s, %s, %s, %s, now() + %s) RETURNING created_at, expires_at",
        (iid, digest(code), role, member, actor, span)).fetchone()
    return {"id": str(iid), "code": code, "role": role, "member": str(member) if member else None,
            "created_at": row[0].isoformat(), "expires_at": row[1].isoformat()}


def invite(conn: psycopg.Connection, *, role=None, member=None, days=None, hours=None, actor: uuid.UUID | None = None,
           address: str | None = None) -> dict:
    """Новое приглашение: обычное (role) или устройства (member — uid действующего участника). Код — в ответе один
    раз. Кто вправе — решает вызывающий (access.may_invite, CLI сервера — оператор)."""
    db.require_autocommit(conn)
    if (role is None) == (member is None):
        raise TeamError("exactly one of role (a new person) and member (another device of a member) is required",
                        code="bad_request")
    role = _role(role) if role is not None else None
    member = _uid(member, "member") if member is not None else None
    span = _expires(days, hours)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        if member is not None and conn.execute("SELECT 1 FROM member WHERE person = %s AND removed_at IS NULL",
                                                (member,)).fetchone() is None:
            raise TeamError(f"no member {member}", code="not_found")
        made = _invite(conn, role=role, member=member, expires=span, actor=actor)
        if member is None:
            _log(conn, "invite", actor=actor, address=address, detail={"invitation": made["id"], "role": role})
        else:
            action = "device_invite" if actor == member else "device_invite_for_member"
            _log(conn, action, actor=actor, person=member, address=address, detail={"invitation": made["id"]})
    return made


def _invitation_view(row) -> dict:
    iid, role, member, created_by, created_at, expires_at, used_at, used_by = row
    return {"id": str(iid), "role": role, "member": str(member) if member else None,
            "created_by": str(created_by) if created_by else None, "created_at": created_at.isoformat(),
            "expires_at": expires_at.isoformat(), "used_at": used_at.isoformat() if used_at else None,
            "used_by": str(used_by) if used_by else None}


INVITATION_COLUMNS = "id, role, member, created_by, created_at, expires_at, used_at, used_by"


def invitations(conn: psycopg.Connection) -> dict:
    """Все приглашения, новые первыми; кодов и хэшей в ответе нет."""
    _require(conn)
    rows = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation ORDER BY created_at DESC, id DESC").fetchall()
    return {"invitations": [_invitation_view(r) for r in rows]}


def delete_invitation(conn: psycopg.Connection, invitation_id, *, actor: uuid.UUID | None,
                      address: str | None = None) -> None:
    """Удалить неиспользованное приглашение; использованное остаётся (кем принят — история)."""
    db.require_autocommit(conn)
    iid = _uid(invitation_id, "invitation")
    with conn.transaction():
        _require(conn)
        row = conn.execute("SELECT used_at FROM invitation WHERE id = %s FOR UPDATE", (iid,)).fetchone()
        if row is None:
            raise TeamError(f"no invitation {iid}", code="not_found")
        if row[0] is not None:
            raise TeamError(f"the invitation {iid} is already used: it stays as history", code="used")
        conn.execute("DELETE FROM invitation WHERE id = %s", (iid,))
        _log(conn, "invitation_delete", actor=actor, address=address, detail={"invitation": str(iid)})


# --- вход по приглашению ---

def _free_agent(conn, name: str, reserved: frozenset[str]) -> str:
    """Свободное имя агента person:… для нового участника: из имени (латиница), иначе person:member; не занятое
    в базе и не из reserved (человек службы — Settings.agent: его права владельца участнику не достаются)."""
    slug = settings.agent_name(name)
    base = "person:" + (slug if slug != settings.FALLBACK_NAME else "member")
    n = 1
    while True:
        agent = base if n == 1 else f"{base}-{n}"
        if agent not in reserved and conn.execute("SELECT 1 FROM agent WHERE id = %s", (agent,)).fetchone() is None:
            return agent
        n += 1


def _issue(conn, person: uuid.UUID, device: str) -> tuple[str, uuid.UUID]:
    token = new_secret(TOKEN_PREFIX)
    tid = uuid7()
    conn.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, %s, %s, %s)",
                 (tid, digest(token), person, device))
    return token, tid


def crystal(conn: psycopg.Connection) -> dict:
    """Командный кристалл сервера — основной кристалл базы: {id, name}."""
    main = crystals.main_id(conn)
    row = conn.execute("SELECT name FROM crystal WHERE id = %s", (main,)).fetchone() if main else None
    return {"id": str(main) if main else None, "name": row[0] if row else db.base_name(conn)}


def join(conn: psycopg.Connection, code, *, name=None, uid=None, device=None, address: str | None = None,
         reserved: frozenset[str] = frozenset(), log_refused: bool = True) -> dict:
    """Принять приглашение: участник (новый или тот же — у приглашения устройства) и токен этого устройства.
    Токен — в ответе один раз. Неверный, неизвестный, истёкший и использованный код — один ответ invitation_invalid
    (и строка join_refused в журнале); присланный uid, который в кристалле уже есть, — identity_taken, только при
    верном коде, и код при этом не тратится."""
    db.require_autocommit(conn)
    wanted = digest(code)
    device = _device(device)
    try:
        with conn.transaction():
            _lock(conn)
            row = conn.execute("SELECT id, hash, role, member, created_by, (used_at IS NULL AND expires_at > now()) "
                               "FROM invitation WHERE hash = %s FOR UPDATE", (wanted,)).fetchone() \
                if initialised(conn) else None
            if row is None or not hmac.compare_digest(row[1], wanted) or not row[5]:
                raise TeamError(INVALID, code="invitation_invalid")
            iid, _, role, member, created_by, _ = row
            if not _issuer_may(conn, created_by, role, member):
                raise TeamError(INVALID, code="invitation_invalid")
            if member is not None:
                result = _join_device(conn, member, uid, device)
            else:
                result = _join_new(conn, role, name, uid, device, created_by, reserved)
            person = uuid.UUID(result["member"]["uid"])
            conn.execute("UPDATE invitation SET used_at = now(), used_by = %s WHERE id = %s", (person, iid))
            _log(conn, "join_device" if member is not None else "join", actor=person, person=person,
                 address=address, detail={"invitation": str(iid), "token": result["token_id"], "device": device})
    except TeamError as e:
        if e.code == "invitation_invalid" and log_refused:     # служба пишет отказы сама, сводкой (access)
            log_refusal(conn, "join_refused", address=address)
        raise
    return {**result, "crystal": crystal(conn)}


def _issuer_may(conn, created_by, role, member) -> bool:
    """Может ли создатель приглашения выдать его сейчас: приглашение CLI (created_by NULL) — да; иначе создатель —
    действующий участник, и обычное приглашение или приглашение устройства другого человека — только если он
    по-прежнему администратор; своё устройство приглашает любой участник. Так приглашение исключённого или
    пониженного администратора не действует, даже если строка пережила исключение (восстановление копии)."""
    if created_by is None:
        return True
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL", (created_by,)).fetchone()
    if row is None:
        return False
    return row[0] == "admin" or (role is None and member == created_by)


def _expire_issued(conn, person: uuid.UUID, *, keep_own_devices: bool) -> int:
    """Неиспользованные приглашения, созданные человеком person, — истёкшие; keep_own_devices — кроме приглашений его
    собственных устройств (пониженный администратор остаётся участником и может звать свои устройства)."""
    own = "AND NOT (role IS NULL AND member = %(p)s)" if keep_own_devices else ""
    return conn.execute(
        "UPDATE invitation SET expires_at = greatest(now(), created_at + interval '1 microsecond') "
        f"WHERE created_by = %(p)s AND used_at IS NULL AND expires_at > now() {own}", {"p": person}).rowcount


def _join_device(conn, member: uuid.UUID, uid, device: str) -> dict:
    row = conn.execute("SELECT m.role, p.name, p.agent FROM member m JOIN person p ON p.uid = m.person "
                       "WHERE m.person = %s AND m.removed_at IS NULL", (member,)).fetchone()
    if row is None:                                   # участника исключили после приглашения
        raise TeamError(INVALID, code="invitation_invalid")
    if uid not in (None, "") and _uid(uid) != member:
        raise TeamError("this invitation is for another device of a different person", code="identity_mismatch")
    token, tid = _issue(conn, member, device)
    return {"token": token, "token_id": str(tid),
            "member": {"uid": str(member), "name": row[1], "agent": row[2], "role": row[0]}}


def _join_new(conn, role: str, name, uid, device: str, invited_by, reserved: frozenset[str]) -> dict:
    name = _name(name)
    if uid not in (None, ""):
        person = _uid(uid)
        if conn.execute("SELECT 1 FROM person WHERE uid = %s", (person,)).fetchone() is not None:
            raise TeamError(f"the id {person} is already known in this crystal: another device of a member joins "
                            f"with a device invitation", code="identity_taken")
    else:
        person = uuid7()                              # человек пришёл без идентификатора (браузер): выдаёт сервер
    agent = _free_agent(conn, name, reserved)
    conn.execute("INSERT INTO agent (id) VALUES (%s)", (agent,))
    conn.execute("INSERT INTO person (uid, name, agent) VALUES (%s, %s, %s)", (person, name, agent))
    conn.execute("INSERT INTO member (person, role, invited_by) VALUES (%s, %s, %s)", (person, role, invited_by))
    token, tid = _issue(conn, person, device)
    return {"token": token, "token_id": str(tid),
            "member": {"uid": str(person), "name": name, "agent": agent, "role": role}}


# --- вход по токену ---

def authenticate(conn: psycopg.Connection, token) -> Principal | None:
    """Участник по токену: токен не отозван, участник не исключён; иначе None. Сверка — по хэшу, без раннего
    выхода на сравнении. last_used_at отмечается не чаще LAST_USED_EVERY."""
    wanted = digest(token)
    row = conn.execute(
        "SELECT t.id, t.hash, t.last_used_at IS NULL OR t.last_used_at < now() - %s, m.person, m.role, p.agent, "
        "p.name FROM access_token t JOIN member m ON m.person = t.person JOIN person p ON p.uid = m.person "
        "WHERE t.hash = %s AND t.revoked_at IS NULL AND m.removed_at IS NULL",
        (LAST_USED_EVERY, wanted)).fetchone()
    if row is None or not hmac.compare_digest(row[1], wanted) or row[5] is None:
        return None
    if row[2]:
        conn.execute("UPDATE access_token SET last_used_at = now() WHERE id = %s", (row[0],))
    return Principal(token_id=row[0], person=row[3], agent=row[5], name=row[6], role=row[4])


# --- участники ---

def members(conn: psycopg.Connection) -> dict:
    """Участники (и исключённые) с числом действующих токенов."""
    _require(conn)
    rows = conn.execute(
        "SELECT m.person, p.name, p.agent, m.role, m.joined_at, m.invited_by, m.removed_at, m.removed_by, "
        "(SELECT count(*) FROM access_token t WHERE t.person = m.person AND t.revoked_at IS NULL) "
        "FROM member m JOIN person p ON p.uid = m.person ORDER BY m.joined_at, m.person").fetchall()
    return {"members": [{"uid": str(r[0]), "name": r[1], "agent": r[2], "role": r[3], "joined_at": r[4].isoformat(),
                         "invited_by": str(r[5]) if r[5] else None,
                         "removed_at": r[6].isoformat() if r[6] else None,
                         "removed_by": str(r[7]) if r[7] else None, "tokens": r[8]} for r in rows]}


def member(conn: psycopg.Connection, uid) -> dict:
    person = _uid(uid)
    found = [m for m in members(conn)["members"] if m["uid"] == str(person)]
    if not found:
        raise TeamError(f"no member {person}", code="not_found")
    return found[0]


def _active(conn, person: uuid.UUID) -> str:
    row = conn.execute("SELECT role FROM member WHERE person = %s AND removed_at IS NULL FOR UPDATE",
                       (person,)).fetchone()
    if row is None:
        raise TeamError(f"no member {person}", code="not_found")
    return row[0]


def _other_admins(conn, person: uuid.UUID) -> int:
    return conn.execute("SELECT count(*) FROM member WHERE role = 'admin' AND removed_at IS NULL AND person <> %s",
                        (person,)).fetchone()[0]


def set_role(conn: psycopg.Connection, uid, role, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Новая роль участника; последнего администратора не понизить (last_admin)."""
    db.require_autocommit(conn)
    person, role = _uid(uid), _role(role)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        before = _active(conn, person)
        if before == "admin" and role != "admin" and _other_admins(conn, person) == 0:
            raise TeamError("the last administrator cannot be demoted: make another member an administrator first",
                            code="last_admin")
        conn.execute("UPDATE member SET role = %s WHERE person = %s", (role, person))
        expired = _expire_issued(conn, person, keep_own_devices=True) if before == "admin" and role != "admin" else 0
        _log(conn, "role_change", actor=actor, person=person, address=address,
             detail={"from": before, "to": role, "invitations_expired": expired})
    return member(conn, person)


def remove(conn: psycopg.Connection, uid, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Исключить участника: его токены отзываются, ждущие приглашения его устройств удаляются, записи остаются.
    Последнего администратора не исключить (last_admin)."""
    db.require_autocommit(conn)
    person = _uid(uid)
    with conn.transaction():
        _require(conn)
        _lock(conn)
        role = _active(conn, person)
        if role == "admin" and _other_admins(conn, person) == 0:
            raise TeamError("the last administrator cannot be removed: make another member an administrator first",
                            code="last_admin")
        conn.execute("UPDATE member SET removed_at = now(), removed_by = %s WHERE person = %s", (actor, person))
        revoked = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s "
                               "WHERE person = %s AND revoked_at IS NULL", (actor, person)).rowcount
        conn.execute("DELETE FROM invitation WHERE member = %s AND used_at IS NULL", (person,))
        expired = _expire_issued(conn, person, keep_own_devices=False)
        _log(conn, "member_remove", actor=actor, person=person, address=address,
             detail={"role": role, "tokens_revoked": revoked, "invitations_expired": expired})
    return member(conn, person)


# --- токены устройств ---

def _token_view(row) -> dict:
    tid, person, device, created_at, last_used_at, revoked_at = row
    return {"id": str(tid), "person": str(person), "device": device, "created_at": created_at.isoformat(),
            "last_used_at": last_used_at.isoformat() if last_used_at else None,
            "revoked_at": revoked_at.isoformat() if revoked_at else None}


def tokens(conn: psycopg.Connection, *, person=None) -> dict:
    """Токены устройств (одного человека или все) и ждущие приглашения устройств: участник видит и те, что для него
    создал администратор."""
    _require(conn)
    where, params = ("WHERE person = %s", (_uid(person),)) if person is not None else ("", ())
    rows = conn.execute("SELECT id, person, device, created_at, last_used_at, revoked_at FROM access_token "
                        f"{where} ORDER BY created_at DESC, id DESC", params).fetchall()
    where = "AND member = %s" if person is not None else ""
    pending = conn.execute(f"SELECT {INVITATION_COLUMNS} FROM invitation WHERE member IS NOT NULL "
                           f"AND used_at IS NULL AND expires_at > now() {where} ORDER BY created_at DESC",
                           params).fetchall()
    return {"tokens": [_token_view(r) for r in rows], "device_invitations": [_invitation_view(r) for r in pending]}


def token_owner(conn: psycopg.Connection, token_id) -> uuid.UUID:
    """Чей токен (uid человека); нет такого — not_found."""
    row = conn.execute("SELECT person FROM access_token WHERE id = %s", (_uid(token_id, "token"),)).fetchone()
    if row is None:
        raise TeamError(f"no token {token_id}", code="not_found")
    return row[0]


def revoke_token(conn: psycopg.Connection, token_id, *, actor: uuid.UUID | None, address: str | None = None) -> dict:
    """Отозвать токен; уже отозванный — как есть. Кто вправе — решает вызывающий (access.may_revoke)."""
    db.require_autocommit(conn)
    tid = _uid(token_id, "token")
    with conn.transaction():
        _require(conn)
        row = conn.execute("UPDATE access_token SET revoked_at = now(), revoked_by = %s "
                           "WHERE id = %s AND revoked_at IS NULL RETURNING person", (actor, tid)).fetchone()
        if row is not None:
            _log(conn, "token_revoke", actor=actor, person=row[0], address=address, detail={"token": str(tid)})
        found = conn.execute("SELECT id, person, device, created_at, last_used_at, revoked_at FROM access_token "
                             "WHERE id = %s", (tid,)).fetchone()
    if found is None:
        raise TeamError(f"no token {tid}", code="not_found")
    return _token_view(found)


# --- журнал доступа ---

def access_log(conn: psycopg.Connection, *, limit=None, before=None) -> dict:
    """Журнал доступа, новые первыми; before — id строки, с которой продолжить."""
    _require(conn)
    try:
        limit = LOG_LIMIT if limit in (None, "") else int(limit)
        before = None if before in (None, "") else int(before)
    except (TypeError, ValueError):
        raise TeamError("limit and before are integers", code="bad_request") from None
    if not 1 <= limit <= 1000:
        raise TeamError("limit: from 1 to 1000", code="bad_request")
    rows = conn.execute("SELECT id, at, action, actor, person, address, detail FROM access_log "
                        "WHERE %s::bigint IS NULL OR id < %s ORDER BY id DESC LIMIT %s",
                        (before, before, limit)).fetchall()
    return {"entries": [{"id": r[0], "at": r[1].isoformat(), "action": r[2], "actor": str(r[3]) if r[3] else None,
                         "person": str(r[4]) if r[4] else None, "address": r[5], "detail": r[6]} for r in rows]}


REFUSALS = ("sign_in_refused", "join_refused")
REFUSAL_DAYS = 30             # строки отказов старше — удаляются
REFUSAL_KEEP = 20_000         # и не больше стольких последних строк отказов


def prune_refusals(conn: psycopg.Connection, *, days: int = REFUSAL_DAYS, keep: int = REFUSAL_KEEP) -> int:
    """Удалить строки отказов старше days дней и сверх keep последних. Строки входов, приглашений, ролей,
    исключений и токенов не удаляются никогда (их охраняет триггер журнала, миграция 0034)."""
    if conn.execute("SELECT to_regclass('access_log')").fetchone()[0] is None:
        return 0
    with conn.transaction():
        return conn.execute(
            "DELETE FROM access_log WHERE action = ANY(%(r)s) AND (at < now() - make_interval(days => %(d)s) OR id < "
            "coalesce((SELECT id FROM access_log WHERE action = ANY(%(r)s) ORDER BY id DESC OFFSET %(k)s LIMIT 1), 0))",
            {"r": list(REFUSALS), "d": days, "k": max(keep - 1, 0)}).rowcount


def owner_clash(conn: psycopg.Connection, agent: str) -> bool:
    """Агент человека службы (Settings.agent) — агент участника? Тогда служба не стартует: права владельца
    локальной службы участнику не достаются."""
    if not initialised(conn):
        return False
    return conn.execute("SELECT 1 FROM member m JOIN person p ON p.uid = m.person WHERE p.agent = %s",
                        (agent,)).fetchone() is not None
```

- [ ] **Step 3: Коммит и CI.** `feat(team): add members, invitations and device tokens`.

### Task 4: Настройки и открытость сервера команды

**Files:** Modify `amemo/settings.py`, `amemo/service/server.py`; Create `tests/test_team_settings.py`.

- [ ] **Step 1: Тесты.**

```python
"""Настройки сервера команды (AMEMO_PUBLIC_URL, AMEMO_TRUSTED_PROXIES) и проверка открытости перед запуском в режиме
команды: на адресе не loopback — только с https в public_url."""
import pytest

from amemo import settings
from amemo.service import server

PUBLIC_URL = "https://team.example.org"


def test_team_mode_refuses_a_network_address_without_https(tmp_path):
    base = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                          "AMEMO_HOST": "0.0.0.0"})
    with pytest.raises(server.Exposed, match="AMEMO_PUBLIC_URL must be an https"):
        server.exposure(base, team=True)
    http = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                          "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": "http://team.example.org"})
    with pytest.raises(server.Exposed):
        server.exposure(http, team=True)
    ok = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann",
                        "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": PUBLIC_URL})
    assert "no effect" in server.exposure(ok, no_auth=True, team=True)
    local = settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann"})
    assert server.exposure(local, team=True) is None                 # loopback — без https можно


def test_bad_public_url_settings(tmp_path):
    for value in ("team.example.org", "https://team.example.org/path", "ftp://x", "https://user@team.example.org"):
        with pytest.raises(settings.SettingsError, match="AMEMO_PUBLIC_URL"):
            settings.load({"HOME": str(tmp_path), "AMEMO_PUBLIC_URL": value})
    with pytest.raises(settings.SettingsError, match="AMEMO_TRUSTED_PROXIES"):
        settings.load({"HOME": str(tmp_path), "AMEMO_TRUSTED_PROXIES": "caddy"})
    good = settings.load({"HOME": str(tmp_path), "AMEMO_PUBLIC_URL": "HTTPS://Team.Example.org/",
                          "AMEMO_TRUSTED_PROXIES": "172.30.0.2, 10.0.0.0/24"})
    assert good.public_url == "https://team.example.org"
    assert good.trusted_proxies == ("172.30.0.2/32", "10.0.0.0/24")


@pytest.mark.parametrize("password", ["change-me", "amemo", "Postgres"])
def test_team_mode_refuses_a_sample_database_password_on_the_network(tmp_path, password):
    env = {"HOME": str(tmp_path), "USER": "ann", "AMEMO_HOST": "0.0.0.0", "AMEMO_PUBLIC_URL": PUBLIC_URL,
           "AMEMO_DSN": f"postgresql://amemo:{password}@db:5432/amemo"}
    with pytest.raises(server.Exposed, match="sample or default"):
        server.exposure(settings.load(env), team=True)
    strong = settings.load({**env, "AMEMO_DSN": "postgresql://amemo:6f1e9c0a7b2d4e8f@db:5432/amemo"})
    assert server.exposure(strong, team=True) is None
    local = settings.load({**env, "AMEMO_HOST": "127.0.0.1"})
    assert server.exposure(local, team=True) is None                  # на своей машине — как раньше


def test_service_without_team_mode_refuses_the_network_without_tokens(dsn, tmp_path, capsys):
    """Отказ «закрыто по умолчанию» в конфигурации compose сервера команды: адрес 0.0.0.0, без --no-auth и без
    файла токенов, а строки meta team в базе нет (например, восстановлена копия до amemo team init) — служба не
    стартует (код 2), до приложения дело не доходит."""
    from amemo import db

    with db.connect(dsn) as conn:
        db.prepare(conn)
    calls = []
    code = server.main(["--host", "0.0.0.0"], env={"AMEMO_DSN": dsn, "HOME": str(tmp_path), "USER": "ann",
                                                    "AMEMO_PUBLIC_URL": PUBLIC_URL},
                       runner=lambda app, **kw: calls.append(kw))
    assert code == 2 and calls == [] and "without sign-in" in capsys.readouterr().err
```

- [ ] **Step 2: Код.**

```diff
diff --git a/amemo/settings.py b/amemo/settings.py
index c132a85..c7f3408 100644
--- a/amemo/settings.py
+++ b/amemo/settings.py
@@ -2,7 +2,8 @@
 
 Порядок источников: явный аргумент → окружение (AMEMO_…) → amemo.toml ($AMEMO_CONFIG, затем ~/.config/amemo/amemo.toml).
 Ключи amemo.toml — имена полей Settings (dsn, data, docs, state, backups, host, port, agent, model_agent, ui_origins,
-allowed_hosts, tokens, query_log, state_quota, ocr, ocr_data, ocr_languages, lang, auto_update, pg_bin, pg_data);
+allowed_hosts, tokens, query_log, state_quota, ocr, ocr_data, ocr_languages, lang, auto_update, pg_bin, pg_data,
+public_url, trusted_proxies);
 неизвестный ключ — ошибка, а не тихий пропуск опечатки. Относительный путь в amemo.toml считается
 от папки файла, в окружении и аргументе — от текущей папки; «~» раскрывается везде.
 
@@ -23,6 +24,11 @@ TESSDATA_PREFIX и системный tesseract; языки — ocr_languages (
 в файле не хранится: служба сравнивает sha256 предъявленного токена с записанными. Файл принадлежит пользователю
 службы (или root); права и владелец проверяются по уже открытому файлу (fstat), а не по имени: между проверкой
 и чтением файл не подменить.
+
+Сервер команды (amemo/team.py, спецификация 2026-12-13-amemo-team-crystal-service-design): public_url — внешний адрес
+службы (https://team.example.org, без пути); по нему служба проверяет Host и Origin, а в режиме команды на адресе
+не loopback без https в public_url не запускается. trusted_proxies — адреса или сети обратного прокси: только от
+них служба берёт адрес клиента из X-Forwarded-For.
 """
 from __future__ import annotations
 
@@ -73,6 +79,7 @@ ENV = {
     "ocr": "AMEMO_OCR", "ocr_data": "AMEMO_OCR_DATA", "ocr_languages": "AMEMO_OCR_LANGUAGES",
     "lang": "AMEMO_LANG", "auto_update": "AMEMO_AUTO_UPDATE",
     "pg_bin": "AMEMO_PG_BIN", "pg_data": "AMEMO_PG_DATA",
+    "public_url": "AMEMO_PUBLIC_URL", "trusted_proxies": "AMEMO_TRUSTED_PROXIES",
 }
 BOOLEAN = {"true": True, "1": True, "yes": True, "on": True, "false": False, "0": False, "no": False, "off": False}
 
@@ -105,6 +112,8 @@ class Settings:
     auto_update: bool = True        # ставить новые версии самой (amemo/updates.py); false — только сообщать
     pg_bin: Path | None = None      # программы PostgreSQL: свой кластер (amemo setup, amemo pg) и клиент бэкапа
     pg_data: Path | None = None     # каталог своего кластера PostgreSQL (amemo setup); None — база чужая
+    public_url: str | None = None   # внешний адрес службы (сервер команды): https://host[:port], без «/» в конце
+    trusted_proxies: tuple[str, ...] = ()   # адреса и сети обратного прокси (X-Forwarded-For — только от них)
 
 
 @dataclass(frozen=True)
@@ -173,6 +182,8 @@ def load(env: Mapping[str, str] | None = None, **explicit) -> Settings:
         auto_update=_bool(raw.get("auto_update"), default=True),
         pg_bin=path("pg_bin"),
         pg_data=path("pg_data"),
+        public_url=_public_url(raw.get("public_url")),
+        trusted_proxies=_proxies(raw.get("trusted_proxies")),
     )
 
 
@@ -394,6 +405,35 @@ def _allowed_hosts(entry) -> tuple[str, ...]:
     return tuple(dict.fromkeys(hosts))
 
 
+def _public_url(entry) -> str | None:
+    if entry is None:
+        return None
+    value, where, _ = entry
+    url = value.strip().rstrip("/") if isinstance(value, str) else ""
+    parts = urlsplit(url.lower())
+    if parts.scheme not in ("http", "https") or not parts.hostname or parts.path or parts.query or parts.fragment \
+            or parts.username or parts.password or host_value(parts.hostname) is None:
+        raise SettingsError(f"{where}: the external address {value!r} — https://host or https://host:port is "
+                            f"required, without a path")
+    return url.lower()
+
+
+def _proxies(entry) -> tuple[str, ...]:
+    if entry is None:
+        return ()
+    value, where, _ = entry
+    out = []
+    for item in (item.strip() for item in _list(value, where, "proxy addresses")):
+        if not item:
+            continue
+        try:
+            out.append(str(ipaddress.ip_network(item, strict=False)))
+        except ValueError:
+            raise SettingsError(f"{where}: {item!r} — an IP address or a network (172.30.0.2, 10.0.0.0/24) is "
+                                f"required") from None
+    return tuple(dict.fromkeys(out))
+
+
 def _lang(entry) -> str | None:
     from . import lang
```

```diff
diff --git a/amemo/service/server.py b/amemo/service/server.py
index 6436636..978f6b6 100644
--- a/amemo/service/server.py
+++ b/amemo/service/server.py
@@ -6,6 +6,10 @@ serve(settings, no_auth=…) — то, что зовёт `amemo serve` (CLI, ч
 CLI отвечает кодом 2): локальная служба доверяет любому запросу без cookie как модели с правом записи, и в сети это
 запись для всех. Явный --no-auth снимает отказ (сеть закрыта, например внутри compose) и печатает громкое
 предупреждение. Host проверяется всегда: при --host 0.0.0.0 имя службы в сети задаёт AMEMO_ALLOWED_HOSTS.
+
+Сервер команды (amemo team init): вход — по токенам участников всегда, поэтому --no-auth и AMEMO_TOKENS ничего не
+меняют (предупреждение), а адрес не loopback требует https в AMEMO_PUBLIC_URL (team_exposure): токены и коды
+приглашений по сети ходят только через TLS (обратный прокси). Режим serve узнаёт из базы до запуска (team_mode).
 """
 from __future__ import annotations
 
@@ -36,9 +40,53 @@ def loopback(host: str) -> bool:
         return False
 
 
-def exposure(settings: Settings, *, no_auth: bool = False) -> str | None:
+WEAK_PASSWORDS = frozenset({"change-me", "changeme", "amemo", "postgres", "password", "secret"})
+
+
+def team_exposure(settings: Settings) -> None:
+    """Сервер команды на адресе не loopback — только с https в public_url и не с паролем базы из образца или
+    по умолчанию (WEAK_PASSWORDS), иначе Exposed."""
+    if loopback(settings.host):
+        return
+    from psycopg.conninfo import conninfo_to_dict
+
+    try:
+        password = conninfo_to_dict(settings.dsn or "").get("password")
+    except Exception:                         # noqa: BLE001 — неверную строку соединения покажет сама база
+        password = None
+    if password is not None and password.strip().lower() in WEAK_PASSWORDS:
+        raise Exposed("team mode: the database password in AMEMO_DSN is a sample or default value — set a long "
+                      "random AMEMO_PG_PASSWORD before the first start (docs/team-server.md)")
+    if not (settings.public_url or "").startswith("https://"):
+        raise Exposed(f"team mode: the service on {settings.host}:{settings.port} is reachable from the network, so "
+                      f"AMEMO_PUBLIC_URL must be an https:// address of the reverse proxy (tokens and invitation codes "
+                      f"travel only over TLS); now it is {settings.public_url or 'not set'}")
+
+
+def team_mode(settings: Settings) -> bool:
+    """Включён ли режим команды в базе (amemo team init); база недоступна — ошибку покажет запуск службы."""
+    import psycopg
+
+    from .. import team
+
+    try:
+        with psycopg.connect(settings.dsn, autocommit=True, connect_timeout=10) as conn:
+            return team.initialised(conn)
+    except psycopg.Error:
+        return False
+
+
+def exposure(settings: Settings, *, no_auth: bool = False, team: bool = False) -> str | None:
     """Проверка открытости перед запуском: текст предупреждения или None; открыта без входа и без --no-auth —
-    Exposed."""
+    Exposed. В режиме команды (team) — team_exposure."""
+    if team:
+        team_exposure(settings)
+        notes = []
+        if no_auth:
+            notes.append("--no-auth has no effect: team mode — members sign in with tokens")
+        if settings.tokens is not None:
+            notes.append(f"team mode: the tokens file {settings.tokens} is not read")
+        return "; ".join(notes) or None
     if settings.tokens is not None:
         if no_auth:
             return "--no-auth has no effect: AMEMO_TOKENS is set — sign-in is by tokens"
@@ -62,7 +110,7 @@ def serve(settings: Settings, *, no_auth: bool = False, provider=None, log_level
           runner: Callable | None = None, warn: Callable[[str], None] | None = None) -> None:
     """Проверить открытость и запустить службу до остановки (Ctrl+C). runner — замена uvicorn.run (тесты),
     warn — куда писать предупреждение (по умолчанию stderr и журнал службы)."""
-    warning = exposure(settings, no_auth=no_auth)
+    warning = exposure(settings, no_auth=no_auth, team=bool(settings.dsn) and team_mode(settings))
     from .app import create_app            # после проверки: отказ не открывает пул и не трогает базу
 
     app = create_app(settings, provider=provider)
```

- [ ] **Step 3: Коммит и CI.** `feat(team): add public_url and trusted proxies and refuse plain http in team mode`.

### Task 5: Одно место решений — `access.py`, Guard, `/api/v1/team`, `/mcp`

**Files:** Create `amemo/service/access.py`, `amemo/service/http_team.py`, `tests/test_team_service.py`; Modify `amemo/service/session.py`, `amemo/service/app.py`, `amemo/service/http_v1.py`, `amemo/service/mcp.py`, `amemo/service/problems.py`, `docs/api/http-v1.openapi.yaml` (+ копия в `amemo/service/`), `web/src/api/schema.d.ts` (`npm run api:types`), `tests/test_service_core.py`, `tests/test_service_contract.py`.

- [ ] **Step 1: Тесты.** Перечисление настоящих маршрутов и инструментов против таблицы; итоги таблицы; без входа — только `NONE`; каждая клетка таблицы ролей (параметры: роль × строка таблицы, отдельно — отмена пакета: свой/чужой/любой); каждая прежняя операция «любому человеку» — только администратору; выключенное — 403 `off_in_team` даже администратору; модель администратора не управляет командой; модель участника пишет с человеком (HTTP и MCP); читатель не пишет ни через HTTP, ни через MCP; отзыв, исключение и смена роли — на следующий запрос; токены и приглашения устройств; неотличимые отказы приглашения; 429 входа и приглашения; адрес за прокси; файл токенов не читается; `503 team_restart`; служба на сети без https и с агентом-участником не стартует; `Host` и `Origin` по `public_url`; секреты не попадают ни в журнал службы, ни в `access_log`.

```python
"""Сервер команды (amemo/service/access.py, session.Guard, http_team, /mcp): запрет по умолчанию, каждая клетка
таблицы ролей, вход по токену, отзыв и исключение на следующий запрос, частота, адрес за прокси, X-Amemo-Agent,
файл токенов, открытость, секреты вне журналов."""
import logging
import uuid

import pytest
from starlette.routing import Route

import contract
from amemo import settings, team
from amemo.service import access, create_app, mcp, server
from test_mcp import INIT, MCP_HEADERS
from test_service_write import V1, batch, fact

pytest_plugins = ["test_service_write"]          # фикстуры kb и start

PUBLIC_URL = "https://team.example.org"
ORIGIN = {"Origin": PUBLIC_URL}


def startup_error(run) -> BaseException:
    """Исключение запуска службы (lifespan); группа исключений anyio раскрывается."""
    try:
        run()
    except BaseException as e:                       # noqa: BLE001
        while isinstance(e, BaseExceptionGroup) and len(e.exceptions) == 1:
            e = e.exceptions[0]
        return e
    raise AssertionError("the service started")


def _app(tmp_path):
    return create_app(settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann"}))


def _ops(app) -> set[tuple[str, str]]:
    ops = set()
    for route in app.routes:
        assert isinstance(route, Route), f"{route!r}: a mount or another kind of route needs its own rule"
        ops |= {(method, route.path) for method in route.methods if method != "HEAD"}
    return ops


# --- запрет по умолчанию: таблица покрывает настоящие маршруты и инструменты ---

def test_every_route_of_the_service_has_a_rule(tmp_path):
    served = _ops(_app(tmp_path))
    assert sorted(served - set(access.HTTP)) == [], "a route without a rule in access.HTTP"
    assert sorted(set(access.HTTP) - served) == [], "a rule for a route that does not exist"


def test_every_mcp_tool_has_a_rule(tmp_path):
    built = mcp.build(mcp.ServiceRuntime(_app(tmp_path).state.settings))
    names = {tool.name for tool in built._tool_manager.list_tools()}
    assert names == set(access.TOOLS) == set(mcp.TOOLS)


def test_rule_totals(tmp_path):
    """Итоги таблицы — те, что записаны в плане; новая строка меняет их осознанно."""
    roles = [access.NAMES[access.HTTP[op].role] for op in _ops(_app(tmp_path))]
    assert {r: roles.count(r) for r in set(roles)} == {"none": 6, "reader": 44, "member": 8, "admin": 25, "off": 49}
    tools = [access.NAMES[rule.role] for rule in access.TOOLS.values()]
    assert {r: tools.count(r) for r in set(tools)} == {"reader": 13, "member": 11, "off": 10}


def test_unknown_route_and_missing_rule_are_refused():
    assert access.decide(None, None, model=False, what="x").status == 403
    rule = access.HTTP[("GET", f"{V1}/maintenance")]
    refusal = access.decide(rule, None, model=False, what="x")
    assert (refusal.status, refusal.code) == (403, "off_in_team") and "Catalyst" in refusal.detail


# --- сервер команды в тестах ---

@pytest.fixture
def world(kb):
    """Режим команды и по участнику каждой роли: {role: {token, uid, agent}}."""
    made = team.init(kb)
    people = {"admin": team.join(kb, made["invitation"]["code"], name="Anna")}
    for role, name in (("member", "Boris"), ("reader", "Vera")):
        people[role] = team.join(kb, team.invite(kb, role=role)["code"], name=name)
    return {role: {"token": p["token"], "uid": p["member"]["uid"], "agent": p["member"]["agent"],
                   "token_id": p["token_id"]} for role, p in people.items()}


@pytest.fixture
def server_(start, world):
    def run(env=None, **kw):
        return start({"AMEMO_PUBLIC_URL": PUBLIC_URL, **(env or {})}, **kw)
    return run


def auth(world, role: str, **extra) -> dict:
    return {"Authorization": f"Bearer {world[role]['token']}", **extra}


def code(response) -> str | None:
    return response.json().get("code") if response.headers.get("content-type", "").endswith("json") else None


def allowed(response) -> bool:
    """Запрос дошёл до обработчика: ни отказа во входе, ни отказа роли (сам обработчик может ответить 400 или 404)."""
    return response.status_code not in (401, 429) and code(response) not in ("forbidden", "off_in_team",
                                                                            "auth_required", "read_only")


def refused(response) -> bool:
    return response.status_code == 403 and code(response) in ("forbidden", "off_in_team")


# --- без входа ---

def test_without_a_token_only_health_ui_and_join(server_):
    client = server_()
    assert client.get("/health").status_code == 200
    assert client.get("/join", follow_redirects=False).headers["location"] == "/ui/join"
    assert client.post(f"{V1}/join", json={"code": "x"}).json()["code"] == "invitation_invalid"
    for method, path in access.HTTP:
        rule = access.HTTP[(method, path)]
        if rule.role == access.NONE:
            continue
        url = path.replace("{path:path}", "a").replace("{turn_id:uuid}", str(uuid.uuid4()))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=ORIGIN)
        if response.status_code == 415:               # загрузка и диктовка: тип тела проверяется раньше входа
            assert path in (f"{V1}/objects", f"{V1}/bundles/inspect", f"{V1}/speech/transcribe"), path
            continue
        assert response.status_code == 401, (method, path, response.status_code)
        assert response.json()["code"] == "auth_required"


def test_a_wrong_token_or_another_kind_of_secret_is_401(server_, world, tmp_path):
    client = server_()
    for bearer in ("amt_" + "A" * 43, "amr_whatever", "plain", world["admin"]["token"] + "x", ""):
        response = client.get(f"{V1}/session", headers={"Authorization": f"Bearer {bearer}"})
        assert response.status_code == 401 and response.headers["www-authenticate"] == "Bearer"


# --- каждая клетка таблицы ролей ---

def _revert_cases(kb, client, world):
    mine = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()["changeset_id"]
    theirs = client.post(f"{V1}/submit", json=batch(fact("@x", label="Анкер M12 ставят в бетон B25")),
                         headers=auth(world, "admin")).json()["changeset_id"]
    return mine, theirs


ROW_READ = [("GET", f"{V1}/search?q=anchor", None), ("GET", f"{V1}/graph?limit=all", None),
            ("GET", f"{V1}/changes", None), ("GET", f"{V1}/records", None), ("GET", f"{V1}/review/queue", None)]
ROW_WRITE = [("POST", f"{V1}/submit", {}), ("POST", f"{V1}/records/move", {"refs": [], "folder": None}),
             ("PATCH", f"{V1}/records/atm:{uuid.UUID(int=7)}/folder", {"folder": None}),
             ("POST", f"{V1}/tasks", {"kind": "parse"})]
ROW_REVIEW = [("POST", f"{V1}/review/items/{uuid.UUID(int=1)}/resolve", {"outcome": "confirmed"}),
              ("POST", f"{V1}/review/enqueue", {"ref": "atm:x", "reason": "audit"})]
ROW_TEAM = [("GET", f"{V1}/team/members", None), ("POST", f"{V1}/team/invitations", {"role": "reader"}),
            ("GET", f"{V1}/team/invitations", None), ("GET", f"{V1}/team/log", None)]
ROW_ADMIN = [("PUT", f"{V1}/packs/mine/templates/sensor", {}), ("POST", f"{V1}/crystals", {"name": "Отдел"}),
             ("POST", f"{V1}/bundles/import", {"upload_id": "nope", "dry_run": False}),
             ("PUT", f"{V1}/updates", {"auto": False}), ("POST", f"{V1}/folders", {"path": "Новая"})]
EXPECTED = {"reader": {"read"}, "member": {"read", "write", "review"},
            "admin": {"read", "write", "review", "team", "admin"}}


@pytest.mark.parametrize("role", ["reader", "member", "admin"])
@pytest.mark.parametrize("row, cases", [("read", ROW_READ), ("write", ROW_WRITE), ("review", ROW_REVIEW),
                                        ("team", ROW_TEAM), ("admin", ROW_ADMIN)])
def test_role_table_cell(server_, world, role, row, cases):
    client = server_()
    for method, url, body in cases:
        response = client.request(method, url, json=body, headers=auth(world, role, **ORIGIN))
        if row in EXPECTED[role]:
            assert allowed(response), (role, method, url, response.status_code, response.text)
        else:
            assert refused(response), (role, method, url, response.status_code, response.text)


@pytest.mark.parametrize("role", ["reader", "member", "admin"])
def test_role_table_revert_cell(server_, world, kb, role):
    """Отменить пакет: читатель — нет, участник — только свой, администратор — любой."""
    client = server_()
    mine, theirs = _revert_cases(kb, client, world)
    own = mine if role == "member" else theirs if role == "admin" else mine
    response = client.post(f"{V1}/changesets/{own}/revert", json={}, headers=auth(world, role))
    assert (response.status_code == 200) == (role in ("member", "admin")), response.text
    if role == "member":
        assert refused(client.post(f"{V1}/changesets/{theirs}/revert", json={}, headers=auth(world, role)))
        assert refused(client.post(f"{V1}/changesets/{uuid.UUID(int=3)}/revert", json={}, headers=auth(world, role)))
    if role == "admin":
        assert client.post(f"{V1}/changesets/{mine}/revert", json={}, headers=auth(world, role)).status_code == 200


ANY_PERSON_BEFORE = [
    ("PATCH", "crystal_name", {"name": "Команда"}), ("POST", f"{V1}/crystals", {"name": "Ещё"}),
    ("POST", "crystal_atoms", {"refs": []}), ("POST", "crystal_merge", {"into": str(uuid.UUID(int=5))}),
    ("POST", f"{V1}/folders", {"path": "Папка"}), ("PATCH", f"{V1}/folders/Входящие", {"path": "Входящие 2"}),
    ("DELETE", f"{V1}/folders/Пусто", None), ("PUT", f"{V1}/packs/mine/templates/sensor", {}),
    ("DELETE", f"{V1}/packs/mine/templates/sensor", None),
    ("POST", f"{V1}/bundles/import", {"upload_id": "nope", "dry_run": False}),
    ("POST", f"{V1}/migrations", {"upload_id": "nope"}), ("PUT", f"{V1}/updates", {"auto": False}),
    ("POST", f"{V1}/updates/install", None), ("POST", f"{V1}/updates/check", None),
]


def test_former_any_person_operations_are_for_administrators_only(server_, world, kb):
    """В режиме команды ни одна прежняя операция «любому человеку» не выполняется участником; администратор —
    проходит проверку роли; обслуживание выключено для всех."""
    client = server_()
    main = client.get(f"{V1}/crystals", headers=auth(world, "reader")).json()["crystals"][0]["id"]
    for method, url, body in ANY_PERSON_BEFORE:
        url = {"crystal_name": f"{V1}/crystals/{main}", "crystal_atoms": f"{V1}/crystals/{main}/atoms",
               "crystal_merge": f"{V1}/crystals/{main}/merge"}.get(url, url)
        for role in ("reader", "member"):
            response = client.request(method, url, json=body, headers=auth(world, role, **ORIGIN))
            assert refused(response), (role, method, url, response.text)
        response = client.request(method, url, json=body, headers=auth(world, "admin", **ORIGIN))
        assert allowed(response), (method, url, response.text)
    for method, path in ((m, p) for (m, p), r in access.HTTP.items() if r.role == access.OFF):
        url = path.replace("{path:path}", "a").replace("{turn_id:uuid}", str(uuid.uuid4()))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=auth(world, "admin", **ORIGIN))
        if path == f"{V1}/speech/transcribe" and response.status_code == 415:
            continue                                  # тип тела диктовки проверяется раньше роли
        assert response.status_code == 403 and response.json()["code"] == "off_in_team", (method, path)


def test_a_model_of_an_admin_does_not_manage_the_team(server_, world):
    client = server_()
    headers = auth(world, "admin", **{"X-Amemo-Agent": "model:helper"})
    assert refused(client.get(f"{V1}/team/members", headers=headers))
    assert refused(client.post(f"{V1}/crystals", json={"name": "X"}, headers=headers))
    assert client.get(f"{V1}/team/members", headers=auth(world, "admin")).status_code == 200
    bad = client.get(f"{V1}/session", headers=auth(world, "admin", **{"X-Amemo-Agent": "person:boss"}))
    assert bad.status_code == 400 and bad.json()["code"] == "bad_agent"


# --- кто пишет ---

def test_member_and_their_model_write_with_the_person(server_, world, kb):
    client = server_()
    by_person = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()
    by_model = client.post(f"{V1}/submit", json=batch(fact("@m", label="Шаг анкеров 300 мм")),
                           headers=auth(world, "member", **{"X-Amemo-Agent": "model:claude"})).json()
    rows = {cs: kb.execute("SELECT agent, person FROM changeset WHERE id = %s", (cs,)).fetchone()
            for cs in (by_person["changeset_id"], by_model["changeset_id"])}
    uid = uuid.UUID(world["member"]["uid"])
    assert rows[by_person["changeset_id"]] == (world["member"]["agent"], uid)
    assert rows[by_model["changeset_id"]] == ("model:claude", uid)
    assert [r["status"] for r in by_model["records"]] == ["draft"]      # запись модели — черновик до проверки
    assert [r["status"] for r in by_person["records"]] == ["verified"]
    session = client.get(f"{V1}/session", headers=auth(world, "member")).json()
    contract.component("Session", session)
    assert (session["agent"], session["role"], session["owner"]) == (world["member"]["agent"], "member", False)
    assert session["person"]["uid"] == world["member"]["uid"]


def test_reader_cannot_write_through_http_or_mcp(server_, world):
    client = server_()
    assert refused(client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "reader")))
    headers = {**MCP_HEADERS, **auth(world, "reader")}
    response = client.post("/mcp", json=INIT, headers=headers)
    assert response.status_code == 200, response.text
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**headers, "Mcp-Session-Id": sid})

    def tool(name, arguments, who="reader"):
        h = {**MCP_HEADERS, **auth(world, who), "Mcp-Session-Id": sid}
        result = client.post("/mcp", json={"jsonrpc": "2.0", "id": 9, "method": "tools/call",
                                           "params": {"name": name, "arguments": arguments}}, headers=h)
        return result.json()["result"]
    for name, arguments in (("amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]}),
                            ("amemo_move", {"ref": "atm:x", "folder": None}),
                            ("amemo_review_claim", {})):
        result = tool(name, arguments)
        assert result.get("isError") and result["structuredContent"]["code"] == "forbidden", (name, result)
    assert not tool("amemo_search", {"query": "anchor"}).get("isError")
    hook = tool("amemo_hook", {"event": "Stop"})
    assert hook["structuredContent"]["code"] == "off_in_team"


def test_member_model_writes_through_mcp_with_the_person(server_, world, kb):
    client = server_()
    headers = {**MCP_HEADERS, **auth(world, "member", **{"X-Amemo-Agent": "model:codex"})}
    response = client.post("/mcp", json=INIT, headers=headers)
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**headers, "Mcp-Session-Id": sid})
    done = client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "amemo_submit", "arguments": {"proposals": [{"target": "atom", "payload": fact()}]}}},
        headers={**headers, "Mcp-Session-Id": sid}).json()["result"]
    assert not done.get("isError"), done
    row = kb.execute("SELECT agent, person FROM changeset WHERE id = %s",
                     (done["structuredContent"]["changeset_id"],)).fetchone()
    assert row == ("model:codex", uuid.UUID(world["member"]["uid"]))
    linker = client.post("/mcp", json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
        "name": "amemo_keeper_note", "arguments": {"text": "x"}}}, headers={**headers, "Mcp-Session-Id": sid})
    assert linker.json()["result"]["structuredContent"]["code"] == "off_in_team"


# --- отзыв, исключение, роль — на следующий запрос ---

def test_revocation_removal_and_role_change_apply_to_the_next_request(server_, world):
    client = server_()
    member = auth(world, "member")
    assert client.get(f"{V1}/session", headers=member).status_code == 200
    revoked = client.delete(f"{V1}/team/tokens/{world['member']['token_id']}", headers=member)
    assert revoked.status_code == 200 and revoked.json()["revoked_at"]
    assert client.get(f"{V1}/session", headers=member).status_code == 401
    reader = auth(world, "reader")
    assert client.patch(f"{V1}/team/members/{world['reader']['uid']}", json={"role": "member"},
                        headers=auth(world, "admin")).json()["role"] == "member"
    assert client.post(f"{V1}/submit", json={}, headers=reader).json()["code"] == "bad_request"   # уже участник
    assert client.delete(f"{V1}/team/members/{world['reader']['uid']}", headers=auth(world, "admin")).status_code == 200
    assert client.get(f"{V1}/session", headers=reader).status_code == 401
    last = client.delete(f"{V1}/team/members/{world['admin']['uid']}", headers=auth(world, "admin"))
    assert last.status_code == 409 and last.json()["code"] == "last_admin"


def test_tokens_and_device_invitations_are_scoped(server_, world):
    client = server_()
    mine = client.get(f"{V1}/team/tokens", headers=auth(world, "member")).json()
    assert [t["person"] for t in mine["tokens"]] == [world["member"]["uid"]]
    assert refused(client.get(f"{V1}/team/tokens?all=true", headers=auth(world, "member")))
    everyone = client.get(f"{V1}/team/tokens?all=true", headers=auth(world, "admin")).json()["tokens"]
    assert len(everyone) == 3
    assert refused(client.delete(f"{V1}/team/tokens/{world['admin']['token_id']}", headers=auth(world, "member")))
    own = client.post(f"{V1}/team/invitations", json={"member": world["member"]["uid"]}, headers=auth(world, "member"))
    assert own.status_code == 201 and own.json()["link"].startswith(f"{PUBLIC_URL}/join#")
    for body in ({"member": world["admin"]["uid"]}, {"role": "reader"}):
        assert refused(client.post(f"{V1}/team/invitations", json=body, headers=auth(world, "member")))
    phone = client.post(f"{V1}/join", json={"code": own.json()["code"], "device": "phone"}, headers=ORIGIN)
    assert phone.status_code == 201 and phone.json()["member"]["uid"] == world["member"]["uid"]
    contract.component("TeamJoined", phone.json())
    assert client.get(f"{V1}/session", headers={"Authorization": f"Bearer {phone.json()['token']}"}).json()[
        "role"] == "member"


def test_join_answers_are_the_same_for_every_wrong_code(server_, world, kb):
    client = server_()
    used = team.invite(kb, role="reader")
    client.post(f"{V1}/join", json={"code": used["code"], "name": "Gleb"})
    answers = []
    for wrong in (used["code"], "unknown", "", world["admin"]["token"]):
        response = client.post(f"{V1}/join", json={"code": wrong, "name": "Eve", "uid": world["admin"]["uid"]})
        answers.append((response.status_code, response.text))
    assert len(set(answers)) == 1 and answers[0][0] == 403
    taken = team.invite(kb, role="reader")
    response = client.post(f"{V1}/join", json={"code": taken["code"], "name": "Eve", "uid": world["admin"]["uid"]})
    assert response.status_code == 409 and response.json()["code"] == "identity_taken"


# --- частота и адрес клиента ---

def test_failed_sign_ins_do_not_lock_out_a_valid_token(server_, world, kb):
    """Отказы с адреса не блокируют верный токен с того же адреса (общий NAT); после порога 429 получает только
    неверный токен. Строк отказов в журнале — одна на адрес за окно, а не по строке на отказ."""
    client = server_()
    for _ in range(access.AUTH_FAILURES[0]):
        assert client.get(f"{V1}/session", headers={"Authorization": "Bearer amt_wrong"}).status_code == 401
    assert client.get(f"{V1}/session", headers=auth(world, "admin")).status_code == 200
    again = client.get(f"{V1}/session", headers={"Authorization": "Bearer amt_wrong"})
    assert again.status_code == 429 and int(again.headers["retry-after"]) > 0
    refusals = [e for e in team.access_log(kb)["entries"] if e["action"] == "sign_in_refused"]
    assert len(refusals) == 1 and refusals[0]["detail"]["window_s"] == access.RefusalBook.WINDOW


def test_join_refusals_are_limited_per_address_and_successes_are_not(server_, world, kb):
    client = server_()
    for n in range(access.JOIN_ATTEMPTS[0] + 2):                   # удачные входы не считаются
        made = team.invite(kb, role="reader")
        assert client.post(f"{V1}/join", json={"code": made["code"], "name": f"Reader {n}"}).status_code == 201
    taken = team.invite(kb, role="reader")["code"]                  # identity_taken — тоже отказ
    for _ in range(access.JOIN_ATTEMPTS[0] - 1):
        assert client.post(f"{V1}/join", json={"code": "nope", "name": "Eve"}).status_code == 403
    probe = client.post(f"{V1}/join", json={"code": taken, "name": "Eve", "uid": world["admin"]["uid"]})
    assert probe.status_code == 409
    blocked = client.post(f"{V1}/join", json={"code": taken, "name": "Eve"})
    assert blocked.status_code == 429 and "retry-after" in blocked.headers


def _proxied(base, peer: str = "172.30.0.2"):
    """Клиент той же службы, который приходит с адреса peer (доверенный прокси или нет)."""
    from starlette.testclient import TestClient

    return TestClient(base.app, base_url="http://127.0.0.1:8767", client=(peer, 40000))


def test_limits_key_on_the_forwarded_client_behind_the_trusted_proxy(server_, world):
    """За доверенным прокси порог считается по адресу клиента из X-Forwarded-For: отказы одного клиента не трогают
    другого; IPv6 — по сети /64. Не от прокси X-Forwarded-For не читается."""
    base = server_({"AMEMO_TRUSTED_PROXIES": "172.30.0.2"})
    proxy = _proxied(base)
    wrong = {"Authorization": "Bearer amt_wrong"}
    for _ in range(access.AUTH_FAILURES[0]):
        proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "6.6.6.6, 203.0.113.7"})
    assert proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.7"}).status_code == 429
    assert proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.8"}).status_code == 401
    for n in range(access.AUTH_FAILURES[0]):
        proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": f"2001:db8:1:2::{n + 1}"})
    same_net = proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "2001:db8:1:2:ffff::9"})
    assert same_net.status_code == 429
    other_net = proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "2001:db8:1:3::1"})
    assert other_net.status_code == 401
    stranger = _proxied(base, "198.51.100.5")                 # не прокси: его X-Forwarded-For не считается
    for _ in range(access.AUTH_FAILURES[0]):
        stranger.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.9"})
    assert stranger.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.10"}).status_code == 429


def test_refusals_from_many_addresses_write_a_bounded_number_of_rows(server_, world, kb):
    """Клиент без входа с меняющихся адресов: строк отказов в минуту — не больше RefusalBook.PER_MINUTE, а число
    пропущенных несёт следующая строка."""
    base = server_({"AMEMO_TRUSTED_PROXIES": "172.30.0.2"})
    proxy = _proxied(base)
    for n in range(15):
        proxy.get(f"{V1}/session", headers={"Authorization": "Bearer amt_x", "X-Forwarded-For": f"198.18.{n}.1"})
        proxy.post(f"{V1}/join", json={"code": "nope", "name": "Eve"}, headers={"X-Forwarded-For": f"198.19.{n}.1"})
    rows = [e for e in team.access_log(kb, limit=1000)["entries"] if e["action"] in team.REFUSALS]
    assert len(rows) == access.RefusalBook.PER_MINUTE


def test_refusal_book_counts_what_it_does_not_write():
    now = [0.0]
    book = access.RefusalBook(clock=lambda: now[0])
    assert book.admit("203.0.113.1", "sign_in_refused") == {"window_s": 600, "suppressed_before": 0}
    assert book.admit("203.0.113.1", "sign_in_refused") is None
    assert book.admit("2001:db8::1", "join_refused") is not None
    assert book.admit("2001:db8::2", "join_refused") is None              # та же сеть /64
    now[0] = 601.0
    assert book.admit("203.0.113.1", "sign_in_refused") == {"window_s": 600, "suppressed_before": 2}


def test_old_refusal_rows_are_pruned_but_never_joins_or_roles(kb, world):
    kb.execute("INSERT INTO access_log (at, action, address) SELECT now() - interval '40 days', 'sign_in_refused', "
               "'203.0.113.1' FROM generate_series(1, 5)")
    kb.execute("INSERT INTO access_log (at, action) VALUES (now() - interval '400 days', 'join'), "
               "(now() - interval '400 days', 'role_change')")
    kb.execute("INSERT INTO access_log (action, address) SELECT 'join_refused', '203.0.113.2' "
               "FROM generate_series(1, 7)")
    assert team.prune_refusals(kb, keep=3) == 9
    left = [e["action"] for e in team.access_log(kb, limit=1000)["entries"]]
    assert left.count("join_refused") == 3 and "sign_in_refused" not in left
    assert {"join", "role_change", "team_init"} <= set(left)


def test_limit_key_groups_ipv6_by_64():
    assert access.limit_key("2001:db8:1:2::5") == access.limit_key("2001:db8:1:2:abcd::1") == "2001:db8:1:2::/64"
    assert access.limit_key("::ffff:203.0.113.4") == "203.0.113.4"
    assert access.limit_key("203.0.113.4") == "203.0.113.4"


def test_limiter_window_passes():
    now = [0.0]
    limiter = access.Limiter(2, 60.0, clock=lambda: now[0])
    limiter.hit("a")
    limiter.hit("a")
    assert limiter.blocked("a") == 60 and limiter.blocked("b") is None
    now[0] = 61.0
    assert limiter.blocked("a") is None


def test_client_address_trusts_forwarded_only_from_the_proxy():
    trusted = access.networks(("172.30.0.2",))
    scope = {"type": "http", "client": ("172.30.0.2", 5000),
             "headers": [(b"x-forwarded-for", b"6.6.6.6, 203.0.113.9")]}
    assert access.client_address(scope, trusted) == "203.0.113.9"
    assert access.client_address({**scope, "client": ("198.51.100.1", 5000)}, trusted) == "198.51.100.1"
    assert access.client_address({**scope, "headers": [(b"x-forwarded-for", b"junk")]}, trusted) == "172.30.0.2"


# --- файл токенов, открытость, перезапуск ---

def test_tokens_file_is_not_read_in_team_mode(server_, world, tmp_path, caplog):
    path = tmp_path / "amemo-tokens.toml"
    path.write_text('[[token]]\nhash = "sha256:' + "0" * 64 + '"\nagent = "person:old"\nwrite = true\n')
    path.chmod(0o600)
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        client = server_({"AMEMO_TOKENS": str(path)})
    assert f"the tokens file {path} is not read" in caplog.text
    assert client.app.state.tokens is None and client.app.state.team is True


def test_tokens_file_service_asks_for_a_restart_after_team_init(start, kb, tmp_path):
    from test_service_core import tokens_file

    client = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-old", "person:anna", True))})
    old = {"Authorization": "Bearer t-old"}
    assert client.get(f"{V1}/session", headers=old).status_code == 200
    team.init(kb)
    client.app.state.team_probe.next = 0.0                    # сверка — сейчас, а не через TEAM_PROBE
    response = client.get(f"{V1}/session", headers=old)
    assert response.status_code == 503 and response.json()["code"] == "team_restart"


def test_team_service_on_a_network_address_does_not_start_without_https(serve, world):
    error = startup_error(lambda: serve({"AMEMO_HOST": "0.0.0.0"}))
    assert isinstance(error, server.Exposed) and "https" in str(error)


def test_service_person_who_is_a_member_does_not_start(serve, world):
    error = startup_error(lambda: serve({"USER": "anna"}))
    assert isinstance(error, settings.SettingsError) and "also a member" in str(error)


def test_origin_and_host_follow_public_url(server_, world):
    client = server_()
    assert client.get(f"{V1}/session", headers=auth(world, "reader", Host="team.example.org")).status_code == 200
    foreign = client.get(f"{V1}/session", headers=auth(world, "reader", Origin="http://127.0.0.1:8767"))
    assert foreign.status_code == 403 and foreign.json()["code"] == "bad_origin"
    assert client.get(f"{V1}/session", headers=auth(world, "reader", **ORIGIN)).status_code == 200


# --- секреты вне журналов ---

def test_secrets_never_reach_the_logs(server_, world, kb, caplog):
    invitation = team.invite(kb, role="reader")
    with caplog.at_level(logging.DEBUG):
        client = server_()
        client.get(f"{V1}/session", headers=auth(world, "admin"))
        client.get(f"{V1}/session", headers={"Authorization": f"Bearer {world['member']['token']}x"})
        client.post(f"{V1}/join", json={"code": invitation["code"] + "x", "name": "Eve"})
        joined = client.post(f"{V1}/join", json={"code": invitation["code"], "name": "Gleb"}).json()
        client.get(f"{V1}/session", headers={"Authorization": f"Bearer {joined['token']}"})
        made = client.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "admin")).json()
    secrets = [world["admin"]["token"], world["member"]["token"], invitation["code"], joined["token"], made["code"]]
    text = caplog.text + " ".join(str(r.args) for r in caplog.records)
    for secret in secrets:
        assert secret not in text
        assert secret[4:20] not in text                      # и не кусок
    logged = str(team.access_log(kb, limit=1000))
    assert not any(secret in logged for secret in secrets)
    assert "Bearer amt_" not in text


def test_openapi_has_the_team_paths(server_, world):
    paths = server_().get(f"{V1}/openapi.json", headers=auth(world, "reader")).json()["paths"]
    assert {"/join", "/team/members", "/team/members/{uid}", "/team/invitations", "/team/invitations/{id}",
            "/team/tokens", "/team/tokens/{id}", "/team/log"} <= set(paths)


# --- агент модели участника ---

@pytest.mark.parametrize("agent", ["model:amemo-link-review", "model:amemo-bundle-import", "model:member.boris",
                                   "person:boss"])
def test_a_member_cannot_speak_as_the_program_or_another_default_model(server_, world, agent):
    client = server_()
    headers = auth(world, "member", **{"X-Amemo-Agent": agent})
    response = client.post(f"{V1}/submit", json=batch(fact()), headers=headers)
    assert response.status_code == 400 and response.json()["code"] == "bad_agent"
    mcp = client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers})
    assert mcp.status_code == 400 and mcp.json()["code"] == "bad_agent"


def _mcp_session(client, headers):
    response = client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers})
    assert response.status_code == 200, response.text
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**MCP_HEADERS, **headers, "Mcp-Session-Id": sid})
    return sid


def _call_tool(client, headers, sid, name, arguments):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                                     "params": {"name": name, "arguments": arguments}},
                       headers={**MCP_HEADERS, **headers, "Mcp-Session-Id": sid})


def test_default_models_of_two_members_differ_and_keep_their_person(server_, world, kb):
    """Без X-Amemo-Agent /mcp пишет от модели участника по умолчанию — у каждого своей; в пакете — его человек."""
    client = server_()
    rows = []
    for role, label in (("member", "Анкер М16 ставят в бетон"), ("admin", "Анкер М20 ставят в бетон")):
        headers = auth(world, role)
        sid = _mcp_session(client, headers)
        done = _call_tool(client, headers, sid, "amemo_submit",
                          {"proposals": [{"target": "atom", "payload": fact("@x", label=label)}]}).json()["result"]
        assert not done.get("isError"), done
        rows.append(kb.execute("SELECT agent, person FROM changeset WHERE id = %s",
                               (done["structuredContent"]["changeset_id"],)).fetchone())
    assert rows[0] == (f"model:member.{world['member']['agent'][7:]}", uuid.UUID(world["member"]["uid"]))
    assert rows[1] == (f"model:member.{world['admin']['agent'][7:]}", uuid.UUID(world["admin"]["uid"]))


def test_revocation_closes_an_open_mcp_session(server_, world):
    client = server_()
    headers = auth(world, "member")
    sid = _mcp_session(client, headers)
    assert _call_tool(client, headers, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 200
    client.delete(f"{V1}/team/tokens/{world['member']['token_id']}", headers=headers)
    assert _call_tool(client, headers, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 401
    reader = auth(world, "reader")
    sid = _mcp_session(client, reader)
    client.delete(f"{V1}/team/members/{world['reader']['uid']}", headers=auth(world, "admin"))
    assert _call_tool(client, reader, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 401


@pytest.mark.parametrize("method, url, body", [
    ("POST", f"{V1}/team/invitations", {"member": "self"}), ("GET", f"{V1}/team/tokens", None),
    ("DELETE", f"{V1}/team/tokens/self", None), ("POST", f"{V1}/changesets/{uuid.UUID(int=9)}/revert", {}),
])
def test_person_only_routes_refuse_a_model(server_, world, method, url, body):
    client = server_()
    url = url.replace("self", world["member"]["token_id"] if "tokens" in url else world["member"]["uid"])
    if body == {"member": "self"}:
        body = {"member": world["member"]["uid"]}
    response = client.request(method, url, json=body,
                              headers=auth(world, "member", **{"X-Amemo-Agent": "model:claude"}))
    assert refused(response) and "not by a model" in response.json()["detail"], response.text


@pytest.mark.parametrize("method, url", [
    ("GET", f"{V1}/team/log/"), ("HEAD", f"{V1}/team/log"), ("GET", f"{V1}/team/%6Cog"),
    ("GET", f"{V1}/team/members/"), ("OPTIONS", f"{V1}/team/log"), ("GET", f"{V1}//team/log"),
])
def test_path_variants_still_need_the_role(server_, world, method, url):
    """Слэш на конце, HEAD, OPTIONS, закодированный путь, двойной слэш — ни один не обходит роль: ответ — отказ
    роли, 404/405 или переадресация на канонический путь, который снова проверяется."""
    client = server_()
    response = client.request(method, url, headers=auth(world, "member"), follow_redirects=True)
    assert response.status_code in (403, 404, 405), (method, url, response.status_code)
    assert not (response.status_code == 200 and "entries" in response.text)


def test_a_member_neither_sees_nor_deletes_invitations(server_, world, kb):
    client = server_()
    made = team.invite(kb, role="reader")
    for method in ("GET", "DELETE"):
        url = f"{V1}/team/invitations" + (f"/{made['id']}" if method == "DELETE" else "")
        assert refused(client.request(method, url, headers=auth(world, "member")))
    assert any(i["id"] == made["id"] for i in team.invitations(kb)["invitations"])


def test_a_member_does_not_create_folders_by_moving(server_, world, kb):
    from amemo import folders

    client = server_()
    ref = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()["records"][0]["ref"]
    for request in (lambda: client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая/Глубже"},
                                         headers=auth(world, "member")),
                    lambda: client.post(f"{V1}/records/move", json={"refs": [ref], "folder": "Новая"},
                                        headers=auth(world, "member"))):
        response = request()
        assert response.status_code == 404 and response.json()["code"] == "folder_not_found", response.text
    assert not folders.exists(kb, "Новая")
    moved = client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая"}, headers=auth(world, "admin"))
    assert moved.status_code == 200 and folders.exists(kb, "Новая")
    again = client.patch(f"{V1}/records/{ref}/folder", json={"folder": None}, headers=auth(world, "member"))
    assert again.status_code == 200
    assert client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая"},
                        headers=auth(world, "member")).status_code == 200        # в существующую — можно
```

`tests/test_service_core.py` — файл токенов теперь читается при запуске; `tests/test_service_contract.py` — `GET /join` вне контракта:

```diff
diff --git a/tests/test_service_core.py b/tests/test_service_core.py
index dac9c4c..7275489 100644
--- a/tests/test_service_core.py
+++ b/tests/test_service_core.py
@@ -399,7 +399,7 @@ def test_session_without_cookie_is_the_model(serve, pg):
     assert "set-cookie" not in response.headers
     assert response.json() == {"agent": "model:local", "base": base_id(pg), "base_name": None,
                                "amem_version": __version__, "semantic": "unavailable", "can_write": True, "owner": False,
-                               "person": None, "local": False}
+                               "person": None, "role": None}
 
 
 def test_session_cookie_from_own_page_makes_the_person(serve):
@@ -504,11 +504,14 @@ def test_shared_service_requires_token(serve, tmp_path):
     is_problem(client.post("/api/v1/submit", json={}, headers=write), 400, "bad_request")  # защиту прошёл
 
 
-def test_shared_service_with_missing_tokens_file_does_not_start(dsn, tmp_path):
-    s = settings.load({"AMEMO_DSN": dsn, "HOME": str(tmp_path), "USER": "ann",
-                       "AMEMO_TOKENS": str(tmp_path / "amemo-tokens.toml")})
-    with pytest.raises(settings.SettingsError, match="amemo-tokens.toml"):
-        service.create_app(s)
+def test_shared_service_with_missing_tokens_file_does_not_start(serve, tmp_path):
+    """Файл токенов читается при запуске (lifespan: сначала база — не включён ли режим команды)."""
+    with pytest.raises(BaseException) as e:
+        serve({"AMEMO_TOKENS": str(tmp_path / "amemo-tokens.toml")})
+    error = e.value
+    while isinstance(error, BaseExceptionGroup) and len(error.exceptions) == 1:
+        error = error.exceptions[0]
+    assert isinstance(error, settings.SettingsError) and "amemo-tokens.toml" in str(error)
 
 
 # --- problem+json ---
```

```diff
diff --git a/tests/test_service_contract.py b/tests/test_service_contract.py
index efc1232..8bd0ffe 100644
--- a/tests/test_service_contract.py
+++ b/tests/test_service_contract.py
@@ -34,7 +34,7 @@ LATER_4D: frozenset[tuple[str, str]] = frozenset()       # часть 4d сде
 # маршруты службы вне контракта: сам контракт, живость, интерфейс (и /mcp — с частью 4b)
 OUTSIDE = frozenset({
     ("/api/v1/openapi.json", "get"), ("/health", "get"), ("/mcp", "post"), ("/mcp", "get"), ("/mcp", "delete"),
-    ("/", "get"), ("/ui", "get"), ("/ui/{path}", "get"),
+    ("/", "get"), ("/ui", "get"), ("/ui/{path}", "get"), ("/join", "get"),
 })
```

- [ ] **Step 2: Таблица и решения.**

```python
"""Кто что может на сервере команды (спецификация 2026-12-13-amemo-team-crystal-service-design, таблица ролей) —
единственное место, где решаются права в режиме команды.

HTTP — таблица HTTP: (метод, шаблон пути маршрута Starlette) → Rule; MCP — таблица TOOLS: имя инструмента → Rule.
Rule.role — наименьшая роль: NONE (без входа), READER, MEMBER, ADMIN или OFF (выключено для всех, Rule.why — почему).
Запрет по умолчанию: маршрут или инструмент, которого нет в таблице, отвергается (session.Guard, mcp._Server);
tests/test_team_access.py перечисляет настоящие маршруты и инструменты приложения и падает, если у кого-то нет строки.

Rule.person — только сам человек: запрос с X-Amemo-Agent (его модель) получает 403 (управление командой и
действия администратора — не дело модели). Rule.scope — проверка по данным: own_changeset (участник отменяет только
свой пакет — changeset.person — он сам; администратор — любой). Решения, которым нужно тело запроса (приглашение
устройства, отзыв токена, все токены), — may_invite, may_revoke, may_see_all здесь же; обработчики их только зовут.

Адрес клиента — client_address: прямой собеседник, а если это доверенный прокси (Settings.trusted_proxies) — правый
адрес X-Forwarded-For (его дописал прокси). Ограничение частоты — Limiter по limit_key (IPv4 — адрес, IPv6 — сеть
/64): отказы во входе и отказы в приглашении; после порога — 429 с Retry-After до конца окна, но верный токен
проверяется раньше порога и не блокируется. Сводка отказов для журнала доступа — RefusalBook. Всё — в памяти.
"""
from __future__ import annotations

import collections
import ipaddress
import math
import threading
import time
import uuid
from dataclasses import dataclass

from starlette.datastructures import Headers
from starlette.routing import Match

from .. import team

NONE, READER, MEMBER, ADMIN, OFF = 0, 1, 2, 3, 99
ROLE = {"reader": READER, "member": MEMBER, "admin": ADMIN}
NAMES = {NONE: "none", READER: "reader", MEMBER: "member", ADMIN: "admin", OFF: "off"}

CATALYST = ("Catalyst is off on a team server: its chat accounts, provider keys, agent runs and maintenance passes "
            "would bill one shared account and keep provider keys on the server (spec decision 3)")
OWNER = ("an owner-only feature of a personal crystal (splits, groups, kind overrides, enrichment review, link "
         "withdrawal): a team server has no owner, and the role table does not give it to anyone")
DEVICE = "drafts and dictation belong to the device of a local service, not to a team server"
RUNS = ("one-run maintenance credentials exist only while maintenance runs, and maintenance is off on a team server "
        "(link review history belongs to Catalyst)")
HOOK = "the plugin hook reads files on the machine of the service: on a team server that is the server's disk"


@dataclass(frozen=True)
class Rule:
    role: int
    person: bool = False            # только сам человек, без X-Amemo-Agent
    scope: str | None = None        # own_changeset
    why: str | None = None          # у OFF — почему выключено


def _r(role: int, **kw) -> Rule:
    return Rule(role, **kw)


R, M, A = _r(READER), _r(MEMBER), _r(ADMIN, person=True)
PUBLIC = _r(NONE)
CAT, OWN, DEV, RUN = _r(OFF, why=CATALYST), _r(OFF, why=OWNER), _r(OFF, why=DEVICE), _r(OFF, why=RUNS)
V = "/api/v1"

HTTP: dict[tuple[str, str], Rule] = {
    # без входа: живость, статика интерфейса, страница и API приглашения
    ("GET", "/health"): PUBLIC, ("GET", "/"): PUBLIC, ("GET", "/ui"): PUBLIC, ("GET", "/ui/{path:path}"): PUBLIC,
    ("GET", "/join"): PUBLIC, ("POST", f"{V}/join"): PUBLIC,
    # читать, искать, карта и история
    ("GET", f"{V}/session"): R, ("GET", f"{V}/search"): R, ("POST", f"{V}/thought-suggestions"): R,
    ("GET", f"{V}/similar"): R, ("GET", f"{V}/crystals"): R, ("GET", f"{V}/folders"): R, ("GET", f"{V}/records"): R,
    ("GET", f"{V}/records/{{ref}}"): R, ("GET", f"{V}/records/{{ref}}/history"): R,
    ("GET", f"{V}/records/{{ref}}/links"): R, ("GET", f"{V}/records/{{ref}}/properties"): R,
    ("GET", f"{V}/entities/{{ref}}/card"): R, ("GET", f"{V}/graph"): R, ("GET", f"{V}/graph/roles"): R,
    ("GET", f"{V}/graph/roles/bridge"): R, ("GET", f"{V}/changes"): R, ("GET", f"{V}/objects"): R,
    ("GET", f"{V}/objects/{{id}}"): R, ("GET", f"{V}/objects/{{id}}/versions/{{n}}/content"): R,
    ("GET", f"{V}/objects/{{id}}/versions/{{n}}/text"): R, ("GET", f"{V}/objects/{{id}}/versions/{{n}}/sheet"): R,
    ("GET", f"{V}/review/queue"): R, ("GET", f"{V}/review/items"): R, ("GET", f"{V}/review/items/{{id}}"): R,
    ("GET", f"{V}/review/stats"): R, ("GET", f"{V}/tasks"): R, ("GET", f"{V}/vocab/{{scheme}}"): R,
    ("GET", f"{V}/tags"): R, ("GET", f"{V}/suggest"): R, ("GET", f"{V}/templates"): R, ("GET", f"{V}/base"): R,
    ("GET", f"{V}/openapi.json"): R, ("GET", f"{V}/records/{{ref}}/derived"): R, ("GET", f"{V}/molecules/{{id}}"): R,
    ("GET", f"{V}/records/{{ref}}/kind"): R,
    # подборка наружу — чтение; скачивание — только своей (api.bundle_download сверяет владельца-токен)
    ("POST", f"{V}/bundles/export"): R, ("GET", f"{V}/bundles/{{id}}/download"): R,
    ("GET", f"{V}/bundles/{{id}}/report"): R,
    # MCP: транспорт — читателю, каждый инструмент — по TOOLS
    ("GET", "/mcp"): R, ("POST", "/mcp"): R, ("DELETE", "/mcp"): R,
    # писать записи и связи, раскладывать по папкам, проверять черновики моделей
    ("POST", f"{V}/submit"): M, ("POST", f"{V}/records/move"): M, ("PATCH", f"{V}/records/{{ref}}/folder"): M,
    ("POST", f"{V}/objects"): M, ("POST", f"{V}/review/items/{{id}}/resolve"): M, ("POST", f"{V}/review/enqueue"): M,
    ("POST", f"{V}/tasks"): M,
    # отменить пакет: участник — свой, администратор — любой
    ("POST", f"{V}/changesets/{{id}}/revert"): _r(MEMBER, person=True, scope="own_changeset"),
    # только администратор: виды записей, имя и состав кристаллов, структура папок, импорт, обновления, копии
    ("POST", f"{V}/crystals"): A, ("PATCH", f"{V}/crystals/{{id}}"): A, ("POST", f"{V}/crystals/{{id}}/atoms"): A,
    ("POST", f"{V}/crystals/{{id}}/merge"): A, ("POST", f"{V}/folders"): A,
    ("DELETE", f"{V}/folders/{{path:path}}"): A, ("PATCH", f"{V}/folders/{{path:path}}"): A,
    ("PUT", f"{V}/packs/mine/templates/{{code}}"): A, ("DELETE", f"{V}/packs/mine/templates/{{code}}"): A,
    ("POST", f"{V}/bundles/inspect"): A, ("POST", f"{V}/bundles/import"): A, ("POST", f"{V}/migrations/inspect"): A,
    ("POST", f"{V}/migrations"): A, ("GET", f"{V}/migrations/{{id}}"): A,
    ("GET", f"{V}/updates"): A, ("PUT", f"{V}/updates"): A, ("POST", f"{V}/updates/check"): A,
    ("POST", f"{V}/updates/install"): A, ("GET", f"{V}/backups"): A,
    # команда: свои устройства — любой участник; состав, приглашения и журнал — администратор
    ("GET", f"{V}/team/members"): A, ("PATCH", f"{V}/team/members/{{uid}}"): A,
    ("DELETE", f"{V}/team/members/{{uid}}"): A, ("GET", f"{V}/team/invitations"): A,
    ("POST", f"{V}/team/invitations"): _r(READER, person=True), ("DELETE", f"{V}/team/invitations/{{id}}"): A,
    ("GET", f"{V}/team/tokens"): _r(READER, person=True), ("DELETE", f"{V}/team/tokens/{{id}}"): _r(READER, person=True),
    ("GET", f"{V}/team/log"): A,
    # выключено: Катализ и обслуживание
    ("GET", f"{V}/chat/agents"): CAT, ("PUT", f"{V}/chat/agents"): CAT, ("GET", f"{V}/chat/providers"): CAT,
    ("GET", f"{V}/chat/providers/{{provider}}/models"): CAT, ("POST", f"{V}/chat/providers/{{provider}}/accounts"): CAT,
    ("PUT", f"{V}/chat/providers/{{provider}}/accounts"): CAT,
    ("DELETE", f"{V}/chat/providers/{{provider}}/accounts/{{account}}"): CAT,
    ("POST", f"{V}/chat/providers/{{provider}}/login"): CAT, ("GET", f"{V}/chat/conversations/{{slot}}"): CAT,
    ("POST", f"{V}/chat/conversations/{{slot}}"): CAT, ("DELETE", f"{V}/chat/conversations/{{slot}}"): CAT,
    ("POST", f"{V}/chat/conversations/{{slot}}/turns/{{turn_id:uuid}}/apply"): CAT,
    ("GET", f"{V}/maintenance"): CAT, ("PUT", f"{V}/maintenance"): CAT, ("POST", f"{V}/maintenance/run"): CAT,
    # выключено: ключи прогонов обслуживания и история проверки связей
    ("GET", f"{V}/link-proposals"): RUN, ("POST", f"{V}/link-proposals"): RUN, ("GET", f"{V}/link-proposals/{{id}}"): RUN,
    ("POST", f"{V}/link-proposals/{{id}}/resolve"): RUN, ("POST", f"{V}/link-proposals/{{id}}/release"): RUN,
    ("POST", f"{V}/link-reviews/claim"): RUN, ("GET", f"{V}/link-changes"): RUN, ("GET", f"{V}/link-vetoes"): RUN,
    # выключено: решения владельца личного кристалла
    ("POST", f"{V}/links/{{id}}/withdraw"): OWN, ("POST", f"{V}/link-vetoes/{{id}}/restore"): OWN,
    ("POST", f"{V}/records/{{ref}}/split/preview"): OWN, ("POST", f"{V}/records/{{ref}}/split"): OWN,
    ("POST", f"{V}/splits/{{id}}/undo"): OWN, ("POST", f"{V}/molecules"): OWN, ("PATCH", f"{V}/molecules/{{id}}"): OWN,
    ("POST", f"{V}/molecules/{{id}}/members/add"): OWN, ("POST", f"{V}/molecules/{{id}}/members/remove"): OWN,
    ("POST", f"{V}/molecules/{{id}}/dissolve"): OWN, ("POST", f"{V}/molecules/{{id}}/restore"): OWN,
    ("PUT", f"{V}/records/{{ref}}/kind"): OWN, ("POST", f"{V}/records/{{ref}}/kind/pin"): OWN,
    ("POST", f"{V}/records/{{ref}}/kind/unpin"): OWN, ("GET", f"{V}/enrichment/proposals"): OWN,
    ("POST", f"{V}/enrichment/proposals/{{id}}/withdraw"): OWN,
    ("POST", f"{V}/enrichment/proposals/{{id}}/rollback"): OWN,
    ("POST", f"{V}/enrichment/proposals/{{id}}/accept"): OWN, ("POST", f"{V}/enrichment/proposals/{{id}}/reject"): OWN,
    # выключено: устройство локальной службы
    ("GET", f"{V}/drafts"): DEV, ("PUT", f"{V}/drafts/{{id}}"): DEV, ("DELETE", f"{V}/drafts/{{id}}"): DEV,
    ("GET", f"{V}/speech"): DEV, ("PUT", f"{V}/speech"): DEV, ("POST", f"{V}/speech/models"): DEV,
    ("POST", f"{V}/speech/transcribe"): DEV,
}

TOOLS: dict[str, Rule] = {
    **{name: R for name in ("amemo_search", "amemo_similar", "amemo_timeline", "amemo_get", "amemo_card",
                            "amemo_browse", "amemo_explore", "amemo_explorer_view", "amemo_graph_roles",
                            "amemo_graph_bridge", "amemo_vocab", "amemo_object_status", "amemo_tasks")},
    **{name: M for name in ("amemo_submit", "amemo_helpful", "amemo_move", "amemo_mark_object",
                            "amemo_review_claim", "amemo_review_release", "amemo_review_resolve",
                            "amemo_task_claim", "amemo_task_release", "amemo_task_done", "amemo_task_cancel")},
    **{name: RUN for name in ("amemo_link_propose", "amemo_link_review_claim", "amemo_link_review_resolve",
                              "amemo_link_review_release", "amemo_link_changes")},
    **{name: CAT for name in ("amemo_enrich_propose", "amemo_enrich_queue", "amemo_enrich_review",
                              "amemo_keeper_note")},
    "amemo_hook": _r(OFF, why=HOOK),
}


@dataclass(frozen=True)
class Refusal:
    status: int
    code: str
    detail: str


def route_of(app, scope) -> tuple[tuple[str, str] | None, dict]:
    """(метод, шаблон пути) маршрута, который ответит на запрос, и его параметры пути; ни один не совпал —
    (None, {}). Сопоставление — то же, что у маршрутизатора Starlette: первый полный."""
    method = "GET" if scope["method"] == "HEAD" else scope["method"]
    for route in app.router.routes:
        match, child = route.matches(scope)
        if match == Match.FULL:
            return (method, route.path), child.get("path_params", {})
    return None, {}


def http_rule(key: tuple[str, str] | None) -> Rule | None:
    return HTTP.get(key) if key is not None else None


def decide(rule: Rule | None, principal: team.Principal | None, *, model: bool, what: str) -> Refusal | None:
    """Отказ или None по строке таблицы, роли входа и тому, говорит ли модель (X-Amemo-Agent). Нет строки — отказ."""
    if rule is None:
        return Refusal(403, "forbidden", f"{what} is not available on a team server")
    if rule.role == OFF:
        return Refusal(403, "off_in_team", f"{what} is off on a team server: {rule.why}")
    if rule.role == NONE:
        return None
    if principal is None:
        return Refusal(401, "auth_required", "sign-in is required: the header Authorization: Bearer <token>")
    have = ROLE.get(principal.role, NONE)
    if have < rule.role:
        return Refusal(403, "forbidden", f"{what} needs the role {NAMES[rule.role]}; your role is {principal.role}")
    if rule.person and model:
        return Refusal(403, "forbidden", f"{what} is done by the person, not by a model (X-Amemo-Agent)")
    return None


def tool_refusal(name: str, principal: team.Principal | None, *, model: bool) -> Refusal | None:
    return decide(TOOLS.get(name), principal, model=model, what=f"the tool {name}")


MEMBER_MODEL = "model:member."        # модель участника по умолчанию: model:member.<его имя агента>


def team_model(header: str | None, principal: team.Principal, *, default: bool) -> str | Refusal | None:
    """Агент модели участника по X-Amemo-Agent. Нет заголовка — None (пишет сам человек) или, если default (/mcp —
    всегда модель), модель участника по умолчанию model:member.<имя>: имена агентов участников в кристалле разные,
    поэтому и их модели по умолчанию не совпадают. Пространства программы (model:amemo-…: её пакеты — без человека)
    и моделей по умолчанию (model:member.…) участнику не принадлежат — 400 bad_agent: так в пакете участника всегда
    остаётся его человек, а чужая модель по умолчанию не подделывается."""
    from .. import identity, settings

    if header is None:
        return MEMBER_MODEL + principal.agent.removeprefix(identity.PERSON_PREFIX) if default else None
    model = header.strip()
    if not settings.MODEL.fullmatch(model):
        return Refusal(400, "bad_agent", f"X-Amemo-Agent {model[:80]!r}: model:<name> is required (lowercase Latin "
                                         "letters, digits, «_.-»)")
    if model.startswith((identity.SERVICE_PREFIX, MEMBER_MODEL)):
        return Refusal(400, "bad_agent", f"X-Amemo-Agent {model[:80]!r}: the names {identity.SERVICE_PREFIX}… belong "
                                         f"to the program and {MEMBER_MODEL}… to members' default models")
    return model


def own_changeset(conn, principal: team.Principal, changeset_id) -> Refusal | None:
    """Отмена пакета: администратор — любой, участник — свой (человек пакета — он сам, в том числе пакеты его
    моделей). Чужой и несуществующий пакет участнику — один и тот же 403."""
    if principal.role == "admin":
        return None
    try:
        cs = uuid.UUID(str(changeset_id))
    except ValueError:
        return None                                   # неверный id разберёт обработчик (400)
    row = conn.execute("SELECT person FROM changeset WHERE id = %s", (cs,)).fetchone()
    if row is None or row[0] != principal.person:
        return Refusal(403, "forbidden", "a member reverts only their own batches; an administrator reverts any")
    return None


def may_invite(principal: team.Principal, *, role, member) -> None:
    """Приглашение нового человека (role) — администратор; приглашение устройства (member) — сам участник для себя
    или администратор для любого (восстановление, если участник потерял все устройства)."""
    if principal.role == "admin":
        return
    if role is None and member is not None and str(member).strip().lower() == str(principal.person):
        return
    raise team.TeamError("only an administrator invites people and devices of other members; a member invites "
                         "only their own device (member: your uid)", code="forbidden")


def may_create_folders(principal: team.Principal | None) -> bool:
    """Новая папка рождается и переносом записи в несуществующий путь; структура папок на сервере команды —
    администратора, поэтому участник переносит записи только в существующие папки. Вне режима команды — как было."""
    return principal is None or principal.role == "admin"


def may_revoke(principal: team.Principal, owner: uuid.UUID) -> None:
    if principal.role != "admin" and owner != principal.person:
        raise team.TeamError("a member revokes only their own tokens", code="forbidden")


def may_see_all(principal: team.Principal) -> None:
    if principal.role != "admin":
        raise team.TeamError("only an administrator lists the tokens of all members", code="forbidden")


# --- адрес клиента и частота ---

def networks(values: tuple[str, ...]) -> tuple:
    return tuple(ipaddress.ip_network(v, strict=False) for v in values)


def client_address(scope, trusted: tuple) -> str:
    """Адрес клиента: прямой собеседник; если он — доверенный прокси, правый адрес X-Forwarded-For."""
    peer = (scope.get("client") or ("unknown", 0))[0]
    try:
        ip = ipaddress.ip_address(peer)
    except ValueError:
        return peer
    if not any(ip in net for net in trusted):
        return str(ip)
    forwarded = Headers(scope=scope).get("x-forwarded-for", "")
    last = forwarded.split(",")[-1].strip() if forwarded else ""
    try:
        return str(ipaddress.ip_address(last))
    except ValueError:
        return str(ip)


def limit_key(address: str) -> str:
    """Ключ частоты и сводки отказов: адрес IPv4 как есть, IPv6 — его сеть /64 (у одного клиента их 2^64)."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if ip.version == 6 and ip.ipv4_mapped is None:
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip.ipv4_mapped or ip)


class Limiter:
    """Не больше limit событий по ключу за window секунд; сверх — blocked() отвечает, сколько ждать. В памяти; ключей
    не больше KEYS — старые вытесняются."""
    KEYS = 65536

    def __init__(self, limit: int, window: float, clock=time.monotonic) -> None:
        self.limit, self.window, self.clock = limit, window, clock
        self.events: collections.OrderedDict[str, collections.deque] = collections.OrderedDict()
        self.lock = threading.Lock()

    def _fresh(self, key: str, now: float) -> collections.deque:
        found = self.events.get(key)
        if found is None:
            found = self.events[key] = collections.deque()
            while len(self.events) > self.KEYS:
                self.events.popitem(last=False)
        while found and found[0] <= now - self.window:
            found.popleft()
        return found

    def blocked(self, key: str) -> int | None:
        """Секунд до следующей попытки, если порог исчерпан, иначе None."""
        with self.lock:
            now = self.clock()
            found = self._fresh(key, now)
            if len(found) < self.limit:
                return None
            return max(1, math.ceil(found[0] + self.window - now))

    def hit(self, key: str) -> None:
        with self.lock:
            now = self.clock()
            self._fresh(key, now).append(now)
            self.events.move_to_end(key)

    def clear(self) -> None:
        with self.lock:
            self.events.clear()


AUTH_FAILURES = (10, 300.0)         # отказов во входе с адреса (IPv6 — /64) за 5 минут; верный токен не блокируется
JOIN_ATTEMPTS = (10, 600.0)         # отказов в приглашении с адреса за 10 минут; удачный вход не считается


class Limits:
    def __init__(self, clock=time.monotonic) -> None:
        self.auth = Limiter(*AUTH_FAILURES, clock=clock)
        self.join = Limiter(*JOIN_ATTEMPTS, clock=clock)


class RefusalBook:
    """Сколько строк отказов (sign_in_refused, join_refused) пишется в access_log: одна на (адрес /64, действие) за
    окно WINDOW и не больше PER_MINUTE на весь процесс в минуту; остальные только считаются, и следующая записанная
    строка несёт их число (suppressed_before). Так клиент без входа не растит журнал без предела; старые строки
    отказов служба удаляет сама (team.prune_refusals). В памяти, не больше KEYS ключей."""
    WINDOW = 600.0
    PER_MINUTE = 10
    KEYS = 65536

    def __init__(self, clock=time.monotonic) -> None:
        self.clock = clock
        self.seen: collections.OrderedDict[tuple, int] = collections.OrderedDict()
        self.minute_start, self.written, self.suppressed = clock(), 0, 0
        self.lock = threading.Lock()

    def admit(self, address: str, action: str) -> dict | None:
        """detail строки журнала, если её писать, иначе None (отказ только посчитан)."""
        with self.lock:
            now = self.clock()
            key = (limit_key(address), action, int(now // self.WINDOW))
            if key in self.seen:
                self.seen[key] += 1
                self.suppressed += 1
                return None
            if now - self.minute_start >= 60:
                self.minute_start, self.written = now, 0
            if self.written >= self.PER_MINUTE:
                self.suppressed += 1
                return None
            self.seen[key] = 1
            while len(self.seen) > self.KEYS:
                self.seen.popitem(last=False)
            self.written += 1
            detail = {"window_s": int(self.WINDOW), "suppressed_before": self.suppressed}
            self.suppressed = 0
            return detail
```

- [ ] **Step 3: Guard, приложение, `Session`, MCP, problem+json.**

```diff
diff --git a/amemo/service/session.py b/amemo/service/session.py
index 2118b72..e92b5f5 100644
--- a/amemo/service/session.py
+++ b/amemo/service/session.py
@@ -20,6 +20,19 @@
   /ui/…; запросы интерфейса к API — по токену, как у всех). Токен только для чтения может экспортировать подборку,
   проверить загрузку и сделать пробный импорт (READ_ONLY_POSTS); настоящий импорт — 403 read_only в обработчике.
 
+Сервер команды (amemo team init, amemo/team.py): app.state.team — режим включён. Тогда файл токенов не читается, а
+решение о каждом запросе принимает amemo/service/access.py: маршрут ищется так же, как его найдёт маршрутизатор, его
+строка таблицы называет наименьшую роль; без строки — отказ. Без входа — только строки NONE (/health, статика, /join
+и POST /api/v1/join — с ограничением частоты попыток). Остальное — Bearer-токен участника (team.authenticate при
+каждом запросе, без кэша: отзыв и исключение действуют на следующий запрос); отказ во входе считается по адресу
+клиента (access.client_address), после порога — 429 с Retry-After. Агент запроса — человек участника или, с
+X-Amemo-Agent: model:…, его модель; владелец вызова (owner, amemo.identity) — всегда человек участника. Host и
+Origin — по public_url (и AMEMO_UI_ORIGINS). Ключи прогонов обслуживания в режиме команды не принимаются: обслуживание
+выключено. Токен, код приглашения и заголовок Authorization в журнал службы не пишутся.
+
+Служба без режима команды не чаще раза в TEAM_PROBE секунд (первый раз — на первом запросе) сверяет базу: если тем временем выполнили amemo team init, она
+отвечает 503 team_restart, пока её не перезапустят (файл токенов после init не действует).
+
 Cookie выдаёт обработчик вызовом grant(request) — GET /api/v1/session и /ui/index.html, — если запрос пришёл со своей
 страницы (Sec-Fetch-Site: same-origin) или с источника из AMEMO_UI_ORIGINS. Сама выдача — здесь, в заголовке ответа:
 секрет не выходит из промежуточного слоя. Записи GET-ом служба не делает, поэтому проверки записи — по методу.
@@ -37,7 +50,8 @@ from starlette.requests import HTTPConnection, Request
 from starlette.types import ASGIApp, Message, Receive, Scope, Send
 
 from .. import settings as settings_
-from . import problems
+from .. import team as team_
+from . import access, problems
 
 COOKIE = "amemo_session"
 WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
@@ -67,7 +81,12 @@ RUN_ROUTES = (("POST", re.compile(r"/mcp")), ("GET", re.compile(r"/mcp")), ("DEL
 
 def run_route(method: str, path: str) -> bool:
     return any(m == method and pattern.fullmatch(path) for m, pattern in RUN_ROUTES)
+
+
 RUN_SECRET = "amemo.run_secret"          # scope key between _refusal and __call__; never in request.state
+TEAM_SECRET = "amemo.team_secret"        # то же для токена участника: между _refusal и _team_principal
+AGENT_HEADER = "x-amemo-agent"
+TEAM_PROBE = 1.0                         # с между сверками «не включили ли режим команды» у службы без него
 
 
 def _bracketed(host: str) -> str:
@@ -104,8 +123,8 @@ def grant(request: Request) -> bool:
 
 
 def owner(request: Request) -> str:
-    """Чьи подборки и загрузки (AMEMO_STATE): в общей службе — токена (у двух токенов одного агента — свои), в
-    локальной — агента запроса (человек с cookie и модель без неё не видят чужого)."""
+    """Чьи подборки и загрузки (AMEMO_STATE): в общей службе и на сервере команды — токена (у двух токенов одного
+    агента — свои), в локальной — агента запроса (человек с cookie и модель без неё не видят чужого)."""
     token = getattr(request.state, "token", None)
     return f"token:{token}" if token else f"agent:{request.state.agent}"
 
@@ -113,14 +132,15 @@ def owner(request: Request) -> str:
 class Guard:
     """Промежуточный слой: защита Host/Origin/тела записи, затем агент запроса в scope["state"]."""
 
-    def __init__(self, app: ASGIApp, *, settings: settings_.Settings, secret: str,
-                 tokens: tuple[settings_.Token, ...] | None) -> None:
+    def __init__(self, app: ASGIApp, *, settings: settings_.Settings, secret: str) -> None:
         self.app = app
         self.settings = settings
         self.secret = secret
-        self.tokens = tokens
-        self.hosts = allowed_hosts(settings.host, settings.allowed_hosts)
+        public = urlsplit(settings.public_url).hostname if settings.public_url else None
+        self.hosts = allowed_hosts(settings.host, settings.allowed_hosts + ((public,) if public else ()))
         self.origins = frozenset(settings.ui_origins)
+        self.public_origin = settings.public_url
+        self.trusted = access.networks(settings.trusted_proxies)
 
     async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
         if scope["type"] == "websocket":          # веб-сокетов у службы нет: рукопожатие отклоняется сразу
@@ -129,9 +149,17 @@ class Guard:
         if scope["type"] != "http":               # lifespan
             await self.app(scope, receive, send)
             return
-        refusal = self._refusal(scope)
+        app_state = getattr(scope.get("app"), "state", None)
+        team = bool(getattr(app_state, "team", False))
+        if not team and app_state is not None and await _team_switched(app_state):
+            refusal = problems.response(503, "team_restart", "team mode was initialised (amemo team init): restart "
+                                        "the service — the tokens file no longer applies")
+        else:
+            refusal = self._refusal(scope, team=team, tokens=getattr(app_state, "tokens", None))
         if refusal is None and RUN_SECRET in scope:
             refusal = await self._run_principal(scope)
+        if refusal is None and team:
+            refusal = await self._team_principal(scope)
         if refusal is not None:
             await refusal(scope, receive, send)
             return
@@ -145,8 +173,9 @@ class Guard:
 
         await self.app(scope, receive, send_with_cookie)
 
-    def _refusal(self, scope: Scope):
-        """Ответ-отказ или None; при None агент запроса уже записан в scope["state"]."""
+    def _refusal(self, scope: Scope, *, team: bool = False, tokens: tuple[settings_.Token, ...] | None = None):
+        """Ответ-отказ или None; при None агент запроса уже записан в scope["state"] (в режиме команды — после
+        _team_principal)."""
         headers = Headers(scope=scope)
         method, path = scope["method"], scope["path"]
         host = headers.get("host")
@@ -154,7 +183,7 @@ class Guard:
             return problems.response(421, "bad_host", f"the service does not answer to the address {host!r}: allowed "
                                      f"are {', '.join(sorted(self.hosts))} (a guard against DNS rebinding)")
         origin = headers.get("origin")
-        if origin is not None and not self._own_origin(origin, scope, host):
+        if origin is not None and not self._own_origin(origin, scope, host, team=team):
             return problems.response(403, "bad_origin", f"a request from the page {origin!r}: the service accepts "
                                      f"only its own origin and AMEMO_UI_ORIGINS")
         site = headers.get("sec-fetch-site", "").strip().lower()
@@ -181,35 +210,92 @@ class Guard:
                                          "writing accepts only application/json, not "
                                          f"{media or 'a body without a type'}")
         state = scope.setdefault("state", {})
-        state["run_principal"] = None
+        state.update(run_principal=None, team=None, role=None)
         scheme, _, bearer = headers.get("authorization", "").partition(" ")
         bearer = bearer.strip()
+        if team:
+            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
+            scope[TEAM_SECRET] = bearer if scheme.lower() == "bearer" else ""
+            return None
         if scheme.lower() == "bearer" and bearer.startswith(RUN_PREFIX):
             if not run_route(method, path):
                 return problems.response(403, "forbidden", "a maintenance run credential reaches only /mcp and "
                                          "the link maintenance routes")
-            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None)
+            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
             scope[RUN_SECRET] = bearer
             return None
-        if self.tokens is not None:
+        if tokens is not None:
             if path in PUBLIC or (method not in WRITE_METHODS and _ui_path(path)):
-                state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None)
+                state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None,
+                             owner=None)
                 return None
             scheme, _, token = headers.get("authorization", "").partition(" ")
-            entry = settings_.match_token(self.tokens, token.strip()) if scheme.lower() == "bearer" and token else None
+            entry = settings_.match_token(tokens, token.strip()) if scheme.lower() == "bearer" and token else None
             if entry is None:
                 detail = ("sign-in is required: the header Authorization: Bearer <token>" if not token
                           else "the token did not match")
                 return problems.response(401, "auth_required", detail, headers={"WWW-Authenticate": "Bearer"})
             if method in WRITE_METHODS and not entry.write and path not in READ_ONLY_POSTS and path != MCP:
                 return problems.response(403, "read_only", f"the token of {entry.agent} is read-only")
-            state.update(agent=entry.agent, can_write=entry.write, grant_agent=None, token=entry.hash)
+            state.update(agent=entry.agent, can_write=entry.write, grant_agent=None, token=entry.hash, owner=None)
             return None
         cookie = HTTPConnection(scope).cookies.get(COOKIE)
         person = cookie is not None and hmac.compare_digest(cookie.encode(), self.secret.encode())
         own_page = site == "same-origin" or _origin(origin) in self.origins
         state.update(agent=self.settings.agent if person else self.settings.model_agent, can_write=True,
-                     grant_agent=self.settings.agent if own_page else None, token=None)
+                     grant_agent=self.settings.agent if own_page else None, token=None, owner=self.settings.agent)
+        return None
+
+    async def _team_principal(self, scope: Scope):
+        """Режим команды: строка таблицы маршрута, частота, вход по токену участника и решение access.decide."""
+        secret = scope.pop(TEAM_SECRET, "")
+        app = scope["app"]
+        state = scope["state"]
+        limits: access.Limits = app.state.limits
+        key, params = access.route_of(app, scope)
+        if key is None:                    # ни один маршрут не совпал: ответит маршрутизатор (404 или 405)
+            return None
+        rule = access.http_rule(key)
+        address = access.client_address(scope, self.trusted)
+        state["address"] = address
+        what = f"{key[0]} {key[1]}"
+        if rule is not None and rule.role == access.NONE:
+            if key == JOIN:                # считаются только отказы (http_team.join): порог проверяется до попытки
+                wait = limits.join.blocked(access.limit_key(address))
+                if wait is not None:
+                    return _too_many(wait, "too many refused attempts to accept an invitation from this address")
+            return None
+        # сначала токен: верный токен не блокируется никогда, сколько бы отказов ни набрал его адрес (общий NAT)
+        principal = None
+        if secret.startswith(team_.TOKEN_PREFIX) and len(secret) <= 128:
+            principal = await anyio.to_thread.run_sync(_authenticate, app, secret)
+        if principal is None:
+            # отказом во входе считается предъявленный неверный токен; запрос без токена (интерфейс до входа) —
+            # нет: иначе страница, открытая до входа, сама исчерпала бы порог своего адреса
+            if secret:
+                limited = access.limit_key(address)
+                wait = limits.auth.blocked(limited)
+                if wait is not None:
+                    return _too_many(wait, "too many failed sign-ins from this address")
+                limits.auth.hit(limited)
+                await anyio.to_thread.run_sync(_refused, app, address, key)
+            detail = ("sign-in is required: the header Authorization: Bearer <token>" if not secret
+                      else "the token is not valid")
+            return problems.response(401, "auth_required", detail, headers={"WWW-Authenticate": "Bearer"})
+        model = None
+        header = Headers(scope=scope).get(AGENT_HEADER)
+        if key[1] != MCP:                                 # /mcp: агента модели задаёт HttpMcp тем же правилом
+            model = access.team_model(header, principal, default=False)
+            if isinstance(model, access.Refusal):
+                return problems.response(model.status, model.code, model.detail)
+        refusal = access.decide(rule, principal, model=model is not None, what=what)
+        if refusal is None and rule.scope == "own_changeset":
+            refusal = await anyio.to_thread.run_sync(_own_changeset, app, principal, params.get("id"))
+        if refusal is not None:
+            return problems.response(refusal.status, refusal.code, refusal.detail)
+        state.update(agent=model or principal.agent, can_write=access.ROLE[principal.role] >= access.MEMBER,
+                     grant_agent=None, token=f"team:{principal.token_id}", owner=principal.agent, team=principal,
+                     role=principal.role)
         return None
 
     async def _run_principal(self, scope: Scope):
@@ -224,9 +310,53 @@ class Guard:
                               token=f"run:{principal.run_id}")
         return None
 
-    def _own_origin(self, origin: str, scope: Scope, host: str) -> bool:
+    def _own_origin(self, origin: str, scope: Scope, host: str, *, team: bool = False) -> bool:
         value = _origin(origin)
-        return value in self.origins or value == f"{scope['scheme']}://{host.strip().lower()}"
+        if value in self.origins or (self.public_origin is not None and value == self.public_origin):
+            return True
+        # сервер команды за прокси: свой источник — только public_url (схема запроса у службы — http прокси)
+        return not team and value == f"{scope['scheme']}://{host.strip().lower()}"
+
+
+JOIN = ("POST", "/api/v1/join")
+
+
+def _too_many(wait: int, detail: str):
+    return problems.response(429, "too_many_requests", f"{detail}: try again in {wait} s",
+                             headers={"Retry-After": str(wait)})
+
+
+def _authenticate(app, secret: str):
+    with app.state.pool.connection() as conn:
+        return team_.authenticate(conn, secret)
+
+
+def _refused(app, address: str, key) -> None:
+    """Отказ во входе — в журнал доступа (адрес и маршрут, без токена), но не строкой на каждый: access.RefusalBook
+    пропускает одну строку на адрес (IPv6 — сеть /64) за окно и не больше PER_MINUTE строк в минуту, остальное
+    считает (suppressed_before в следующей строке). Сбой записи не меняет ответ."""
+    detail = app.state.refusals.admit(address, "sign_in_refused")
+    if detail is None:
+        return
+    try:
+        with app.state.pool.connection() as conn:
+            team_.log_refusal(conn, "sign_in_refused", address=address,
+                              detail={"route": f"{key[0]} {key[1]}", **detail})
+    except Exception:                                 # noqa: BLE001 — журнал доступа не роняет ответ 401
+        pass
+
+
+def _own_changeset(app, principal, changeset_id):
+    with app.state.pool.connection() as conn:
+        return access.own_changeset(conn, principal, changeset_id)
+
+
+async def _team_switched(app_state) -> bool:
+    """Служба без режима команды: не включили ли его в базе (amemo team init) — не чаще раза в TEAM_PROBE с."""
+    probe = getattr(app_state, "team_probe", None)
+    if probe is None:
+        return False
+    return await probe()
 
 
 def _resolve_run(app, secret: str):
```

```diff
diff --git a/amemo/service/app.py b/amemo/service/app.py
index d1ffd23..5ea35d3 100644
--- a/amemo/service/app.py
+++ b/amemo/service/app.py
@@ -15,6 +15,12 @@ lifespan запускает и останавливает вместе с пул
 (Updater.startup), затем фоновая задача проверяет релизы при старте и раз в CHECK_EVERY (автообновление — там же) и раз
 в TICK смотрит, не пора ли перезапуститься: стоит новая версия, нет запросов HTTP IDLE секунд (updates.Activity —
 внешний слой приложения) и ни одно соединение пула не занято. Перед os.execv пул закрывается.
+
+Режим команды (amemo/team.py) lifespan узнаёт из базы сразу после её подготовки: app.state.team. В нём файл токенов
+не читается (об этом — строка журнала при запуске), служба на адресе не loopback без https в public_url не стартует
+(server.team_exposure), а агент человека службы не должен совпадать с агентом участника (иначе права владельца
+локальной службы достались бы участнику) — тоже отказ. Без режима команды файл токенов (AMEMO_TOKENS) читается здесь,
+при запуске: нет файла или он неверен — служба не стартует.
 """
 from __future__ import annotations
 
@@ -22,6 +28,7 @@ import contextlib
 import logging
 import secrets
 import threading
+import time
 
 import anyio
 from psycopg_pool import ConnectionPool
@@ -31,11 +38,11 @@ from starlette.requests import Request
 from starlette.responses import PlainTextResponse
 from starlette.routing import Route
 
-from .. import api, db, drafts, embed, identity, lang, speech, updates
+from .. import api, db, drafts, embed, identity, lang, speech, team, updates
 from ..migrate import runs as migrate_runs
 from ..ocfl_store import ObjectStore
 from ..settings import Settings, SettingsError, load_tokens
-from . import problems, session, timing
+from . import access, problems, session, timing
 from .capture_work import CaptureWork
 
 API = "/api/v1"
@@ -57,7 +64,6 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
     выключают её, чтобы звать шаги сами); embed_loop — фоновое досчитывание векторов (embed.keep)."""
     if not settings.dsn:
         raise SettingsError("the database is not set: set AMEMO_DSN (or dsn in amemo.toml) and run amemo init")
-    tokens = load_tokens(settings.tokens) if settings.tokens is not None else None
 
     from . import mcp as mcp_
 
@@ -71,6 +77,11 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
                               open=False, timeout=POOL_TIMEOUT, check=ConnectionPool.check_connection,
                               name="amemo")
         app.state.base_id = await anyio.to_thread.run_sync(_open, pool)
+        try:
+            await anyio.to_thread.run_sync(_access_mode, app, pool)
+        except BaseException:
+            await anyio.to_thread.run_sync(pool.close)
+            raise
         app.state.pool = pool
         # фоновые переносы (amemo.migrate.runs): соединение пула на весь перенос, остановка — до закрытия пула
         app.state.migrations = migrate_runs.Runs(settings.state, connect=pool.connection, store=app.state.store,
@@ -85,11 +96,12 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
             await anyio.to_thread.run_sync(_sweep, settings)
             await anyio.to_thread.run_sync(_updates_startup, updater)
             await anyio.to_thread.run_sync(_preload, app)
-            if tokens is None:          # drafts on the device belong to the person of the local service
+            if app.state.tokens is None and not app.state.team:   # drafts belong to the person of the local service
                 await anyio.to_thread.run_sync(_deliver_drafts, app)
-            capture_work.start()
+            if not app.state.team:      # Катализ на сервере команды выключен: связыватель после записи не будится
+                capture_work.start()
             async with endpoint.run(app), anyio.create_task_group() as tasks:
-                tasks.start_soon(_sweeper, settings)
+                tasks.start_soon(_sweeper, settings, pool if app.state.team else None)
                 if update_loop:
                     tasks.start_soon(_updates, updater)
                 if embed_loop:
@@ -104,14 +116,14 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
             await anyio.to_thread.run_sync(app.state.migrations.close)
             await anyio.to_thread.run_sync(pool.close)
 
-    from . import http_chat, http_derived, http_enrichment, http_speech, http_v1, maintenance_http, ui       # маршруты зовут connection() отсюда: импорт — после того, как модуль готов
+    from . import http_chat, http_derived, http_enrichment, http_speech, http_team, http_v1, maintenance_http, ui  # маршруты зовут connection() отсюда: импорт — после того, как модуль готов
 
     app = Starlette(
-        routes=[Route("/health", health, methods=["GET"]), *http_v1.ROUTES, *http_chat.ROUTES, *http_derived.ROUTES, *http_enrichment.ROUTES, *http_speech.ROUTES, *maintenance_http.ROUTES,
+        routes=[Route("/health", health, methods=["GET"]), *http_v1.ROUTES, *http_chat.ROUTES, *http_derived.ROUTES, *http_enrichment.ROUTES, *http_speech.ROUTES, *maintenance_http.ROUTES, *http_team.ROUTES,
                 Route(session.MCP, endpoint, methods=["GET", "POST", "DELETE"]), *ui.ROUTES],
         middleware=[Middleware(timing.Middleware),
                     Middleware(updates.Track, activity=activity),
-                    Middleware(session.Guard, settings=settings, secret=secrets.token_urlsafe(32), tokens=tokens)],
+                    Middleware(session.Guard, settings=settings, secret=secrets.token_urlsafe(32))],
         exception_handlers=problems.HANDLERS,
         lifespan=lifespan,
     )
@@ -126,9 +138,60 @@ def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None =
     app.state.mcp = endpoint                          # /mcp: его runtime (задачи клиентов без сессии)
     app.state.updates = updater
     app.state.activity = activity
+    app.state.team = False                            # lifespan: режим команды по базе (_access_mode)
+    app.state.tokens = None
+    app.state.team_probe = None
+    app.state.limits = access.Limits()
+    app.state.refusals = access.RefusalBook()
     return app
 
 
+def _access_mode(app: Starlette, pool: ConnectionPool) -> None:
+    """Вход службы по базе: режим команды или файл токенов (AMEMO_TOKENS) или локальная служба."""
+    from .server import team_exposure
+
+    settings = app.state.settings
+    with pool.connection() as conn:
+        on = team.initialised(conn)
+        clash = on and team.owner_clash(conn, settings.agent)
+    if clash:
+        raise SettingsError(f"the person of the service {settings.agent} is also a member of the team: set AMEMO_AGENT "
+                            f"to another person:<name> — a member must not get the rights of the local owner")
+    app.state.team = on
+    if on:
+        team_exposure(settings)
+        if settings.tokens is not None:
+            log.warning("team mode: the tokens file %s is not read — members sign in with their own tokens",
+                        settings.tokens)
+        log.info("team mode: members sign in with tokens from invitations (amemo team)")
+        return
+    app.state.tokens = load_tokens(settings.tokens) if settings.tokens is not None else None
+    app.state.team_probe = TeamProbe(pool)
+
+
+class TeamProbe:
+    """Не включили ли режим команды, пока служба без него работает: сверка с базой не чаще раза в every с;
+    включён — навсегда True (Guard отвечает 503 team_restart)."""
+
+    def __init__(self, pool, every: float = session.TEAM_PROBE, clock=time.monotonic) -> None:
+        self.pool, self.every, self.clock = pool, every, clock
+        self.on, self.next = False, clock()             # первая сверка — на первом же запросе
+
+    async def __call__(self) -> bool:
+        if self.on or self.clock() < self.next:
+            return self.on
+        self.next = self.clock() + self.every
+        self.on = await anyio.to_thread.run_sync(self._check)
+        return self.on
+
+    def _check(self) -> bool:
+        try:
+            with self.pool.connection() as conn:
+                return team.initialised(conn)
+        except Exception:                       # noqa: BLE001 — база недоступна: ответит сам запрос
+            return False
+
+
 def _open(pool: ConnectionPool) -> str | None:
     """Открыть пул и подготовить базу; base_id — для журнала запросов (база не меняет его, пока служба жива)."""
     pool.open(wait=True, timeout=OPEN_TIMEOUT)
@@ -178,10 +241,24 @@ def _deliver_drafts(app: Starlette) -> None:
                  len(report["held"]), len(report["failed"]), report["failed"] or "")
 
 
-async def _sweeper(settings: Settings) -> None:
+async def _sweeper(settings: Settings, team_pool=None) -> None:
     while True:
         await anyio.sleep(SWEEP_EVERY)
         await anyio.to_thread.run_sync(_sweep, settings)
+        if team_pool is not None:
+            await anyio.to_thread.run_sync(_prune_refusals, team_pool)
+
+
+def _prune_refusals(pool) -> None:
+    """Сервер команды: старые строки отказов журнала доступа — долой (team.prune_refusals); сбой не роняет службу."""
+    try:
+        with pool.connection() as conn:
+            removed = team.prune_refusals(conn)
+    except Exception as e:                                # noqa: BLE001
+        log.warning("refused sign-ins in the access log are not pruned: %s: %s", type(e).__name__, e)
+        return
+    if removed:
+        log.info("access log: removed old refused sign-ins and joins: %d", removed)
 
 
 async def _embeddings(app: Starlette) -> None:
@@ -273,11 +350,9 @@ def connection(request: Request):
 
 
 def owner(request: Request) -> str | None:
-    """Для кого пишет модель запроса (amemo.identity): в локальной службе — человек службы (Settings.agent); запрос по
-    токену общей службы или ключу прогона обслуживания — ни для кого (человека у токена пока нет)."""
-    if getattr(request.state, "token", None):
-        return None
-    return request.app.state.settings.agent
+    """Для кого пишет модель запроса (amemo.identity) — его решил session.Guard: в локальной службе — человек службы
+    (Settings.agent), на сервере команды — человек участника, по токену общей службы или ключу прогона — никто."""
+    return getattr(request.state, "owner", None)
 
 
 def provider(request: Request) -> embed.EmbeddingProvider | None:
```

```diff
diff --git a/amemo/service/http_v1.py b/amemo/service/http_v1.py
index b17aba3..7d75880 100644
--- a/amemo/service/http_v1.py
+++ b/amemo/service/http_v1.py
@@ -63,7 +63,7 @@ from starlette.responses import FileResponse, JSONResponse, MalformedRangeHeader
 from starlette.routing import Route
 
 from .. import api, bundle, drafts, journal, private
-from . import problems, session, timing
+from . import access, problems, session, timing
 from .app import API, connection, provider
 
 CONTRACT = "http-v1.openapi.yaml"
@@ -112,20 +112,23 @@ def _many(request: Request, name: str) -> list[str]:
 
 
 def _owner(request: Request) -> str:
-    """The person of this base (settings.agent): «Mine» is relative to them, whoever asks (amemo.authorship)."""
-    return request.app.state.settings.agent
+    """The person of this base (settings.agent): «Mine» is relative to them, whoever asks (amemo.authorship). On a
+    team server — the signed-in member: «mine» are their records."""
+    member = getattr(request.state, "team", None)
+    return member.agent if member is not None else request.app.state.settings.agent
 
 
 def get_session(request: Request) -> JSONResponse:
     session.grant(request)
+    member = getattr(request.state, "team", None)       # сервер команды: участник, его человек и роль
     with connection(request) as conn:
         out = api.session(conn, agent=request.state.agent, can_write=request.state.can_write,
-                          provider=provider(request), owner=request.app.state.settings.agent)
-    # the owner may withdraw and restore links; the UI shows those actions only to the owner
-    return JSONResponse({**out, "owner": api.is_owner(request.state.agent, request.state.can_write,
-                                                      request.app.state.settings.agent),
-                         # the person of the local service: a migration may read a folder on this machine by path
-                         "local": _local_owner(request)})
+                          provider=provider(request),
+                          owner=member.agent if member is not None else request.app.state.settings.agent)
+    # the owner may withdraw and restore links; the UI shows those actions only to the owner (never on a team server)
+    owner = member is None and api.is_owner(request.state.agent, request.state.can_write,
+                                            request.app.state.settings.agent)
+    return JSONResponse({**out, "owner": owner, "role": member.role if member is not None else None})
 
 
 def _journal(request: Request, result: dict, query: str, started: float) -> None:
@@ -167,8 +170,7 @@ def similar(request: Request) -> JSONResponse:
 
 async def thought_suggestions(request: Request) -> JSONResponse:
     body = await _body(request)
-    rows = await _call(request, lambda conn: api.thought_suggestions(conn, body.get("text"),
-                                                                     body.get("crystal")))
+    rows = await _call(request, lambda conn: api.thought_suggestions(conn, body.get("text")))
     return JSONResponse(rows, headers={"Cache-Control": "no-store"})
 
 
@@ -644,8 +646,9 @@ async def move_record(request: Request) -> JSONResponse:
     if "folder" not in body:
         raise problems.Problem(400, "bad_request",
                                "body: the field folder is required — a folder path or null (no folder)")
+    may_create = access.may_create_folders(getattr(request.state, "team", None))
     return JSONResponse(await _call(request, lambda conn: api.record_folder(
-        conn, request.path_params["ref"], body["folder"], agent=request.state.agent)))
+        conn, request.path_params["ref"], body["folder"], agent=request.state.agent, may_create=may_create)))
 
 
 async def move_records(request: Request) -> JSONResponse:
@@ -653,8 +656,9 @@ async def move_records(request: Request) -> JSONResponse:
     if "folder" not in body or "refs" not in body:
         raise problems.Problem(400, "bad_request",
                                "body: refs (a list of references) and folder (a folder path or null) are required")
+    may_create = access.may_create_folders(getattr(request.state, "team", None))
     return JSONResponse(await _call(request, lambda conn: api.records_folder(
-        conn, body["refs"], body["folder"], agent=request.state.agent)))
+        conn, body["refs"], body["folder"], agent=request.state.agent, may_create=may_create)))
 
 
 # --- подборки ---
@@ -960,11 +964,6 @@ def get_migration(request: Request) -> JSONResponse:
                                           owner=session.owner(request)))
 
 
-def stop_migration(request: Request) -> JSONResponse:
-    return JSONResponse(api.migration_stop(request.app.state.migrations, request.path_params["id"],
-                                           owner=session.owner(request)))
-
-
 # --- обновления (amemo/updates.py) ---
 
 def _person_writer(request: Request, what: str) -> None:
@@ -1082,6 +1081,5 @@ ROUTES = [
     Route(f"{API}/migrations/inspect", inspect_migration, methods=["POST"]),
     Route(f"{API}/migrations", start_migration, methods=["POST"]),
     Route(f"{API}/migrations/{{id}}", get_migration, methods=["GET"]),
-    Route(f"{API}/migrations/{{id}}/stop", stop_migration, methods=["POST"]),
     Route(f"{API}/openapi.json", get_openapi, methods=["GET"]),
 ]
```

```diff
diff --git a/amemo/service/mcp.py b/amemo/service/mcp.py
index 05f3b24..426080b 100644
--- a/amemo/service/mcp.py
+++ b/amemo/service/mcp.py
@@ -10,6 +10,9 @@
 агент токена, если это модель, иначе AMEMO_MODEL_AGENT; person: и прочее в заголовке — 400, а заголовок, который
 спорит с агентом-моделью токена, — 403. У stdio агент — из --agent model:… или окружения агента (amemo/cli).
 Токен только для чтения пускается в /mcp, но инструменты записи ему отвечают ошибкой read_only.
+Сервер команды: X-Amemo-Agent задаёт модель участника (без него — AMEMO_MODEL_AGENT), владелец вызова — человек
+участника; какой инструмент кому доступен, решает таблица access.TOOLS (_Server.call_tool, до инструмента): нет
+строки — отказ, читатель не пишет.
 
 Задача сессии (usefulness.session_activity): у stdio — одна на процесс, у /mcp — на сессию SDK (Mcp-Session-Id).
 Клиент протокола 2026-07-28 и новее сессий не открывает: его задача — на вход (токен или локальная служба) и агента,
@@ -228,6 +231,9 @@ class _Server(MCPServer):
     форме, что прочие ошибки (failure: problem+json bad_request), а не голым текстом SDK."""
 
     async def call_tool(self, name, arguments, context=None):
+        refusal = _team_refusal(name, context)
+        if refusal is not None:
+            return failure(_Refused(refusal.status, refusal.code, refusal.detail))
         try:
             return await super().call_tool(name, arguments, context)
         except UnexpectedToolError:
@@ -243,6 +249,18 @@ class _Server(MCPServer):
             raise
 
 
+def _team_refusal(name: str, context):
+    """Режим команды: решение таблицы access.TOOLS для этого инструмента и входа запроса /mcp; иначе None."""
+    from . import access
+
+    request = getattr(getattr(context, "request_context", None), "request", None)
+    state = getattr(request, "scope", {}).get("state") if request is not None else None
+    if not state or state.get("team") is None:
+        return None
+    model = state.get("mcp_agent") != state["team"].agent
+    return access.tool_refusal(name, state["team"], model=model)
+
+
 @contextlib.contextmanager
 def _quiet_root_logger():
     """MCPServer зовёт logging.basicConfig (свой обработчик на корневой логгер), если у того нет обработчиков. Логи
@@ -844,7 +862,7 @@ class ServiceRuntime(Runtime):
             raise _Refused(500, "internal", "an MCP request without an agent")
         can_write = bool(state.get("can_write"))
         run = state.get("run_principal")
-        owner = None if state.get("token") else self.settings.agent       # как app.owner у HTTP
+        owner = state.get("owner")                 # как app.owner у HTTP: его решил session.Guard
         sid = request.headers.get(SESSION_HEADER)
         if sid:                    # чужому входу с этим id SDK уже ответил 404 (scope["user"], HttpMcp)
             return Caller(agent, can_write, f"mcp:http:{sid}", run_principal=run, owner=owner)
@@ -880,9 +898,18 @@ class HttpMcp:
             yield
 
     def agent(self, scope: Scope) -> str | problems.Problem:
-        """Агент /mcp: X-Amemo-Agent (только model:), иначе агент-модель токена, иначе AMEMO_MODEL_AGENT."""
+        """Агент /mcp: X-Amemo-Agent (только model:), иначе агент-модель токена, иначе AMEMO_MODEL_AGENT. На сервере
+        команды токен принадлежит человеку: агент — модель из заголовка или модель участника по умолчанию
+        (access.team_model)."""
         state = scope.get("state") or {}
-        token_agent = state.get("agent") if state.get("token") else None
+        if state.get("team") is not None:            # сервер команды: правило access.team_model
+            from . import access
+
+            model = access.team_model(Headers(scope=scope).get(AGENT_HEADER), state["team"], default=True)
+            if isinstance(model, access.Refusal):
+                return problems.Problem(model.status, model.code, model.detail)
+            return model
+        token_agent = state.get("agent") if state.get("token") and state.get("team") is None else None
         token_model = token_agent if token_agent and token_agent.startswith("model:") else None
         header = Headers(scope=scope).get(AGENT_HEADER)
         if header is None:
```

```diff
diff --git a/amemo/service/problems.py b/amemo/service/problems.py
index 133f363..ce8f4e1 100644
--- a/amemo/service/problems.py
+++ b/amemo/service/problems.py
@@ -28,7 +28,7 @@ from starlette.requests import Request
 from starlette.responses import JSONResponse
 
 from .. import api, bundle, db, embed, graph_roles, link_review, mine, objects, records, review, tasks, \
-    updates, vocab
+    team, updates, vocab
 from ..canon import CanonError
 from ..check import CheckError
 from ..crystals import CrystalError
@@ -44,7 +44,7 @@ log = logging.getLogger("amemo.service")
 TITLES = {
     400: "Bad request", 401: "Sign-in required", 403: "Forbidden", 404: "Not found", 405: "Method not allowed",
     408: "The request body did not arrive", 409: "Conflict", 413: "Too much data", 415: "Unsupported media type",
-    416: "The range is outside the file", 421: "Foreign service address", 422: "Rejected by the check",
+    416: "The range is outside the file", 429: "Too many requests", 421: "Foreign service address", 422: "Rejected by the check",
     500: "Internal service error", 501: "Not done yet", 503: "The service is unavailable", 507: "No space left",
 }
 CODE_TITLES = {"read_only": "Read only", "snapshot_stale": "The graph changed", "review_closed": "Already resolved", "bad_origin": "Foreign request origin",
@@ -62,7 +62,12 @@ CODE_TITLES = {"read_only": "Read only", "snapshot_stale": "The graph changed",
                "task_closed": "The task is already closed", "task_claimed": "Another agent holds the task",
                "update_unsupported": "Updated elsewhere", "backup_required": "A backup is required",
                "no_update": "No updates", "update_busy": "An update is already being installed",
-               "auto_update_off": "Automatic updates are switched off in the settings"}
+               "auto_update_off": "Automatic updates are switched off in the settings",
+               "invitation_invalid": "The invitation is not valid", "identity_taken": "The id is already here",
+               "identity_mismatch": "The invitation is for another person",
+               "last_admin": "The last administrator stays", "off_in_team": "Off on a team server",
+               "too_many_requests": "Too many attempts", "team_restart": "Restart the service",
+               "not_initialised": "Not a team server"}
 RESERVED = frozenset({"type", "title", "status", "code", "detail"})       # расширения их не заменяют
 REVIEW = {"closed": (409, "review_closed"), "forbidden": (403, "review_forbidden"),
           "claimed": (403, "review_forbidden"), "stale": (400, "review_bad"), "bad_outcome": (400, "review_bad"),
@@ -155,6 +160,8 @@ def to_problem(exc: BaseException) -> Problem:
     if isinstance(exc, tasks.TaskError):
         status, code = TASK.get(exc.code, (400, "bad_request"))
         return Problem(status, code, message)
+    if isinstance(exc, team.TeamError):        # и remote.RemoteError — его наследник
+        return Problem(exc.status, exc.code, message)
     if isinstance(exc, updates.UpdateError):
         return Problem(400 if exc.code == "bad_request" else 409, exc.code, message)
     if isinstance(exc, bundle.BundleError):
@@ -208,7 +215,7 @@ async def handle(request: Request, exc: Exception) -> JSONResponse:
 HANDLED = (Problem, api.CheckRejected, api.Ambiguous, api.Forbidden, api.ReadOnly, api.Missing, api.BadRequest,
            api.RunCredentialRequired, api.Conflict, link_review.LinkReviewError,
            records.RecordError, review.ReviewError, FolderError, MigrationError, mine.MineError, tasks.TaskError, bundle.BundleError,
-           updates.UpdateError,
+           updates.UpdateError, team.TeamError,
            objects.ObjectError, CheckError,
            db.BaseNameError, vocab.VocabError, CanonError, PackError, embed.EmbeddingError, api.StoreUnavailable,
            api.QuotaExceeded, psycopg.OperationalError, psycopg.DataError, HTTPException, ValueError, Exception)
```

- [ ] **Step 4: Пути команды.**

```python
"""HTTP сервера команды (спецификация 2026-12-13-amemo-team-crystal-service-design, «API и CLI»): приглашение,
участники, приглашения, устройства, журнал. Тонкий слой над amemo/team.py; кто вправе — решают таблица
access.HTTP (session.Guard, до обработчика) и access.may_* (там, где нужно тело запроса).

POST /api/v1/join — без входа, с ограничением частоты (Guard). Неверный, неизвестный, истёкший и использованный код —
один ответ 403 invitation_invalid с одним текстом; время ответа-отказа выравнивается до JOIN_FLOOR от начала
запроса. Код и токен в журнал службы не пишутся. GET /join — страница приглашения веб-интерфейса (/ui/join; код
остаётся во фрагменте адреса — на сервер он не уходит).

Вне режима команды все пути /api/v1/team/* и /api/v1/join отвечают 404: команды на этой службе нет.
"""
from __future__ import annotations

import time

import anyio
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from .. import team
from . import access, problems
from .app import API, connection
from .http_v1 import _body, _call

REFUSED = ("invitation_invalid", "identity_taken", "identity_mismatch")
JOIN_FLOOR = 0.5          # с: отказ в приглашении не отвечает раньше — неверный и использованный код неотличимы


def _team_only(request: Request) -> team.Principal | None:
    if not request.app.state.team:
        raise problems.Problem(404, "not_found", "this service is not a team server (amemo team init)")
    return getattr(request.state, "team", None)


def _principal(request: Request) -> team.Principal:
    principal = _team_only(request)
    if principal is None:                     # Guard пускает сюда только вошедших; страховка
        raise problems.Problem(401, "auth_required", "sign-in is required")
    return principal


def _address(request: Request) -> str | None:
    return getattr(request.state, "address", None)


def _problem(e: team.TeamError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


async def _team_call(request: Request, operation):
    try:
        return await _call(request, operation)
    except team.TeamError as e:
        raise _problem(e) from None


def join_page(request: Request) -> Response:
    """Ссылка приглашения https://<адрес>/join#<код> ведёт на страницу интерфейса; фрагмент браузер сохраняет."""
    return RedirectResponse("/ui/join", status_code=307)


async def join(request: Request) -> JSONResponse:
    started = time.monotonic()
    _team_only(request)
    body = await _body(request)
    reserved = frozenset({request.app.state.settings.agent})
    try:
        made = await _call(request, lambda conn: team.join(
            conn, body.get("code"), name=body.get("name"), uid=body.get("uid"), device=body.get("device"),
            address=_address(request), reserved=reserved, log_refused=False))
    except team.TeamError as e:
        if e.code in REFUSED:
            # отказ считается по адресу (access.Limits.join; удачный вход — нет), identity_taken тоже: перебор uid
            # с одним верным кодом упирается в тот же порог
            address = _address(request) or "unknown"
            request.app.state.limits.join.hit(access.limit_key(address))
            if e.code == "invitation_invalid":
                detail = request.app.state.refusals.admit(address, "join_refused")
                if detail is not None:
                    await _call(request, lambda conn: team.log_refusal(conn, "join_refused", address=address,
                                                                       detail=detail))
                await anyio.sleep(max(0.0, JOIN_FLOOR - (time.monotonic() - started)))
        raise _problem(e) from None
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def list_members(request: Request) -> JSONResponse:
    _principal(request)
    return JSONResponse(await _team_call(request, team.members))


async def change_member(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"role"}:
        raise problems.Problem(400, "bad_request", "body: only the field role is required")
    return JSONResponse(await _team_call(request, lambda conn: team.set_role(
        conn, request.path_params["uid"], body["role"], actor=principal.person, address=_address(request))))


async def remove_member(request: Request) -> JSONResponse:
    principal = _principal(request)
    return JSONResponse(await _team_call(request, lambda conn: team.remove(
        conn, request.path_params["uid"], actor=principal.person, address=_address(request))))


async def list_invitations(request: Request) -> JSONResponse:
    _principal(request)
    return JSONResponse(await _team_call(request, team.invitations))


async def create_invitation(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    role, member = body.get("role"), body.get("member")
    try:
        access.may_invite(principal, role=role, member=member)
    except team.TeamError as e:
        raise _problem(e) from None
    made = await _team_call(request, lambda conn: team.invite(
        conn, role=role, member=member, days=body.get("days"), hours=body.get("hours"), actor=principal.person,
        address=_address(request)))
    public = request.app.state.settings.public_url
    made["link"] = f"{public}/join#{made['code']}" if public else None
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def delete_invitation(request: Request) -> Response:
    principal = _principal(request)
    await _team_call(request, lambda conn: team.delete_invitation(
        conn, request.path_params["id"], actor=principal.person, address=_address(request)))
    return Response(status_code=204)


async def list_tokens(request: Request) -> JSONResponse:
    principal = _principal(request)
    everyone = request.query_params.get("all") in ("true", "1")
    if everyone:
        try:
            access.may_see_all(principal)
        except team.TeamError as e:
            raise _problem(e) from None
    return JSONResponse(await _team_call(request, lambda conn: team.tokens(
        conn, person=None if everyone else principal.person)))


async def revoke_token(request: Request) -> JSONResponse:
    principal = _principal(request)

    def run(conn):
        access.may_revoke(principal, team.token_owner(conn, request.path_params["id"]))
        return team.revoke_token(conn, request.path_params["id"], actor=principal.person, address=_address(request))
    return JSONResponse(await _team_call(request, run))


def get_log(request: Request) -> JSONResponse:
    _principal(request)
    with connection(request) as conn:
        try:
            return JSONResponse(team.access_log(conn, limit=request.query_params.get("limit"),
                                                before=request.query_params.get("before")))
        except team.TeamError as e:
            raise _problem(e) from None


ROUTES = [
    Route("/join", join_page, methods=["GET"]),
    Route(f"{API}/join", join, methods=["POST"]),
    Route(f"{API}/team/members", list_members, methods=["GET"]),
    Route(f"{API}/team/members/{{uid}}", change_member, methods=["PATCH"]),
    Route(f"{API}/team/members/{{uid}}", remove_member, methods=["DELETE"]),
    Route(f"{API}/team/invitations", list_invitations, methods=["GET"]),
    Route(f"{API}/team/invitations", create_invitation, methods=["POST"]),
    Route(f"{API}/team/invitations/{{id}}", delete_invitation, methods=["DELETE"]),
    Route(f"{API}/team/tokens", list_tokens, methods=["GET"]),
    Route(f"{API}/team/tokens/{{id}}", revoke_token, methods=["DELETE"]),
    Route(f"{API}/team/log", get_log, methods=["GET"]),
]
```

- [ ] **Step 5: Контракт.** Пути `/join`, `/team/*`, схемы `TeamRole`, `TeamMember`, `TeamMemberList`, `TeamJoined`, `TeamInvitation`, `TeamInvitationList`, `TeamInvitationMade`, `TeamToken`, `TeamTokenList`, `TeamLog`, поле `Session.role`; копия в `amemo/service/http-v1.openapi.yaml`; `cd web && npm run api:types`.

```diff
diff --git a/docs/api/http-v1.openapi.yaml b/docs/api/http-v1.openapi.yaml
index 6e2d296..ed5d6f0 100644
--- a/docs/api/http-v1.openapi.yaml
+++ b/docs/api/http-v1.openapi.yaml
@@ -35,6 +35,7 @@ tags:
   - { name: enrichment, description: "Owner kind override and verified machine enrichment (amemo/service/http_enrichment.py)" }
 
   - { name: speech }
+  - { name: team, description: "Team server: invitations, members, devices, access log (amemo/service/http_team.py); only after amemo team init" }
 
 paths:
   /speech:
@@ -124,7 +125,6 @@ paths:
               required: [text]
               properties:
                 text: { type: string, maxLength: 512, description: "An empty string selects recent thoughts." }
-                crystal: { type: [string, "null"], format: uuid, description: "Only thoughts of this crystal (GET /crystals); without it — every crystal. Not a UUID — 400, unknown id — 404 crystal_not_found" }
       responses:
         "200":
           description: "Current, active thoughts ordered by relevance, then recency. Private notes are excluded."
@@ -135,12 +135,11 @@ paths:
                 maxItems: 3
                 items:
                   type: object
-                  required: [ref, title, recorded_at, crystal]
+                  required: [ref, title, recorded_at]
                   properties:
                     ref: { type: string }
                     title: { type: string }
                     recorded_at: { type: string, format: date-time }
-                    crystal: { $ref: "#/components/schemas/CrystalRef" }
         default: { $ref: "#/components/responses/Problem" }
 
   /similar:
@@ -243,7 +242,6 @@ paths:
                 text: { type: string, description: "Verbatim text" }
                 slot: { type: string, enum: [ru, en], description: "Language slot chosen by the editor at capture" }
                 about: { type: [string, "null"], description: "Record the thought is about" }
-                crystal: { type: [string, "null"], format: uuid, description: "Crystal chosen in the editor (GET /crystals): a delivery from the device writes the note there; gone by then — the main crystal; without it — the main crystal" }
       responses:
         "404": { $ref: "#/components/responses/Problem" }
         "200":
@@ -1657,16 +1655,6 @@ paths:
         "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/Migration" } } } }
         default: { $ref: "#/components/responses/Problem" }
 
-  /migrations/{id}/stop:
-    post:
-      tags: [bundles]
-      operationId: stopMigration
-      summary: "Stop an own running migration between steps: it ends as interrupted (the records written so far stay), and a new run into the same crystal continues it. A finished run is left as it is; another's or unknown — 404"
-      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
-      responses:
-        "200": { description: "The run as it is now (it turns interrupted after the current step)", content: { application/json: { schema: { $ref: "#/components/schemas/Migration" } } } }
-        default: { $ref: "#/components/responses/Problem" }
-
   /records/{ref}/derived:
     get:
       tags: [derived]
@@ -1952,6 +1940,141 @@ paths:
         "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/EnrichProposal" } } } }
         default: { $ref: "#/components/responses/Problem" }
 
+  /join:
+    post:
+      tags: [team]
+      operationId: joinTeam
+      security: [{}]
+      summary: "team.join: accept an invitation without signing in (rate-limited per client address, 429 with Retry-After). An invalid, unknown, expired or used code — the same 403 invitation_invalid; a uid already known in this crystal — 409 identity_taken (only with a valid code; the code is not spent); a device invitation for another person — 409 identity_mismatch. The token is in the answer once"
+      requestBody:
+        required: true
+        content:
+          application/json:
+            schema:
+              type: object
+              required: [code]
+              properties:
+                code: { type: string, description: "The invitation code (the fragment of the link https://<address>/join#<code>)" }
+                name: { type: string, description: "Display name of a new person (1–200 characters); ignored by a device invitation" }
+                uid: { type: [string, "null"], format: uuid, description: "The person id from the joiner's own amemo; without it the server issues one" }
+                device: { type: string, description: "Name of this device (up to 200 characters)" }
+      responses:
+        "201": { description: Joined, content: { application/json: { schema: { $ref: "#/components/schemas/TeamJoined" } } } }
+        "400": { $ref: "#/components/responses/Problem" }
+        "403": { $ref: "#/components/responses/Problem" }
+        "409": { $ref: "#/components/responses/Problem" }
+        "429": { $ref: "#/components/responses/Problem" }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/members:
+    get:
+      tags: [team]
+      operationId: listTeamMembers
+      summary: "Members of the team crystal with their roles and live token counts, removed ones too. Administrator"
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamMemberList" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/members/{uid}:
+    parameters:
+      - { name: uid, in: path, required: true, schema: { type: string, format: uuid } }
+    patch:
+      tags: [team]
+      operationId: changeTeamMember
+      summary: "team.set_role: a new role; the last administrator is not demoted (409 last_admin). Administrator, the person (not a model)"
+      requestBody:
+        required: true
+        content:
+          application/json:
+            schema:
+              type: object
+              required: [role]
+              additionalProperties: false
+              properties:
+                role: { $ref: "#/components/schemas/TeamRole" }
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamMember" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+    delete:
+      tags: [team]
+      operationId: removeTeamMember
+      summary: "team.remove: the member loses access at once (tokens revoked), the records stay; the last administrator is not removed (409 last_admin). Administrator"
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamMember" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/invitations:
+    get:
+      tags: [team]
+      operationId: listTeamInvitations
+      summary: "All invitations, newest first, without codes. Administrator"
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamInvitationList" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+    post:
+      tags: [team]
+      operationId: createTeamInvitation
+      summary: "team.invite: a new person (role; administrator) or another device of a member (member; the member for themselves, an administrator for anyone). The code is in the answer once"
+      requestBody:
+        required: true
+        content:
+          application/json:
+            schema:
+              type: object
+              properties:
+                role: { $ref: "#/components/schemas/TeamRole" }
+                member: { type: string, format: uuid, description: "uid of the member whose device joins" }
+                days: { type: integer, description: "Lifetime in days (default 7, a device invitation 1); at most 30" }
+                hours: { type: integer, description: "Lifetime in hours instead of days" }
+      responses:
+        "201": { description: Created, content: { application/json: { schema: { $ref: "#/components/schemas/TeamInvitationMade" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/invitations/{id}:
+    parameters:
+      - { name: id, in: path, required: true, schema: { type: string, format: uuid } }
+    delete:
+      tags: [team]
+      operationId: deleteTeamInvitation
+      summary: "Delete an unused invitation; a used one stays (409 used). Administrator"
+      responses:
+        "204": { description: Deleted }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/tokens:
+    get:
+      tags: [team]
+      operationId: listTeamTokens
+      summary: "Device tokens of the signed-in person and pending device invitations made for them; all=true — of every member (administrator)"
+      parameters:
+        - { name: all, in: query, required: false, schema: { type: boolean } }
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamTokenList" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/tokens/{id}:
+    parameters:
+      - { name: id, in: path, required: true, schema: { type: string, format: uuid } }
+    delete:
+      tags: [team]
+      operationId: revokeTeamToken
+      summary: "Revoke a device token: one's own, or any (administrator). It stops working on the next request"
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamToken" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
+  /team/log:
+    get:
+      tags: [team]
+      operationId: getTeamLog
+      summary: "The access log, newest first: joins, invitations, revocations, role changes, removals, refused sign-ins. Administrator"
+      parameters:
+        - { name: limit, in: query, required: false, schema: { type: integer, minimum: 1, maximum: 1000 } }
+        - { name: before, in: query, required: false, schema: { type: integer } }
+      responses:
+        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/TeamLog" } } } }
+        default: { $ref: "#/components/responses/Problem" }
+
 components:
   securitySchemes:
     bearer: { type: http, scheme: bearer, description: "Только если служба потребовала вход (общая служба); локальная служба работает без него" }
@@ -2105,8 +2228,120 @@ components:
         semantic: { type: string, enum: [used, unavailable] }
         can_write: { type: boolean }
         owner: { type: boolean, description: "the authenticated owner with write access: may withdraw and restore links" }
-        local: { type: boolean, description: "the person of the local service (no tokens): a migration may read a folder on this machine by path" }
         person: { oneOf: [{ $ref: "#/components/schemas/PersonRef" }, { type: "null" }] }
+        role: { oneOf: [{ $ref: "#/components/schemas/TeamRole" }, { type: "null" }], description: "Team server: the role of the signed-in member; null elsewhere" }
+
+    TeamRole:
+      type: string
+      enum: [reader, member, admin]
+
+    TeamMember:
+      type: object
+      required: [uid, name, agent, role, joined_at, invited_by, removed_at, removed_by, tokens]
+      properties:
+        uid: { type: string, format: uuid }
+        name: { type: [string, "null"] }
+        agent: { type: string }
+        role: { $ref: "#/components/schemas/TeamRole" }
+        joined_at: { type: string, format: date-time }
+        invited_by: { type: [string, "null"], format: uuid }
+        removed_at: { type: [string, "null"], format: date-time }
+        removed_by: { type: [string, "null"], format: uuid }
+        tokens: { type: integer, description: "Live device tokens" }
+
+    TeamMemberList:
+      type: object
+      required: [members]
+      properties:
+        members: { type: array, items: { $ref: "#/components/schemas/TeamMember" } }
+
+    TeamJoined:
+      type: object
+      required: [token, token_id, member, crystal]
+      properties:
+        token: { type: string, description: "Bearer token of this device; shown once" }
+        token_id: { type: string, format: uuid }
+        member:
+          type: object
+          required: [uid, name, agent, role]
+          properties:
+            uid: { type: string, format: uuid }
+            name: { type: [string, "null"] }
+            agent: { type: string }
+            role: { $ref: "#/components/schemas/TeamRole" }
+        crystal:
+          type: object
+          required: [id, name]
+          properties:
+            id: { type: [string, "null"], format: uuid }
+            name: { type: [string, "null"] }
+
+    TeamInvitation:
+      type: object
+      required: [id, role, member, created_by, created_at, expires_at, used_at, used_by]
+      properties:
+        id: { type: string, format: uuid }
+        role: { oneOf: [{ $ref: "#/components/schemas/TeamRole" }, { type: "null" }] }
+        member: { type: [string, "null"], format: uuid }
+        created_by: { type: [string, "null"], format: uuid }
+        created_at: { type: string, format: date-time }
+        expires_at: { type: string, format: date-time }
+        used_at: { type: [string, "null"], format: date-time }
+        used_by: { type: [string, "null"], format: uuid }
+
+    TeamInvitationList:
+      type: object
+      required: [invitations]
+      properties:
+        invitations: { type: array, items: { $ref: "#/components/schemas/TeamInvitation" } }
+
+    TeamInvitationMade:
+      type: object
+      required: [id, code, role, member, created_at, expires_at, link]
+      properties:
+        id: { type: string, format: uuid }
+        code: { type: string, description: "Shown once" }
+        role: { oneOf: [{ $ref: "#/components/schemas/TeamRole" }, { type: "null" }] }
+        member: { type: [string, "null"], format: uuid }
+        created_at: { type: string, format: date-time }
+        expires_at: { type: string, format: date-time }
+        link: { type: [string, "null"], description: "https://<public_url>/join#<code>; null without AMEMO_PUBLIC_URL" }
+
+    TeamToken:
+      type: object
+      required: [id, person, device, created_at, last_used_at, revoked_at]
+      properties:
+        id: { type: string, format: uuid }
+        person: { type: string, format: uuid }
+        device: { type: string }
+        created_at: { type: string, format: date-time }
+        last_used_at: { type: [string, "null"], format: date-time }
+        revoked_at: { type: [string, "null"], format: date-time }
+
+    TeamTokenList:
+      type: object
+      required: [tokens, device_invitations]
+      properties:
+        tokens: { type: array, items: { $ref: "#/components/schemas/TeamToken" } }
+        device_invitations: { type: array, items: { $ref: "#/components/schemas/TeamInvitation" } }
+
+    TeamLog:
+      type: object
+      required: [entries]
+      properties:
+        entries:
+          type: array
+          items:
+            type: object
+            required: [id, at, action, actor, person, address, detail]
+            properties:
+              id: { type: integer }
+              at: { type: string, format: date-time }
+              action: { type: string }
+              actor: { type: [string, "null"], format: uuid }
+              person: { type: [string, "null"], format: uuid }
+              address: { type: [string, "null"] }
+              detail: { type: [object, "null"] }
 
     PersonRef:
       type: object
```

- [ ] **Step 6: Коммит и CI.** `feat(team): decide every route and tool of a team server in one table`.

### Task 6: CLI — `amemo team` и `amemo remote`

**Files:** Create `amemo/remote.py`, `amemo/cli/commands/team.py`, `amemo/cli/commands/remote.py`, `tests/test_team_cli.py`; Modify `amemo/cli/commands/__init__.py`.

- [ ] **Step 1: Тесты** (сервер команды — вторая схема `pg2` и TestClient; `urlopen` `amemo.remote` подменён на него):

```python
"""amemo team (оператор сервера) и amemo remote (участник): CLI над amemo/team.py и amemo/remote.py. Сервер команды
в тестах — своя схема (pg2) и TestClient; amemo remote ходит к нему через подменённый urlopen."""
import io
import json
import urllib.error
import uuid

import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from starlette.testclient import TestClient

from amemo import db, identity, remote, settings, team
from amemo.service import create_app
from test_cli import js

pytest_plugins = ["test_service_write", "test_cli"]      # фикстуры kb, run, env

SERVER = "http://127.0.0.1:8767"


def test_amemo_team_init_invite_members_role_remove_log(run, kb):
    code, out, err = run("team", "init", "--json")
    assert code == 0, err
    made = js(out)
    assert made["created"] and made["invitation"]["link"] is None and len(made["invitation"]["code"]) == 43
    code, out, _ = run("team", "init")
    assert code == 0 and "No new invitation" in out and made["invitation"]["code"] not in out
    anna = team.join(kb, made["invitation"]["code"], name="Anna")
    code, out, _ = run("team", "invite", "--role", "member", "--json",
                       extra={"AMEMO_PUBLIC_URL": "https://team.example.org"})
    invited = js(out)
    assert code == 0 and invited["link"] == f"https://team.example.org/join#{invited['code']}"
    boris = team.join(kb, invited["code"], name="Boris")["member"]["uid"]
    code, out, _ = run("team", "invite", "--member", boris, "--json")
    assert code == 0 and js(out)["member"] == boris
    code, out, _ = run("team", "members", "--json")
    assert {m["name"]: m["role"] for m in js(out)["members"]} == {"Anna": "admin", "Boris": "member"}
    assert run("team", "role", boris, "reader")[0] == 0
    code, _, err = run("team", "remove", anna["member"]["uid"])
    assert code == 6 and "last administrator" in err
    assert run("team", "remove", boris)[0] == 0
    code, out, _ = run("team", "log", "--json")
    actions = [e["action"] for e in js(out)["entries"]]
    assert {"team_init", "invite", "device_invite_for_member", "join", "role_change", "member_remove"} <= set(actions)
    assert not any(made["invitation"]["code"] in json.dumps(e) for e in js(out)["entries"])


def test_amemo_team_is_for_a_person(run, kb):
    code, _, err = run("team", "init", "--agent", "model:helper")
    assert code == 2 and "only a person" in err
    assert not team.initialised(kb)


# --- amemo remote ---

@pytest.fixture
def server(pg2, tmp_path):
    """Сервер команды на второй схеме: (TestClient, соединение, администратор)."""
    db.prepare(pg2)
    params = conninfo_to_dict(pg2.info.dsn)
    params["password"] = pg2.info.password
    app = create_app(settings.load({"AMEMO_DSN": make_conninfo(**params), "HOME": str(tmp_path / "srv"),
                                    "USER": "server", "AMEMO_PUBLIC_URL": "https://team.example.org",
                                    "AMEMO_DATA": str(tmp_path / "srv-objects")}))
    made = team.init(pg2)
    admin = team.join(pg2, made["invitation"]["code"], name="Server admin")
    client = TestClient(app, base_url=SERVER)
    client.__enter__()
    yield client, pg2, admin
    client.__exit__(None, None, None)


@pytest.fixture
def wire(server, monkeypatch):
    """urlopen amemo.remote → TestClient сервера; запросы записываются (без тел)."""
    client = server[0]
    seen = []

    class Answer(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            self.close()

    def urlopen(request, timeout=None):
        url = request.full_url
        assert url.startswith(SERVER), url
        response = client.request(request.get_method(), url[len(SERVER):], content=request.data,
                                  headers=dict(request.header_items()))
        seen.append((request.get_method(), url[len(SERVER):], response.status_code))
        if response.status_code >= 400:
            raise urllib.error.HTTPError(url, response.status_code, "refused", response.headers,
                                         io.BytesIO(response.content))
        return Answer(response.content)
    monkeypatch.setattr(remote, "_open", urlopen)
    return seen


def test_amemo_remote_add_list_remove(run, kb, server, wire, monkeypatch):
    _, srv, _ = server
    invitation = team.invite(srv, role="member")
    monkeypatch.setattr("sys.stdin", io.StringIO(invitation["code"] + "\n"))      # код — не в аргументах
    code, out, err = run("remote", "add", SERVER, "--device", "laptop", "--json")
    assert code == 0, err
    added = js(out)
    assert invitation["code"] not in out and "amt_" not in out             # ни кода, ни токена в выводе
    me = identity.find(kb, "person:ann")
    assert added["member"] == me["uid"] and added["role"] == "member" and added["state"] == "connected"
    member = team.member(srv, me["uid"])                                    # на сервере — тот же uid
    assert (member["name"], member["role"], member["tokens"]) == (me["name"], "member", 1)
    token = kb.execute("SELECT token FROM remote WHERE name = %s", (added["name"],)).fetchone()[0]
    assert team.authenticate(srv, token).person == uuid.UUID(me["uid"])

    team.set_role(srv, me["uid"], "reader", actor=None)
    code, out, _ = run("remote", "list", "--check", "--json")
    assert code == 0 and [(r["name"], r["role"], r["state"]) for r in js(out)] == [(added["name"], "reader", "connected")]

    again = team.invite(srv, role="member")                                 # тот же человек обычным приглашением
    code, _, err = run("remote", "add", SERVER, again["code"])
    assert code == 6 and "device invitation" in err

    code, out, _ = run("remote", "remove", added["name"], "--json")
    assert code == 0 and js(out)["token_revoked"] is True
    assert team.authenticate(srv, token) is None
    assert kb.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_amemo_remote_needs_https_and_a_person(run, kb):
    code, _, err = run("remote", "add", "http://team.example.org", "code")
    assert code == 2 and "only over https" in err
    code, _, err = run("remote", "add", "https://team.example.org", "code", "--agent", "model:x")
    assert code == 2 and "only a person" in err


def test_amemo_remote_wrong_code(run, kb, server, wire):
    code, _, err = run("remote", "add", SERVER, "wrong")
    assert code == 2 and "not valid" in err
    assert kb.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_remote_does_not_follow_a_redirect_with_the_token():
    """Переадресация (в том числе на другой адрес и на http) не выполняется, и токен туда не уходит."""
    import http.server
    import threading

    seen = []

    class Sink(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.headers.get("Authorization"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass
    sink = http.server.HTTPServer(("127.0.0.1", 0), Sink)

    class Bounce(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{sink.server_port}/x")
            self.end_headers()

        def log_message(self, *a):
            pass
    bounce = http.server.HTTPServer(("127.0.0.1", 0), Bounce)
    for server_ in (sink, bounce):
        threading.Thread(target=server_.serve_forever, daemon=True).start()
    try:
        with pytest.raises(remote.RemoteError) as e:
            remote._request("GET", f"http://127.0.0.1:{bounce.server_port}/api/v1/session", token="amt_secret")
        assert e.value.status == 302 and "amt_secret" not in str(e.value)
    finally:
        sink.shutdown()
        bounce.shutdown()
    assert seen == []


def test_amemo_remote_add_needs_a_code_on_stdin_when_none_is_given(run, kb, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    code, _, err = run("remote", "add", "https://team.example.org")
    assert code == 2 and "invitation code is required" in err
```

- [ ] **Step 2: Код.**

```python
"""Подключённые командные кристаллы в своём amemo (спецификация 2026-12-13-amemo-team-crystal-service-design,
«Что получает участник»): адрес, имя, роль, токен этого устройства и состояние связи — таблица remote.

add — принять приглашение сервера (POST /api/v1/join) с uid и именем человека этой базы (amemo.identity) и
названием устройства; токен сервера сохраняется в локальной базе открытым текстом, как ключи Катализа (спорное
решение 5), и в резервную копию не попадает (backup.NO_DATA). Код и токен уходят только по https (адрес loopback —
исключение для проверки на своей машине), переадресации не выполняются вовсе (3xx — ошибка); в ошибках и выводе
их нет. Код можно не писать в командной строке (история оболочки, /proc/<pid>/cmdline): amemo remote add АДРЕС
читает его со стандартного ввода или спрашивает, не показывая. list — записи без токенов; check — роль и
состояние по GET /api/v1/session. remove — отозвать токен этого устройства на сервере (если сервер отвечает) и
забыть запись.
"""
from __future__ import annotations

import json
import platform
import re
import urllib.error
import urllib.request
from urllib.parse import urlsplit

import psycopg

from . import identity, settings, team
from .ids import uuid7

TIMEOUT = 15.0


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Переадресация не выполняется: ответ 3xx — ошибка. Иначе urllib унёс бы Authorization на чужой адрес или
    на http (подменённый или ошибочно настроенный фронт сервера)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _open(request, timeout):
    return _OPENER.open(request, timeout=timeout)
NAME = re.compile(r"[a-z0-9][a-z0-9_.-]{0,62}")


class RemoteError(team.TeamError):
    """Неверный адрес или имя, ответ сервера с отказом (его code и статус), нет связи; для CLI — как TeamError."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400):
        super().__init__(message, code=code)
        self.status = status


def base_url(value: str) -> str:
    """https://host[:port] без пути; http — только для loopback."""
    url = (value or "").strip().rstrip("/")
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme not in ("http", "https") or not host or parts.path or parts.query or parts.fragment \
            or parts.username or parts.password:
        raise RemoteError(f"the address {value!r}: https://host or https://host:port is required")
    from .service.server import loopback

    if parts.scheme == "http" and not loopback(host):
        raise RemoteError(f"the address {value!r}: a team server is reached only over https (an invitation code "
                          f"and a token must not travel in plain text)")
    return f"{parts.scheme}://{parts.netloc.lower()}"


def _request(method: str, url: str, *, body: dict | None = None, token: str | None = None, opener=None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    if token:                                   # и без переадресаций: заголовок не переносится на новый адрес
        request.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with (opener or _open)(request, timeout=TIMEOUT) as response:
            raw = response.read()
    except urllib.error.HTTPError as e:
        try:
            problem = json.loads(e.read() or b"{}")
        except ValueError:
            problem = {}
        raise RemoteError(f"the server answered {e.code}: {problem.get('detail') or problem.get('title') or e.reason}",
                          code=problem.get("code") or f"http_{e.code}", status=e.code) from None
    except (urllib.error.URLError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise RemoteError(f"no connection to {urlsplit(url).netloc}: {reason}", code="unreachable", status=503) \
            from None
    return json.loads(raw) if raw else {}


def _name(value: str | None, fallback: str) -> str:
    name = settings.agent_name(value or fallback).strip(".-_")[:63] or "team"
    if not NAME.fullmatch(name):
        raise RemoteError(f"the name {value!r}: lowercase Latin letters, digits and «_.-» are required")
    return name


def add(conn: psycopg.Connection, address: str, code: str, *, agent: str, name: str | None = None,
        device: str | None = None, opener=None) -> dict:
    """Принять приглашение сервера address кодом code от человека agent этой базы и запомнить кристалл."""
    url = base_url(address)
    if name is not None and conn.execute("SELECT 1 FROM remote WHERE name = %s", (_name(name, ""),)).fetchone():
        raise RemoteError(f"the name {name!r} is taken: amemo remote list", code="exists", status=409)
    me = identity.show(conn, agent)
    made = _request("POST", f"{url}/api/v1/join", opener=opener,
                    body={"code": (code or "").strip(), "name": me["name"], "uid": me["uid"],
                          "device": device or platform.node() or "amemo"})
    crystal = made.get("crystal") or {}
    wanted = _name(name, crystal.get("name") or urlsplit(url).hostname or "team")
    final, n = wanted, 1
    while conn.execute("SELECT 1 FROM remote WHERE name = %s", (final,)).fetchone():
        n += 1
        final = f"{wanted[:60]}-{n}"
    member = made.get("member") or {}
    rid = uuid7()
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, "
                 "checked_at, state) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now(), 'connected')",
                 (rid, final, url, made["token"], made.get("token_id"), crystal.get("id"), crystal.get("name"),
                  member.get("role"), member.get("uid")))
    return get(conn, final)


COLUMNS = "name, url, crystal, crystal_name, role, member, token_id, added_at, checked_at, state"


def _view(row) -> dict:
    keys = COLUMNS.split(", ")
    out = dict(zip(keys, row))
    for key in ("crystal", "member", "token_id"):
        out[key] = str(out[key]) if out[key] else None
    for key in ("added_at", "checked_at"):
        out[key] = out[key].isoformat() if out[key] else None
    return out


def listing(conn: psycopg.Connection) -> list[dict]:
    return [_view(r) for r in conn.execute(f"SELECT {COLUMNS} FROM remote ORDER BY name").fetchall()]


def get(conn: psycopg.Connection, name: str) -> dict:
    row = conn.execute(f"SELECT {COLUMNS} FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise RemoteError(f"no connected crystal {name!r}: amemo remote list", code="not_found", status=404)
    return _view(row)


def _token(conn, name: str) -> tuple[str, str, str | None]:
    row = conn.execute("SELECT url, token, token_id FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise RemoteError(f"no connected crystal {name!r}: amemo remote list", code="not_found", status=404)
    return row[0], row[1], str(row[2]) if row[2] else None


def check(conn: psycopg.Connection, name: str, *, opener=None) -> dict:
    """Роль и состояние связи по GET /api/v1/session сервера."""
    url, token, _ = _token(conn, name)
    try:
        session = _request("GET", f"{url}/api/v1/session", token=token, opener=opener)
        role, state = session.get("role"), "connected"
    except RemoteError as e:
        role, state = None, "unauthorized" if e.status in (401, 403) else "unreachable"
    conn.execute("UPDATE remote SET checked_at = now(), state = %s, role = coalesce(%s, role) WHERE name = %s",
                 (state, role, name))
    return get(conn, name)


def remove(conn: psycopg.Connection, name: str, *, opener=None) -> dict:
    """Отозвать токен этого устройства на сервере (сервер недоступен — запись всё равно забывается) и забыть."""
    url, token, token_id = _token(conn, name)
    revoked = False
    if token_id:
        try:
            _request("DELETE", f"{url}/api/v1/team/tokens/{token_id}", token=token, opener=opener)
            revoked = True
        except RemoteError:
            revoked = False
    conn.execute("DELETE FROM remote WHERE name = %s", (name,))
    return {"name": name, "removed": True, "token_revoked": revoked}
```

```python
"""amemo team — сервер команды (amemo/team.py, спецификация 2026-12-13-amemo-team-crystal-service-design).

Команды запускает оператор сервера в его терминале (с доступом к базе): это та же власть, что у владельца базы,
поэтому они не спрашивают роль. Модель их не запускает (как amemo token): выдавший себе приглашение агент
получил бы доступ человека.

amemo team init — включить режим команды и показать один раз первое приглашение администратора; повтор при живом
администраторе или ждущем приглашении администратора только сообщает состояние. invite --role РОЛЬ [--days N] —
приглашение нового человека; invite --member UID [--hours N] — приглашение ещё одного устройства участника
(восстановление, когда он потерял все устройства). members, role UID РОЛЬ, remove UID, log [--limit N].
Код приглашения показывается один раз и больше нигде не хранится, кроме хэша.
"""
from __future__ import annotations

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "team", "Run a team server: initialise team mode, invite people, manage members.")
    p = add(inner, shared, "init", "Turn on team mode and show the first administrator invitation once.", run_init)
    p.add_argument("--days", type=int, help="the invitation lifetime in days (default 7)")
    p = add(inner, shared, "invite", "Invite a person with a role, or another device of a member.", run_invite)
    who = p.add_mutually_exclusive_group(required=True)
    who.add_argument("--role", choices=("reader", "member", "admin"), help="the role of the new person")
    who.add_argument("--member", metavar="UID", help="another device of this member (keeps their role)")
    p.add_argument("--days", type=int, help="the lifetime in days (default: 7, a device invitation 1)")
    p.add_argument("--hours", type=int, help="the lifetime in hours")
    add(inner, shared, "members", "List the members with their roles.", run_members)
    p = add(inner, shared, "role", "Change the role of a member.", run_role)
    p.add_argument("uid", metavar="UID")
    p.add_argument("role", metavar="ROLE", choices=("reader", "member", "admin"))
    p = add(inner, shared, "remove", "Remove a member: their tokens are revoked, their records stay.", run_remove)
    p.add_argument("uid", metavar="UID")
    p = add(inner, shared, "log", "Show the access log: joins, tokens, roles, refused sign-ins.", run_log)
    p.add_argument("--limit", type=int, default=50, help="how many entries (default 50)")


def _person(ctx) -> None:
    if not ctx.is_person:
        raise CliError(f"only a person (person:) runs a team server, not {ctx.agent}", exit=USAGE, code="forbidden")


def _link(ctx, code: str) -> str | None:
    public = ctx.settings.public_url
    return f"{public}/join#{code}" if public else None


def _shown(ctx, made: dict) -> str:
    link = _link(ctx, made["code"])
    what = f"role {made['role']}" if made["role"] else f"another device of {made['member']}"
    lines = [made["code"], f"Invitation ({what}), valid until {made['expires_at']}. The code is shown once."]
    lines.append(f"Link: {link}" if link else "Set AMEMO_PUBLIC_URL to get a link https://<address>/join#<code>.")
    lines.append("From amemo: amemo remote add <address> <code>.")
    return "\n".join(lines)


def run_init(ctx, args) -> int:
    from ... import team

    _person(ctx)
    result = team.init(ctx.connect(), days=args.days)
    if result.get("invitation"):
        result["invitation"]["link"] = _link(ctx, result["invitation"]["code"])

    def text(r: dict) -> str:
        if r["created"]:
            return "Team mode is on: the tokens file is no longer read (restart the service).\n" + \
                _shown(ctx, r["invitation"])
        return (f"Team mode is on since {r['since']}: {r['admins']} administrator(s), {r['admin_invitations']} "
                f"unused administrator invitation(s). No new invitation was made.")
    ctx.emit(result, text)
    return 0


def run_invite(ctx, args) -> int:
    from ... import team

    _person(ctx)
    made = team.invite(ctx.connect(), role=args.role, member=args.member, days=args.days, hours=args.hours)
    made["link"] = _link(ctx, made["code"])
    ctx.emit(made, lambda m: _shown(ctx, m))
    return 0


def _member_line(m: dict) -> str:
    gone = f"  removed {m['removed_at']}" if m["removed_at"] else ""
    return f"{m['uid']}  {m['role']:<6}  {m['name'] or ''} ({m['agent']})  tokens {m['tokens']}{gone}"


def run_members(ctx, args) -> int:
    from ... import team

    ctx.emit(team.members(ctx.connect()), lambda d: "\n".join(map(_member_line, d["members"])) or "No members yet.")
    return 0


def run_role(ctx, args) -> int:
    from ... import team

    _person(ctx)
    ctx.emit(team.set_role(ctx.connect(), args.uid, args.role, actor=None), lambda m: _member_line(m))
    return 0


def run_remove(ctx, args) -> int:
    from ... import team

    _person(ctx)
    ctx.emit(team.remove(ctx.connect(), args.uid, actor=None), lambda m: _member_line(m))
    return 0


def run_log(ctx, args) -> int:
    from ... import team

    def line(e: dict) -> str:
        who = " ".join(x for x in (e["actor"] and f"by {e['actor']}", e["person"] and f"for {e['person']}",
                                   e["address"] and f"from {e['address']}") if x)
        return f"{e['at']}  {e['action']}  {who}".rstrip()
    ctx.emit(team.access_log(ctx.connect(), limit=args.limit), lambda d: "\n".join(map(line, d["entries"])))
    return 0
```

```python
"""amemo remote — командные кристаллы, к которым подключён человек этой базы (amemo/remote.py).

add АДРЕС [КОД] [--name ИМЯ] — принять приглашение сервера (без КОДА или с «-» код читается со стандартного ввода): amemo предъявляет uid и имя человека (amemo identity),
сервер выдаёт токен этого устройства, он хранится в локальной базе. list [--check] — подключённые кристаллы (без
токенов); --check спрашивает у каждого сервера роль и состояние связи. remove ИМЯ — отозвать токен устройства на
сервере и забыть кристалл. Подключает только человек: модель, принявшая приглашение, получила бы токен человека.
"""
from __future__ import annotations

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "remote", "Connect team crystals: accept an invitation, list, remove.")
    p = add(inner, shared, "add", "Accept an invitation of a team server and remember its crystal.", run_add)
    p.add_argument("address", metavar="ADDRESS", help="the server, https://team.example.org")
    p.add_argument("code", metavar="CODE", nargs="?", default="-",
                   help="the invitation code (the part after # of the link); omit it or pass - to type it or "
                        "pipe it on standard input, so it stays out of the shell history")
    p.add_argument("--name", help="a short local name of the crystal (default: from its name)")
    p.add_argument("--device", help="the name of this device on the server (default: the host name)")
    p = add(inner, shared, "list", "List the connected team crystals.", run_list)
    p.add_argument("--check", action="store_true", help="ask each server for the role and the connection state")
    p = add(inner, shared, "remove", "Revoke this device's token on the server and forget the crystal.", run_remove)
    p.add_argument("name", metavar="NAME")


def _person(ctx) -> None:
    if not ctx.is_person:
        raise CliError(f"only a person (person:) connects team crystals, not {ctx.agent}", exit=USAGE,
                       code="forbidden")


def _line(r: dict) -> str:
    return f"{r['name']}  {r['crystal_name'] or ''}  {r['url']}  {r['role'] or '?'}  {r['state'] or ''}".rstrip()


def _code(ctx, value: str) -> str:
    """Код из аргумента или, если его нет («-»), со стандартного ввода: из терминала — без эха."""
    import getpass
    import sys

    if value != "-":
        return value
    stream = getattr(ctx, "stdin", None) or sys.stdin
    code = getpass.getpass("Invitation code: ") if stream.isatty() else stream.readline()
    if not code.strip():
        raise CliError("the invitation code is required: pass it or type it on standard input", exit=USAGE,
                       code="usage")
    return code.strip()


def run_add(ctx, args) -> int:
    from ... import remote

    _person(ctx)
    made = remote.add(ctx.connect(), args.address, _code(ctx, args.code), agent=ctx.settings.agent, name=args.name,
                      device=args.device)
    ctx.emit(made, lambda r: f"Connected: {_line(r)}")
    return 0


def run_list(ctx, args) -> int:
    from ... import remote

    conn = ctx.connect()
    found = remote.listing(conn)
    if args.check:
        found = [remote.check(conn, r["name"]) for r in found]
    ctx.emit(found, lambda rows: "\n".join(map(_line, rows)) or "No team crystals.")
    return 0


def run_remove(ctx, args) -> int:
    from ... import remote

    _person(ctx)
    gone = remote.remove(ctx.connect(), args.name)
    ctx.emit(gone, lambda g: f"Removed {g['name']}" + ("" if g["token_revoked"] else
                                                     " (the server did not confirm the token revocation)"))
    return 0
```

```diff
diff --git a/amemo/cli/commands/__init__.py b/amemo/cli/commands/__init__.py
index de92589..a3ce59f 100644
--- a/amemo/cli/commands/__init__.py
+++ b/amemo/cli/commands/__init__.py
@@ -24,7 +24,8 @@ def _help(ctx, parser) -> int:
 
 
 # модули команд берут add и group отсюда — импорт после них
-from . import (agents, backup, bundles, crystals, embed, identity, local, maintain, migrate, ocr, read, setup, tasks,  # noqa: E402
-               tokens, update, write)
+from . import (agents, backup, bundles, crystals, embed, identity, local, maintain, migrate, ocr, read, remote,  # noqa: E402
+               setup, tasks, team, tokens, update, write)
 
-COMMANDS = (setup, local, read, write, crystals, migrate, tasks, bundles, backup, tokens, identity, ocr, embed, agents, update, maintain)
+COMMANDS = (setup, local, read, write, crystals, migrate, tasks, bundles, backup, tokens, team, remote, identity, ocr,
+            embed, agents, update, maintain)
```

- [ ] **Step 3: Коммит и CI.** `feat(team): add amemo team and amemo remote`.

### Task 7: Резервная копия сервера команды

**Files:** Modify `amemo/backup.py`, `tests/test_vault_recovery.py`; Create `tests/test_team_backup.py`.

- [ ] **Step 1: Тесты.**

```python
"""Резервная копия сервера команды (amemo/backup.py): таблицы доступа — в копии, токены — только хэшами; после
восстановления ни один токен и ни одно приглашение не действуют, подключённые кристаллы (remote) в копию не попадают."""
import pytest

from amemo import backup, db, ids, team


def test_restore_revokes_device_tokens_and_expires_invitations(pgdb, tmp_path):
    """Копия сервера команды несёт хэши токенов своего момента: после восстановления ни один токен не действует, ни
    одно приглашение не принимается; участники, роли и журнал — как были. Подключённые кристаллы (remote) в копию
    не попадают вовсе."""
    src, dst = pgdb(), pgdb()
    with db.connect(src) as conn:
        db.prepare(conn)
        made = team.init(conn)
        anna = team.join(conn, made["invitation"]["code"], name="Anna")
        pending = team.invite(conn, role="reader")
        conn.execute("INSERT INTO remote (id, name, url, token) VALUES (%s, 'team', 'https://t.example', 'amt_x')",
                     (ids.uuid7(),))
    dump = backup.create(src, tmp_path / "bk")
    report = backup.restore(dump["manifest"], dst)
    assert report["quiesced"]["access_token"] == 1 and report["quiesced"]["invitation"] == 1
    assert report["team"]["copied_at"] == dump["created_at"]
    assert report["team"]["members"] == [{"uid": anna["member"]["uid"], "name": "Anna", "role": "admin"}]
    with db.connect(dst) as conn:
        assert team.authenticate(conn, anna["token"]) is None
        with pytest.raises(team.TeamError, match=team.INVALID):
            team.join(conn, pending["code"], name="Vera")
        assert [m["role"] for m in team.members(conn)["members"]] == ["admin"]
        assert conn.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
        assert team.initialised(conn)
    with db.connect(src) as conn:                                   # копия только читала рабочую базу
        assert team.authenticate(conn, anna["token"]) is not None
```

```diff
diff --git a/tests/test_vault_recovery.py b/tests/test_vault_recovery.py
index 25dcacd..49eeb81 100644
--- a/tests/test_vault_recovery.py
+++ b/tests/test_vault_recovery.py
@@ -170,7 +170,7 @@ def test_restore_brings_back_no_credential_lease_or_claim(pgdb, tmp_path, docs):
         assert conn.execute("SELECT state, claimed_by, claimed_until FROM task WHERE id = %s",
                             (s["task"],)).fetchone() == ("open", None, None)
     assert report["quiesced"] == {"run_credential": 0, "maintenance_run": 1, "maintenance_lease": 1,
-                                  "link_proposal": 1, "task": 1}
+                                  "link_proposal": 1, "task": 1, "access_token": 0, "invitation": 0}
     with db.connect(src) as conn:                                     # the backup only read the working vault
         assert runs.principal(conn, s["secret"]) is not None
         assert conn.execute("SELECT state FROM task WHERE id = %s", (s["task"],)).fetchone()[0] == "claimed"
```

- [ ] **Step 2: Код.**

```diff
diff --git a/amemo/backup.py b/amemo/backup.py
index 1733422..6e4a547 100644
--- a/amemo/backup.py
+++ b/amemo/backup.py
@@ -77,7 +77,8 @@ COUNTED_SINCE = {"0014_link_review.sql": ("link_run", "link_proposal", "link_rev
                  "0015_maintenance.sql": ("maintenance_run",),
                  "0016_submit_receipt.sql": ("submit_receipt",),
                  "0017_derived.sql": ("derived_op", "derived_part", "molecule", "molecule_member", "molecule_event"),
-                 "0032_crystal.sql": ("crystal", "crystal_log")}
+                 "0032_crystal.sql": ("crystal", "crystal_log"),
+                 "0033_team.sql": ("member", "access_token", "invitation", "access_log")}
 # Added to the manifest after the first dumps containing these migrations had already been written.
 EXTENDED_COUNTS = {"0018_verbatim.sql": ("revision_verbatim",),
                    "0019_enrichment.sql": ("kind_pin", "kind_event", "enrich_proposal", "enrich_review"),
@@ -86,7 +87,9 @@ EXTENDED_COUNTS = {"0018_verbatim.sql": ("revision_verbatim",),
 # Tables whose rows never go into a dump: run_credential holds hashes of one-run Bearer secrets of automatic agent
 # runs (0015). A copy is not a way to bring a credential back; restore also revokes any an older dump carried.
 # keeper_account holds the API keys of the keeper's accounts (0030): a dump never carries a provider key.
-NO_DATA = ("run_credential", "keeper_account")
+# remote holds the plain tokens of the team crystals this person joined (0033, kept like Catalyst keys): a copy never
+# carries them either; after a restore the person adds the crystal again (amemo remote add with a device invitation).
+NO_DATA = ("run_credential", "keeper_account", "remote")
 RESTORED_REASON = "restored from a backup"
 VERIFY_AGENT = "model:amemo-backup-verify"
 CHUNK = 1 << 20
@@ -692,9 +695,34 @@ def _quiesce(conn: psycopg.Connection) -> dict:
             done["task"] = conn.execute(
                 "UPDATE task SET state = 'open', claimed_by = NULL, claimed_until = NULL "
                 "WHERE state = 'claimed'").rowcount
+        # A team server's copy holds the hashes of the device tokens of its moment: a token revoked after the dump
+        # (a lost laptop, a removed member) would come back. So every token of a restored copy is revoked and every
+        # unused invitation expires; members and roles stay, and members come back with device invitations
+        # (amemo team invite --member UID on the server). The access log keeps the history as it was.
+        if present("access_token"):
+            done["access_token"] = conn.execute(
+                "UPDATE access_token SET revoked_at = now() WHERE revoked_at IS NULL").rowcount
+        if present("invitation"):
+            done["invitation"] = conn.execute(
+                "UPDATE invitation SET expires_at = now() WHERE used_at IS NULL AND expires_at > now()").rowcount
     return done
 
 
+def _team_review(conn: psycopg.Connection, copied_at) -> dict | None:
+    """A restored team server holds the members and roles of the copied moment: a member removed or an
+    administrator demoted after the copy is back. The report lists the active members with their roles and the time
+    of the copy, so the operator checks them against their own records before sending device invitations; the
+    access log of that later time is not in the copy either. None — not a team server."""
+    if conn.execute("SELECT to_regclass('member')").fetchone()[0] is None or \
+            conn.execute("SELECT 1 FROM meta WHERE key = 'team'").fetchone() is None:
+        return None
+    rows = conn.execute("SELECT m.person, p.name, m.role FROM member m JOIN person p ON p.uid = m.person "
+                        "WHERE m.removed_at IS NULL ORDER BY m.joined_at").fetchall()
+    return {"copied_at": copied_at, "members": [{"uid": str(u), "name": n, "role": r} for u, n, r in rows],
+            "check": "members and roles are as they were when the copy was made: remove or demote again anyone "
+                     "removed or demoted since, then send device invitations"}
+
+
 def _require_empty_db(dsn: str) -> int:
     """Пустая база — без своих таблиц, представлений, функций и схем (объекты расширений не в счёт);
     вернуть server_version_num."""
@@ -773,8 +801,11 @@ def restore(source: Path, dsn: str, *, objects_root: Path | None = None) -> dict
                 if facts[key] != dump[key]:
                     raise BackupError(f"restore: {key} does not match the manifest")
             versions = _file_versions(conn)
+            team_review = _team_review(conn, dump.get("created_at"))
         report = {"base_id": facts["base_id"], "migrations": [m["name"] for m in facts["migrations"]],
                   "counts": facts["counts"], "objects": None, "quiesced": quiesced}
+        if team_review is not None:
+            report["team"] = team_review
         if tmp is not None:
             if versions != snap["objects"]["file_versions"]:
                 raise BackupError("restore: file versions in the base do not match the snapshot")
```

- [ ] **Step 3: Коммит и CI.** `feat(team): revoke device tokens when a backup is restored`.

### Task 8: Страница приглашения

**Files:** Create `web/src/routes/join.tsx`; Modify `web/src/routes/__root.tsx`, `web/src/routeTree.gen.ts` (пересобран плагином маршрутов при `npm run build`), `web/src/i18n/en.json`, `web/src/i18n/ru.json`.

- [ ] **Step 1: Страница.**

```tsx
import { createFileRoute } from "@tanstack/react-router";
import { JoinPage } from "../features/team/JoinPage";

/** Страница приглашения сервера команды: https://<адрес>/join#<код> → /ui/join (без оболочки приложения). */
export const Route = createFileRoute("/join")({ component: JoinPage });
```

```diff
diff --git a/web/src/routes/__root.tsx b/web/src/routes/__root.tsx
index 39736bc..37166d5 100644
--- a/web/src/routes/__root.tsx
+++ b/web/src/routes/__root.tsx
@@ -1,4 +1,4 @@
-import { createRootRoute, Outlet, useRouter } from "@tanstack/react-router";
+import { createRootRoute, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
 import { lazy, Suspense, useEffect, useRef, useState } from "react";
 import { useTranslation } from "react-i18next";
 import { menuStore } from "../app/shell/menu";
@@ -28,78 +28,84 @@ function SettingsLazy() {
 }
 
 export const Route = createRootRoute({
-  component: function Shell() {
-    const { t } = useTranslation();
-    const [chatOpen, setChatOpen] = useState(false);
-    const router = useRouter();
-    const rail = useSidebarRail();
-    const chatEntry = useRef<string>(undefined);
-    useEffect(
-      () =>
-        router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
-          if (!window.matchMedia("(max-width: 60rem)").matches || fromLocation?.href === toLocation.href)
-            return;
-          if (chatOpen && document.activeElement?.closest("#agent-chat-panel"))
-            chatEntry.current = fromLocation?.state.__TSR_key;
-          setChatOpen(!!chatEntry.current && toLocation.state.__TSR_key === chatEntry.current);
-        }),
-      [chatOpen, router],
-    );
-    const opener = useRef<HTMLElement | null>(null);
-    function openChat() {
-      if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
-      menuStore.set(false);
-      setChatOpen(true);
-    }
-    function closeChat() {
-      chatEntry.current = undefined;
-      setChatOpen(false);
-      requestAnimationFrame(() =>
-        (opener.current?.isConnected && opener.current.getClientRects().length
-          ? opener.current
-          : [...document.querySelectorAll<HTMLElement>(".sidebar__keeper, .bar__menu")].find(
-              (el) => el.getClientRects().length,
-            )
-        )?.focus(),
-      );
-    }
-    return (
-      <div className="shell" data-sidebar={rail ? "rail" : undefined}>
-        <TopBar
-          onMenu={() => {
-            chatEntry.current = undefined;
-            setChatOpen(false);
-          }}
-        />
-        <ReloadBanner />
-        <div className="body" data-chat={chatOpen || undefined}>
-          <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
-          <main className="main" id="main">
-            <div className="main__in">
-              <Outlet />
-            </div>
-          </main>
-          {chatOpen && (
-            <aside id="agent-chat-panel" className="agent-chat-panel" aria-label={t("chat.title")}>
-              <ColumnGrip
-                name="--keeper-w"
-                label={t("chat.width")}
-                min={300}
-                max={720}
-                initial={400}
-                side="left"
-              />
-              <Suspense fallback={null}>
-                <AgentChat onClose={closeChat} />
-              </Suspense>
-            </aside>
-          )}
-        </div>
-        <AgentStatusBar />
-        <UndoToasts />
-        <SettingsLazy />
-        <SignIn />
-      </div>
-    );
+  // страница приглашения (/join) — без оболочки: её запросы требуют входа, а входа у гостя ещё нет
+  component: function Root() {
+    const bare = useRouterState({ select: (s) => s.location.pathname === "/join" });
+    return bare ? <Outlet /> : <Shell />;
   },
 });
+
+function Shell() {
+  const { t } = useTranslation();
+  const [chatOpen, setChatOpen] = useState(false);
+  const router = useRouter();
+  const rail = useSidebarRail();
+  const chatEntry = useRef<string>(undefined);
+  useEffect(
+    () =>
+      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
+        if (!window.matchMedia("(max-width: 60rem)").matches || fromLocation?.href === toLocation.href)
+          return;
+        if (chatOpen && document.activeElement?.closest("#agent-chat-panel"))
+          chatEntry.current = fromLocation?.state.__TSR_key;
+        setChatOpen(!!chatEntry.current && toLocation.state.__TSR_key === chatEntry.current);
+      }),
+    [chatOpen, router],
+  );
+  const opener = useRef<HTMLElement | null>(null);
+  function openChat() {
+    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
+    menuStore.set(false);
+    setChatOpen(true);
+  }
+  function closeChat() {
+    chatEntry.current = undefined;
+    setChatOpen(false);
+    requestAnimationFrame(() =>
+      (opener.current?.isConnected && opener.current.getClientRects().length
+        ? opener.current
+        : [...document.querySelectorAll<HTMLElement>(".sidebar__keeper, .bar__menu")].find(
+            (el) => el.getClientRects().length,
+          )
+      )?.focus(),
+    );
+  }
+  return (
+    <div className="shell" data-sidebar={rail ? "rail" : undefined}>
+      <TopBar
+        onMenu={() => {
+          chatEntry.current = undefined;
+          setChatOpen(false);
+        }}
+      />
+      <ReloadBanner />
+      <div className="body" data-chat={chatOpen || undefined}>
+        <Sidebar chatOpen={chatOpen} onChat={() => (chatOpen ? closeChat() : openChat())} />
+        <main className="main" id="main">
+          <div className="main__in">
+            <Outlet />
+          </div>
+        </main>
+        {chatOpen && (
+          <aside id="agent-chat-panel" className="agent-chat-panel" aria-label={t("chat.title")}>
+            <ColumnGrip
+              name="--keeper-w"
+              label={t("chat.width")}
+              min={300}
+              max={720}
+              initial={400}
+              side="left"
+            />
+            <Suspense fallback={null}>
+              <AgentChat onClose={closeChat} />
+            </Suspense>
+          </aside>
+        )}
+      </div>
+      <AgentStatusBar />
+      <UndoToasts />
+      <SettingsLazy />
+      <SignIn />
+    </div>
+  );
+}
```

Ключи `join.*` — в обоих словарях (тест `keys.test.ts` сверяет их состав):

```diff
diff --git a/web/src/i18n/en.json b/web/src/i18n/en.json
index cae4b28..e636db7 100644
--- a/web/src/i18n/en.json
+++ b/web/src/i18n/en.json
@@ -329,7 +329,7 @@
       "map.record": "Neighbourhood on a record",
       "map.entity": "Map on the object page"
     },
-    "s_storage": "Crystals",
+    "s_storage": "Crystal",
     "s_bundles": "Import and export"
   },
   "theme": {
@@ -1768,16 +1768,7 @@
     "clarity_info": "Catalyst proposes fixes for typos and unclear passages; a fix applies only after it is checked.",
     "pick": "Agent and model",
     "on": "On",
-    "refresh_models": "Refresh the model list",
-    "check": "Check sign-in",
-    "add_account": "Add an account or a key",
-    "more": "More",
-    "accounts_show": "Show accounts",
-    "accounts_hide": "Hide accounts",
-    "keys_one": "{{count}} key",
-    "keys_few": "{{count}} keys",
-    "keys_many": "{{count}} keys",
-    "keys_other": "{{count}} keys"
+    "refresh_models": "Refresh the model list"
   },
   "titleProposal": {
     "title": "Catalyst suggests a title",
@@ -1789,185 +1780,21 @@
   "ui": {
     "info": "Hint"
   },
-  "crystals": {
-    "switcher": "Crystal",
-    "all": "All crystals",
-    "count_one": "{{count}} crystal",
-    "count_few": "{{count}} crystals",
-    "count_many": "{{count}} crystals",
-    "count_other": "{{count}} crystals",
-    "label": "Crystal:",
-    "legend": "Crystals on the map",
-    "others_one": "Other crystals: {{count}}",
-    "others_few": "Other crystals: {{count}}",
-    "others_many": "Other crystals: {{count}}",
-    "others_other": "Other crystals: {{count}}",
-    "target": "The note goes to the crystal {{name}}",
-    "intro": "A crystal is a separate store of atoms. Work with all of them at once or pick one in the switcher next to the author filter.",
-    "only_main": "You have one crystal so far. A second one helps for a separate topic, a project or notes moved from another program.",
-    "list": "Crystals",
-    "main_badge": "main",
-    "atoms_one": "{{count}} atom",
-    "atoms_few": "{{count}} atoms",
-    "atoms_many": "{{count}} atoms",
-    "atoms_other": "{{count}} atoms",
-    "rename": "Rename",
-    "merge": "Merge into another crystal",
-    "merge_main": "The main crystal cannot be merged into another",
-    "create": "Create crystal",
-    "new_name": "Name of the new crystal",
-    "rename_name": "New name of the crystal",
-    "save": "Save",
-    "cancel": "Cancel",
-    "taken": "The crystal “{{name}}” already exists. Names ignore letter case.",
-    "merge_title": "Merge “{{name}}” into another crystal",
-    "merge_text_one": "{{count}} atom moves to the chosen crystal with its links. “{{name}}” leaves the list of crystals.",
-    "merge_text_few": "All {{count}} atoms move to the chosen crystal with their links. “{{name}}” leaves the list of crystals.",
-    "merge_text_many": "All {{count}} atoms move to the chosen crystal with their links. “{{name}}” leaves the list of crystals.",
-    "merge_text_other": "All {{count}} atoms move to the chosen crystal with their links. “{{name}}” leaves the list of crystals.",
-    "merge_into": "Merge into",
-    "merge_warn": "A merge cannot be undone with a button. The only way back is to move the atoms by hand into a new crystal.",
-    "merge_do_one": "Merge {{count}} atom into “{{into}}”",
-    "merge_do_few": "Merge {{count}} atoms into “{{into}}”",
-    "merge_do_many": "Merge {{count}} atoms into “{{into}}”",
-    "merge_do_other": "Merge {{count}} atoms into “{{into}}”",
-    "merged_one": "The crystal “{{from}}” is merged into “{{into}}”: {{count}} atom moved.",
-    "merged_few": "The crystal “{{from}}” is merged into “{{into}}”: {{count}} atoms moved.",
-    "merged_many": "The crystal “{{from}}” is merged into “{{into}}”: {{count}} atoms moved.",
-    "merged_other": "The crystal “{{from}}” is merged into “{{into}}”: {{count}} atoms moved.",
-    "move_one_title": "Move to a crystal",
-    "move_title_one": "Move {{count}} record to a crystal",
-    "move_title_few": "Move {{count}} records to a crystal",
-    "move_title_many": "Move {{count}} records to a crystal",
-    "move_title_other": "Move {{count}} records to a crystal",
-    "move_one_text": "“{{label}}” is in the crystal “{{crystal}}” now. Its links stay.",
-    "move_one_links": "The record keeps its links.",
-    "move_same": "They are in the crystal “{{crystal}}” now.",
-    "move_where": "They are {{where}} now: {{groups}}.",
-    "in_crystals_2": "in two crystals",
-    "in_crystals_3": "in three crystals",
-    "in_crystals_4": "in four crystals",
-    "in_crystals_5": "in {{count}} crystals",
-    "move_group_first_one": "{{count}} record in “{{name}}”",
-    "move_group_first_few": "{{count}} records in “{{name}}”",
-    "move_group_first_many": "{{count}} records in “{{name}}”",
-    "move_group_first_other": "{{count}} records in “{{name}}”",
-    "move_group": "{{count}} in “{{name}}”",
-    "move_note": "Records already in the chosen crystal stay where they are.",
-    "move_do_single": "Move",
-    "move_do_one": "Move {{count}} record",
-    "move_do_few": "Move {{count}} records",
-    "move_do_many": "Move {{count}} records",
-    "move_do_other": "Move {{count}} records",
-    "moved_one": "Record moved to “{{to}}”",
-    "moved_many_one": "{{count}} record moved to “{{to}}”",
-    "moved_many_few": "{{count}} records moved to “{{to}}”",
-    "moved_many_many": "{{count}} records moved to “{{to}}”",
-    "moved_many_other": "{{count}} records moved to “{{to}}”",
-    "move_menu": "Move to a crystal"
-  },
-  "migrate": {
-    "entry": "Move from Obsidian",
-    "title": "Moving from Obsidian",
-    "back": "Back",
-    "step_source": "Step 1 of 3 · Source",
-    "step_preview": "Step 2 of 3 · Preview",
-    "step_run": "Step 3 of 3 · Import",
-    "state_done": "Done",
-    "state_stopped": "Stopped",
-    "state_failed": "Error",
-    "intro": "Point to an Obsidian vault. amemo first shows what it takes and what it cannot carry, and only then makes a new crystal. Nothing changes in the Obsidian vault itself.",
-    "folder": "A folder on this computer",
-    "folder_hint": "The amemo service reads the vault folder by its path.",
-    "folder_placeholder": "/home/…/Obsidian/Vault",
-    "folder_pick": "Choose folder",
-    "zip": ".zip archive",
-    "zip_hint": "When the vault is on another computer: pack the folder and upload the archive.",
-    "zip_pick": "Choose file",
-    "zip_upload": "Upload a .zip archive",
-    "skipped": "The .obsidian, .trash and .git folders are skipped.",
-    "change": "Change",
-    "taken": "Will be moved",
-    "not_taken": "Not moved",
-    "attention": "Please note",
-    "notes": "Notes",
-    "folders": "Folders",
-    "tags": "Tags",
-    "links": "Links between notes",
-    "links_short": "Links",
-    "files": "Attachments",
-    "of": "{{done}} of {{total}}",
-    "of_hint": "of {{total}}",
-    "unused_one": "{{count}} used by no note",
-    "unused_few": "{{count}} used by no note",
-    "unused_many": "{{count}} used by no note",
-    "unused_other": "{{count}} used by no note",
-    "kind_dataview": "Dataview queries",
-    "kind_templater": "Templater templates",
-    "kind_canvas": ".canvas boards",
-    "kind_base": ".base databases",
-    "kind_block_ref": "Block references",
-    "kind_settings": "Obsidian settings",
-    "kind_other": "{{kind}}",
-    "rejected_warn_one": "{{count}} note will not pass the check and stays in Obsidian",
-    "rejected_warn_few": "{{count}} notes will not pass the check and stay in Obsidian",
-    "rejected_warn_many": "{{count}} notes will not pass the check and stay in Obsidian",
-    "rejected_warn_other": "{{count}} notes will not pass the check and stay in Obsidian",
-    "dangling_warn_one": "{{count}} link leads nowhere and stays text",
-    "dangling_warn_few": "{{count}} links lead nowhere and stay text",
-    "dangling_warn_many": "{{count}} links lead nowhere and stay text",
-    "dangling_warn_other": "{{count}} links lead nowhere and stay text",
-    "dangling_example": "{{text}} in “{{path}}”",
-    "show_all_one": "Show all {{count}}",
-    "show_all_few": "Show all {{count}}",
-    "show_all_many": "Show all {{count}}",
-    "show_all_other": "Show all {{count}}",
-    "show_less": "Show less",
-    "name": "Name of the new crystal",
-    "name_hint": "The name comes from the folder. It shows in the switcher and in the label of each record; you can change it later.",
-    "start_one": "Move {{count}} note",
-    "start_few": "Move {{count}} notes",
-    "start_many": "Move {{count}} notes",
-    "start_other": "Move {{count}} notes",
-    "empty": "This folder has no Markdown notes",
-    "empty_zip": "This archive has no Markdown notes",
-    "empty_text_one": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other file.",
-    "empty_text_few": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
-    "empty_text_many": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
-    "empty_text_other": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
-    "other_folder": "Choose another folder",
-    "failed": "It did not work",
-    "running": "Moving into the crystal “{{crystal}}”",
-    "order": "Order",
-    "phase_files": "Attachments",
-    "phase_notes": "Notes",
-    "phase_links": "Links",
-    "phase_done": "done",
-    "phase_now": "in progress",
-    "phase_later": "later",
-    "background": "The import runs in the background: you can close the settings and keep working. If you stop it or it breaks off, a new run into the same crystal continues where it stopped.",
-    "close": "Close and continue in the background",
-    "stop": "Stop",
-    "stopped": "Moving into “{{crystal}}” stopped",
-    "failed_in": "Moving into “{{crystal}}” failed",
-    "resume_hint": "What was written is already in the crystal “{{crystal}}”. A new run into the same crystal continues where it stopped; moved notes are not doubled.",
-    "resume": "Continue moving",
-    "to_crystals": "Back to crystals",
-    "created": "The crystal “{{crystal}}” is made",
-    "as_text_one": "{{count}} stayed text",
-    "as_text_few": "{{count}} stayed text",
-    "as_text_many": "{{count}} stayed text",
-    "as_text_other": "{{count}} stayed text",
-    "open": "Open the crystal “{{crystal}}”",
-    "rejected_one": "{{count}} note not accepted",
-    "rejected_few": "{{count}} notes not accepted",
-    "rejected_many": "{{count}} notes not accepted",
-    "rejected_other": "{{count}} notes not accepted",
-    "rejected_intro": "These notes stayed in Obsidian. Fix them there and run the move again with the same folder: notes already moved are not doubled.",
-    "copy": "Copy the list",
-    "copied": "List copied",
-    "copy_failed": "Could not copy",
-    "to_result": "Back to the result",
-    "chosen_hint": "The crystal “{{crystal}}” is already chosen in the switcher. Later you can merge it into the main one in the section “Crystals”."
+  "join": {
+    "title": "Join a team crystal",
+    "why": "You were invited to a team crystal. Enter the name others will see; this browser gets its own sign-in.",
+    "name": "Your name",
+    "enter": "Join",
+    "invalid": "The invitation is not valid: it may be mistyped, expired or already used. Ask for a new one.",
+    "too_many": "Too many attempts from this address. Wait a few minutes and try again.",
+    "failed": "Could not join. Check the connection and try again.",
+    "no_code": "The invitation code is missing. Open the full link you were sent.",
+    "done": "You joined {{crystal}}",
+    "role": "Your role: {{role}}",
+    "uid": "Your person id",
+    "adopt": "To use the same id in your own amemo, run: amemo identity adopt {{uid}}",
+    "token": "Token of this browser",
+    "token_once": "The token is shown once. This browser remembers it; for your agents (/mcp) copy it now.",
+    "open": "Open the crystal"
   }
 }
```

- [ ] **Step 2: Проверка.** `cd web && npx biome check . && npx tsc -b && npm run build` — в CI (`web.yml`).

- [ ] **Step 3: Коммит и CI.** `feat(web): add the invitation page of a team server`.

### Task 9: Развёртывание и документ

**Files:** Create `docker-compose.team.yml`, `deploy/team/Caddyfile`, `.env.team.example`, `docs/team-server.md`; Modify `.gitignore`, `.github/workflows/ci.yml`.

- [ ] **Step 1: Compose и прокси.**

```yaml
# Сервер команды amemo (спецификация 2026-12-13-amemo-team-crystal-service-design, «Развёртывание»; docs/team-server.md):
# служба с веб-интерфейсом, PostgreSQL и обратный прокси Caddy с автоматическим сертификатом. Наружу открыт только
# Caddy (80 и 443); служба и база — во внутренней сети team без портов на машине.
#
#   cp .env.team.example .env.team && $EDITOR .env.team        # AMEMO_DOMAIN, AMEMO_PG_PASSWORD
#   docker compose -f docker-compose.team.yml --env-file .env.team run --rm amemo sh -c "amemo init && amemo team init"
#   docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
#
# Локальная служба одного человека — docker-compose.yml (порт только на 127.0.0.1), этот файл её не меняет.

name: amemo-team

x-net: &net 172.30.0.0/24          # адреса ниже — из этой сети; поменяйте все три, если она занята

services:
  amemo:
    build: {context: ., target: web}
    image: amemo-web:local
    restart: unless-stopped
    depends_on:
      db: {condition: service_healthy}
    environment:
      AMEMO_DSN: postgresql://amemo:${AMEMO_PG_PASSWORD:?set AMEMO_PG_PASSWORD in .env.team}@db:5432/amemo
      AMEMO_AGENT: person:amemo-server        # человек службы — не участник: права владельца локальной службы
      AMEMO_PUBLIC_URL: https://${AMEMO_DOMAIN:?set AMEMO_DOMAIN in .env.team}
      AMEMO_TRUSTED_PROXIES: 172.30.0.2       # Caddy: только от него берётся X-Forwarded-For
      AMEMO_ALLOWED_HOSTS: amemo
      AMEMO_DOCS: /var/lib/amemo/docs
      AMEMO_AUTO_UPDATE: "false"              # образ обновляет оператор (docs/team-server.md, «Updating»)
    # без --no-auth: до amemo team init служба на 0.0.0.0 не запускается вовсе (вход только по токенам участников)
    command: ["sh", "-c", "amemo init && exec amemo serve"]
    volumes:
      - team-objects:/var/lib/amemo/objects
      - team-state:/var/lib/amemo/state
      - team-backups:/var/lib/amemo/backups
      - team-docs:/var/lib/amemo/docs
    networks:
      team: {ipv4_address: 172.30.0.3}

  db:
    image: pgvector/pgvector:0.8.1-pg18
    restart: unless-stopped
    environment:
      POSTGRES_DB: amemo
      POSTGRES_USER: amemo
      POSTGRES_PASSWORD: ${AMEMO_PG_PASSWORD:?set AMEMO_PG_PASSWORD in .env.team}
    volumes:
      - team-pg:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U amemo -d amemo"]
      interval: 5s
      timeout: 3s
      retries: 20
    networks:
      team: {ipv4_address: 172.30.0.4}

  caddy:
    image: caddy:2.10.2
    restart: unless-stopped
    depends_on: [amemo]
    environment:
      AMEMO_DOMAIN: ${AMEMO_DOMAIN:?set AMEMO_DOMAIN in .env.team}
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./deploy/team/Caddyfile:/etc/caddy/Caddyfile:ro
      - team-caddy-data:/data
      - team-caddy-config:/config
    networks:
      team: {ipv4_address: 172.30.0.2}

networks:
  team:
    ipam:
      config:
        - subnet: *net

volumes:
  team-pg: {name: amemo-team-pg}
  team-objects: {name: amemo-team-objects}
  team-state: {name: amemo-team-state}
  team-backups: {name: amemo-team-backups}
  team-docs: {name: amemo-team-docs}
  team-caddy-data: {name: amemo-team-caddy-data}
  team-caddy-config: {name: amemo-team-caddy-config}
```

```text
# Обратный прокси сервера команды amemo (docker-compose.team.yml). Caddy сам получает и продлевает сертификат
# Let's Encrypt для AMEMO_DOMAIN (порты 80 и 443 должны быть открыты). Журнал доступа Caddy не ведётся (директивы log
# нет): заголовок Authorization и адреса запросов на диск прокси не попадают.
{
	# служба доверяет X-Forwarded-For только от этого прокси (AMEMO_TRUSTED_PROXIES); входящий заголовок клиента
	# Caddy по умолчанию не передаёт дальше как свой
	servers {
		protocols h1 h2 h3
	}
}

{$AMEMO_DOMAIN} {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
	# служба читает адрес клиента только из X-Forwarded-For, который Caddy ставит сам (входящий заголовок клиента он
	# не доверяет); заголовки Forwarded и X-Real-IP клиента дальше не передаются, чтобы никто не начал им верить
	reverse_proxy amemo:8767 {
		header_up -Forwarded
		header_up -X-Real-IP
	}
}
```

```text
# Settings of the team server (docker-compose.team.yml). Copy to .env.team and fill in; keep it out of git.
# The domain must point at this machine (DNS A/AAAA record); Caddy gets the certificate for it.
AMEMO_DOMAIN=team.example.org
# Password of the PostgreSQL role amemo, set once before the first start. Empty here on purpose: compose refuses
# to start until it is set, and the service refuses sample values. Make one with: openssl rand -hex 24
AMEMO_PG_PASSWORD=
```

```diff
diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
index 9292f5f..b5bf110 100644
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -83,6 +83,12 @@ jobs:
     steps:
       - uses: actions/checkout@v4
       - run: docker compose config -q
+      - name: team server compose (docker-compose.team.yml) is valid and refuses an unset database password
+        run: |
+          if docker compose -f docker-compose.team.yml --env-file .env.team.example config -q 2>/dev/null; then
+            echo "the sample .env.team must not start: AMEMO_PG_PASSWORD is empty on purpose"; exit 1
+          fi
+          AMEMO_PG_PASSWORD=ci-only-not-a-secret docker compose -f docker-compose.team.yml --env-file .env.team.example config -q
       - run: docker build --target web -t amemo-web:ci .
       - name: amemo-web in the web image
         run: |
```

- [ ] **Step 2: Документ** `docs/team-server.md` (английский):

````markdown
# Team server

A team server holds one **team crystal** that several people use over the network: in the browser, through
`/mcp` for their agents, and from their own amemo (`amemo remote`). One server is one team crystal; a second team
gets a second instance with its own database and address.

People have one of three roles:

| Action | reader | member | admin |
|--------|:------:|:------:|:-----:|
| read records, search, see the map and history | yes | yes | yes |
| write records and links, move records into folders | — | yes | yes |
| review drafts written by models | — | yes | yes |
| revert a batch of changes | — | own | any |
| invite people, change roles, remove members | — | — | yes |
| record kinds, crystal name and crystals, folder structure, bundle import, updates | — | — | yes |

Catalyst (the keeper chat, its accounts, maintenance passes), dictation, drafts on a device, splits, groups and other
owner-only features of a personal crystal are **off** on a team server for everyone. Members use Catalyst in their own
amemo. Each refused route answers `403 off_in_team` with the reason.

## Requirements

- A VPS with a public IPv4 or IPv6 address, 2 GB of RAM and 20 GB of disk to start with.
- Docker Engine with the Compose plugin.
- A domain name whose A/AAAA record points at the server.
- Ports 80 and 443 open to the internet (Caddy uses 80 for the certificate challenge). Nothing else needs to be
  open: the service and PostgreSQL listen only on the internal Docker network.

## Start

```sh
git clone https://github.com/empty-complete/amemo.git && cd amemo
cp .env.team.example .env.team
$EDITOR .env.team                       # AMEMO_DOMAIN and AMEMO_PG_PASSWORD (openssl rand -hex 24)
docker compose -f docker-compose.team.yml --env-file .env.team build
docker compose -f docker-compose.team.yml --env-file .env.team run --rm amemo sh -c "amemo init && amemo team init"
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

`amemo team init` turns on team mode and prints the **first administrator invitation** once: a code and a link
`https://<domain>/join#<code>`. Keep it private; it is valid for 7 days (`--days N`) and works once. Running
`amemo team init` again prints the state and makes no new invitation while an administrator exists or an
administrator invitation is still waiting. Team mode never switches off.

The service refuses to start on the network before team mode is on, and refuses to start in team mode unless
`AMEMO_PUBLIC_URL` is an `https://` address. Behind Caddy the compose file sets `AMEMO_PUBLIC_URL` from
`AMEMO_DOMAIN`, `AMEMO_TRUSTED_PROXIES` to Caddy's address (the client address of a request is read from
`X-Forwarded-For` only when the request comes from that address) and the `Host` and `Origin` checks follow
`AMEMO_PUBLIC_URL`.

The sample `.env.team.example` leaves `AMEMO_PG_PASSWORD` empty on purpose: compose refuses to start until it is
set, and the service refuses to start in team mode on the network with a sample or default database password
(`change-me`, `amemo`, `postgres`, `password`, `secret`).

If an older amemo service used a tokens file (`AMEMO_TOKENS`), it is not read once team mode is on; the service says
so in its log when it starts. A service that was already running when `amemo team init` ran notices it within a
second and then answers `503 team_restart` until it is restarted; in that second the old tokens still work.

### Client addresses behind Docker

Rate limits and the access log use the client address that Caddy puts into `X-Forwarded-For`; the service believes
that header only from Caddy's address (`AMEMO_TRUSTED_PROXIES`). With Docker's default userland proxy, connections
that reach the published ports over IPv6 (and some IPv4 setups) arrive at Caddy from the Docker bridge gateway, so
every such client shares one address: one client's failed sign-ins then count against all of them (a valid token
is never blocked, but refused joins and failed sign-ins are). After the first start, sign in with a wrong token once
and check `amemo team log`: the `sign_in_refused` row must show your real address. If it shows `172.30.0.1` or
another private address, set `"userland-proxy": false` (and enable IPv6 if the server has it) in
`/etc/docker/daemon.json` and restart Docker. Caddy drops a client's own `Forwarded` and `X-Real-IP` headers; the
service does not read them.

## First administrator

Open the link from `amemo team init` in a browser, or accept it from your own amemo so that the server knows you by
the same person id as your other crystals:

```sh
amemo remote add https://team.example.org          # asks for the code without echo; or: ... < code.txt
```

Passing the code as an argument also works (`amemo remote add <address> <code>`), but then it lands in the shell
history and, while the command runs, in the process list that other local users can read.

From the browser you enter a name; the server issues a person id and shows it. Run
`amemo identity adopt <id>` in your own amemo later to use the same id there.

## Invitations

Administrators invite people through the API (`POST /api/v1/team/invitations` with `{"role": "member"}`; the
answer carries the code and the link once) or on the server:

```sh
docker compose -f docker-compose.team.yml exec amemo amemo team invite --role member        # or reader, admin
docker compose -f docker-compose.team.yml exec amemo amemo team members
docker compose -f docker-compose.team.yml exec amemo amemo team role <uid> reader
docker compose -f docker-compose.team.yml exec amemo amemo team remove <uid>
docker compose -f docker-compose.team.yml exec amemo amemo team log
```

- An invitation code is 256 random bits, is shown once, works once and expires (7 days by default, at most 30).
  Only its SHA-256 hash is stored.
- A wrong, unknown, expired or used code gets the same answer. Refused joins (10 per 10 minutes) and failed sign-ins
  (10 per 5 minutes) are limited per client address, IPv6 per /64 (`429` with `Retry-After`); successful joins and
  valid tokens are never limited.
- An invitation works only while its creator may still issue it: removing a member, or demoting an administrator,
  expires the unused invitations they created (a demoted administrator keeps invitations of their own devices), and
  each join checks the creator again.
- A person id that is already known in this crystal cannot join with an ordinary invitation. **A second device of a
  member** joins with a *device invitation*: the member creates one for themselves with a signed-in device
  (`POST /api/v1/team/invitations` with `{"member": "<their uid>"}`), or an administrator creates one for a member
  who lost every device (`amemo team invite --member <uid>`). A device invitation keeps the member's role and expires
  in 24 hours by default. An administrator's device invitation for someone else is written to the access log and
  shows up in that member's own device list.
- A removed member loses access at once: all their tokens are revoked. Their records stay, with their name. The last
  administrator cannot be removed or demoted.

Each device gets its own token (`amt_…`, 256 random bits, shown once; only its hash is stored). A member lists and
revokes their own devices (`GET`/`DELETE /api/v1/team/tokens`); an administrator sees and revokes any. Revocation,
removal and role changes apply to the next request: tokens are checked against the database on every request.

A member's agents use the same token with the header `X-Amemo-Agent: model:<name>` (`/mcp` always runs as a model;
without the header it is `model:member.<member's name>`, a name no other member's model gets). Their batches record
both the model and the member, and stay drafts until a person reviews them. The names `model:amemo-…` (the program)
and `model:member.…` cannot be sent in the header. A reader's token cannot write through HTTP or MCP. Two members
whose agents send the same explicit name (for example `model:claude`) share that agent's task and review claims.

Folders: members move records into existing folders; only an administrator creates, renames or deletes folders,
including by moving a record into a path that does not exist yet.

### What the roles do not protect against

- The token belongs to the person. An agent that holds it can leave out `X-Amemo-Agent` on HTTP and act as the
  person: its writes are then not drafts, and with an administrator's token it reaches administrator routes. Give
  agents a token only on a device you trust with your own access.
- An administrator can create a device invitation for any member and join as that member. This is the recovery path
  for a member who lost every device; it is written to the access log and shows in the member's own device list,
  but the member is not notified.
- Members write to every record. Besides reverting their own batches, a member can edit another member's record or
  queue it for review and refute it; the history keeps every step.
- The person id is not secret. A newcomer can claim the id of a person who is not yet in this crystal: there is no
  proof of possession, and the first to join with an id holds it here.

## Backups

```sh
docker compose -f docker-compose.team.yml exec amemo amemo backup create
docker compose -f docker-compose.team.yml exec amemo amemo backup list
```

Backups go to the `amemo-team-backups` volume; copy them off the server (for example with `docker run --rm -v
amemo-team-backups:/b alpine tar c /b`). A backup contains the whole crystal and the access tables (members,
invitations, device tokens as SHA-256 hashes only, the access log).

**Restoring a backup revokes every device token and expires every unused invitation.** A copy holds the token
hashes of its moment, so a token revoked after the copy was made (a lost laptop, a removed member) would otherwise
come back.

**Members and roles come back as they were when the copy was made**, and the access log of the time after the copy
is gone. A member removed or an administrator demoted after the copy is active again. `amemo backup restore` prints
the members with their roles and the time of the copy: compare them with your own records, run `amemo team remove`
or `amemo team role` for anyone removed or demoted since, and only then create a device invitation for each member
(`amemo team invite --member <uid>`), or an administrator invitation (`amemo team invite --role admin`), and send them
out again.

## Updating

```sh
git pull
docker compose -f docker-compose.team.yml --env-file .env.team build
docker compose -f docker-compose.team.yml exec amemo amemo backup create
docker compose -f docker-compose.team.yml --env-file .env.team up -d --wait
```

The service applies database migrations when it starts. The image does not update itself.

## What is logged

- **The service log** (`docker compose logs amemo`): start-up, warnings, errors, and uvicorn's request lines (method,
  path, status, client address). Tokens, invitation codes and the `Authorization` header are never written to it.
  Request paths of the API carry no secrets: an invitation code travels in the URL fragment (never sent to the
  server) and in the body of `POST /api/v1/join`.
- **The access log** (`access_log` table; `amemo team log`, `GET /api/v1/team/log` for administrators): team init,
  invitations created and deleted (with role or member, never the code), joins and refused joins with the client
  address, token revocations, role changes, removals, refused sign-ins with the client address and the route. Rows
  are never changed. Refusals are summarised: at most one row per client address (IPv6 per /64) and action in ten
  minutes, and at most ten refusal rows a minute in all; each row carries how many refusals were only counted
  before it (`suppressed_before`). Refusal rows older than 30 days, or beyond the newest 20 000, are deleted by the
  service; rows about joins, invitations, tokens, roles and removals are never deleted.
- **Caddy** keeps no access log (no `log` directive in `deploy/team/Caddyfile`); it logs certificate events.
- **The query log** (`AMEMO_QUERY_LOG`, on by default) records explicit searches: the query text without private
  spans, the agent, counts and timing.
````

- [ ] **Step 3: Коммит и CI.** `docs(team): add the team server deployment with Caddy`.

---

## После независимой рецензии безопасности (14 декабря 2026 года)

Рецензия PR #172 нашла 1 высокую, 3 средние и 8 низких находок и 14 правил без падающего теста. Каждая находка
сверена с кодом и исправлена новыми коммитами (без переписывания истории).

| Находка | Что сделано | Тест |
|---|---|---|
| H1 приглашения исключённого или пониженного администратора действуют | `team._expire_issued` при исключении и понижении, `team._issuer_may` при использовании | `test_team.py::test_invitations_of_a_removed_or_demoted_admin_stop_working`, `::test_join_rechecks_the_issuer_even_when_the_invitation_was_not_expired` |
| M1 `model:amemo-…` в `X-Amemo-Agent` — пакет без человека | `access.team_model` на HTTP и `/mcp`: 400 `bad_agent` | `test_team_service.py::test_a_member_cannot_speak_as_the_program_or_another_default_model` |
| M2 порог входа блокирует верный токен | сначала токен, порог — только для неверного; IPv6 — /64 | `::test_failed_sign_ins_do_not_lock_out_a_valid_token`, `::test_limits_key_on_the_forwarded_client_behind_the_trusted_proxy`, `::test_limit_key_groups_ipv6_by_64` |
| M3 журнал отказов растёт без предела | `access.RefusalBook`, миграция 0034, `team.prune_refusals` в уборке службы | `::test_refusals_from_many_addresses_write_a_bounded_number_of_rows`, `::test_refusal_book_counts_what_it_does_not_write`, `::test_old_refusal_rows_are_pruned_but_never_joins_or_roles`, `test_db.py::test_only_refusal_rows_of_the_access_log_are_deleted` |
| L1 участник создаёт папку переносом | `api.record_folder`/`records_folder(may_create=)`, `access.may_create_folders` | `test_team_service.py::test_a_member_does_not_create_folders_by_moving` |
| L2 `amemo remote` уносит токен по переадресации | без переадресаций, `add_unredirected_header` | `test_team_cli.py::test_remote_does_not_follow_a_redirect_with_the_token` |
| L3 одна модель по умолчанию у всех участников | `model:member.<имя>`, пространство закрыто для заголовка | `test_team_service.py::test_default_models_of_two_members_differ_and_keep_their_person` |
| L4 порог приглашений считает удачные входы; перебор `identity_taken` | считаются только отказы, `identity_taken` тоже | `::test_join_refusals_are_limited_per_address_and_successes_are_not` |
| L5 восстановление возвращает исключённых | отчёт восстановления: состав, роли, время копии; CLI предупреждает; документ | `test_team_backup.py` (поле `team`) |
| L6 файл токенов работает 5 с после init | сверка на первом запросе и раз в секунду; остаток — в документе | `test_team_service.py::test_tokens_file_service_asks_for_a_restart_after_team_init` |
| L7 код приглашения в аргументах | `amemo remote add АДРЕС` читает код со стандартного ввода или без эха | `test_team_cli.py::test_amemo_remote_add_list_remove` (код со stdin), `::test_amemo_remote_add_needs_a_code_on_stdin_when_none_is_given` |
| L8 пароль базы из образца, заголовки прокси | пустой пароль в образце (compose не стартует), служба отвергает образцовые пароли, Caddy убирает `Forwarded`/`X-Real-IP`; остальное — в документе | `test_team_settings.py::test_team_mode_refuses_a_sample_database_password_on_the_network`, шаг CI «compose refuses an unset database password» |

Правила без падающего теста (список рецензии) — теперь с тестом:

1. Приглашения исключённого или пониженного администратора — H1 выше.
2. `model:amemo-*` через `X-Amemo-Agent` на HTTP и `/mcp` — M1 выше.
3. Проверка `X-Amemo-Agent` на `/mcp` в режиме команды (`person:…` — 400) — тот же тест M1 (параметр `person:boss`).
4. `person=True` для модели: `POST /team/invitations`, `GET`/`DELETE /team/tokens`, отмена пакета — `::test_person_only_routes_refuse_a_model`.
5. Верный токен не блокируется чужими отказами — M2 выше.
6. Отзыв и исключение действуют на открытую сессию MCP — `::test_revocation_closes_an_open_mcp_session`.
7. Два одновременных входа одним кодом — `test_team.py::test_two_connections_cannot_use_one_code_twice`.
8. Порог по адресу клиента за доверенным прокси — `::test_limits_key_on_the_forwarded_client_behind_the_trusted_proxy`.
9. Слэш на конце, HEAD, OPTIONS, закодированный путь — `::test_path_variants_still_need_the_role`.
10. Участник не создаёт папку переносом — L1 выше.
11. Без строки `meta.team` служба на 0.0.0.0 без `--no-auth` не стартует — `test_team_settings.py::test_service_without_team_mode_refuses_the_network_without_tokens`.
12. `amemo remote` не следует переадресации с токеном — L2 выше.
13. Участник не видит и не удаляет приглашения — `::test_a_member_neither_sees_nor_deletes_invitations`.
14. Страница приглашения убирает код из адреса и истории — `web/src/features/team/JoinPage.test.tsx` (vitest) и сцена ui-review `18-join`.

Чего CI не проверяет: адрес клиента за Docker с userland-proxy и IPv6 на настоящем VPS (M2 — проверка оператора по
`amemo team log`, описана в `docs/team-server.md`); то, что Caddy действительно убирает `Forwarded` и `X-Real-IP`
(L8 — в CI только `docker compose config`, Caddy не запускается); перебор с многих адресов против порога в памяти
одного процесса.

Замечания рецензии «так задумано» (захват личности участника администратором через приглашение устройства, модель без
`X-Amemo-Agent` — это человек, участник может отменить чужую работу через проверку, `uid` без доказательства
владения) кодом не меняются; они описаны в `docs/team-server.md`, раздел «What the roles do not protect against».

