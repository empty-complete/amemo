"""One local document catalogue and replacement operation, shared by both owner-facing views."""

import hashlib
import tempfile
from pathlib import Path

from . import crystals, objects, review, visibility
from .catalyst import jobs, scope
from .catalyst.citations import candidate, reference
from .catalyst.dispatch import Refused
from .ids import uuid7
from .ocfl_store import StoreError

MAX_UPLOAD = 16 * 1024 * 1024


def version_action(expected, actual, previous, incoming):
    if type(expected) is not int or expected != actual:
        raise Refused("version_conflict", 409)
    return "unchanged" if previous == incoming else "append"


def _uses(oid):
    return (
        f"(EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id=r.id AND s.object_id={oid}) OR "
        f"r.payload->'attachments' @> jsonb_build_array(jsonb_build_object('object','obj:' || {oid}::text)))"
    )


def _orphans(oid):
    """A file of this computer that no record cites yet: in the documents folder, or added where it lies (lit-6)."""
    return (
        f"((EXISTS (SELECT 1 FROM object_path p WHERE p.object_id={oid}) OR EXISTS "
        f"(SELECT 1 FROM object_place p WHERE p.object_id={oid} AND p.gone_at IS NULL)) AND NOT EXISTS "
        f"(SELECT 1 FROM sync_object so WHERE so.object_id={oid}) AND NOT EXISTS "
        f"(SELECT 1 FROM atom_revision r WHERE {_uses(oid)}))"
    )


def _manage(conn, oid, allowed):
    return conn.execute(
        "SELECT NOT EXISTS(SELECT 1 FROM sync_object WHERE object_id=%(id)s) AND NOT EXISTS "
        "(SELECT 1 FROM atom_revision r JOIN atom a ON a.id=r.atom_id WHERE "
        + _uses("%(id)s::uuid")
        + " AND (NOT a.crystal=ANY(%(crystals)s::uuid[]) OR EXISTS (SELECT 1 FROM remote WHERE crystal=a.crystal) OR NOT "
        + visibility.sql("a")
        + " OR NOT "
        + visibility.revision_sql("r")
        + "))",
        {"id": oid, "crystals": allowed},
    ).fetchone()[0]


def catalog(conn, owner, *, offset=0, only=None, limit=30, store=None):
    if visibility.current() is None:
        raise Refused("scope_unavailable", 403)
    main = crystals.main_id(conn)
    if scope.current_step() is None:
        # the person: every crystal in view is theirs to manage (a cloud crystal is excluded by _manage)
        service = list(visibility.current())
    else:
        modes, _ = scope.policy_for(conn, owner)
        service = [c for c in visibility.current() if modes.get(c) == "service"]
    local_orphan = _orphans("o.id") if main in visibility.current() and visibility.current_atoms() is None else "FALSE"
    archived = (
        "(coalesce(p.archived,false) AND "
        + local_orphan
        + " AND p.version=(SELECT max(v.n) FROM object_version v WHERE v.object_id=o.id))"
    )
    rows = conn.execute(
        "SELECT o.id,o.kind,coalesce(o.original_name,o.url),o.url,p.remote_url,p.version,"
        + archived
        + ", "
        + local_orphan
        + " "
        "FROM object o LEFT JOIN document_preference p ON p.object_id=o.id WHERE "
        "(%(id)s::uuid IS NULL OR o.id=%(id)s) AND (NOT "
        + archived
        + " OR %(id)s IS NOT NULL) AND ("
        + visibility.object_sql("o.id")
        + " OR "
        + local_orphan
        + ") ORDER BY o.id LIMIT %(lim)s OFFSET %(off)s",
        {"id": only, "off": offset, "lim": limit + 1},
    ).fetchall()
    items = []
    for oid, kind, name, url, remote, preferred, archived, orphan in rows[:limit]:
        manage = main in service if orphan else _manage(conn, oid, service)
        edition = conn.execute(
            "SELECT n,size,digest FROM object_version v WHERE object_id=%s AND (%s OR "
            + visibility.object_sql("v.object_id", "v.n")
            + ") ORDER BY n DESC LIMIT 1",
            (oid, manage or orphan),
        ).fetchone()
        if edition is None:
            continue
        n, size, digest = edition
        count = conn.execute(
            "SELECT count(*) FROM atom_current r JOIN atom a ON a.id=r.atom_id WHERE "
            + _uses("%s::uuid")
            + " AND "
            + visibility.sql("a"),
            (oid, oid),
        ).fetchone()[0]
        items.append(
            dict(
                id=str(oid),
                kind=kind,
                name=name,
                url=reference(remote if preferred == n else url),
                version=n,
                size=size,
                count=count,
                manage=manage,
                archived=bool(archived),
                # where the file of the latest version lies (lit-6): copy, in_place, not_found; None — no file
                **({"state": objects.file_state(conn, store, oid, n) if kind == "file" else None,
                    "digest": digest}
                   if store is not None else {}),
            )
        )
    return {"items": items, "next": offset + limit if len(rows) > limit else None}


def document(conn, owner, oid, *, manage=False, store=None):
    found = catalog(conn, owner, only=oid, store=store)["items"]
    if not found or found[0]["archived"]:
        raise Refused("not_found", 404)
    item = found[0]
    if manage and not item["manage"]:
        raise Refused("unavailable", 403)
    return item


def atoms(conn, owner, oid, offset=0, *, graph=False):
    document(conn, owner, oid)
    limit = "" if graph else " LIMIT 51 OFFSET %s"
    rows = conn.execute(
        "SELECT a.id,coalesce(r.payload->'label'->>'ru',r.payload->'label'->>'en',a.key) "
        "FROM atom_current r JOIN atom a ON a.id=r.atom_id WHERE "
        + _uses("%s::uuid")
        + " AND "
        + visibility.sql("a")
        + " ORDER BY a.id"
        + limit,
        (oid, oid) if graph else (oid, oid, offset),
    ).fetchall()
    if graph:
        from .catalyst.orchestrator import edges

        return {
            "items": [{"id": str(key), "label": label or str(key)} for key, label in rows],
            "edges": edges(conn, [str(key) for key, _ in rows]),
        }
    return {
        "items": [{"id": str(key), "label": label or str(key)} for key, label in rows[:50]],
        "next": offset + 50 if len(rows) > 50 else None,
    }


def attach(conn, owner, oid, data):
    if len(data) > MAX_UPLOAD:
        raise Refused("document_too_large", 413)
    if document(conn, owner, oid, manage=True)["kind"] != "file":
        raise Refused("not_file", 409)
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s,53))", (owner,))
        conn.execute("DELETE FROM document_attachment WHERE expires_at<=now()")
        if (
            conn.execute(
                "SELECT count(*) FROM document_attachment WHERE owner=%s AND receipt_action IS NULL", (owner,)
            ).fetchone()[0]
            >= 8
        ):
            raise Refused("attachment_limit", 429)
        id_ = uuid7()
        conn.execute(
            "INSERT INTO document_attachment(id,owner,target,digest,bytes) VALUES (%s,%s,%s,%s,%s)",
            (id_, owner, oid, digest, data),
        )
    return {"attachment": str(id_), "size": len(data), "digest": digest}


def replace(conn, store, owner, oid, expected, attachment):
    from .catalyst.orchestrator import atom_ids

    token = atom_ids([attachment])[0]
    with conn.transaction():
        conn.execute("INSERT INTO agent(id) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
        at = objects._lock(conn)
        item = document(conn, owner, oid, manage=True)
        row = conn.execute(
            "SELECT digest,bytes,expected_version,receipt_version,receipt_action FROM document_attachment WHERE id=%s AND owner=%s AND target=%s "
            "AND expires_at>now() FOR UPDATE",
            (token, owner, oid),
        ).fetchone()
        if not row:
            raise Refused("attachment_unavailable", 404)
        digest, raw, original, saved, action = row
        if action is not None:
            if type(expected) is not int or expected != original:
                raise Refused("version_conflict", 409)
            return {"object": str(oid), "version": saved, "action": action}
        n = item["version"]
        (previous,) = conn.execute("SELECT digest FROM object_version WHERE object_id=%s AND n=%s", (oid, n)).fetchone()
        action = version_action(expected, n, previous, digest)
        if action == "append":
            n += 1
            conn.execute(
                "INSERT INTO object_version(object_id,kind,n,digest,size,recorded_at) VALUES (%s,'file',%s,%s,%s,%s)",
                (oid, n, digest, len(raw), at),
            )
            review.on_new_version(conn, oid, n, agent=owner, at=at)
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp, "incoming")
                path.write_bytes(raw)
                if store.head(oid) == n - 1:
                    objects.init_store(conn, store)
                    from . import copies
                    copies.add(conn, store, oid, n, path, item["name"], digest, user=owner,
                               message="Owner replaced the document", origin="attachment")
                elif objects.to_uploads(conn, store.docs, oid, path, item["name"], digest, at) is None:
                    # the store keeps versions in a row, and earlier versions lie in place without a copy: the new
                    # file goes to the uploads folder of the documents folder; without that folder nothing is lost
                    # either — the replacement is refused before anything is written
                    raise Refused("docs_unavailable", 503)
        conn.execute(
            "UPDATE document_attachment SET bytes=%s, expected_version=%s, receipt_version=%s, receipt_action=%s WHERE id=%s",
            (b"", expected, n, action, token),
        )
        return {"object": str(oid), "version": n, "action": action}


def consequences(conn, owner, oid, body):
    """Preview and commit use the same locked projection. A preference never unlinks historical bytes."""
    if body.get("action") not in {"archive", "remote"} or set(body) - {
        "action",
        "url",
        "expected_version",
        "fingerprint",
    }:
        raise Refused("invalid_action")
    url = reference(body.get("url")) if body["action"] == "remote" else None
    if body["action"] == "remote" and url is None:
        raise Refused("invalid_url")
    with conn.transaction():
        objects._lock(conn)
        item = document(conn, owner, oid, manage=True)
        version_action(body.get("expected_version"), item["version"], "", "")
        rows = conn.execute(
            "SELECT r.id FROM atom_revision r WHERE " + _uses("%s::uuid") + " ORDER BY r.id", (oid, oid)
        ).fetchall()
        allowed = body["action"] == "remote" or not rows
        fp = jobs.digest([item, [str(r[0]) for r in rows], url, body["action"]])
        if "fingerprint" in body:
            if not allowed or body["fingerprint"] != fp:
                raise Refused("preview_changed", 409)
            conn.execute(
                "INSERT INTO document_preference(object_id,version,remote_url,archived) VALUES (%s,%s,%s,%s) "
                "ON CONFLICT(object_id) DO UPDATE SET version=excluded.version,remote_url=excluded.remote_url,"
                "archived=excluded.archived",
                (oid, item["version"], url, body["action"] == "archive"),
            )
        return dict(
            fingerprint=fp, allowed=allowed, version=item["version"], revisions=len(rows), url=url
        )


def candidates(conn, store, owner, oid, revision):
    """Resolve visible historical quotes against the latest readable edition, leaving old evidence untouched."""
    item = document(conn, owner, oid)
    rows = conn.execute(
        "SELECT r.payload->'sources'->s.position FROM source s JOIN atom_revision r ON r.id=s.atom_revision_id "
        "JOIN atom a ON a.id=r.atom_id WHERE s.object_id=%s AND r.id=%s AND "
        + visibility.sql("a")
        + " AND "
        + visibility.revision_sql("r")
        + " ORDER BY s.position",
        (oid, revision),
    ).fetchall()
    if not rows:
        raise Refused("not_found", 404)
    try:
        pages = objects.text(conn, store, oid, item["version"])
    except (StoreError, OSError):
        # файла здесь нет и текста не сохранено: понятный ответ, не 500 (рецензия readers-10)
        raise Refused("file_not_here", 404) from None
    return {
        "version": item["version"],
        "items": [candidate(pages, src.get("quote"), src.get("prefix", ""), src.get("suffix", "")) for (src,) in rows],
    }
