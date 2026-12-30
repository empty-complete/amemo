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

from .. import limits, team
from ..identity import MEMBER_MODEL

NONE, READER, MEMBER, ADMIN, OFF = 0, 1, 2, 3, 99
ROLE = {"reader": READER, "member": MEMBER, "admin": ADMIN}
NAMES = {NONE: "none", READER: "reader", MEMBER: "member", ADMIN: "admin", OFF: "off"}

CATALYST = ("Catalyst is off on a team server: its chat accounts, provider keys, agent runs and maintenance passes "
            "would bill one shared account and keep provider keys on the server (spec decision 3)")
OWNER = ("an owner-only feature of a personal crystal (splits, groups, kind overrides, enrichment review, link "
         "withdrawal): a team server has no owner, and the role table does not give it to anyone")
DEVICE = "drafts, dictation and pages with scripts belong to the device of a local service, not to a team server"
RUNS = ("one-run maintenance credentials exist only while maintenance runs, and maintenance is off on a team server "
        "(link review history belongs to Catalyst)")
LOCAL = ("connecting a cloud crystal, its exchange and the team section of a connected crystal are done by the "
         "member's own amemo, not by the team server")
HOOK = "the plugin hook reads files on the machine of the service: on a team server that is the server's disk"
TAGS = ("renaming a tag rewrites every record that carries it; on a team server that is every member's records, "
        "and it is not offered there")
TIDY = "a text of a cloud crystal is changed with its author's signature, in the editor of a member's own amemo"
AWAY = ("putting records away and bringing them back is done with the records of a person's own crystals: a record of "
        "a cloud crystal is every member's")
PAGES = ("a kind out of the box is the same for every member of a team server: its text and its fields change with "
         "amemo itself")
CLOUD = ("access of apps by a sign-in or a key is a feature of the person's local amemo: a team server is never a "
         "direct entry for them")


@dataclass(frozen=True)
class Rule:
    role: int
    person: bool = False            # только сам человек, без X-Amemo-Agent
    scope: str | None = None        # own_changeset, own_merge, own_merge_record, own_proposal
    why: str | None = None          # у OFF — почему выключено


def _r(role: int, **kw) -> Rule:
    return Rule(role, **kw)


R, M, A = _r(READER), _r(MEMBER), _r(ADMIN, person=True)
PUBLIC = _r(NONE)
CAT, OWN, DEV, RUN = _r(OFF, why=CATALYST), _r(OFF, why=OWNER), _r(OFF, why=DEVICE), _r(OFF, why=RUNS)
LOC = _r(OFF, why=LOCAL)
CLD = _r(OFF, why=CLOUD)
V = "/api/v1"

HTTP: dict[tuple[str, str], Rule] = {
    ("GET", f"{V}/crystals/{{id}}/ontology"): A, ("GET", f"{V}/crystals/{{id}}/ontology/export"): A,
    ("POST", f"{V}/crystals/{{id}}/ontology/preview"): A, ("POST", f"{V}/crystals/{{id}}/ontology/apply"): A,
    # без входа: живость, статика интерфейса, страница и API приглашения
    ("GET", "/health"): PUBLIC, ("GET", "/"): PUBLIC, ("GET", "/ui"): PUBLIC, ("GET", "/ui/{path:path}"): PUBLIC,
    ("GET", "/join"): PUBLIC, ("POST", f"{V}/join"): PUBLIC,
    # что даст приглашение, не тратя код: тот же счётчик отказов, что у POST /join
    ("POST", f"{V}/join/preview"): PUBLIC,
    # читать, искать, карта и история
    ("GET", f"{V}/session"): R, ("GET", f"{V}/search"): R, ("POST", f"{V}/thought-suggestions"): R,
    ("GET", f"{V}/find"): R,
    ("GET", f"{V}/records/counts"): R,
    ("GET", f"{V}/similar"): R, ("GET", f"{V}/crystals"): R, ("GET", f"{V}/folders"): R, ("GET", f"{V}/records"): R,
    ("GET", f"{V}/records/{{ref}}"): R, ("GET", f"{V}/records/{{ref}}/history"): R,
    ("GET", f"{V}/records/{{ref}}/links"): R, ("GET", f"{V}/records/{{ref}}/properties"): R,
    ("GET", f"{V}/records/{{ref}}/replacements"): R,
    # версии записи на сервере: её ревизии и ветки участников — читателю; ответ на предложение (принять, взять
    # целиком, оставить веткой, отозвать) — участнику-человеку; отозвать чужое может только администратор (обработчик)
    ("GET", f"{V}/records/{{ref}}/versions"): R, ("GET", f"{V}/records/{{ref}}/versions/compare"): R,
    ("POST", f"{V}/records/{{ref}}/versions/proposals/{{id}}/preview"): _r(MEMBER, person=True),
    ("POST", f"{V}/records/{{ref}}/versions/proposals/{{id}}"): _r(MEMBER, person=True),
    # a draft merged with the text saved since («Продолжить», simple-9): writes nothing; on a team server for a
    # member who may edit, as in the browser there
    ("POST", f"{V}/records/{{ref}}/versions/draft/preview"): _r(MEMBER, person=True),
    ("GET", f"{V}/entities/{{ref}}/card"): R, ("GET", f"{V}/graph"): R, ("GET", f"{V}/graph/roles"): R,
    ("GET", f"{V}/graph/roles/bridge"): R, ("GET", f"{V}/changes"): R, ("GET", f"{V}/objects"): R,
    ("GET", f"{V}/objects/{{id}}"): R, ("GET", f"{V}/objects/{{id}}/versions/{{n}}/content"): R,
    ("GET", f"{V}/objects/{{id}}/versions/{{n}}/text"): R, ("GET", f"{V}/objects/{{id}}/versions/{{n}}/sheet"): R,
    # картинка по адресу из текста записи: сайт спрашивает сервер, один раз и по нажатию самого человека
    ("POST", f"{V}/pictures"): _r(READER, person=True), ("GET", f"{V}/pictures/{{id}}"): R,
    ("GET", f"{V}/review/queue"): R, ("GET", f"{V}/review/items"): R, ("GET", f"{V}/review/items/{{id}}"): R,
    ("GET", f"{V}/review/stats"): R, ("GET", f"{V}/tasks"): R, ("GET", f"{V}/vocab/{{scheme}}"): R,
    ("GET", f"{V}/tags"): R, ("POST", f"{V}/tags/rename"): _r(OFF, why=TAGS), ("GET", f"{V}/suggest"): R, ("GET", f"{V}/templates"): R, ("GET", f"{V}/base"): R,
    ("GET", f"{V}/openapi.json"): R, ("GET", f"{V}/records/{{ref}}/derived"): R, ("GET", f"{V}/molecules/{{id}}"): R,
    ("GET", f"{V}/records/{{ref}}/kind"): R,
    # «Новое» командного кристалла — читатель (только то, что он и так может открыть); отметку «прочитано» двигает
    # только сам человек: модель (X-Amemo-Agent) — 403
    ("GET", f"{V}/crystals/{{id}}/news"): R, ("POST", f"{V}/crystals/{{id}}/read"): _r(READER, person=True),
    # страница «Новое»: вопросы, адресованные самому человеку, — никогда не модели; отвечает тот, кто пишет
    ("GET", f"{V}/needs"): _r(READER, person=True), ("POST", f"{V}/needs/{{key}}"): _r(MEMBER, person=True),
    ("POST", f"{V}/needs/{{key}}/later"): _r(MEMBER, person=True),
    ("DELETE", f"{V}/needs/{{key}}/later"): _r(MEMBER, person=True),
    ("POST", f"{V}/needs/{{key}}/seen"): _r(MEMBER, person=True),
    ("POST", f"{V}/needs/answers/{{id:uuid}}/undo"): _r(MEMBER, person=True),
    # канал «сейчас» («Сейчас», «Адреса»): поток, посылки и список «кто правит» — только человек; читателю — beat
    ("GET", f"{V}/live"): _r(READER, person=True), ("POST", f"{V}/live"): _r(READER, person=True),
    ("GET", f"{V}/live/editing"): _r(READER, person=True),
    ("GET", f"{V}/live/drafts"): DEV, ("GET", f"{V}/live/drafts/{{ref}}"): DEV,
    ("PUT", f"{V}/live/drafts/{{ref}}"): DEV, ("DELETE", f"{V}/live/drafts/{{ref}}"): DEV,
    # синхронизация: журнал, состояние и файлы командного кристалла — читателю (то же, что /records и /history)
    ("GET", f"{V}/sync/state"): R, ("GET", f"{V}/sync/changes"): R, ("GET", f"{V}/sync/objects/{{digest}}"): R,
    # подборка наружу — чтение; скачивание — только своей (api.bundle_download сверяет владельца-токен)
    ("POST", f"{V}/bundles/export"): R, ("GET", f"{V}/bundles/{{id}}/download"): R,
    ("GET", f"{V}/bundles/{{id}}/report"): R, ("POST", f"{V}/bundles/count"): R,
    # MCP: транспорт — читателю, каждый инструмент — по TOOLS
    ("GET", "/mcp"): R, ("POST", "/mcp"): R, ("DELETE", "/mcp"): R,
    # писать записи и связи, раскладывать по папкам, проверять черновики моделей
    ("POST", f"{V}/submit"): M, ("POST", f"{V}/records/move"): M, ("PATCH", f"{V}/records/{{ref}}/folder"): M,
    ("POST", f"{V}/objects"): M, ("POST", f"{V}/review/items/{{id}}/resolve"): M,
    # отозвать предложенную версию: автор — свою, администратор — любую; только человек (спецификация версий записи)
    ("POST", f"{V}/review/items/{{id}}/withdraw"): _r(MEMBER, person=True, scope="own_proposal"),
    # выключено: совет и отклонение Каталиста (на сервере команды Каталиста нет)
    ("GET", f"{V}/review/batch"): OWN, ("POST", f"{V}/review/batch"): OWN,
    ("POST", f"{V}/review/batch/{{id}}/undo"): OWN, ("POST", f"{V}/review/enqueue"): M,
    ("POST", f"{V}/tasks"): M,
    # синхронизация: новые записи и связи участника — тот же check.submit от его имени, что POST /submit
    ("PUT", f"{V}/sync/objects/{{digest}}"): M, ("POST", f"{V}/sync/push"): M,
    # «Забрать файл» (lit-31): отправитель или администратор (sync_docs.take_back); только человек
    ("DELETE", f"{V}/sync/objects/{{digest}}"): _r(MEMBER, person=True),
    # отменить пакет: участник — свой, администратор — любой
    ("POST", f"{V}/changesets/{{id}}/revert"): _r(MEMBER, person=True, scope="own_changeset"),
    # и вернуть отменённое: только тот, кто отменил (way_back.py)
    ("POST", f"{V}/changesets/{{id:uuid}}/revert/undo"): _r(MEMBER, person=True, scope="own_changeset"),
    # дубликаты (спецификация 2026-12-15-amemo-duplicates-design): видеть похожие и предложенный текст — читателю;
    # объединить и «это разные» — участнику-человеку («писать записи», «проверять черновики»); отменить объединение —
    # как отменить пакет: участник — своё, администратор — любое. Каталист на сервере выключен: сам не объединяет
    ("GET", f"{V}/duplicates/candidates"): R, ("GET", f"{V}/merges/preview"): R, ("GET", f"{V}/duplicates/clear"): R,
    ("POST", f"{V}/duplicates/clear/merge"): _r(MEMBER, person=True),
    ("POST", f"{V}/duplicates/scan"): _r(MEMBER, person=True),
    ("POST", f"{V}/duplicates/distinct/{{id}}/withdraw"): _r(MEMBER, person=True),
    ("POST", f"{V}/merges"): _r(MEMBER, person=True), ("POST", f"{V}/duplicates/distinct"): _r(MEMBER, person=True),
    ("POST", f"{V}/merges/{{id}}/undo"): _r(MEMBER, person=True, scope="own_merge"),
    ("POST", f"{V}/records/{{ref}}/merge/undo"): _r(MEMBER, person=True, scope="own_merge_record"),
    ("POST", f"{V}/records/{{ref}}/tidy"): _r(OFF, why=TIDY),
    ("POST", f"{V}/records/{{ref}}/spoken"): DEV,
    ("POST", f"{V}/records/away"): _r(OFF, why=AWAY), ("POST", f"{V}/records/back"): _r(OFF, why=AWAY),
    # только администратор: виды записей, имя и состав кристаллов, структура папок, импорт, обновления, копии
    ("POST", f"{V}/crystals"): A, ("POST", f"{V}/crystals/defaults"): OWN, ("PATCH", f"{V}/crystals/{{id}}"): A, ("POST", f"{V}/crystals/{{id}}/atoms"): A,
    ("POST", f"{V}/crystals/{{id}}/merge"): A, ("POST", f"{V}/folders"): A,
    # разрешённые и личные виды кристалла (участники получают список с синхронизацией, GET /sync/state)
    ("GET", f"{V}/crystals/{{id}}/kinds"): A, ("PUT", f"{V}/crystals/{{id}}/kinds"): A,
    ("DELETE", f"{V}/folders/{{path:path}}"): A, ("PATCH", f"{V}/folders/{{path:path}}"): A,
    ("PUT", f"{V}/packs/mine/templates/{{code}}"): A, ("DELETE", f"{V}/packs/mine/templates/{{code}}"): A,
    ("PUT", f"{V}/templates/{{code}}/page"): _r(OFF, why=PAGES),
    ("POST", f"{V}/bundles/inspect"): A, ("POST", f"{V}/bundles/import"): A, ("POST", f"{V}/migrations/inspect"): A,
    ("POST", f"{V}/migrations"): A, ("GET", f"{V}/migrations/{{id}}"): A, ("POST", f"{V}/migrations/{{id}}/stop"): A,
    ("GET", f"{V}/updates"): A, ("PUT", f"{V}/updates"): A, ("POST", f"{V}/updates/check"): A,
    ("POST", f"{V}/updates/restart"): A,
    ("POST", f"{V}/updates/install"): A, ("POST", f"{V}/updates/retry"): A, ("GET", f"{V}/backups"): A,
    # команда: свои устройства — любой участник; состав, приглашения и журнал — администратор
    # участник, не администратор, видит и меняет свои строки (http_team._mine, «Кто приглашает»)
    ("GET", f"{V}/team/members"): _r(READER, person=True), ("PATCH", f"{V}/team/members/{{uid}}"): A,
    ("DELETE", f"{V}/team/members/{{uid}}"): A, ("GET", f"{V}/team/invitations"): _r(READER, person=True),
    ("POST", f"{V}/team/invitations"): _r(READER, person=True),
    ("DELETE", f"{V}/team/invitations/{{id}}"): _r(READER, person=True),
    ("GET", f"{V}/team/tokens"): _r(READER, person=True), ("DELETE", f"{V}/team/tokens/{{id}}"): _r(READER, person=True),
    ("POST", f"{V}/team/tokens"): _r(READER, person=True), ("POST", f"{V}/team/tokens/revoke"): _r(READER, person=True),
    ("GET", f"{V}/team/settings"): _r(READER, person=True), ("PUT", f"{V}/team/settings"): A,
    ("POST", f"{V}/team/admit"): A,                       # «Впустить» после восстановления из копии (net-10)
    # страница кристалла, ссылки, соседи и владелец («Кристаллы», net-8): читает любой участник и токен агента;
    # меняет администратор-человек; страница за ссылкой — без входа, под общим пределом
    ("GET", f"{V}/about"): R, ("PUT", f"{V}/about"): A, ("GET", f"{V}/about/links"): A,
    ("POST", f"{V}/about/links"): A, ("DELETE", f"{V}/about/links/{{lid}}"): A, ("PUT", f"{V}/about/owner"): A,
    ("PUT", f"{V}/about/moved"): A, ("GET", f"{V}/about/moved"): PUBLIC,
    ("POST", f"{V}/about/look"): PUBLIC, ("GET", "/about"): PUBLIC,
    # заявки (net-14, amemo/service/http_asks.py): просят без входа, под общим пределом; отвечает администратор
    ("POST", f"{V}/asks"): PUBLIC, ("POST", f"{V}/asks/look"): PUBLIC, ("POST", f"{V}/asks/withdraw"): PUBLIC,
    ("GET", f"{V}/team/asks"): A, ("POST", f"{V}/team/asks/{{aid}}"): A,
    ("GET", f"{V}/neighbours"): _r(READER, person=True), ("POST", f"{V}/neighbours"): A,
    ("DELETE", f"{V}/neighbours/{{nid}}"): A,
    ("GET", f"{V}/team/log"): A, ("GET", f"{V}/team/authors"): A, ("PUT", f"{V}/team/me"): _r(READER, person=True),
    # ключи людей (net-6): свои id и компьютеры — сам человек любой роли, токеном человека; «Новые id» — администратор
    ("GET", f"{V}/sync/keys"): _r(READER, person=True), ("PUT", f"{V}/sync/keys"): _r(READER, person=True),
    # визитки (net-12, amemo/service/http_people.py): список и своя визитка — человеку, не агенту
    ("GET", f"{V}/people/cards"): _r(READER, person=True), ("PUT", f"{V}/people/cards"): _r(READER, person=True),
    ("DELETE", f"{V}/people/cards/me"): _r(READER, person=True),
    ("DELETE", f"{V}/team/people/{{id}}"): A, ("PUT", f"{V}/team/people/{{id}}"): A,
    ("GET", f"{V}/team/people"): A, ("PUT", f"{V}/team/people"): A,
    ("GET", f"{V}/team/ids"): A, ("POST", f"{V}/team/ids/{{uid}}"): A,
    # выключено: Каталист и обслуживание
    ("POST", f"{V}/catalyst/revision/preview"): CAT, ("GET", f"{V}/catalyst/reports"): CAT,
    ("GET", f"{V}/catalyst/reports/{{id:uuid}}"): CAT, ("DELETE", f"{V}/catalyst/reports/{{id:uuid}}"): CAT,
    ("POST", f"{V}/catalyst/reports/{{id:uuid}}/declined"): CAT,
    ("POST", f"{V}/catalyst/research/offers"): CAT, ("POST", f"{V}/catalyst/research/decisions"): CAT,
    ("GET", f"{V}/catalyst/research/browser"): CAT, ("PUT", f"{V}/catalyst/research/browser"): CAT,
    ("GET", f"{V}/documents/{{id:uuid}}/graph"): OWN,
    ("GET", f"{V}/documents"): OWN, ("GET", f"{V}/documents/{{id:uuid}}"): OWN,
    # документы и их карточки (lit-15): только человек своей службы
    ("GET", f"{V}/documents/types"): OWN, ("GET", f"{V}/documents/{{id:uuid}}/proposals"): OWN,
    **{("POST", f"{V}/documents/{end}"): OWN for end in ("proposals/accept", "proposals/decline", "status", "cards",
                                                         "remove", "restore")},
    # забота о документах (a20): строки со счётом и их работы; на сервере команды нет
    ("GET", f"{V}/documents/care"): OWN, ("GET", f"{V}/documents/care/jobs"): OWN,
    **{("POST", f"{V}/documents/care/{end}"): OWN for end in ("look", "find", "keep", "cards", "scans", "extra")},
    # «Добавить» и «Для агентов» (lit-6): путь или билет окна — только человек своей службы; на сервере команды нет
    ("POST", f"{V}/documents/add"): OWN, ("PUT", f"{V}/objects/{{id}}/agents"): OWN,
    # работы со счётом (lit-7): папка документов и другие; на сервере команды нет
    ("GET", f"{V}/documents/jobs"): OWN, ("POST", f"{V}/documents/jobs/{{id:uuid}}/stop"): OWN,
    ("POST", f"{V}/documents/jobs/{{id:uuid}}/continue"): OWN, ("POST", f"{V}/documents/jobs/{{id:uuid}}/undo"): OWN,
    # файлы без пути (lit-8): «Указать папку», «Сохранить», «Удалить»; на сервере команды нет
    ("POST", f"{V}/documents/find"): OWN, ("POST", f"{V}/documents/find/apply"): OWN,
    ("GET", f"{V}/documents/held"): OWN,
    ("GET", f"{V}/documents/requests"): OWN, ("POST", f"{V}/documents/requests/{{id:uuid}}/accept"): OWN,
    ("POST", f"{V}/documents/requests/{{id:uuid}}/decline"): OWN,
    ("POST", f"{V}/documents/held/save"): OWN, ("DELETE", f"{V}/documents/held/{{digest}}"): OWN,
    # список литературы (литература 8.4): вещь своего amemo, на сервере команды литература выключена
    ("POST", f"{V}/references/list"): LOC, ("GET", f"{V}/references/styles"): LOC,
    ("GET", f"{V}/references/list/{{id:uuid}}"): LOC,
    # текст страниц (lit-11): «Забыть текст», «Забыть лишний», размер, окружение цитаты
    ("POST", f"{V}/objects/{{id}}/forget-text"): OWN, ("GET", f"{V}/objects/{{id}}/around"): OWN,
    ("GET", f"{V}/documents/text"): OWN, ("POST", f"{V}/documents/text/forget-unused"): OWN,
    # файл переехал или изменился (lit-9): «Указать», «Проверить файлы»
    ("POST", f"{V}/objects/{{id}}/versions/{{n}}/place"): OWN, ("POST", f"{V}/documents/check"): OWN,
    # копии по нажатию (lit-10a): «Хранить копию», «Убрать копию», «Убрать копии»
    ("POST", f"{V}/objects/{{id}}/versions/{{n}}/copy"): OWN, ("DELETE", f"{V}/objects/{{id}}/versions/{{n}}/copy"): OWN,
    ("POST", f"{V}/documents/copies/remove"): OWN,
    # файл облачного кристалла (lit-31): «Открыть» берёт байты в кэш просмотра; «Убрать» и «Оставить» копию
    ("POST", f"{V}/objects/{{id}}/versions/{{n}}/view"): OWN, ("POST", f"{V}/objects/{{id}}/taken"): OWN,
    # копии в настройках и бэкап с файлами (lit-10b): счёт, «Убрать копии», «Сделать бэкап» с экрана
    ("GET", f"{V}/documents/copies"): OWN, ("GET", f"{V}/documents/copies/preview"): OWN,
    ("GET", f"{V}/backups/outside"): OWN, ("POST", f"{V}/backups/snapshot"): OWN,
    # автобэкап (a20): папка этого компьютера; на сервере команды нет
    ("GET", f"{V}/autobackup"): OWN, ("PUT", f"{V}/autobackup"): OWN, ("POST", f"{V}/autobackup/run"): OWN,
    **{("POST", f"{V}/documents/{end}"): OWN for end in ("lookup", "lookup/apply", "retractions/check")},
    ("POST", f"{V}/documents/fill"): OWN,
    # таблица «Стили» (литература 8.7): своя вещь этого компьютера, на сервере команды нет
    ("GET", f"{V}/references/styles/find"): LOC, ("POST", f"{V}/references/styles"): LOC,
    ("POST", f"{V}/references/styles/fetch"): LOC, ("POST", f"{V}/references/styles/restore"): LOC,
    # экспорт карточек (литература 8.1): файлы и пути этого компьютера, на сервере команды нет
    ("POST", f"{V}/references/export"): LOC, ("GET", f"{V}/references/files"): LOC,
    ("POST", f"{V}/references/files"): LOC, ("DELETE", f"{V}/references/files/{{id:uuid}}"): LOC,
    ("POST", f"{V}/references/files/{{id:uuid}}/refresh"): LOC,
    ("POST", f"{V}/references/import/inspect"): LOC, ("POST", f"{V}/references/import"): LOC,
    ("POST", f"{V}/references/import/{{id:uuid}}/undo"): LOC, ("POST", f"{V}/references/import/{{id:uuid}}/files"): LOC,
    ("POST", f"{V}/references/styles/{{id}}/use"): LOC,
    ("DELETE", f"{V}/references/styles/{{id}}"): LOC, ("POST", f"{V}/references/styles/{{id}}/undo"): LOC,
    ("GET", f"{V}/documents/{{id:uuid}}/atoms"): OWN, ("GET", f"{V}/documents/{{id:uuid}}/revisions/{{revision:uuid}}/candidates"): OWN,
    **{("POST", f"{V}/documents/{{id:uuid}}/{end}"): OWN for end in ("versions", "attachments", "preference", "open", "reveal",
                                                                      "parts", "files")},
    # «Перепроверить» and the questions of Catalyst at a record (http_notes): notes ask him nothing on a server
    ("POST", f"{V}/records/{{ref}}/marks"): CAT, ("DELETE", f"{V}/records/{{ref}}/marks/{{id:uuid}}"): CAT,
    ("POST", f"{V}/records/{{ref}}/person"): CAT, ("POST", f"{V}/marks/{{id:uuid}}/answer"): CAT,
    ("POST", f"{V}/catalyst/dialogue"): CAT, ("POST", f"{V}/catalyst/dialogue/context"): CAT,
    ("POST", f"{V}/catalyst/dialogue/preview"): CAT, ("GET", f"{V}/catalyst/dialogue/mentions"): CAT,
    ("GET", f"{V}/catalyst/dialogue/badge"): CAT,
    ("GET", f"{V}/catalyst/dialogue/threads/{{thread:uuid}}"): CAT,
    ("POST", f"{V}/catalyst/dialogue/threads/{{thread:uuid}}"): CAT,
    ("POST", f"{V}/catalyst/dialogue/{{job:uuid}}/again"): CAT,
    ("POST", f"{V}/catalyst/dialogue/{{job:uuid}}/proposal"): CAT,
    ("POST", f"{V}/catalyst/dialogue/{{job:uuid}}/confirm"): CAT,
    ("GET", f"{V}/catalyst/team"): CAT, ("POST", f"{V}/catalyst/team/preview"): CAT,
    ("POST", f"{V}/catalyst/team/apply"): CAT, ("POST", f"{V}/catalyst/team/compare"): CAT,
    ("GET", f"{V}/catalyst/team/github"): CAT,
    ("GET", f"{V}/catalyst/done"): CAT, ("POST", f"{V}/catalyst/done/seen"): CAT,
    ("POST", f"{V}/catalyst/done/undo"): CAT,
    ("GET", f"{V}/catalyst/jobs"): CAT, ("POST", f"{V}/catalyst/jobs"): CAT,
    ("GET", f"{V}/catalyst/jobs/{{id:uuid}}"): CAT, ("POST", f"{V}/catalyst/jobs/{{id:uuid}}/actions"): CAT,
    ("GET", f"{V}/catalyst/settings"): CAT, ("PUT", f"{V}/catalyst/settings"): CAT,
    ("GET", f"{V}/catalyst/usage"): CAT, ("DELETE", f"{V}/catalyst/usage"): CAT,
    ("GET", f"{V}/catalyst/notices"): CAT, ("POST", f"{V}/catalyst/notices/{{id:uuid}}"): CAT,
    ("GET", f"{V}/catalyst/consent"): CAT, ("GET", f"{V}/catalyst/memory"): CAT, ("PUT", f"{V}/catalyst/memory"): CAT, ("POST", f"{V}/catalyst/memory"): CAT,
    ("POST", f"{V}/catalyst/memory/{{atom:uuid}}"): CAT,
    ("GET", f"{V}/catalyst/destinations"): CAT, ("PUT", f"{V}/catalyst/destinations"): CAT,
    ("GET", f"{V}/chat/agents"): CAT, ("PUT", f"{V}/chat/agents"): CAT, ("GET", f"{V}/chat/providers"): CAT,
    ("GET", f"{V}/chat/own-model"): CAT, ("PUT", f"{V}/chat/own-model"): CAT,
    ("DELETE", f"{V}/chat/own-model"): CAT, ("POST", f"{V}/chat/own-model/check"): CAT,
    ("POST", f"{V}/chat/files"): CAT, ("GET", f"{V}/chat/files/{{id:uuid}}"): CAT,
    ("DELETE", f"{V}/chat/files/{{id:uuid}}"): CAT,
    ("GET", f"{V}/chat/usage"): CAT,
    ("GET", f"{V}/chat/providers/{{provider}}/models"): CAT, ("POST", f"{V}/chat/providers/{{provider}}/accounts"): CAT,
    ("PUT", f"{V}/chat/providers/{{provider}}/accounts"): CAT,
    ("DELETE", f"{V}/chat/providers/{{provider}}/accounts/{{account}}"): CAT,
    ("POST", f"{V}/chat/providers/{{provider}}/login"): CAT, ("GET", f"{V}/chat/conversations/{{slot}}"): CAT,
    ("POST", f"{V}/chat/conversations/{{slot}}"): CAT, ("POST", f"{V}/chat/conversations/{{slot}}/stop"): CAT,
    ("GET", f"{V}/chat/threads/{{slot}}"): CAT,
    ("PATCH", f"{V}/chat/threads/{{slot}}/{{thread_id}}"): CAT,
    ("DELETE", f"{V}/chat/threads/{{slot}}/{{thread_id}}"): CAT, ("GET", f"{V}/chat/starters"): CAT,
    ("POST", f"{V}/chat/threads/{{slot}}/{{thread_id}}/followups"): CAT,
    ("POST", f"{V}/chat/conversations/{{slot}}/turns/{{turn_id:uuid}}/apply"): CAT,
    ("GET", f"{V}/chat/conversations/{{slot}}/turns/{{turn_id:uuid}}/events"): CAT,
    ("POST", f"{V}/chat/conversations/{{slot}}/turns/{{turn_id:uuid}}/note"): CAT,
    ("PATCH", f"{V}/chat/conversations/{{slot}}/turns/{{turn_id:uuid}}/note"): CAT,
    ("GET", f"{V}/catalyst/policy"): CAT, ("PUT", f"{V}/catalyst/policy"): CAT,
    ("GET", f"{V}/rights"): CAT, ("PUT", f"{V}/rights"): CAT,
    ("GET", f"{V}/rights/agents"): CAT, ("GET", f"{V}/rights/crystals/{{id}}"): CAT,
    ("GET", f"{V}/rights/notice"): CAT, ("POST", f"{V}/rights/notice"): CAT,
    ("GET", f"{V}/maintenance"): CAT, ("PUT", f"{V}/maintenance"): CAT, ("POST", f"{V}/maintenance/run"): CAT,
    ("POST", f"{V}/maintenance/stop"): CAT, ("POST", f"{V}/records/{{ref}}/compare"): CAT,
    ("GET", f"{V}/maintenance/lessons"): CAT, ("DELETE", f"{V}/maintenance/lessons/{{id}}"): CAT,
    ("GET", f"{V}/maintenance/notes"): CAT, ("POST", f"{V}/maintenance/notes/{{ref}}/move"): CAT,
    ("POST", f"{V}/maintenance/notes/{{ref}}/keep"): CAT,
    ("GET", f"{V}/maintenance/progress"): CAT,
    ("GET", f"{V}/maintenance/passes"): CAT,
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
    ("POST", f"{V}/drafts/deliver"): DEV,
    # страница со скриптами из записи и слово приложения для Windows (http_run): только окно человека своей службы
    ("POST", f"{V}/run"): DEV, ("GET", "/run/{ticket}"): DEV, ("GET", f"{V}/desktop/word"): DEV,
    ("GET", f"{V}/speech"): DEV, ("PUT", f"{V}/speech"): DEV, ("POST", f"{V}/speech/models"): DEV,
    ("POST", f"{V}/speech/models/check"): DEV, ("POST", f"{V}/speech/models/cancel"): DEV,
    ("POST", f"{V}/speech/models/remove"): DEV, ("POST", f"{V}/speech/transcribe"): DEV,
    ("POST", f"{V}/speech/warm"): DEV,
    # выключено: программы этой машины и их подключение к amemo (amemo/service/http_connections.py)
    ("GET", f"{V}/connections"): DEV, ("POST", f"{V}/connections/connect"): DEV,
    ("POST", f"{V}/connections/check"): DEV, ("POST", f"{V}/connections/wizard"): DEV,
    ("POST", f"{V}/connections/disconnect"): DEV, ("POST", f"{V}/connections/look"): DEV,
    # выключено: синхронизация и публикация подключённого кристалла — действия устройства участника
    ("POST", f"{V}/crystals/{{id}}/sync"): DEV, ("POST", f"{V}/crystals/{{id}}/publish"): DEV,
    ("DELETE", f"{V}/crystals/{{id}}/files/{{digest}}"): DEV,
    # выключено: подключение командного кристалла, что будет при выключении и отключении, состояние записей копии,
    # предпросмотр публикации и раздел «Команда» подключённого кристалла — всё это делает amemo участника
    ("POST", f"{V}/remotes/preview"): LOC, ("POST", f"{V}/remotes"): LOC, ("POST", f"{V}/remotes/finish"): LOC,
    ("GET", f"{V}/asks"): LOC, ("DELETE", f"{V}/asks/{{aid}}"): LOC, ("POST", f"{V}/asks/{{aid}}/connect"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/asks"): LOC, ("POST", f"{V}/crystals/{{id}}/team/asks/{{aid}}"): LOC,
    ("POST", f"{V}/remotes/key"): LOC, ("POST", f"{V}/crystals/{{id}}/remote/key"): LOC,
    ("POST", f"{V}/crystals/{{id}}/team/admit"): LOC,
    ("POST", f"{V}/remotes/pair"): LOC, ("POST", f"{V}/identity/computers/link"): LOC, ("DELETE", f"{V}/crystals/{{id}}/remote"): LOC,
    ("GET", f"{V}/crystals/{{id}}/sync/plan"): LOC, ("GET", f"{V}/crystals/{{id}}/sync/records"): LOC,
    ("POST", f"{V}/crystals/{{id}}/publish/preview"): LOC, ("POST", f"{V}/records/{{ref}}/personal-copy"): LOC,
    # версии одной записи (спецификация 2026-12-23-amemo-record-versions-design): свою версию ведёт, обновляет,
    # объединяет, отправляет и отменяет amemo участника — на сервере команды этих путей нет
    **{("POST", f"{V}/records/{{ref}}/versions/{end}"): LOC
       for end in ("merge/preview", "merge", "take", "keep", "own", "send/preview", "send", "different", "one")},
    ("POST", f"{V}/versions/undo"): LOC, ("GET", f"{V}/crystals/{{id}}/versions"): LOC,
    ("POST", f"{V}/crystals/{{id}}/versions"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/members"): LOC, ("PATCH", f"{V}/crystals/{{id}}/team/members/{{uid}}"): LOC,
    ("DELETE", f"{V}/crystals/{{id}}/team/members/{{uid}}"): LOC, ("GET", f"{V}/crystals/{{id}}/team/invitations"): LOC,
    ("POST", f"{V}/crystals/{{id}}/team/invitations"): LOC,
    ("DELETE", f"{V}/crystals/{{id}}/team/invitations/{{iid}}"): LOC, ("GET", f"{V}/crystals/{{id}}/team/tokens"): LOC,
    ("DELETE", f"{V}/crystals/{{id}}/team/tokens/{{tid}}"): LOC, ("GET", f"{V}/crystals/{{id}}/team/log"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/authors"): LOC, ("PUT", f"{V}/crystals/{{id}}/team/me"): LOC,
    ("POST", f"{V}/crystals/{{id}}/team/tokens"): LOC, ("POST", f"{V}/crystals/{{id}}/team/tokens/revoke"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/settings"): LOC, ("PUT", f"{V}/crystals/{{id}}/team/settings"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/ids"): LOC, ("POST", f"{V}/crystals/{{id}}/team/ids/{{uid}}"): LOC,
    ("GET", f"{V}/crystals/{{id}}/about"): LOC, ("PUT", f"{V}/crystals/{{id}}/about"): LOC,
    ("GET", f"{V}/crystals/{{id}}/about/links"): LOC, ("POST", f"{V}/crystals/{{id}}/about/links"): LOC,
    ("DELETE", f"{V}/crystals/{{id}}/about/links/{{lid}}"): LOC, ("PUT", f"{V}/crystals/{{id}}/about/owner"): LOC,
    ("GET", f"{V}/crystals/{{id}}/about/owner"): LOC, ("POST", f"{V}/crystals/{{id}}/about/owner"): LOC,
    ("POST", f"{V}/crystals/{{id}}/about/moved"): LOC, ("POST", f"{V}/crystals/{{id}}/moved"): LOC,
    ("POST", f"{V}/crystals/{{id}}/neighbours"): LOC, ("DELETE", f"{V}/crystals/{{id}}/neighbours/{{nid}}"): LOC,
    ("POST", f"{V}/crystals/{{id}}/neighbours/{{nid}}/look"): LOC,
    # «кратко» (net-9, amemo/service/http_far.py): a crystal kept without its copy, read by a person's click
    ("GET", f"{V}/crystals/{{id}}/far/records"): LOC, ("GET", f"{V}/crystals/{{id}}/far/records/{{wire}}"): LOC,
    ("POST", f"{V}/crystals/{{id}}/far/records/{{wire}}/own"): LOC, ("GET", f"{V}/crystals/{{id}}/far/recent"): LOC,
    ("GET", f"{V}/crystals/{{id}}/far/objects/{{digest}}"): LOC, ("GET", f"{V}/search/far"): LOC,
    ("POST", f"{V}/search/far"): LOC,
    ("DELETE", f"{V}/crystals/{{id}}/team/people/{{card}}"): LOC,
    ("PUT", f"{V}/crystals/{{id}}/team/people/{{card}}"): LOC,
    # выключено: подтверждение привязки проекта — дело человека своего устройства, в его приложении
    ("GET", f"{V}/projects"): DEV, ("POST", f"{V}/projects/decide"): DEV, ("POST", f"{V}/projects/bind"): DEV,
    ("POST", f"{V}/projects/unbind"): DEV,
    # выключено: человек своей службы — его имя и uid (на сервере команды их ведут приглашения)
    ("GET", f"{V}/identity"): DEV, ("PATCH", f"{V}/identity"): DEV, ("POST", f"{V}/identity/adopt"): DEV,
    # личный ключ (net-5, amemo/service/http_identity.py): секрет есть только в своём amemo — на сервере этих путей нет
    **{("POST", f"{V}/identity/{end}"): LOC
       for end in ("window", "make", "id", "save", "saved", "words", "words/check", "enter", "new",
                   "computers/{key}/mine", "computers/{key}/revoke")},
    # «Люди» (net-4, amemo/service/http_people.py): решения человека о других живут только в своём amemo
    ("GET", f"{V}/people"): LOC, ("GET", f"{V}/people/{{who}}"): LOC, ("PATCH", f"{V}/people/{{who}}"): LOC,
    ("DELETE", f"{V}/people/{{who}}"): LOC, ("POST", f"{V}/people/{{who}}/return"): LOC,
    ("POST", f"{V}/people/{{who}}/one"): LOC, ("DELETE", f"{V}/people/{{who}}/one"): LOC,
    ("POST", f"{V}/people/{{who}}/apart"): LOC,
    # своя визитка (net-12): черновик, подпись, «Показать», «Убрать»
    ("GET", f"{V}/people/me"): LOC, ("PUT", f"{V}/people/me"): LOC, ("POST", f"{V}/people/me/show"): LOC,
    ("POST", f"{V}/people/me/sign"): LOC, ("POST", f"{V}/people/me/step"): LOC,
    ("POST", f"{V}/people/me/remove"): LOC, ("POST", f"{V}/people/me/deny"): LOC,
    ("DELETE", f"{V}/people/me/former"): LOC, ("DELETE", f"{V}/people/me/before"): LOC,
    ("POST", f"{V}/people/clear"): LOC, ("PUT", f"{V}/people/settings"): LOC,
    ("GET", f"{V}/crystals/{{id}}/team/people"): LOC, ("PUT", f"{V}/crystals/{{id}}/team/people"): LOC,
    # выключено: папка документов, смысловой поиск и распознавание сканов — настройки установки своего устройства
    # Zotero по желанию (литература 9, lit-34a): Zotero этого компьютера, на сервере команды выключено
    ("GET", f"{V}/zotero"): OWN, ("PUT", f"{V}/zotero"): OWN, ("GET", f"{V}/zotero/collections"): OWN,
    ("POST", f"{V}/zotero/pick"): OWN, ("POST", f"{V}/zotero/read"): OWN,
    ("POST", f"{V}/zotero/read-files"): OWN, ("POST", f"{V}/zotero/read-file"): OWN,
    ("POST", f"{V}/zotero/send/preview"): OWN,
    ("POST", f"{V}/zotero/send"): OWN, ("POST", f"{V}/zotero/send/files"): OWN,
    # выделения (литература 9.5, lit-36): выбор человека его amemo, инструментам программ не отдаются
    ("GET", f"{V}/documents/{{id:uuid}}/highlights"): OWN, ("POST", f"{V}/highlights/{{id}}/record"): OWN,
    ("GET", f"{V}/settings/documents"): DEV, ("PUT", f"{V}/settings/documents"): DEV,
    ("POST", f"{V}/settings/documents/model"): DEV,
    # доступ из облачных чатов (http_cloud): только у личной службы
    **{key: CLD for key in (
        ("GET", "/.well-known/oauth-protected-resource"), ("GET", "/.well-known/oauth-protected-resource/mcp"),
        ("GET", "/.well-known/oauth-authorization-server"), ("GET", "/oauth/instance"), ("POST", "/oauth/register"),
        ("GET", "/oauth/authorize"), ("GET", "/oauth/authorize/wait"), ("POST", "/oauth/authorize/wait"),
        ("POST", "/oauth/token"), ("POST", f"{V}/cloud-access/window"),
        ("POST", "/oauth/revoke"), ("GET", f"{V}/cloud-access"), ("POST", f"{V}/cloud-access/start"),
        ("POST", f"{V}/cloud-access/stop"), ("PUT", f"{V}/cloud-access/address"), ("POST", f"{V}/cloud-access/check"),
        ("GET", f"{V}/cloud-access/requests"), ("POST", f"{V}/cloud-access/requests/{{id}}"),
        ("GET", f"{V}/cloud-access/grants"),
        ("DELETE", f"{V}/cloud-access/grants/{{id}}"), ("POST", f"{V}/cloud-access/keys"),
        ("POST", f"{V}/cloud-access/keys/check"))},
}

# Что интерфейс прячет на сервере команды: имя возможности → маршрут таблицы HTTP, который её даёт. Session.off — те
# возможности, в которых таблица отказывает вошедшему (decide); интерфейс не показывает их вовсе, а не падает по
# нажатию. Тест сверяет, что каждый маршрут здесь есть в HTTP.
FEATURES: dict[str, tuple[str, str]] = {
    "catalyst": ("GET", f"{V}/chat/agents"), "maintenance": ("GET", f"{V}/maintenance"),
    "drafts": ("GET", f"{V}/drafts"), "speech": ("GET", f"{V}/speech"), "link_review": ("GET", f"{V}/link-proposals"),
    "link_withdraw": ("POST", f"{V}/links/{{id}}/withdraw"), "split": ("POST", f"{V}/records/{{ref}}/split"),
    "molecules": ("POST", f"{V}/molecules"), "kind_override": ("PUT", f"{V}/records/{{ref}}/kind"),
    "enrichment": ("GET", f"{V}/enrichment/proposals"), "write": ("POST", f"{V}/submit"),
    "upload": ("POST", f"{V}/objects"), "review": ("POST", f"{V}/review/items/{{id}}/resolve"),
    "folders_move": ("PATCH", f"{V}/records/{{ref}}/folder"), "folders_edit": ("POST", f"{V}/folders"),
    "crystals_edit": ("POST", f"{V}/crystals"), "crystals_move": ("POST", f"{V}/crystals/{{id}}/atoms"),
    "kinds_edit": ("PUT", f"{V}/packs/mine/templates/{{code}}"), "bundles_import": ("POST", f"{V}/bundles/import"),
    "migrations": ("POST", f"{V}/migrations"), "updates": ("GET", f"{V}/updates"), "backups": ("GET", f"{V}/backups"),
    "team_admin": ("PATCH", f"{V}/team/members/{{uid}}"),   # GET members — и участнику: свои приглашённые
    "team_log": ("GET", f"{V}/team/log"),
    "remotes": ("POST", f"{V}/remotes"), "sync": ("POST", f"{V}/crystals/{{id}}/sync"),
    "publish": ("POST", f"{V}/crystals/{{id}}/publish"), "documents": ("GET", f"{V}/settings/documents"),
    "live": ("GET", f"{V}/live"),
}


def off_features(principal: team.Principal | None, *, model: bool) -> list[str]:
    """Возможности (FEATURES), в которых таблица ролей отказывает этому входу на сервере команды — по алфавиту."""
    return sorted(name for name, key in FEATURES.items()
                  if decide(HTTP.get(key), principal, model=model, what=name) is not None)

TOOLS: dict[str, Rule] = {
    "amemo_references": LOC,        # список литературы: литература — вещь своего amemo (литература 8.4)
    "amemo_document": LOC,          # карточка и текст документа (литература 11.1): только своему amemo
    **{name: R for name in ("amemo_search", "amemo_similar", "amemo_timeline", "amemo_get", "amemo_card",
                            "amemo_browse", "amemo_explore", "amemo_explorer_view", "amemo_graph_roles",
                            "amemo_graph_bridge", "amemo_vocab", "amemo_object_status", "amemo_tasks",
                            "amemo_news")},
    **{name: M for name in ("amemo_submit", "amemo_helpful", "amemo_move", "amemo_mark_object",
                            "amemo_review_claim", "amemo_review_release", "amemo_review_resolve",
                            "amemo_task_claim", "amemo_task_release", "amemo_task_done", "amemo_task_cancel")},
    **{name: RUN for name in ("amemo_link_propose", "amemo_link_review_claim", "amemo_link_review_resolve",
                              "amemo_link_review_release", "amemo_link_changes")},
    **{name: CAT for name in ("amemo_enrich_propose", "amemo_enrich_queue", "amemo_enrich_review",
                              "amemo_keeper_note", "amemo_duplicate_propose", "amemo_keeper_lesson",
                              "amemo_verify_queue", "amemo_verify_record", "amemo_verify_portion")},
    "amemo_hook": _r(OFF, why=HOOK),
}


@dataclass(frozen=True)
class Refusal:
    status: int
    code: str
    detail: str
    reason: str | None = None       # расширение reason ответа

    @property
    def extra(self) -> dict:
        return {"reason": self.reason} if self.reason else {}


def _by_role(detail: str) -> Refusal:
    """Отказ человеку: мала роль или дело чужое. Код тот же, что у «это делает человек, а не модель», — forbidden, его
    знают программы 0.1.0a19; отличает их reason, и по нему экран выбирает слова."""
    return Refusal(403, "forbidden", detail, reason="role")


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
        return _by_role(f"{what} needs the role {NAMES[rule.role]}; your role is {principal.role}")
    if rule.person and model:
        return Refusal(403, "forbidden", f"{what} is done by the person, not by a model (X-Amemo-Agent)")
    return None


# Приложение с выданным доступом (вход OAuth или ключ доступа, amemo/oauth.py): явный список — только инструменты, чей
# ответ фильтрует amemo/cloud_scope.py по кристаллам выдачи. Запись — только своих заметок (submit, helpful, move).
# Никогда: очередь проверки (review_*), приём файла (mark_object), задачи и статус объектов (это файлы папки документов
# этого компьютера, у облачного чата её нет), прогоны обслуживания, Каталист, хук и всё, чего нет в списке.
CLOUD_READ, CLOUD_WRITE = "read", "write"
CLOUD_TOOLS: dict[str, str] = {
    **{name: CLOUD_READ for name in ("amemo_search", "amemo_similar", "amemo_timeline", "amemo_get", "amemo_card",
                                     "amemo_browse", "amemo_explore", "amemo_explorer_view", "amemo_graph_roles",
                                     "amemo_graph_bridge", "amemo_vocab", "amemo_news")},
    **{name: CLOUD_WRITE for name in ("amemo_submit", "amemo_helpful", "amemo_move")},
}


# Каждый инструмент, ресурс и подсказка сервера MCP — с записанным решением для облачного чата: в CLOUD_TOOLS
# (или CLOUD_RESOURCES — статичные ресурсы без данных кристалла) либо здесь. tests/test_cloud_access.py сверяет
# с тем, что сервер объявляет, — новый инструмент без решения роняет тест.
CLOUD_NEVER = frozenset({
    "amemo_duplicate_propose", "amemo_enrich_propose", "amemo_enrich_queue", "amemo_enrich_review", "amemo_hook",
    "amemo_keeper_lesson", "amemo_keeper_note", "amemo_link_changes", "amemo_link_propose",
    "amemo_link_review_claim", "amemo_link_review_release", "amemo_link_review_resolve", "amemo_mark_object",
    "amemo_object_status", "amemo_references", "amemo_review_claim", "amemo_review_release",
    "amemo_document",
    "amemo_review_resolve", "amemo_task_cancel", "amemo_task_claim", "amemo_task_done", "amemo_task_release",
    "amemo_tasks", "amemo_verify_queue", "amemo_verify_record", "amemo_verify_portion",
})
# closed to cloud chats, but limited by the visible crystals themselves (visibility.sql): a local session keeps them
# when another crystal is closed to it (programs-6). The hook too, else one closed crystal would silence the plugin in
# every session; the status of a document and the tasks name only files a visible record cites or none does; an item
# of the review is given only for a record the program may write. What is in CLOUD_NEVER and not here is refused while
# a crystal is closed: amemo_references, whose queries do not know the crystals
CLOUD_NEVER_VISIBLE = frozenset({
    "amemo_document", "amemo_hook", "amemo_mark_object", "amemo_object_status", "amemo_review_claim",
    "amemo_review_release", "amemo_review_resolve", "amemo_task_cancel", "amemo_task_claim", "amemo_task_done",
    "amemo_task_release", "amemo_tasks",
})
# the routes of the HTTP API whose queries know the crystals and the hidden records (visibility), as the tools above do:
# a program with a closed crystal keeps them. Any other route answers a program only while every crystal is open to it
# (programs.refusal): what is not listed is closed, not open
PROGRAM_HTTP: frozenset[tuple[str, str]] = frozenset({
    *(("GET", f"{V}/{path}") for path in (
        "session", "updates", "base", "crystals", "crystals/{id}/news", "folders", "find", "search", "similar",
        "suggest", "records", "records/counts", "records/{ref}", "records/{ref}/history", "records/{ref}/links",
        "records/{ref}/properties", "records/{ref}/replacements", "entities/{ref}/card", "graph", "graph/roles",
        "graph/roles/bridge", "changes", "tags", "vocab/{scheme}", "templates", "objects", "objects/{id}",
        "objects/{id}/versions/{n}/content", "objects/{id}/versions/{n}/text", "objects/{id}/versions/{n}/sheet",
        "review/items", "review/items/{id}", "review/stats", "duplicates/candidates", "tasks")),
    *(("POST", f"{V}/{path}") for path in (
        "submit", "thought-suggestions", "records/move", "objects", "review/items/{id}/resolve", "tasks")),
    ("PATCH", f"{V}/records/{{ref}}/folder"),
})
CLOUD_RESOURCES = frozenset({"ui://amemo/atom-explorer-v2.html", "ui://amemo/atom-explorer-v1.html"})
# навыки (skill://ИМЯ/SKILL.md) и команды (подсказки MCP) — тексты из пакета amemo, без данных кристалла: облачному
# чату они отдаются как есть. tests/test_cloud_access.py сверяет, что каждый объявленный — именно такой текст
CLOUD_STATIC_RESOURCE_PREFIXES = ("skill://",)


def cloud_tool_refusal(name: str, *, write: bool) -> Refusal | None:
    """Решение для приложения с выданным доступом до инструмента: None — можно; иначе отказ."""
    need = CLOUD_TOOLS.get(name)
    if need is None:
        return Refusal(403, "off_for_cloud", f"the tool {name} is not available to an app that signed in or uses a key")
    if need == CLOUD_WRITE and not write:
        return Refusal(403, "insufficient_scope", f"the tool {name} writes, and this app only reads. The person allows "
                       "it in amemo, without a new sign-in or key: Settings → Apps → this app → Crystals, «Read and "
                       "write» (Настройки → Приложения → это приложение → Кристаллы, «Читать и писать»)")
    return None


def tool_refusal(name: str, principal: team.Principal | None, *, model: bool) -> Refusal | None:
    return decide(TOOLS.get(name), principal, model=model, what=f"the tool {name}")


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


def model_name(conn, principal: team.Principal, model: str) -> str | Refusal:
    """Имя, под которым программа участника пишет на этом сервере: в конце — он сам (identity.on_server), пришло оно
    так или без него (amemo 0.1.0a19), и одна программа работает у всех участников. Имя без участника, которым он
    пользовался раньше, остаётся его именем: к нему привязаны захваты и запрет проверять своё; только Каталист здесь
    всегда со своим участником (authorship.KEEPER_THERE). Имя, занятое другим участником (team.claim_model), — 409.
    Модель по умолчанию (MEMBER_MODEL) уникальна сама."""
    from .. import authorship, identity

    if model.startswith(MEMBER_MODEL):
        return model
    name = identity.on_server(model, principal.agent)
    before = model.removesuffix("." + principal.agent.removeprefix(identity.PERSON_PREFIX))
    if before != authorship.KEEPER_AGENT and team.owns_model(conn, principal.person, before):
        return before
    if team.claim_model(conn, principal.person, name) != principal.person:
        return Refusal(409, "model_taken", f"X-Amemo-Agent {name}: another member's agents already use this name; "
                                           "give your model another name")
    return name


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
        return _by_role("a member reverts only their own batches; an administrator reverts any")
    return None


def own_proposal(conn, principal: team.Principal, item_id) -> Refusal | None:
    """Отзыв предложенной версии: администратор — любую, участник — свою (details.person пункта — он сам). Чужая и
    несуществующая участнику — один и тот же 403."""
    if principal.role == "admin":
        return None
    try:
        iid = uuid.UUID(str(item_id))
    except ValueError:
        return None                                   # неверный id разберёт обработчик (400)
    row = conn.execute("SELECT details->>'person' FROM review_item WHERE id = %s AND reason = 'divergence' "
                       "AND details->>'proposal' = 'true'", (iid,)).fetchone()
    if row is None or row[0] != str(principal.person):
        return _by_role("a member withdraws only their own version; an administrator withdraws any")
    return None


def own_merge(conn, principal: team.Principal, merge_id) -> Refusal | None:
    """Отмена объединения: администратор — любое, участник — своё (объединил он сам). Чужое и несуществующее
    участнику — один и тот же 403."""
    if principal.role == "admin":
        return None
    try:
        mid = uuid.UUID(str(merge_id))
    except ValueError:
        return None                                   # неверный id разберёт обработчик (400)
    row = conn.execute("SELECT agent FROM record_merge WHERE id = %s", (mid,)).fetchone()
    if row is None or row[0] != principal.agent:
        return _by_role("a member undoes only their own merges; an administrator undoes any")
    return None


def own_merge_record(conn, principal: team.Principal, ref) -> Refusal | None:
    """Отмена объединения по заменённой записи (с устройства участника): как own_merge, по действующему объединению,
    где эта запись — вторая."""
    if principal.role == "admin":
        return None
    text = str(ref).split(":", 1)[-1]
    try:
        rid = uuid.UUID(text)
    except ValueError:
        row = conn.execute("SELECT id FROM atom WHERE key = %s ORDER BY id LIMIT 1", (text,)).fetchone()
        rid = row[0] if row else None
    row = conn.execute("SELECT agent FROM record_merge WHERE retired = %s AND undone_at IS NULL",
                       (rid,)).fetchone() if rid else None
    if row is None or row[0] != principal.agent:
        return _by_role("a member undoes only their own merges; an administrator undoes any")
    return None


def may_invite(principal: team.Principal, *, role, member) -> None:
    """Приглашение нового человека (role) — администратор, а при «Приглашают: все» и участник (это, роль не выше
    своей и предел приглашений, решает team.invite); приглашение устройства (member) — сам участник для себя или
    администратор для любого (восстановление, если участник потерял все устройства)."""
    if principal.role == "admin":
        return
    if role is None and member is not None and str(member).strip().lower() == str(principal.person):
        return
    if member is None and role is not None:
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
    """Ключ частоты и сводки отказов: limits.address_key с сетью IPv6 /64 (у одного клиента их 2^64)."""
    return limits.address_key(address, limits.MINUTE_PREFIX)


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
ASK_REQUESTS = (30, 60.0)           # requests without a sign-in (POST /asks, /asks/look, /asks/withdraw) a minute


class Limits:
    def __init__(self, clock=time.monotonic) -> None:
        self.auth = Limiter(*AUTH_FAILURES, clock=clock)
        self.join = Limiter(*JOIN_ATTEMPTS, clock=clock)
        self.asks = Limiter(*ASK_REQUESTS, clock=clock)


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
