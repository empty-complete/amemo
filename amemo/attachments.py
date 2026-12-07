"""Resolve a revision's supplemental files to immutable object versions."""

from __future__ import annotations


class AttachmentError(ValueError):
    def __init__(self, position: int, code: str, message: str):
        super().__init__(message)
        self.position = position
        self.code = code


def views(conn, files: list[dict]) -> list[dict]:
    """Return display metadata in payload order and check any client-supplied digest."""
    if not files:
        return []
    ids = [file["object"].removeprefix("obj:") for file in files]
    versions = [file["object_version"] for file in files]
    rows = conn.execute(
        "SELECT o.original_name, o.media_type, v.digest "
        "FROM unnest(%s::uuid[], %s::numeric[]) WITH ORDINALITY AS f(id, n, position) "
        "LEFT JOIN object o ON o.id = f.id AND o.kind = 'file' "
        "LEFT JOIN object_version v ON v.object_id = o.id AND v.n = f.n ORDER BY f.position",
        (ids, versions),
    ).fetchall()
    result = []
    for i, (file, (name, media_type, digest)) in enumerate(zip(files, rows, strict=True)):
        if not digest:
            raise AttachmentError(i, "version_missing",
                                  f"No file version {file['object_version']} for {file['object']}")
        if file.get("digest") is not None and file["digest"] != digest:
            raise AttachmentError(i, "digest_mismatch",
                                  f"The digest does not match version {file['object_version']} of {file['object']}")
        result.append({"object": file["object"], "object_version": file["object_version"], "digest": digest,
                       "label": file.get("name") or name, "media_type": media_type})
    return result


def pin(conn, payload: dict) -> dict:
    files = payload.get("attachments")
    if not files:
        return payload
    pinned = [{**file, "digest": view["digest"]} for file, view in zip(files, views(conn, files), strict=True)]
    return {**payload, "attachments": pinned}
