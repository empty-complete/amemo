"""Файл облачного кристалла в блоке файла (lit-31; литература 10.7): что держит сервер, кто прислал файл и что
человек может сделать.

  view(conn, object_id, digest) — {crystal, crystal_id, remote, stored, mine, sender, may_take_back, cached} или None, когда
    объект не из облачного кристалла.
  taken(conn, object_id) — версии объекта, которые автор забрал с сервера (cloud_file.taken_at), по номеру.
  settle(conn, store, object_id, remove=…) — «Убрать» или «Оставить» после «Автор забрал файл: N». Копию участника
    чужое действие не убирает: её убирает только это нажатие самого человека."""
from __future__ import annotations

import psycopg


def _remote(conn, object_id):
    return conn.execute(
        "SELECT r.id, r.name, r.crystal_name, r.role, so.origin, r.crystal FROM sync_object so JOIN remote r ON r.id = so.remote "
        "WHERE so.object_id = %s ORDER BY so.origin = 'local' DESC, r.added_at LIMIT 1", (object_id,)).fetchone()


def view(conn: psycopg.Connection, object_id, digest: str | None) -> dict | None:
    from . import sync, view_cache
    row = _remote(conn, object_id)
    if row is None or digest is None:
        return None
    remote_id, name, crystal_name, role, origin, crystal_id = row
    mine = origin == "local"
    state = conn.execute("SELECT stored, send FROM cloud_file WHERE remote = %s AND digest = %s",
                         (remote_id, digest)).fetchone()
    stored_, send = state if state is not None else (None, None)
    if stored_ is not None:
        stored = bool(stored_)
    elif mine:
        # the own file: on the server when the tick «Отправить файл» was on, or sent before lit-31 (no choice)
        stored = send is not False
    else:
        stored = True                       # an older server names no state: a pulled file is there, as before
    sender = None
    if not mine:
        # the author of the first record of the crystal that cites the file: the server gives no name of a sender
        got = conn.execute(
            "SELECT coalesce(p.name, g.name, g.id) FROM source s JOIN atom_revision r ON r.id = s.atom_revision_id "
            "JOIN changeset c ON c.id = r.changeset_id JOIN agent g ON g.id = c.agent "
            "LEFT JOIN person p ON p.uid = c.person "
            "WHERE s.object_id = %s ORDER BY r.recorded_at, r.id LIMIT 1", (object_id,)).fetchone()
        sender = got[0].removeprefix("person:") if got else None
    return {"crystal": crystal_name, "crystal_id": str(crystal_id) if crystal_id else None, "remote": name, "stored": stored, "mine": mine, "sender": sender,
            # an older server (0.1.0a18) has no DELETE of a file: it names no files_optional
            "may_take_back": stored and (mine or role == "admin") and crystal_id is not None
            and sync.server_has(conn, crystal_id, "files_optional"),
            "cached": view_cache.file_of(digest) is not None}


def taken(conn: psycopg.Connection, object_id) -> list[int]:
    return [r[0] for r in conn.execute(
        "SELECT DISTINCT v.n FROM object_version v JOIN cloud_file cf ON cf.digest = v.digest "
        "JOIN sync_object so ON so.remote = cf.remote AND so.object_id = v.object_id "
        # only a colleague's file: the person's own document published with the tick is not «taken» from her
        "WHERE v.object_id = %s AND so.origin = 'pulled' AND cf.taken_at IS NOT NULL ORDER BY v.n",
        (object_id,)).fetchall()]


def absence(conn: psycopg.Connection, object_id, n: int) -> str:
    """Why the server holds no bytes of this version: «taken» — the author took them back; «not_sent» — they never went
    (a document cited without «Отправить файл»), which must not be told as somebody's act."""
    return "taken" if n in taken(conn, object_id) else "not_sent"


def settle(conn: psycopg.Connection, store, object_id, *, remove: bool, by: str) -> dict:
    """«Убрать»: копии забранных версий уходят из хранилища (только объект своего отпечатка: старый объект
    хранилища с другими версиями остаётся; копия, которая — единственный файл своего документа человека, тоже
    остаётся, copies.only_own); «Оставить»: копия остаётся. В обоих случаях строка гаснет."""
    from . import copies, objects
    object_id = objects.object_uuid(object_id)
    numbers = taken(conn, object_id)
    removed = 0
    with conn.transaction():
        objects._lock(conn)
        for n in numbers:
            digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                  (object_id, n)).fetchone()[0]
            # the same bytes are the file of the person's own document and lie nowhere else: they stay
            if remove and not copies.only_own(conn, store, digest):
                got = copies.where(conn, store, digest)
                if got is not None and got[0] == "digest":
                    store.drop(digest)
                    conn.execute("DELETE FROM object_copy WHERE digest = %s", (digest,))
                    removed += 1
                elif got is not None and set(copies._holder_digests(store, *got[:2])) == {digest}:
                    store.drop(got[1])
                    conn.execute("DELETE FROM object_copy WHERE digest = %s", (digest,))
                    removed += 1
            conn.execute("UPDATE cloud_file SET taken_at = NULL WHERE digest = %s AND remote IN (SELECT remote FROM "
                         "sync_object WHERE object_id = %s)", (digest, object_id))
    return {"removed": removed}


def witnesses(conn: psycopg.Connection, revision_id) -> dict[int, dict]:
    """«Сверено у автора» / «Сверено у участника» и «Анна, 21 декабря» у источников ревизии (lit-31, литература
    10.6): по месту источника — {by: author или member, name, at}. Свой итог первым, иначе новейший (как
    witness.best). Читает строки source_witness, которые пишут lit-30a (приём) и lit-30b (recheck). Id сменили — своя
    сверка стоит под прежним uid (он подписан), а ревизия — под нынешним: это один человек (person_was)."""
    from . import witness
    if revision_id is None or conn.execute("SELECT to_regclass('source_witness')").fetchone()[0] is None:
        return {}
    row = conn.execute("SELECT coalesce(r.origin, r.id), c.person FROM atom_revision r JOIN changeset c "
                       "ON c.id = r.changeset_id WHERE r.id = %s", (revision_id,)).fetchone()
    if row is None:
        return {}
    wire, author = row
    mine = witness._mine(conn)[0]
    if mine:                                    # on a server nobody is «me»
        mine |= {r[0] for r in conn.execute("SELECT uid FROM person_was").fetchall()}
    out = {}
    for position, person, at, name in conn.execute(
            "SELECT DISTINCT ON (w.position) w.position, w.person, w.checked_at, p.name FROM source_witness w "
            f"LEFT JOIN person p ON p.uid = w.person WHERE w.revision_wire = %s AND {witness.counted('w')} "
            "ORDER BY w.position, (w.person = ANY(%s::uuid[])) DESC, w.checked_at DESC",
            (wire, list(mine))).fetchall():
        same = person == author or {person, author} <= mine
        out[position] = {"by": "author" if same else "member", "name": name, "at": at.isoformat()}
    return out
