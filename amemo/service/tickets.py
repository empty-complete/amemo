"""Одноразовые билеты окна выбора (литература, lit-6; спецификация, раздел 6.2, правило пути 1).

Родная сторона приложения пишет выбранные пути в `<папка состояния>/document-add/<uuid>.ready` (JSON
`{"kind": "files" | "folder" | "file", "paths": [...]}`, desktop/src-tauri/src/main.rs, pick_documents); страница
шлёт службе только id билета. take берёт билет: id — UUIDv7, возраст не больше минуты (проверяет служба), взятый
билет удаляется, просроченные убираются при каждом вызове. Путь из билета дальше проходит places.allowed, как
путь человека."""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

ADD = "document-add"
MAX_AGE = 60                    # секунд: билет живёт не дольше минуты
KINDS = ("files", "folder", "file")
_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


class TicketRefused(ValueError):
    """Билета нет, он взят, просрочен или испорчен: 409 ticket_unavailable."""


def _sweep(root: Path, now: float) -> None:
    for old in root.iterdir():
        try:
            if old.stat().st_mtime < now - MAX_AGE:
                old.unlink()
        except OSError:
            pass


def take(state: Path, ticket: str, *, name: str = ADD, now: float | None = None) -> tuple[str, list[str]]:
    """(вид, пути) билета ticket; иначе TicketRefused. Билет удаляется, даже когда он испорчен."""
    now = time.time() if now is None else now
    root = Path(state) / name
    if not root.is_dir():
        raise TicketRefused("no ticket")
    _sweep(root, now)
    if not isinstance(ticket, str) or not _ID.fullmatch(ticket):
        raise TicketRefused("not a ticket")
    ready = root / f"{ticket}.ready"
    taken = root / f"{ticket}.taken"
    try:
        if not ready.is_file() or ready.is_symlink():
            raise TicketRefused("no ticket")
        if ready.stat().st_mtime < now - MAX_AGE:
            raise TicketRefused("the ticket is older than a minute")
        os.replace(ready, taken)            # второй вызов с тем же id билета уже не найдёт
    except OSError:
        raise TicketRefused("no ticket") from None
    try:
        body = json.loads(taken.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        body = None
    finally:
        try:
            taken.unlink()
        except OSError:
            pass
    if not isinstance(body, dict) or body.get("kind") not in KINDS or not isinstance(body.get("paths"), list) \
            or not all(isinstance(p, str) and p for p in body["paths"]) or not body["paths"]:
        raise TicketRefused("a broken ticket")
    return body["kind"], body["paths"]
