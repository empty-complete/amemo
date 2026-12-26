"""«Прочитать» в разделе Zotero: библиотека → карточки (спецификация литературы, разделы 9.1–9.3; план, lit-34a).

Zotero по желанию. Переключатель раздела выключен (zotero_link «user», enabled), и пока он выключен, amemo не шлёт
Zotero ни одного запроса: ни при запуске, ни по расписанию, ни из этого модуля. Всё здесь начинается с нажатия.

  settings(conn) — что помнит раздел: переключатель, коллекции, «Вся библиотека», последнее чтение;
  set_settings(conn, body) — переключатель и выбор (PUT /zotero); запроса к Zotero нет;
  connect(base=…) — есть ли Zotero (state клиента): одна строка ответа раздела 9.1;
  collections(conn, base=…) — коллекции библиотеки для выбора;
  read(conn, store, docs, agent=…, base=…) — прочитать отмеченное: родительский элемент — карточка, вложение —
    место; вложение без родителя — карточка только с названием. Ни одного файла не читает.

Как читает (9.2): страницами по 100; без галочки «Заметки и выделения» (её нет до lit-36) просит элементы без
заметок (itemType=-note) и всё равно пропускает заметки и выделения сам — на случай, если Zotero этот отбор не знает
(П9.29). md5 вложения от Zotero — первый отпечаток (9.3): совпал с object_facts.md5 известного файла — это тот же
файл, у него появляется место Zotero (places.note_zotero), и он не читается (П9.17). Иначе объект пуст до первого
открытия или цитаты (lit-35); строка такого документа — «В Zotero».

Поля элемента ложатся в карточку с происхождением zotero (map.bib); исходный JSON — в card_raw; теги — предложением
карточки «Теги: 5» (card_proposal.fields.tags), в bib.keyword их нет (П9.7). Карточку пишет нажавший человек
(check.submit с card_origin="zotero"): программа карточку ещё не пишет (до lit-16).

Уже прочитанный элемент второй раз карточки не даёт: изменения приносит «Обновить» (lit-34b). Вид работы doc_job —
zotero: одна работа за раз, счёт идёт по страницам.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from .. import check, places
from ..ids import uuid7
from ..ocfl_store import ObjectStore
from . import client, map as zmap
from .client import ZOTERO_URL, ZoteroError

JOB = "zotero"
BATCH = 100                     # карточек в одном пакете записи
SKIP = ("note", "annotation")   # заметки и выделения — до галочки lit-36 не читаются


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
    job = conn.execute("SELECT id, state, total, done, failed, params, started_at, finished_at FROM doc_job "
                       "WHERE kind = %s ORDER BY started_at DESC LIMIT 1", (JOB,)).fetchone()
    return {
        "enabled": bool(user and user[1]),
        "picked": list(user[2]) if user else [],
        "whole": bool(user and user[3]),
        "notes": bool(user and user[4]),
        "read_at": user[5].isoformat() if user and user[5] else None,
        "groups": [{"library": k, "enabled": r[1]} for k, r in rows.items() if k != "user"],
        "job": None if job is None else {
            "id": str(job[0]), "state": job[1], "total": job[2], "done": job[3], "failed": job[4],
            "result": (job[5] or {}).get("result"), "started_at": job[6].isoformat(),
            "finished_at": job[7].isoformat() if job[7] else None},
    }


def set_settings(conn: psycopg.Connection, body: dict) -> dict:
    """PUT /zotero: {enabled?, picked?, whole?}. Только запоминает; к Zotero не обращается."""
    if not isinstance(body, dict):
        raise ReadError("bad_request", "a JSON object is required", 400)
    enabled, picked, whole = body.get("enabled"), body.get("picked"), body.get("whole")
    if enabled is not None and not isinstance(enabled, bool) or whole is not None and not isinstance(whole, bool):
        raise ReadError("bad_request", "enabled and whole: true or false", 400)
    if picked is not None and (not isinstance(picked, list) or len(picked) > 1000 or not all(
            isinstance(k, str) and client._KEY.fullmatch(k) for k in picked)):
        raise ReadError("bad_request", "picked: a list of keys of Zotero collections", 400)
    with conn.transaction():
        conn.execute("INSERT INTO zotero_link (library) VALUES ('user') ON CONFLICT DO NOTHING")
        if enabled is not None:
            conn.execute("UPDATE zotero_link SET enabled = %s WHERE library = 'user'", (enabled,))
        if picked is not None:
            conn.execute("UPDATE zotero_link SET picked = %s WHERE library = 'user'",
                         (json.dumps(list(dict.fromkeys(picked))),))
        if whole is not None:
            conn.execute("UPDATE zotero_link SET whole = %s WHERE library = 'user'", (whole,))
    return settings(conn)


def _require_on(conn) -> None:
    row = conn.execute("SELECT enabled FROM zotero_link WHERE library = 'user'").fetchone()
    if not (row and row[0]):
        raise ReadError("zotero_off", "Zotero is switched off in the settings")


# --- Zotero


def connect(*, base: str = ZOTERO_URL) -> dict:
    """Строка раздела 9.1: ready или вид ошибки (closed, silent, forbidden, version, wsl). Не бросает."""
    found = client.state(base=base)
    kind = found.kind
    if kind == "closed" and base == ZOTERO_URL and _wsl_not_mirrored():
        kind = "wsl"
    return {"state": kind if kind in ("ready", "closed", "silent", "forbidden", "version", "wsl") else "silent",
            "version": found.zotero_version}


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


def collections(conn: psycopg.Connection, *, base: str = ZOTERO_URL) -> list[dict]:
    """Коллекции личной библиотеки: [{key, name, parent}] по имени. Только при включённом переключателе."""
    _require_on(conn)
    out = []
    for page in client.pages("collections", library="users/0", base=base):
        for c in page.items:
            data = c.get("data") if isinstance(c, dict) else None
            if isinstance(data, dict) and isinstance(c.get("key"), str):
                parent = data.get("parentCollection")
                out.append({"key": c["key"], "name": str(data.get("name") or c["key"]),
                            "parent": parent if isinstance(parent, str) else None})
    return sorted(out, key=lambda c: c["name"].lower())


# --- чтение


def _gather(library: str, link: dict, *, base: str, server_id: str | None) -> tuple[dict, bool, int | None]:
    """Элементы отмеченного: {ключ: элемент}, полон ли список (прочитано столько, сколько Total-Results), версия
    библиотеки первой страницы. Заметки и выделения пропускаются здесь же (П9.29)."""
    params = {} if link["notes"] else {"itemType": "-note"}
    paths = ["items"] if link["whole"] else [f"collections/{k}/items" for k in link["picked"]]
    found: dict = {}
    complete, version = True, None
    for path in paths:
        got, total = 0, None
        for page in client.pages(path, params, library=_path(library), base=base, server_id=server_id):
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
                for child in page.items:
                    data = child.get("data") if isinstance(child, dict) else None
                    ckey = child.get("key") if isinstance(child, dict) else None
                    if isinstance(data, dict) and isinstance(ckey, str) and client._KEY.fullmatch(ckey) \
                            and data.get("itemType") not in SKIP:
                        found[ckey] = child
    return found, complete, version


def _known_file(conn, md5: str | None) -> tuple[uuid.UUID, int, str] | None:
    """Версия файла, которую amemo уже знает, по md5 от Zotero (9.3): (object_id, n, digest) или None."""
    if not md5:
        return None
    row = conn.execute(
        "SELECT v.object_id, v.n, v.digest FROM object_facts f JOIN object_version v ON v.digest = f.digest "
        "WHERE f.md5 = %s ORDER BY v.recorded_at DESC LIMIT 1", (md5,)).fetchone()
    return (row[0], row[1], row[2]) if row else None


def _card_of(conn, library: str, item_key: str) -> uuid.UUID | None:
    row = conn.execute("SELECT atom_id FROM zotero_item WHERE library = %s AND item_key = %s AND atom_id IS NOT NULL "
                       "LIMIT 1", (library, item_key)).fetchone()
    return row[0] if row else None


def _body(bib: dict, label: str, own: tuple | None, ref: str) -> dict:
    lang = bib.get("language") if isinstance(bib.get("language"), str) else "ru"
    body: dict = {"ref": ref, "kind": "document", "label": {lang: label or "Zotero"}, "bib": bib}
    if own is not None:
        body["sources"] = [{"object": f"obj:{own[0]}", "object_version": own[1], "digest": own[2]}]
    return body


def _write_cards(conn, store, docs, plans: list[dict], *, agent: str) -> list[uuid.UUID | None]:
    """Карточки пакетами: пакет отклонён — каждую карточку пакета отдельно, чтобы одна не держала другие."""
    out: list[uuid.UUID | None] = []
    for start in range(0, len(plans), BATCH):
        chunk = plans[start:start + BATCH]
        result = check.submit(conn, store, docs, [check.Proposal("atom", p["body"]) for p in chunk], agent=agent,
                              card_origin="zotero", reason="Zotero")
        if result.state == "approved":
            out.extend(uuid.UUID(str(r["record_id"])) for r in result.records)
            continue
        for p in chunk:
            one = check.submit(conn, store, docs, [check.Proposal("atom", p["body"])], agent=agent,
                               card_origin="zotero", reason="Zotero")
            out.append(uuid.UUID(str(one.records[0]["record_id"])) if one.state == "approved" else None)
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
    _require_on(conn)
    links = [{"library": r[0], "picked": list(r[1]), "whole": r[2], "notes": False, "server_id": r[3]}
             for r in conn.execute("SELECT library, picked, whole, server_id FROM zotero_link WHERE enabled "
                                   "ORDER BY library")]
    if not any(link["whole"] or link["picked"] for link in links):
        raise ReadError("zotero_nothing_picked", "pick collections or the whole library first")
    return links


def ready(conn: psycopg.Connection, *, base: str = ZOTERO_URL) -> None:
    """Проверки до работы, по нажатию «Прочитать»: переключатель, выбор, работа не идёт, Zotero отвечает. Отказ —
    ReadError или ZoteroError; так человек видит причину сразу, а не в итоге работы."""
    _links(conn)
    if conn.execute("SELECT 1 FROM doc_job WHERE kind = %s AND state = 'running'", (JOB,)).fetchone():
        raise ReadError("zotero_busy", "Zotero is being read already")
    found = client.state(base=base)
    if found.kind != "ready":
        raise ZoteroError(found.kind)


def start(conn: psycopg.Connection, *, agent: str, base: str = ZOTERO_URL) -> uuid.UUID:
    """«Прочитать» нажато: проверки (ready) и строка работы zotero; саму работу ведёт read(job=…)."""
    ready(conn, base=base)
    return _start_job(conn, agent)


def read(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str,
         base: str = ZOTERO_URL, job: uuid.UUID | None = None) -> dict:
    """Прочитать отмеченное в каждой включённой библиотеке. Ответ: {new, known, attachments, files_known,
    complete, failed}. Отказы до любого запроса: zotero_off, zotero_nothing_picked, zotero_busy; Zotero не
    ответил — ZoteroError (карточки прочитанных раньше библиотек остаются, работа — failed с видом ошибки)."""
    try:
        links = _links(conn)
    except ReadError:
        if job is not None:
            _end_job(conn, job, "failed", total=None, done=0, failed=0, result={"error": "zotero_off"})
        raise
    job = job if job is not None else _start_job(conn, agent)
    totals = {"new": 0, "known": 0, "attachments": 0, "files_known": 0, "failed": 0, "complete": True}
    try:
        for link in links:
            if not (link["whole"] or link["picked"]):
                continue
            _read_library(conn, store, docs, link, totals, agent=agent, base=base, job=job)
    except BaseException as e:
        error = e.kind if isinstance(e, ZoteroError) else "failed"
        _end_job(conn, job, "failed", total=None, done=totals["new"] + totals["known"], failed=totals["failed"],
                 result={**totals, "error": error})
        raise
    _end_job(conn, job, "done", total=totals["new"] + totals["known"], done=totals["new"] + totals["known"],
             failed=totals["failed"], result=totals)
    return totals


def _read_library(conn, store, docs, link: dict, totals: dict, *, agent: str, base: str, job: uuid.UUID) -> None:
    library = link["library"]
    state = client.state(base=base)
    if state.kind != "ready":
        raise ZoteroError(state.kind)
    items, complete, version = _gather(library, link, base=base, server_id=state.server_id)
    totals["complete"] = totals["complete"] and complete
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
    for item in parents:
        key, data = item["key"], item["data"]
        lone = data.get("itemType") == "attachment"
        children = [item] if lone else attachments.get(key, [])
        atom = _card_of(conn, library, key)
        files = [(child, _known_file(conn, child["data"].get("md5"))) for child in children]
        if atom is not None:
            totals["known"] += 1
            plans.append({"item": item, "files": files, "atom": atom, "lone": lone})
            continue
        bib = {"type": "document", "title": zmap.attachment_title(data)} if lone else zmap.bib(data)
        if lone and (lang := zmap.bib({"title": bib["title"]}).get("language")):
            bib["language"] = lang
        own = next((f for _, f in files if f is not None), None)
        plans.append({"item": item, "files": files, "atom": None, "lone": lone,
                      "body": _body(bib, bib.get("title") or "", own, f"@z{len(plans)}"),
                      "tags": [] if lone else zmap.tags(data)})
    # родители вложений, которых нет среди прочитанного (прочитаны раньше): место ложится к их карточке
    for parent_key, children in attachments.items():
        if parent_key in items:
            continue
        atom = _card_of(conn, library, parent_key)
        if atom is not None:
            plans.append({"item": {"key": parent_key, "version": None, "data": {}}, "atom": atom, "lone": False,
                          "files": [(c, _known_file(conn, c["data"].get("md5"))) for c in children], "seen": True})
    new = [p for p in plans if p["atom"] is None]
    for plan, atom in zip(new, _write_cards(conn, store, docs, new, agent=agent)):
        plan["atom"] = atom
        if atom is None:
            totals["failed"] += 1
        else:
            totals["new"] += 1
    at = _now()
    with conn.transaction():
        for plan in plans:
            if plan["atom"] is None:
                continue
            _remember(conn, library, plan, at=at, totals=totals)
        conn.execute("UPDATE zotero_link SET server_id = %s, version = %s, read_at = %s WHERE library = %s",
                     (state.server_id, version, at, library))
        conn.execute("UPDATE doc_job SET done = done + %s WHERE id = %s", (len(plans), job))


def _remember(conn, library: str, plan: dict, *, at: datetime, totals: dict) -> None:
    """Строки zotero_item, места Zotero известных файлов, исходный JSON и предложение тегов новой карточки."""
    item, atom = plan["item"], plan["atom"]
    if "body" in plan:
        conn.execute("INSERT INTO card_raw (id, atom_id, format, body, agent) VALUES (%s, %s, 'zotero', %s, 'zotero')",
                     (uuid7(), atom, json.dumps(item, ensure_ascii=False, sort_keys=True)))
        if plan.get("tags"):
            conn.execute("INSERT INTO card_proposal (id, atom_id, origin, fields) VALUES (%s, %s, 'zotero', %s)",
                         (uuid7(), atom, json.dumps({"tags": plan["tags"]}, ensure_ascii=False)))
    if not plan["lone"] and not plan.get("seen"):
        _item_row(conn, library, item["key"], "", atom, None, item.get("version"), None, None, at)
    for child, known in plan["files"]:
        data = child["data"]
        totals["attachments"] += 1
        object_id, n = (known[0], known[1]) if known else (None, None)
        item_key = child["key"] if plan["lone"] else item["key"]
        _item_row(conn, library, item_key, child["key"], atom, (object_id, n), child.get("version"),
                  data.get("md5") if isinstance(data.get("md5"), str) else None, data.get("linkMode"), at)
        if known:
            totals["files_known"] += 1
            places.note_zotero(conn, known[0], known[1], library, child["key"], at=at)


def _item_row(conn, library, item_key, attachment_key, atom, obj, version, md5, link_mode, at) -> None:
    object_id, n = obj if obj else (None, None)
    conn.execute(
        "INSERT INTO zotero_item (library, item_key, attachment_key, atom_id, object_id, n, version, md5, link_mode, "
        "seen_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (library, item_key, attachment_key) DO "
        "UPDATE SET atom_id = coalesce(zotero_item.atom_id, EXCLUDED.atom_id), "
        "object_id = coalesce(EXCLUDED.object_id, zotero_item.object_id), "
        "n = CASE WHEN EXCLUDED.object_id IS NULL THEN zotero_item.n ELSE EXCLUDED.n END, "
        "md5 = coalesce(EXCLUDED.md5, zotero_item.md5), "
        "link_mode = coalesce(EXCLUDED.link_mode, zotero_item.link_mode), seen_at = EXCLUDED.seen_at",
        (library, item_key, attachment_key, atom, object_id, n, version,
         md5 if md5 and len(md5) == 32 and all(c in "0123456789abcdef" for c in md5) else None,
         link_mode if isinstance(link_mode, str) else None, at))


def state_of(conn: psycopg.Connection, atom_id: uuid.UUID) -> str | None:
    """Состояние строки «Документов» у карточки из Zotero: in_zotero — у неё есть вложение Zotero, файл которого
    amemo ещё не открывал (объект пуст); None — Zotero здесь ни при чём или файл уже известен (lit-17a берёт
    состояние файла как обычно)."""
    row = conn.execute("SELECT 1 FROM zotero_item WHERE atom_id = %s AND attachment_key <> '' AND object_id IS NULL "
                       "AND gone_at IS NULL LIMIT 1", (atom_id,)).fetchone()
    return "in_zotero" if row else None
