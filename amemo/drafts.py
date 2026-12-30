"""Quick-capture drafts on disk (plan 2026-12-04-amemo-offline-capture): files in <AMEMO_STATE>/drafts, shared by the
service (PUT /api/v1/drafts for the web editor) and the Windows shell (desktop/src-tauri/src/drafts.rs, its offline
screen while the service is stopped). Format version 1:

    {"v": 1, "id": "<32 lowercase hex>", "text": "<verbatim>", "slot": "ru" | "en", "about": null | "<ref>",
     "vault": null | "<base_id>", "updated": "<ISO-8601 UTC>"[, "crystal": "<crystal UUID>"][, "typing": true]
     [, "also": ["<ref>", …]][, "links": ["<ref>", …]][, "pasted": [[from, to], …]]}

"crystal" (optional) is the crystal chosen in the editor (amemo.crystals): the delivered note goes there; a crystal
that is gone by then leaves the draft held for a new decision. An unaddressed personal draft goes to the inbox.

"typing" (optional) says that the person is still typing: the file only keeps the words, it is a draft and never becomes
a record by itself. Saving the thought writes the file without it, as does the button of the start screen. The shell and
the service of 0.1.0a19 do not know the field: they show and deliver such a file as any other.

"also" and "links" (optional) are the records a saved thought names: those it is about after the first one, and the
targets of its [[links]]. The delivery sends them as the editor does, the same batch under the same key: whichever
comes second is a replay. 0.1.0a19 leaves both out.

"pasted" (optional) holds the places of the pieces that were pasted into the text, in characters: what stands there is
never a request to Catalyst (amemo/catalyst/requests.py). 0.1.0a19 leaves it out, and such a text counts as typed.

Layout:
- `drafts/<id>.json` — the editor's current version. Only editors write it (temporary file, fsync, rename).
- `drafts/vault.json` — {"v": 1, "base_id": …}: the vault the service last opened with this state folder. The shell
  stamps it into drafts written while the service is down; the service stamps its own base_id.
- `drafts/claims/<id>.<nonce>.json` — one exact generation claimed for delivery by an atomic rename. A newer save of
  the same draft lands in a new `<id>.json` and is never touched by that delivery.
- `drafts/held/<id>.<nonce>.json` — a claimed generation that could not be cleared: kept with "held": {reason, …}
  until the person recovers or discards it. Nothing here is deleted automatically.

Delivery (service start, and a page of the app when it loads) clears a claim only when the base holds that exact
thought for the same principal: a new write, a replay of the same key and body, or a receipt of the same agent whose
record keeps the same text in the same slot. A key reused for another text keeps the original in held/ ("conflict").
Drafts without a vault ("unbound", written before any binding) or of another vault stay where they are and are never
delivered automatically. A page names the drafts its own browser still holds (skip): they stay with that editor, which
shows them and sends them itself. A text with a private span is never written by the service (PrivateDraft) and never
delivered.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import secrets
import threading
import unicodedata
import uuid
from datetime import datetime, timezone
from pathlib import Path

from . import api, crystals, portable, private, titles
from .catalyst import destinations

log = logging.getLogger(__name__)

VERSION = 1
ID = re.compile(r"[0-9a-f]{32}")
FILE = re.compile(r"(?:(claims|held)/)?([0-9a-f]{32})(?:\.([0-9a-f]{8}))?\.json")
SLOTS = ("ru", "en")
MAX_TEXT = 1_000_000
BINDING = "vault.json"
NAMED = ("also", "links")
_delivering = threading.Lock()         # two pages that load at once: the second finds the work of the first done


class PrivateDraft(ValueError):
    """The draft text has a <private> part: it stays in the editor and is not written to the service's folder."""


class NotYours(LookupError):
    """The draft belongs to another vault, has no vault, or keeps a private original: over HTTP it is answered as
    missing (404) and never changed; its recovery belongs to the native shell."""


class Changed(ValueError):
    """The editor asked to delete a generation that is no longer the current one: the newer version stays (409)."""


def is_private(text: str) -> bool:
    """A text with a private span, by the same rule as the editor (publicText) and private.strip: an unmatched
    closing tag alone is plain text."""
    return private.strip(text) != text


def folder(state: Path | str) -> Path:
    return Path(state) / "drafts"


def _check_id(id_) -> str:
    if not isinstance(id_, str) or not ID.fullmatch(id_):
        raise ValueError("draft id: 32 lowercase hexadecimal characters are required")
    return id_


def key(id_: str, text: str) -> str:
    """Delivery key: the same thought replays with the same key; an edited text gets a new one."""
    return f"draft:{id_}:{hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _validate(draft: dict) -> dict:
    if not isinstance(draft, dict):
        raise ValueError("draft: an object {id, text, slot, about} is required")
    text, slot, about, vault = draft.get("text"), draft.get("slot"), draft.get("about"), draft.get("vault")
    _check_id(draft.get("id"))
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
        raise ValueError(f"draft text: a non-empty string of at most {MAX_TEXT} characters is required")
    if slot not in SLOTS:
        raise ValueError("draft slot: ru or en is required")
    if about is not None and (not isinstance(about, str) or not about or len(about) > 200):
        raise ValueError("draft about: a record reference or null is required")
    if vault is not None and (not isinstance(vault, str) or not vault or len(vault) > 200):
        raise ValueError("draft vault: a base id or null is required")
    crystal = draft.get("crystal")
    if crystal is not None:
        try:
            crystal = str(uuid.UUID(crystal)) if isinstance(crystal, str) else None
        except ValueError:
            crystal = None
        if crystal is None:
            raise ValueError("draft crystal: a crystal UUID or null is required")
    typing = draft.get("typing")
    if typing is not None and not isinstance(typing, bool):
        raise ValueError("draft typing: true, false or null is required")
    named = {name: draft[name] for name in NAMED if draft.get(name)}
    for name, refs in named.items():
        if not isinstance(refs, list) or not all(isinstance(ref, str) and 0 < len(ref) <= 200 for ref in refs):
            raise ValueError(f"draft {name}: a list of record references or null is required")
    return {"v": VERSION, "id": draft["id"], "text": text, "slot": slot, "about": about, "vault": vault,
            **({"crystal": crystal} if crystal else {}), **({"typing": True} if typing else {}), **named,
            **({"pasted": pasted} if (pasted := _pasted(draft.get("pasted"))) else {})}


def _pasted(value) -> list | None:
    try:
        return api._pasted(value)
    except api.BadRequest as e:
        raise ValueError(f"draft {e}") from None


def _write(path: Path, data: dict) -> None:
    """A temporary file of this writer, fsync, rename over path, fsync of the folder."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(json.dumps(data, ensure_ascii=False).encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        portable.shared(os.replace, tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    _sync_dir(path.parent)


def _sync_dir(path: Path) -> None:
    if os.name == "nt":                # no folder handles to fsync on Windows; the rename is journaled by NTFS
        return
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _owned(draft: dict | None, vault: str | None) -> bool:
    return draft is not None and draft.get("vault") == vault and not is_private(draft["text"])


def save(state: Path | str, draft: dict, *, vault: str | None) -> dict:
    """Write the editor's current version durably, bound to the service's vault, and return what was stored. An
    existing version of another vault, of none, with a private original or unreadable is never overwritten."""
    data = _validate({**draft, "vault": vault})
    if is_private(data["text"]):
        raise PrivateDraft("the draft has a <private> part: it stays in the editor and is not saved by the service")
    path = folder(state) / f"{data['id']}.json"
    if path.exists() and not _owned(_read(path), vault):
        raise NotYours("no such draft of this crystal")
    data["updated"] = _now()
    _write(path, data)
    return data


def bind(state: Path | str, base_id: str | None) -> None:
    """Record the vault this state folder serves now; the shell stamps it into drafts written offline."""
    if not base_id:
        return
    path = folder(state) / BINDING
    try:
        if json.loads(path.read_text("utf-8")).get("base_id") == base_id:
            return
    except (OSError, ValueError, AttributeError):
        pass
    _write(path, {"v": VERSION, "base_id": base_id})


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text("utf-8"))
        clean = _validate(data)
        if data.get("v") != VERSION or not path.name.startswith(clean["id"]):
            raise ValueError("unexpected version or file name")
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        log.warning("draft %s is skipped: %s", path, e)
        return None
    clean["updated"] = data.get("updated")
    if isinstance(data.get("held"), dict):
        clean["held"] = data["held"]
    return clean


def _status(draft: dict, vault: str | None) -> str:
    if is_private(draft["text"]):
        return "private"
    if draft.get("vault") is None:
        return "unbound"
    if vault is not None and draft["vault"] != vault:
        return "other_vault"
    return "typing" if draft.get("typing") else "pending"


def load_all(state: Path | str, *, vault: str | None = None) -> list[dict]:
    """Every readable draft with "file" (its token for DELETE) and "state": pending, typing, private, unbound,
    other_vault (current versions), delivering (claims) or the held reason (conflict, rejected, …). Oldest first."""
    base = folder(state)
    found = []
    for sub in ("", "claims", "held"):
        where = base / sub if sub else base
        if not where.is_dir():
            continue
        for path in sorted(where.glob("*.json")):
            token = f"{sub}/{path.name}" if sub else path.name
            if not FILE.fullmatch(token):
                continue
            draft = _read(path)
            if draft is None:
                continue
            if sub == "held":
                status = (draft.get("held") or {}).get("reason") or "held"
            elif sub == "claims":
                status = "delivering"
            else:
                status = _status(draft, vault)
            found.append({**draft, "file": token, "state": status})
    found.sort(key=lambda d: (d["updated"] or "", d["file"]))
    return found


METADATA = ("v", "id", "slot", "updated", "file", "state")


def public_listing(state: Path | str, *, vault: str | None) -> list[dict]:
    """load_all for HTTP: the text, the about reference and held details only for drafts of this vault whose text
    has no private span; everything else as metadata without content."""
    shown = []
    for d in load_all(state, vault=vault):
        if vault is not None and d.get("vault") == vault and not is_private(d["text"]):
            shown.append({k: v for k, v in d.items() if k not in ("vault", "typing", *NAMED)})     # typing: in state
        else:
            shown.append({k: d[k] for k in METADATA if k in d})
    return shown


def remove_owned(state: Path | str, id_: str, *, vault: str | None, file: str | None = None,
                 updated: str | None = None) -> None:
    """HTTP deletion: only a generation of this vault without a private original. The current version goes only
    when it is still the generation `updated` the editor saved: it is moved aside atomically, compared, and put back
    (or kept in held/ when an even newer one appeared meanwhile). A missing file is already gone."""
    _check_id(id_)
    token = file or f"{id_}.json"
    match = FILE.fullmatch(token)
    if match is None or match.group(2) != id_:
        raise ValueError("draft file: a token from the drafts list of this draft is required")
    if match.group(1) == "claims":
        raise NotYours("a draft being delivered is not changed over HTTP")
    path = folder(state) / token
    if not path.exists():
        return
    if not _owned(_read(path), vault):
        raise NotYours("no such draft of this crystal")
    if match.group(1) == "held":
        _drop(path)
        return
    if not updated:
        raise ValueError("updated: the generation the editor saved is required to delete the current version")
    aside = folder(state) / ".removed" / f"{id_}.{secrets.token_hex(4)}.json"
    aside.parent.mkdir(parents=True, exist_ok=True)
    try:
        portable.shared(os.replace, path, aside)
    except FileNotFoundError:
        return
    taken = _read(aside)
    if taken is not None and taken.get("updated") == updated and _owned(taken, vault):
        _drop(aside)
        return
    try:
        os.link(aside, path)                 # put the newer generation back, never over an even newer one
    except FileExistsError:
        _hold(state, aside, taken or {"id": id_}, "changed")
    else:
        _drop(aside)
    _sync_dir(folder(state))
    raise Changed("the draft changed after this editor saved it: the newer version stays")


def remove(state: Path | str, id_: str, file: str | None = None) -> None:
    """Delete the editor's current version, or one generation named by its token (claims/…, held/…)."""
    _check_id(id_)
    token = file or f"{id_}.json"
    match = FILE.fullmatch(token)
    if match is None or match.group(2) != id_:
        raise ValueError("draft file: a token from the drafts list of this draft is required")
    path = folder(state) / token
    try:
        portable.shared(path.unlink)
    except FileNotFoundError:
        return
    _sync_dir(path.parent)


# #tag as the quick editor reads it (web/src/features/write/tokens.ts, hashtagsOf): in the NFC text, after a space
# (JavaScript's \s, not Python's) or at the start, letters, digits, _ and -, with at least one letter (#5 and #½ are
# numbers, not tags). [[…]] labels are links, not tags, and a # right after one does not stand after a space.
# web/src/features/write/hashtagSamples.json holds the cases both readers are tested on.
_JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_TAG = re.compile(rf"(?:^|(?<=[{_JS_SPACE}]))#([\w-]+)")        # \w in str patterns: \p{L}, \p{N} and _
_BRACKETS = re.compile(r"\[\[[^\[\]\n]*\]\]")


def hashtags(text: str) -> list[str]:
    """The #tags of a thought in order, once each regardless of case (the first spelling wins), as the editor saves."""
    out: list[str] = []
    text = _BRACKETS.sub(lambda b: "\0" * len(b.group()), unicodedata.normalize("NFC", text))
    for m in _TAG.finditer(text):
        tag = m.group(1)
        if any(ch.isalpha() for ch in tag) and not any(t.lower() == tag.lower() for t in out):
            out.append(tag)
    return out


def known(found: list[str], tag: str) -> str | None:
    """The spelling tag already has among found (tags of the pool, most frequent first), as tagPool.ts knownSpelling:
    the same tag if it is there, else the first one that differs only in case; None — a new tag."""
    return tag if tag in found else next((t for t in found if t.lower() == tag.lower()), None)


def spelling(conn, tags: list[str]) -> list[str]:
    """The spelling each tag already has in the pool, once each, as the editor takes it at save (tagPool.ts,
    poolSpelling): the same tag if it is there, else the most frequent one that differs only in case, else as written."""
    out: list[str] = []
    for tag in tags:
        tag = known([t["tag"] for t in api.tag_counts(conn, q=tag, limit=200)], tag) or tag
        if tag not in out:
            out.append(tag)
    return out


class Speller:
    """One spelling per tag for a whole run (a migration, a notes upload): the notes are spelled before any is written,
    so the pool alone would give «Работа» to one note and «работа» to the next. The first spelling of a tag in the run
    wins: the pool's (spelling, asked once per tag), else the first note's."""

    def __init__(self, conn):
        self.conn = conn
        self.known: dict[str, str] = {}

    def __call__(self, tags: list[str]) -> list[str]:
        out: list[str] = []
        for tag in tags:
            key = tag.lower()
            if key not in self.known:
                self.known[key] = spelling(self.conn, [tag])[0]
            if self.known[key] not in out:
                out.append(self.known[key])
        return out


def proposal(draft: dict, conn=None) -> list[dict]:
    """The same note the quick editor submits (web/src/features/write/QuickWrite.tsx): the mechanical title
    (amemo.titles, the rules of title.ts), the whole text verbatim as the body, in the slot captured with the draft,
    and its #tags in the tags, so a thought delivered here reaches the tag pool like one the editor sent; with conn
    each tag takes the spelling the pool already has (spelling), as the editor does."""
    slot, text = draft["slot"], draft["text"]
    label = titles.title_of(text)
    payload = {"ref": "@n0", "kind": "note", "basis": "author", "label": {slot: label},
               "summary_plain": {slot: label}, "body": {slot: text}}
    if about := [ref for ref in (draft.get("about"), *draft.get("also", ())) if ref]:
        payload["about"] = about
    if tags := hashtags(text):
        payload["tags"] = spelling(conn, tags) if conn is not None else tags
    return [{"target": "atom", "payload": payload}]


def _claim(state: Path | str, id_: str) -> Path | None:
    """Move exactly the current generation of <id>.json into claims/ (atomic rename); None — it is gone."""
    claims = folder(state) / "claims"
    claims.mkdir(parents=True, exist_ok=True)
    target = claims / f"{id_}.{secrets.token_hex(4)}.json"
    try:
        portable.shared(os.replace, folder(state) / f"{id_}.json", target)
    except FileNotFoundError:
        return None
    _sync_dir(claims)
    _sync_dir(folder(state))
    return target


def _drop(path: Path) -> None:
    portable.shared(path.unlink, missing_ok=True)
    _sync_dir(path.parent)


def _hold(state: Path | str, claim: Path, draft: dict, reason: str, **extra) -> None:
    """Keep a claimed generation durably in held/ (same name: holding again is idempotent), then drop the claim."""
    data = {k: draft.get(k) for k in ("id", "text", "slot", "about", "vault", "updated")}
    data |= {k: draft[k] for k in ("crystal", "pasted", *NAMED) if draft.get(k)}
    data = {"v": VERSION, **data, "held": {"reason": reason, "at": _now(), **extra}}
    _write(folder(state) / "held" / claim.name, data)
    _drop(claim)


def _put_back(state: Path | str, claim: Path, id_: str) -> None:
    """A claimed generation that is being typed goes back to the editor; a newer save of it already stands there."""
    try:
        os.link(claim, folder(state) / f"{id_}.json")
    except FileExistsError:
        pass
    _sync_dir(folder(state))
    _drop(claim)


def _receipt(conn, client_key: str):
    return conn.execute("SELECT agent, response FROM submit_receipt WHERE client_key = %s", (client_key,)).fetchone()


def _same_thought(conn, client_key: str, agent: str, draft: dict) -> bool:
    """A receipt under client_key is this thought of this principal: same agent, and its record's current body keeps
    exactly this text in this slot after the base's NFC canonicalisation (the title may differ, the text may not)."""
    row = _receipt(conn, client_key)
    if row is None or row[0] != agent:
        return False
    records = (row[1] or {}).get("records") or []
    record_id = records[0].get("record_id") if records else None
    if not record_id:
        return False
    body = conn.execute("SELECT payload->'body'->>%s FROM atom_current WHERE atom_id = %s",
                        (draft["slot"], record_id)).fetchone()
    # the base keeps strings in NFC (amemo/canon.py): canonical content is the NFC text, compared exactly
    return body is not None and body[0] == unicodedata.normalize("NFC", draft["text"])


def _deliver_claim(conn, store, docs, state, claim: Path, *, agent: str, vault: str, report: dict) -> None:
    draft = _read(claim)
    if draft is None:
        return
    id_ = draft["id"]
    status = _status(draft, vault)
    if status == "typing":                          # the person went on typing just before the claim
        _put_back(state, claim, id_)
        report["held"][id_] = status
        return
    if status != "pending":                         # the claimed generation turned private or is not this vault's
        _hold(state, claim, draft, status)
        report["held"][id_] = status
        return
    client_key = key(id_, draft["text"])
    try:
        proposals = proposal(draft, conn)
        links = [{"rel": "see_also", "src": "@n0", "dst": ref} for ref in draft.get("links", ())]
        explicit = draft.get("crystal")
        target = destinations.for_submit(conn, proposals, explicit, owner=agent, external=False)
        api.submit(conn, store, docs, agent=agent, proposals=proposals, links=links, client_key=client_key,
                   crystal=target, inferred_destination=explicit is None, typed=True,        # быстрая запись — строка 1
                   pasted=draft.get("pasted"))
    except api.ReceiptConflict:
        if not _same_thought(conn, client_key, agent, draft):
            row = _receipt(conn, client_key)
            records = (row[1] or {}).get("records") or [] if row else []
            _hold(state, claim, draft, "conflict", key=client_key,
                  record=records[0].get("ref") if records else None)
            report["held"][id_] = "conflict"
            return
    except (api.CheckRejected, api.BadRequest, api.Forbidden, crystals.CrystalError) as e:
        _hold(state, claim, draft, "rejected", message=str(e)[:500])
        report["failed"][id_] = str(e)
        return
    _drop(claim)
    report["delivered"].append(id_)


def deliver(conn, store, docs, state: Path | str, *, agent: str, vault: str | None, skip=frozenset()) -> dict:
    """Deliver this vault's pending drafts once: {"delivered": [id…], "held": {id: reason}, "failed": {id: msg}}.
    Claims left by an interrupted delivery are finished first. Without a vault nothing is delivered. skip — IDs of
    the drafts left to the editor that still holds them ("pending" in held)."""
    report: dict = {"delivered": [], "held": {}, "failed": {}}
    if vault is not None and folder(state).is_dir():
        with _delivering:
            _deliver_all(conn, store, docs, state, agent=agent, vault=vault, skip=skip, report=report)
    return report


def _deliver_all(conn, store, docs, state, *, agent: str, vault: str, skip, report: dict) -> None:
    base = folder(state)
    claims = base / "claims"
    for claim in sorted(claims.glob("*.json")) if claims.is_dir() else []:
        if FILE.fullmatch(f"claims/{claim.name}"):
            _deliver_claim(conn, store, docs, state, claim, agent=agent, vault=vault, report=report)
    for path in sorted(base.glob("*.json")):
        if not FILE.fullmatch(path.name):
            continue
        draft = _read(path)
        if draft is None:
            continue
        status = _status(draft, vault)
        if status != "pending" or draft["id"] in skip:      # stays with the editor; never claimed, never delivered
            report["held"][draft["id"]] = status
            continue
        claim = _claim(state, draft["id"])
        if claim is not None:
            _deliver_claim(conn, store, docs, state, claim, agent=agent, vault=vault, report=report)
