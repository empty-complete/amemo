"""«Прочитать» в разделе Zotero: библиотека → карточки (спецификация литературы, разделы 9.1–9.3; план, lit-34a).

Zotero по желанию. Переключатель раздела выключен (zotero_link «user», enabled), и пока он выключен, amemo не шлёт
Zotero ни одного запроса: ни при запуске, ни по расписанию, ни из этого модуля. Всё здесь начинается с нажатия.

  settings(conn) — что помнит раздел: переключатель, коллекции, «Вся библиотека», группы, последнее чтение;
  set_settings(conn, body) — переключатель и выбор (PUT /zotero); запроса к Zotero нет;
  require_on(conn) — отказ при выключенном переключателе: его спрашивают раньше Zotero;
  connect(base=…) — есть ли Zotero (state клиента): одна строка ответа раздела 9.1;
  collections(base=…) — коллекции своей библиотеки для выбора; groups(base=…) — группы;
  ready(conn), reach(base=…), start(conn) — проверки и начало работы по нажатию «Прочитать»;
  read(conn, store, docs, agent=…, base=…) — прочитать отмеченное: родительский элемент — карточка, вложение —
    место; вложение без родителя — карточка только с названием. Ни одного файла не читает.

Как читает (9.2): страницами по 100; без галочки «Выделения из PDF» просит элементы без заметок
(itemType=-note) и всё равно пропускает заметки и выделения сам — на случай, если Zotero этот отбор не знает
(П9.29). С галочкой (lit-36) — ещё выделения вложений одним запросом itemType=annotation (annotations.fetch); заметки
остаются в Zotero и в исходной записи. md5 вложения от Zotero — первый отпечаток (9.3): совпал с object_facts.md5 известного файла — это тот же
файл, у него появляется место Zotero (places.note_zotero), и он не читается (П9.17). Иначе объект пуст до первого
открытия или цитаты (lit-35); строка такого документа — «В Zotero».

Поля элемента ложатся в карточку с происхождением zotero (map.bib); исходный JSON — в card_raw; теги — предложением
карточки «Теги: 5» (card_proposal.fields.tags), в bib.keyword их нет (П9.7). Карточку пишет нажавший человек
(check.submit с card_origin="zotero"): программа карточку ещё не пишет (до lit-16).

Группа читается целиком и только со своей галочкой: в ней чужие данные. Одна работа из двух библиотек — одна карточка,
и её поля ведёт один элемент (_leads); правка другого, в том числе чужая в группе, — предложение.

Уже прочитанный элемент второй раз карточки не даёт: изменения приносит «Обновить» (lit-34b). Вид работы doc_job —
zotero: одна работа за раз, счёт идёт по страницам.
"""
from __future__ import annotations

import json
import logging
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from .. import cards, check, places, records
from ..cite import citekeys
from ..ids import uuid7
from ..ocfl_store import ObjectStore
from . import client, map as zmap
from .client import ZOTERO_URL, ZoteroError

log = logging.getLogger(__name__)

JOB = "zotero"
BATCH = 100                     # карточек в одном пакете записи
SKIP = ("note", "annotation")   # заметки и выделения не карточки; выделения читает annotations.fetch
_GROUP = re.compile("group:[0-9]+")


class ReadError(ValueError):
    """Отказ раздела: code — zotero_off (переключатель выключен), zotero_nothing_picked, zotero_busy (чтение уже
    идёт), bad_request."""

    def __init__(self, code: str, message: str, status: int = 409):
        super().__init__(message)
        self.code, self.status = code, status


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _path(library: str) -> str:
    """Ключ библиотеки amemo → её часть адреса местного API: user — users/0, group:<id> — groups/<id>."""
    return "users/0" if library == "user" else f"groups/{library.split(':', 1)[1]}"


# --- раздел настроек


def settings(conn: psycopg.Connection) -> dict:
    """Что помнит раздел. Запроса к Zotero нет."""
    rows = {r[0]: r for r in conn.execute(
        "SELECT library, enabled, picked, whole, notes, read_at, server_id FROM zotero_link ORDER BY library")}
    user = rows.get("user")
    counts = dict(conn.execute(
        "SELECT library, count(*) FROM zotero_item WHERE (attachment_key = '' OR attachment_key = item_key) "
        "AND gone_at IS NULL AND trashed_at IS NULL GROUP BY library"))
    job = conn.execute("SELECT id, state, total, done, failed, params, started_at, finished_at FROM doc_job "
                       "WHERE kind = %s OR (kind = 'zotero_files' AND params ? 'reading') "
                       "ORDER BY started_at DESC LIMIT 1", (JOB,)).fetchone()
    return {
        "enabled": bool(user and user[1]),
        "picked": list(user[2]) if user else [],
        "whole": bool(user and user[3]),
        "count": sum(counts.get(k, 0) for k, r in rows.items() if r[1]),
        "notes": bool(user and user[4]),
        "read_at": user[5].isoformat() if user and user[5] else None,
        "groups": [{"library": k, "enabled": r[1], "read_at": r[5].isoformat() if r[5] else None,
                    "count": counts.get(k, 0)}
                   for k, r in rows.items() if k != "user"],
        "job": None if job is None else {
            "id": str(job[0]), "state": job[1], "total": job[2], "done": job[3], "failed": job[4],
            "result": (job[5] or {}).get("result"), "started_at": job[6].isoformat(),
            "finished_at": job[7].isoformat() if job[7] else None},
    }


def set_settings(conn: psycopg.Connection, body: dict) -> dict:
    """PUT /zotero: {enabled?, picked?, whole?, notes?, groups?}. Только запоминает; к Zotero не обращается. notes —
    галочка «Выделения из PDF» (lit-36). groups — все отмеченные группы; у снятой карточки остаются."""
    if not isinstance(body, dict):
        raise ReadError("bad_request", "a JSON object is required", 400)
    enabled, picked, whole, notes = body.get("enabled"), body.get("picked"), body.get("whole"), body.get("notes")
    groups = body.get("groups")
    if any(v is not None and not isinstance(v, bool) for v in (enabled, whole, notes)):
        raise ReadError("bad_request", "enabled, whole and notes: true or false", 400)
    if picked is not None and (not isinstance(picked, list) or len(picked) > 1000 or not all(
            isinstance(k, str) and client._KEY.fullmatch(k) for k in picked)):
        raise ReadError("bad_request", "picked: a list of keys of Zotero collections", 400)
    if groups is not None and (not isinstance(groups, list) or len(groups) > 1000 or not all(
            isinstance(g, str) and _GROUP.fullmatch(g) for g in groups)):
        raise ReadError("bad_request", "groups: a list of group:<id>", 400)
    with conn.transaction():
        conn.execute("INSERT INTO zotero_link (library) VALUES ('user') ON CONFLICT DO NOTHING")
        was_picked, was_whole = conn.execute("SELECT picked, whole FROM zotero_link WHERE library = 'user'").fetchone()
        if picked is not None and set(picked) - set(was_picked or []) or whole is True and not was_whole:
            # a wider choice: «Обновить» with since would bring only items changed later, never the older ones of a
            # new collection; the next reading takes all that is picked, and known items give no second card
            conn.execute("UPDATE zotero_link SET version = NULL WHERE library = 'user'")
        if enabled is not None:
            conn.execute("UPDATE zotero_link SET enabled = %s WHERE library = 'user'", (enabled,))
        if picked is not None:
            conn.execute("UPDATE zotero_link SET picked = %s WHERE library = 'user'",
                         (json.dumps(list(dict.fromkeys(picked))),))
        if whole is not None:
            conn.execute("UPDATE zotero_link SET whole = %s WHERE library = 'user'", (whole,))
        if notes is not None:
            conn.execute("UPDATE zotero_link SET notes = %s WHERE library = 'user'", (notes,))
        if groups is not None:
            conn.execute("UPDATE zotero_link SET enabled = false WHERE library <> 'user' AND NOT (library = ANY(%s))",
                         (groups,))
            for library in dict.fromkeys(groups):
                conn.execute("INSERT INTO zotero_link (library, enabled, whole) VALUES (%s, true, true) "
                             "ON CONFLICT (library) DO UPDATE SET enabled = true, whole = true", (library,))
    return settings(conn)


def require_on(conn: psycopg.Connection) -> None:
    row = conn.execute("SELECT enabled FROM zotero_link WHERE library = 'user'").fetchone()
    if not (row and row[0]):
        raise ReadError("zotero_off", "Zotero is switched off in the settings")


# --- Zotero: здесь соединения с базой нет — Zotero может молчать секундами, а соединений у службы немного


def connect(*, base: str = ZOTERO_URL) -> dict:
    """Строка раздела 9.1: ready или вид ошибки (closed, silent, forbidden, version, wsl). Не бросает."""
    found = client.state(base=base, wait=client.LOOK)
    kind = found.kind
    if kind == "closed" and base == ZOTERO_URL and _wsl_not_mirrored():
        kind = "wsl"
    count = None
    if kind == "ready":
        try:
            count = next(client.pages("items/top", {"itemType": "-note"}, limit=1, base=base,
                                      server_id=found.server_id)).total
        except ZoteroError:
            pass  # старая версия может не отдавать число
    return {"state": kind if kind in ("ready", "closed", "silent", "forbidden", "version", "wsl") else "silent",
            "version": found.zotero_version, "count": count}


def _wsl_not_mirrored() -> bool:
    """Служба в WSL, а режим сети не зеркальный: localhost Windows отсюда не виден (9.1). Способ —
    `wslinfo --networking-mode` (документация Microsoft: печатает nat, mirrored или virtioproxy). Нет программы или
    ответа — не знаем, и строка остаётся «Zotero закрыт.»"""
    if places.this_side() != "wsl":
        return False
    import subprocess
    try:
        out = subprocess.run(["wslinfo", "--networking-mode"], capture_output=True, text=True, timeout=3)
    except (OSError, subprocess.SubprocessError):
        return False
    mode = out.stdout.strip().lower()
    return out.returncode == 0 and mode in ("nat", "virtioproxy")


def reach(*, base: str = ZOTERO_URL) -> None:
    """Zotero отвечает, или ZoteroError: перед «Прочитать» человек видит причину сразу, а не в итоге работы."""
    found = client.state(base=base)
    if found.kind != "ready":
        raise ZoteroError(found.kind)


def collections(*, base: str = ZOTERO_URL) -> list[dict]:
    """Коллекции личной библиотеки: [{key, name, parent}] по имени. Зовут только после require_on."""
    out = []
    for page in client.pages("collections", library="users/0", base=base):
        for c in page.items:
            data = c.get("data") if isinstance(c, dict) else None
            if isinstance(data, dict) and isinstance(c.get("key"), str):
                parent = data.get("parentCollection")
                out.append({"key": c["key"], "name": str(data.get("name") or c["key"]),
                            "parent": parent if isinstance(parent, str) else None})
    return sorted(out, key=lambda c: c["name"].lower())


def groups(*, base: str = ZOTERO_URL) -> list[dict] | None:
    """Группы Zotero для галочек: [{library, name}] по имени. None — Zotero их не отдал: коллекции от этого не
    пропадают. Адреса групп у Zotero нет (404) — групп нет. Зовут только после require_on."""
    try:
        found = client.groups(base=base)
    except ZoteroError as e:
        return [] if e.kind == "missing" else None
    return sorted(({"library": f"group:{g['id']}", "name": g["name"]} for g in found),
                  key=lambda g: g["name"].lower())


# --- чтение


class _Stopped(Exception):
    pass


def _check_stop(conn, job) -> None:
    if conn.execute("SELECT stopped_at FROM doc_job WHERE id = %s", (job,)).fetchone()[0]:
        raise _Stopped


def _gather(library: str, link: dict, *, base: str, server_id: str | None,
            since: int | None = None, step=None) -> tuple[dict, bool, int | None, int]:
    """Элементы отмеченного: {ключ: элемент}, полон ли список (прочитано столько, сколько Total-Results), версия
    библиотеки первой страницы, сколько отмеченных коллекций в Zotero больше нет (остальное читается без них). since —
    только новое и изменённое после этой версии библиотеки («Обновить»). Заметки и выделения пропускаются здесь же
    (П9.29)."""
    params: dict = {} if link["notes"] else {"itemType": "-note"}
    if since is not None:
        params["since"] = since
    paths = ["items"] if link["whole"] else [f"collections/{k}/items" for k in link["picked"]]
    found: dict = {}
    complete, version, lost = True, None, 0
    for path in paths:
        got, total = 0, None
        try:
            for page in client.pages(path, params, library=_path(library), base=base, server_id=server_id):
                if step:
                    step()
                got += len(page.items)
                total = page.total if total is None else total
                version = page.library_version if version is None else version
                for item in page.items:
                    data = item.get("data") if isinstance(item, dict) else None
                    key = item.get("key") if isinstance(item, dict) else None
                    if not isinstance(data, dict) or not isinstance(key, str) or not client._KEY.fullmatch(key):
                        continue
                    if data.get("itemType") in SKIP:
                        continue
                    found[key] = item
        except ZoteroError as e:
            if e.kind != "missing" or link["whole"]:
                raise
            lost += 1
            continue
        if total is not None and got != total:
            complete = False
    if not link["whole"]:
        # вложения не лежат в коллекции сами: у элемента коллекции с детьми, которых нет среди прочитанного,
        # они просятся отдельно (документация: /items/<ключ>/children), тоже без заметок
        have = {i["data"].get("parentItem") for i in found.values()}
        for key, item in list(found.items()):
            meta = item.get("meta") if isinstance(item.get("meta"), dict) else {}
            if key in have or not meta.get("numChildren") or item["data"].get("parentItem"):
                continue
            for page in client.pages(f"items/{key}/children", params, library=_path(library), base=base,
                                     server_id=server_id):
                if step:
                    step()
                for child in page.items:
                    data = child.get("data") if isinstance(child, dict) else None
                    ckey = child.get("key") if isinstance(child, dict) else None
                    if isinstance(data, dict) and isinstance(ckey, str) and client._KEY.fullmatch(ckey) \
                            and data.get("itemType") not in SKIP:
                        found[ckey] = child
    return found, complete, version, lost


def _known_file(conn, md5: str | None) -> tuple[uuid.UUID, int, str] | None:
    """Версия файла, которую amemo уже знает, по md5 от Zotero (9.3): (object_id, n, digest) или None."""
    if not md5:
        return None
    row = conn.execute(
        "SELECT v.object_id, v.n, v.digest FROM object_facts f JOIN object_version v ON v.digest = f.digest "
        "WHERE f.md5 = %s ORDER BY v.recorded_at DESC LIMIT 1", (md5,)).fetchone()
    return (row[0], row[1], row[2]) if row else None


def _sent_card(conn, library: str, item_key: str) -> uuid.UUID | None:
    """The card amemo itself sent as this item (zotero_sent, design 9.6): read back, it is that card, not a new one
    (cards-zotero-1)."""
    row = conn.execute("SELECT atom_id FROM zotero_sent WHERE library = %s AND item_key = %s AND sent_at IS NOT NULL "
                       "ORDER BY sent_at LIMIT 1", (library, item_key)).fetchone()
    if row is None:
        return None
    atom = records.follow(conn, row[0])
    if conn.execute("SELECT 1 FROM atom a JOIN remote r ON r.crystal = a.crystal WHERE a.id = %s",
                    (atom,)).fetchone() is None:
        return atom
    # a card of a cloud crystal is changed only through its server (cards-programs-0): the item is the live own card
    # of that card, or none, and then it becomes an own card as before
    retired = list(cards.RETIRED)
    mine = conn.execute("SELECT p.mine FROM version_pair p JOIN atom o ON o.id = p.mine WHERE p.cloud = %s "
                        "AND p.different IS NULL AND o.status <> ALL(%s) LIMIT 1", (atom, retired)).fetchone()
    return records.follow(conn, mine[0]) if mine else None


def _card_of(conn, library: str, item_key: str) -> uuid.UUID | None:
    row = conn.execute("SELECT atom_id FROM zotero_item WHERE library = %s AND item_key = %s AND atom_id IS NOT NULL "
                       "LIMIT 1", (library, item_key)).fetchone()
    if row is None:
        return _sent_card(conn, library, item_key)
    return records.follow(conn, row[0])                         # a joined card leads to the card that stays


def _body(bib: dict, label: str, own: tuple | None, ref: str) -> dict:
    body: dict = {"ref": ref, "kind": "document", "label": {cards.language(bib): label or "Zotero"}, "bib": bib}
    if own is not None:
        body["sources"] = [{"object": f"obj:{own[0]}", "object_version": own[1], "digest": own[2]}]
    return body


def _write_cards(conn, store, docs, plans: list[dict], *, agent: str, keep=None,
                 step=None) -> list[uuid.UUID | None]:
    """Карточки пакетами: пакет отклонён — каждую карточку пакета отдельно, чтобы одна не держала другие. keep(plan) —
    ключи Zotero карточки в той же транзакции, что сама карточка: прерванное чтение не оставляет карточек без ключей,
    и следующее «Прочитать» их узнаёт, а не пишет второй раз."""
    from .. import card_pairs

    out: list[uuid.UUID | None] = []
    for start in range(0, len(plans), BATCH):
        if step:
            step()
        chunk = plans[start:start + BATCH]
        with conn.transaction():
            result = check.submit(conn, store, docs, [check.Proposal("atom", p["body"]) for p in chunk], agent=agent,
                                  card_origin="zotero", reason="Zotero", meet=False)
            ids = [uuid.UUID(str(r["record_id"])) for r in result.records] if result.state == "approved" else []
            for p, atom in zip(chunk, ids):
                if keep is not None:
                    keep(p, atom)
        if ids:
            out.extend(ids)
        else:
            for p in chunk:
                with conn.transaction():
                    one = check.submit(conn, store, docs, [check.Proposal("atom", p["body"])], agent=agent,
                                       card_origin="zotero", reason="Zotero", meet=False)
                    atom = uuid.UUID(str(one.records[0]["record_id"])) if one.state == "approved" else None
                    if atom is not None and keep is not None:
                        keep(p, atom)
                out.append(atom)
        # Вложения уже видны. До проверки «Остановить» все карточки пакета встречают другие.
        for atom in out[start:]:
            if atom is not None:
                try:
                    card_pairs.meet(conn, atom, agent=agent)
                except Exception:  # noqa: BLE001 — встреча не валит запись
                    log.warning("a card did not meet the others", exc_info=True)
    return out


def _start_job(conn, by: str) -> uuid.UUID:
    job = uuid7()
    try:
        conn.execute("INSERT INTO doc_job (id, kind, state, by, started_at) VALUES (%s, %s, 'running', %s, %s)",
                     (job, JOB, by, _now()))
    except psycopg.errors.UniqueViolation:
        raise ReadError("zotero_busy", "Zotero is being read already") from None
    return job


def _end_job(conn, job: uuid.UUID, state: str, *, total: int | None, done: int, failed: int, result: dict) -> None:
    conn.execute("UPDATE doc_job SET state = %s, total = %s, done = %s, failed = %s, params = %s, finished_at = %s "
                 "WHERE id = %s", (state, total, done, failed, json.dumps({"result": result}), _now(), job))


def _links(conn) -> list[dict]:
    """Отмеченное: своя библиотека, за ней группы. «Выделения из PDF» — одна галочка на все (строка user)."""
    require_on(conn)
    links = [{"library": r[0], "picked": list(r[1]), "whole": r[2], "notes": r[5], "server_id": r[3],
              "version": r[4]}
             for r in conn.execute("SELECT l.library, l.picked, l.whole, l.server_id, l.version, u.notes FROM "
                                   "zotero_link l JOIN zotero_link u ON u.library = 'user' WHERE l.enabled "
                                   "ORDER BY l.library <> 'user', l.library")]
    if not any(link["whole"] or link["picked"] for link in links):
        raise ReadError("zotero_nothing_picked", "pick collections or the whole library first")
    return links


def ready(conn: psycopg.Connection) -> None:
    """Проверки до работы, по нажатию «Прочитать»: переключатель, выбор, работа не идёт. Отказ — ReadError. Дальше
    служба спрашивает Zotero (reach), уже без соединения с базой."""
    _links(conn)
    if conn.execute("SELECT 1 FROM doc_job WHERE kind IN (%s, 'zotero_files') AND state = 'running'",
                    (JOB,)).fetchone():
        raise ReadError("zotero_busy", "Zotero is being read already")


def start(conn: psycopg.Connection, *, agent: str) -> uuid.UUID:
    """«Прочитать» нажато, Zotero ответил: проверки ещё раз (ready) и строка работы zotero; саму работу ведёт
    read(job=…)."""
    ready(conn)
    return _start_job(conn, agent)


def read(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str,
         base: str = ZOTERO_URL, job: uuid.UUID | None = None, include_files: bool = False) -> dict:
    """Прочитать отмеченное в каждой включённой библиотеке; у прочитанной раньше — «Обновить»: новое и изменённое,
    потом что ушло. Ответ: {new, known, changed, gone, gone_known (список ключей был полон), refresh, attachments,
    files_known, complete, failed}. Отказы до любого запроса: zotero_off, zotero_nothing_picked, zotero_busy; Zotero не
    ответил — ZoteroError (карточки прочитанных раньше библиотек остаются, работа — failed с видом ошибки). Группа, из
    которой человек вышел (404 или другой отказ), — в счёте failed, остальные библиотеки читаются дальше."""
    try:
        links = _links(conn)
    except ReadError:
        if job is not None:
            _end_job(conn, job, "failed", total=None, done=0, failed=0, result={"error": "zotero_off"})
        raise
    job = job if job is not None else _start_job(conn, agent)
    totals = {"new": 0, "known": 0, "changed": 0, "gone": 0, "gone_known": True, "refresh": False, "attachments": 0,
              "files_known": 0, "failed": 0, "complete": True, "highlights": 0, "notes_failed": False}
    try:
        for link in links:
            if not (link["whole"] or link["picked"]):
                continue
            try:
                _read_library(conn, store, docs, link, totals, agent=agent, base=base, job=job)
            except ZoteroError as e:
                if link["library"] == "user" or e.kind not in ("missing", "refused"):
                    raise
                totals["failed"] += 1
        if include_files:
            from . import files
            with conn.transaction():
                # Тот же id, счёт и «Остановить». Вторая часть идёт по одному вложению в doc_jobs.
                conn.execute("SELECT id FROM doc_job WHERE id = %s FOR UPDATE", (job,))
                _check_stop(conn, job)
                pending = files.pending(conn)
                done = totals["new"] + totals["known"]
                params = {"reading": True, "items": pending, "agent": agent, "base": base, "result": totals}
                conn.execute("UPDATE doc_job SET kind = 'zotero_files', cursor = '0'::jsonb, params = %s, "
                             "total = %s, done = %s, failed = %s WHERE id = %s",
                             (json.dumps(params), done + totals["failed"] + len(pending), done, totals["failed"], job))
            return totals
    except _Stopped:
        totals["complete"] = False
        _end_job(conn, job, "stopped", total=None, done=totals["new"] + totals["known"], failed=totals["failed"],
                 result=totals)
        return totals
    except BaseException as e:
        error = e.kind if isinstance(e, ZoteroError) else "failed"
        _end_job(conn, job, "failed", total=None, done=totals["new"] + totals["known"], failed=totals["failed"],
                 result={**totals, "error": error})
        raise
    _end_job(conn, job, "done", total=totals["new"] + totals["known"], done=totals["new"] + totals["known"],
             failed=totals["failed"], result=totals)
    return totals


def _read_library(conn, store, docs, link: dict, totals: dict, *, agent: str, base: str, job: uuid.UUID) -> None:
    """Одна библиотека. Прочитанная раньше тем же Zotero (тот же Zotero-Server-ID) — только новое и изменённое
    (since); другой id, ответ 412 или нет прежней версии — отмеченное целиком (9.2). Прочитанная раньше — ещё второй
    шаг: что ушло (_gone)."""
    def step():
        _check_stop(conn, job)

    step()
    library = link["library"]
    state = client.state(base=base)
    if state.kind != "ready":
        raise ZoteroError(state.kind)
    before = link.get("version")
    since = before if before is not None and link.get("server_id") == state.server_id else None
    try:
        items, complete, version, lost = _gather(library, link, base=base, server_id=state.server_id,
                                                 since=since, step=step)
    except ZoteroError as e:
        if e.kind != "changed" or since is None:
            raise
        since = None
        items, complete, version, lost = _gather(library, link, base=base, server_id=state.server_id,
                                                 step=step)
    totals["complete"] = totals["complete"] and complete
    totals["failed"] += lost
    conn.execute("UPDATE doc_job SET total = coalesce(total, 0) + %s WHERE id = %s", (len(items), job))
    attachments: dict[str, list] = {}
    parents: list = []
    for key, item in items.items():
        data = item["data"]
        if data.get("itemType") == "attachment" and isinstance(data.get("parentItem"), str):
            attachments.setdefault(data["parentItem"], []).append(item)
        else:
            parents.append(item)                    # и вложение без родителя: карточка только с названием
    plans = []
    for index, item in enumerate(parents):
        if index % BATCH == 0:
            step()
        key, data = item["key"], item["data"]
        lone = data.get("itemType") == "attachment"
        children = [item] if lone else attachments.get(key, [])
        files = [(child, _known_file(conn, child["data"].get("md5"))) for child in children]
        atom, seen, sent = _card_and_version(conn, library, key)
        plan = {"item": item, "files": files, "atom": atom, "lone": lone}
        if atom is not None:
            totals["known"] += 1
            if not lone and seen is not None and isinstance(item.get("version"), int) and item["version"] > seen:
                plan["changed"] = True
            elif not lone and sent and (fields := _since_sent(conn, library, key, data)):
                # changed in Zotero before the first reading after «Отправить» (cards-programs-5)
                plan.update(changed=True, fields=fields)
            plans.append(plan)
            continue
        bib = {"type": "document", "title": zmap.attachment_title(data)} if lone else zmap.bib(data)
        if lone and (lang := zmap.bib({"title": bib["title"]}).get("language")):
            bib["language"] = lang
        plan["tags"] = [] if lone else zmap.tags(data)
        again = _same_work(conn, library, bib, [c["data"].get("md5") for c in children])
        if again is not None:                       # ушедший элемент под новым ключом (9.2, шаг 5)
            plan.update(atom=again, again=True)
            plans.append(plan)
            continue
        own = next((f for _, f in files if f is not None), None)
        plan["body"] = _body(bib, bib.get("title") or "", own, f"@z{len(plans)}")
        plans.append(plan)
    # родители вложений, которых нет среди прочитанного (прочитаны раньше): место ложится к их карточке
    for parent_key, children in attachments.items():
        if parent_key in items:
            continue
        atom = _card_of(conn, library, parent_key)
        if atom is not None:
            plans.append({"item": {"key": parent_key, "version": None, "data": {}}, "atom": atom, "lone": False,
                          "files": [(c, _known_file(conn, c["data"].get("md5"))) for c in children], "seen": True})
    new = [p for p in plans if p["atom"] is None]
    failed = False
    at = _now()

    def keep(plan: dict, atom: uuid.UUID) -> None:
        plan.update(atom=atom, kept=True)
        _remember(conn, library, plan, at=at, totals=totals)
    step()
    for plan, atom in zip(new, _write_cards(conn, store, docs, new, agent=agent, keep=keep, step=step)):
        plan["atom"] = atom
        if atom is None:
            failed = True
            totals["failed"] += 1
        else:
            totals["new"] += 1
    totals["changed"] += _follow(conn, store, docs, library,
                                 [p for p in plans if p.get("changed") or p.get("again")], agent=agent, totals=totals)
    with conn.transaction():
        for plan in plans:
            if plan["atom"] is None or plan.get("kept"):
                continue
            _remember(conn, library, plan, at=at, totals=totals)
        # an item that gave no card is asked again: after a failure the next reading takes all that is picked
        conn.execute("UPDATE zotero_link SET server_id = %s, version = %s, read_at = %s WHERE library = %s",
                     (state.server_id, None if failed else version, at, library))
        conn.execute("UPDATE doc_job SET done = done + %s WHERE id = %s", (len(plans), job))
    if link["notes"]:
        # выделения вложений (lit-36): не отдал — «Без выделений» в итоге и строка на карточке, карточки целы
        from . import annotations
        got = annotations.fetch(conn, library, at=at, base=base, server_id=state.server_id)
        if got is None:
            totals["notes_failed"] = True
        else:
            totals["highlights"] += got
    if before is not None:
        totals["refresh"] = True
        gone = _gone(conn, library, version, base=base, server_id=state.server_id, at=at)
        if gone is None:
            totals["gone_known"] = False
        else:
            totals["gone"] += gone


def _card_and_version(conn, library: str, item_key: str) -> tuple[uuid.UUID | None, int | None, bool]:
    """Карточка элемента, версия, которую amemo видел в последний раз (строка элемента или вложения без родителя), и
    True, когда amemo этот элемент ещё не читал (строки нет, или её записала отправка — без версии) и карточку сам
    отправил этим элементом."""
    row = conn.execute("SELECT atom_id, version FROM zotero_item WHERE library = %s AND item_key = %s AND atom_id "
                       "IS NOT NULL AND version IS NOT NULL ORDER BY attachment_key LIMIT 1",
                       (library, item_key)).fetchone()
    if row is None:
        atom = _sent_card(conn, library, item_key)
        if atom is not None:
            return atom, None, True
        row = conn.execute("SELECT atom_id FROM zotero_item WHERE library = %s AND item_key = %s AND atom_id "
                           "IS NOT NULL ORDER BY attachment_key LIMIT 1", (library, item_key)).fetchone()
        return (records.follow(conn, row[0]) if row else None), None, False
    return records.follow(conn, row[0]), row[1], False


def _since_sent(conn, library: str, item_key: str, data: dict) -> dict:
    """Fields of a sent item that differ from what amemo sent (the card's bib through zmap.item and back): only these
    reach the card, so what the round trip loses (a type outside the table, a field Zotero has no place for) never
    touches it (cards-programs-5). What was sent is the revision of the sent card current when it was asked, not the
    card now: a field removed or changed in amemo after sending is no change in Zotero (keys-cards-1)."""
    row = conn.execute(
        "SELECT r.payload FROM zotero_sent s CROSS JOIN LATERAL (SELECT payload FROM atom_revision "
        "WHERE atom_id = s.atom_id AND review_state IN ('none', 'accepted') ORDER BY recorded_at <= s.asked_at DESC, "
        "CASE WHEN recorded_at <= s.asked_at THEN -n ELSE n END LIMIT 1) r "
        "WHERE s.library = %s AND s.item_key = %s AND s.sent_at IS NOT NULL ORDER BY s.sent_at LIMIT 1",
        (library, item_key)).fetchone()
    if row is None or not isinstance(row[0], dict) or not isinstance(row[0].get("bib"), dict):
        return {}
    sent = zmap.bib(zmap.item(row[0]["bib"]))
    return {k: v for k, v in zmap.bib(data).items() if sent.get(k) != v}


def _norm_title(value) -> str:
    return " ".join(str(value or "").casefold().split())


def _same_work(conn, library: str, bib: dict, md5s: list) -> uuid.UUID | None:
    """Карточка ушедшего элемента той же библиотеки, которую новый ключ продолжает (9.2, шаг 5): тот же файл по md5;
    без файла — правило раздела 5.8: DOI при согласных типах, ISBN — только книга с книгой, и названия согласны.
    Похожее одним названием — не она: новая карточка и обычная пара."""
    from rapidfuzz import fuzz

    kind, title = bib.get("type") or "document", _norm_title(bib.get("title"))

    def agrees(payload) -> bool:
        old = payload.get("bib") if isinstance(payload, dict) and isinstance(payload.get("bib"), dict) else {}
        old_kind = old.get("type") or "document"
        if old_kind != kind and "document" not in (old_kind, kind):
            return False
        return not (title and old.get("title") and fuzz.ratio(title, _norm_title(old.get("title"))) < 90)
    # the same file: only a card whose items are all gone, of the same type and title — a fingerprint recognises a
    # file and never makes two works one card (5.8)
    for md5 in [m for m in md5s if isinstance(m, str)]:
        rows = conn.execute(
            "SELECT DISTINCT r.atom_id, r.payload FROM zotero_item z JOIN atom_current r ON r.atom_id = z.atom_id "
            "WHERE z.library = %s AND z.md5 = %s AND z.gone_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM zotero_item l "
            "WHERE l.atom_id = z.atom_id AND l.gone_at IS NULL)", (library, md5)).fetchall()
        for atom_id, payload in rows:
            if agrees(payload):
                return atom_id
    gone = conn.execute(
        "SELECT DISTINCT r.atom_id, r.payload FROM zotero_item z JOIN atom_current r ON r.atom_id = z.atom_id "
        "WHERE z.library = %s AND z.gone_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM zotero_item l WHERE "
        "l.atom_id = z.atom_id AND l.gone_at IS NULL)", (library,)).fetchall()
    for atom_id, payload in gone:
        old = payload.get("bib") if isinstance(payload, dict) and isinstance(payload.get("bib"), dict) else {}
        old_kind = old.get("type") or "document"
        if old_kind != kind and "document" not in (old_kind, kind):
            continue
        if title and old.get("title") and fuzz.ratio(title, _norm_title(old.get("title"))) < 90:
            continue
        doi = cards.doi(bib.get("DOI"))
        if doi and doi == cards.doi(old.get("DOI")):
            return atom_id
        isbn = cards.isbn13(bib.get("ISBN") if not isinstance(bib.get("ISBN"), list) else bib["ISBN"][0])
        old_isbn = cards.isbn13(old.get("ISBN") if not isinstance(old.get("ISBN"), list) else old["ISBN"][0])
        if isbn and isbn == old_isbn and kind == old_kind == "book":
            return atom_id
    return None


def _leads(conn, card: uuid.UUID, library: str, item_key: str) -> bool:
    """Ведёт ли этот элемент Zotero поля карточки. Копия работы в группе и второй элемент той же работы сходятся в одну
    карточку без вопроса (card_pairs.meet), а поля идут за одним: своя библиотека раньше группы, в одной библиотеке —
    элемент, с которым карточка появилась. Ушедший и лежащий в корзине элемент не ведёт."""
    rows = conn.execute(
        "SELECT library, item_key, bool_or(atom_id = %(card)s) FROM zotero_item WHERE "
        + cards.or_joined("atom_id", "%(card)s::uuid") + " AND (trashed_at IS NULL AND gone_at IS NULL OR "
        "library = %(library)s AND item_key = %(key)s) GROUP BY library, item_key",
        {"card": card, "library": library, "key": item_key}).fetchall()
    if not any(r[:2] == (library, item_key) for r in rows):
        rows.append((library, item_key, True))      # строки ещё нет: элемент с новым ключом или отправленный amemo
    first = min(rows, key=lambda r: (r[0] != "user", not r[2], r[0], r[1]))
    return first[:2] == (library, item_key)


def _follow(conn, store, docs, library: str, plans: list[dict], *, agent: str, totals: dict) -> int:
    """Изменённые в Zotero элементы → новые ревизии карточек (9.2): поле с происхождением zotero следует за Zotero
    (и уходит, когда в Zotero его больше нет); пустое заполняется; поле человека и любое поле проверенной карточки
    («Верно») не меняются — значение Zotero становится предложением card_proposal (правило cards.patch, П5.3).
    Элемент, который поля карточки не ведёт (_leads), ничего в ней не меняет и не убирает: всё его — предложение.
    Ответ — сколько карточек изменилось."""
    changed = 0
    for plan in plans:
        row = conn.execute("SELECT r.n, r.payload, a.status FROM atom_current r JOIN atom a ON a.id = r.atom_id "
                           "WHERE r.atom_id = %s", (plan["atom"],)).fetchone()
        if row is None or not isinstance(row[1], dict) or not isinstance(row[1].get("bib"), dict):
            continue
        n, payload, status = row
        # a sent item read for the first time brings only the fields that differ from what amemo sent
        part = "fields" in plan
        fresh = dict(plan["fields"]) if part else zmap.bib(plan["item"]["data"])
        bib, by = dict(payload["bib"]), dict(payload.get("bib_by") or {})
        # the label amemo or Zotero gave the card stays (8.3): Zotero's later key is only one more name of the card
        label = bib.get("citation-key") or citekeys.main(conn, plan["atom"])
        if label:
            theirs = fresh.pop("citation-key", None)
            if citekeys.valid(theirs) and theirs != label:
                conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, false, 'import') "
                             "ON CONFLICT DO NOTHING", (theirs, plan["atom"]))
        keeps = status == "verified" or not _leads(conn, plan["atom"], library, plan["item"]["key"])
        offers: dict = {}
        if not keeps and not part:
            for name in [k for k, origin in by.items() if origin == "zotero" and k not in fresh
                         and k != "citation-key"]:
                bib.pop(name, None)
                by.pop(name, None)
        follow = {k: v for k, v in fresh.items() if by.get(k) == "zotero" and not keeps}
        bib.update(follow)
        rest = {k: v for k, v in fresh.items() if k not in follow}
        bib, by, offers = cards.patch(bib, by, rest, "zotero", verified=keeps)
        if offers:
            _offer(conn, plan["atom"], offers)
        tags = zmap.tags(plan["item"]["data"])
        if tags:
            _offer(conn, plan["atom"], {"tags": tags})
        if bib == payload["bib"]:
            continue
        body = {k: v for k, v in payload.items() if k not in ("bib_by",)}
        body["bib"] = bib
        try:
            with conn.transaction():
                result = check.submit(conn, store, docs, [check.Proposal("atom", body, record_id=plan["atom"],
                                                                         base_revision=n)],
                                      agent=agent, card_origin="zotero", reason="Zotero")
        except psycopg.Error:
            # one refused card (a cloud card the database guards) never stops the library (cards-programs-0)
            log.exception("zotero: the card %s was not changed", plan["atom"])
            totals["failed"] += 1
            continue
        if result.state == "approved":
            changed += 1
    return changed


def _offer(conn, atom_id: uuid.UUID, fields: dict) -> None:
    """Предложение карточки от Zotero; то же открытое или уже решённое второй раз не ставится."""
    same = conn.execute("SELECT 1 FROM card_proposal WHERE atom_id = %s AND origin = 'zotero' AND fields = %s::jsonb",
                        (atom_id, json.dumps(fields, ensure_ascii=False))).fetchone()
    if same is None:
        # the revision it is made against: a field the person changes after it makes it stale (5.10)
        conn.execute("INSERT INTO card_proposal (id, atom_id, revision_id, origin, fields) VALUES "
                     "(%s, %s, (SELECT id FROM atom_current WHERE atom_id = %s), 'zotero', %s)",
                     (uuid7(), atom_id, atom_id, json.dumps(fields, ensure_ascii=False)))


def _gone(conn, library: str, version: int | None, *, base: str, server_id: str | None,
          at: datetime) -> int | None:
    """Второй шаг «Обновить» (9.2): что ушло из Zotero. /deleted у местного Zotero нет, поэтому amemo просит полный
    список ключей и версий библиотеки и сравнивает со своим. Списку верят, только когда в нём ровно Total-Results
    ключей, а Last-Modified-Version тот же, что у первого шага; иначе оба шага повторяются один раз (здесь — список
    ключей; изменения первого шага уже записаны, остальное принесёт следующее «Обновить»), не сошлось снова —
    ушедшим ничего не помечается и ответ None. Ключа нет — смотрится
    корзина: там — trashed_at; нет и там — gone_at у строк элемента, его мест Zotero и выделений; карточка, цитаты
    и окружение остаются. Ушедший из коллекции, но живой в библиотеке элемент не уходит. Ответ — сколько ушло."""
    path = _path(library)
    listed = None
    for _ in range(2):
        try:
            got = client.versions("items", library=path, base=base, server_id=server_id)
        except ZoteroError:
            return None
        if got.total is not None and len(got.keys) == got.total and got.library_version == version:
            listed = got
            break
    if listed is None:
        return None
    try:
        trash = client.versions("items/trash", library=path, base=base, server_id=server_id).keys
    except ZoteroError:
        return None
    alive = listed.keys
    ours = conn.execute("SELECT item_key, attachment_key, trashed_at, gone_at FROM zotero_item WHERE library = %s",
                        (library,)).fetchall()
    gone_items: set[str] = set()
    where = "WHERE library = %s AND item_key = %s AND attachment_key = %s"
    with conn.transaction():
        for item_key, attachment_key, trashed_at, gone_at in ours:
            key = attachment_key or item_key
            if item_key in trash or key in trash:
                state = "trash"
            elif key in alive and item_key in alive:
                state = "alive"
            else:
                state = "gone"
            if state == "alive" and (trashed_at or gone_at):
                conn.execute(f"UPDATE zotero_item SET trashed_at = NULL, gone_at = NULL, seen_at = %s {where}",
                             (at, library, item_key, attachment_key))
            elif state == "trash" and (trashed_at is None or gone_at is not None):
                conn.execute(f"UPDATE zotero_item SET trashed_at = %s, gone_at = NULL {where}",
                             (at, library, item_key, attachment_key))
            elif state == "gone" and gone_at is None:
                conn.execute(f"UPDATE zotero_item SET gone_at = %s {where}", (at, library, item_key, attachment_key))
                if attachment_key:
                    conn.execute("UPDATE object_place SET gone_at = %s WHERE kind = 'zotero' AND key = %s AND "
                                 "gone_at IS NULL", (at, f"{library}/{attachment_key}"))
                    conn.execute("UPDATE zotero_annotation SET gone_at = %s WHERE library = %s AND attachment_key = "
                                 "%s AND gone_at IS NULL", (at, library, attachment_key))
                gone_items.add(item_key)
    return len(gone_items)


def _remember(conn, library: str, plan: dict, *, at: datetime, totals: dict) -> None:
    """Строки zotero_item, места Zotero известных файлов, исходный JSON и предложение тегов новой карточки."""
    item, atom = plan["item"], plan["atom"]
    if "body" in plan or plan.get("again"):
        conn.execute("INSERT INTO card_raw (id, atom_id, format, body, agent) VALUES (%s, %s, 'zotero', %s, 'zotero')",
                     (uuid7(), atom, json.dumps(item, ensure_ascii=False, sort_keys=True)))
    if "body" in plan and plan.get("tags"):
        _offer(conn, atom, {"tags": plan["tags"]})
    elif plan.get("changed"):
        conn.execute("INSERT INTO card_raw (id, atom_id, format, body, agent) VALUES (%s, %s, 'zotero', %s, 'zotero')",
                     (uuid7(), atom, json.dumps(item, ensure_ascii=False, sort_keys=True)))
    if not plan["lone"] and not plan.get("seen"):
        _item_row(conn, library, item["key"], "", atom, None, item.get("version"), None, None, at)
    for child, known in plan["files"]:
        data = child["data"]
        totals["attachments"] += 1
        object_id, n = (known[0], known[1]) if known else (None, None)
        item_key = child["key"] if plan["lone"] else item["key"]
        # the snapshot of a web page is no document (9.4): its row says no link mode, so the card does not promise a
        # file that amemo would refuse to open
        page = str(data.get("contentType") or "").partition(";")[0].strip().lower() == "text/html"
        _item_row(conn, library, item_key, child["key"], atom, (object_id, n), child.get("version"),
                  data.get("md5") if isinstance(data.get("md5"), str) else None,
                  None if page else data.get("linkMode"), at)
        if known:
            totals["files_known"] += 1
            places.note_zotero(conn, known[0], known[1], library, child["key"], at=at)


def _item_row(conn, library, item_key, attachment_key, atom, obj, version, md5, link_mode, at) -> None:
    """Строка элемента: новая или увиденная снова (оживает: trashed_at и gone_at снимаются). md5 сменился — файл
    другой: прежняя связь с объектом уходит, если новый файл amemo не знает."""
    object_id, n = obj if obj else (None, None)
    md5 = md5 if md5 and len(md5) == 32 and all(c in "0123456789abcdef" for c in md5) else None
    conn.execute(
        "INSERT INTO zotero_item (library, item_key, attachment_key, atom_id, object_id, n, version, md5, link_mode, "
        "seen_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (library, item_key, attachment_key) DO "
        "UPDATE SET atom_id = coalesce(zotero_item.atom_id, EXCLUDED.atom_id), "
        "object_id = CASE WHEN EXCLUDED.object_id IS NOT NULL THEN EXCLUDED.object_id "
        "WHEN EXCLUDED.md5 IS DISTINCT FROM zotero_item.md5 AND EXCLUDED.md5 IS NOT NULL THEN NULL "
        "ELSE zotero_item.object_id END, "
        "n = CASE WHEN EXCLUDED.object_id IS NOT NULL THEN EXCLUDED.n "
        "WHEN EXCLUDED.md5 IS DISTINCT FROM zotero_item.md5 AND EXCLUDED.md5 IS NOT NULL THEN NULL "
        "ELSE zotero_item.n END, "
        "version = coalesce(EXCLUDED.version, zotero_item.version), md5 = coalesce(EXCLUDED.md5, zotero_item.md5), "
        "link_mode = coalesce(EXCLUDED.link_mode, zotero_item.link_mode), seen_at = EXCLUDED.seen_at, "
        "trashed_at = NULL, gone_at = NULL",
        (library, item_key, attachment_key, atom, object_id, n, version, md5,
         link_mode if isinstance(link_mode, str) else None, at))


def state_of(conn: psycopg.Connection, atom_id: uuid.UUID) -> str | None:
    """Состояние строки «Документов» у карточки из Zotero: in_zotero — у неё есть вложение Zotero, файл которого
    amemo ещё не открывал (объект пуст); None — Zotero здесь ни при чём или файл уже известен (lit-17a берёт
    состояние файла как обычно; document_list.STATE говорит то же одним запросом на всю страницу)."""
    from . import files
    return "in_zotero" if files.unread(conn, atom_id) else None


def trashed(conn: psycopg.Connection, atom_id: uuid.UUID) -> bool:
    """Строка карточки «В корзине Zotero.» (9.2, шаг 2): элемент карточки лежит в корзине Zotero, а не ушёл."""
    return conn.execute("SELECT 1 FROM zotero_item WHERE atom_id = %s AND trashed_at IS NOT NULL AND gone_at IS NULL "
                        "LIMIT 1", (atom_id,)).fetchone() is not None
