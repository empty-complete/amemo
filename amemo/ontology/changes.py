"""Plan and confirm one branch change against an exact set of record and edge revisions."""

from dataclasses import replace

from .. import api, crystals, records as record_store, team_kinds, visibility
from ..catalyst import scope
from ..check import templates
from ..check.level1 import _Level1
from ..check.report import Report
from ..ids import uuid7
from psycopg.errors import LockNotAvailable
from psycopg.types.json import Jsonb
from . import artifact, registry
from .lock import ARTIFACT_LIMIT, check_path, decode, digest, encode, make_lock, parse_lock

ABSENT = object()
JOINING = ("research", "project")  # built-in packs that join; "core" alone resets to the plain core


def combine(base, current, incoming):
    if current == incoming or incoming == base:
        return current
    if current == base:
        return incoming
    raise ValueError("definition_conflict")


def index(doc):
    return {
        **{("concept", d["scheme"], d["code"]): d for d in doc["concepts"]},
        **{("template", d["target"], d["code"]): d for d in doc["templates"]},
    }


def merge(base, current, incoming):
    old, local, other = (index(d) for d in (base, current, incoming))
    result = {**incoming, "concepts": [], "templates": []}
    conflicts = []
    for key in sorted(old.keys() | local.keys() | other.keys()):
        try:
            value = combine(old.get(key, ABSENT), local.get(key, ABSENT), other.get(key, ABSENT))
        except ValueError:
            conflicts.append(".".join(key))
            continue
        if value is not ABSENT:
            result[key[0] + "s"].append(value)
    return result, conflicts


def _past(conn, crystal, checksum):
    row = conn.execute(
        "SELECT h.lock,s.artifact FROM ontology_history h JOIN ontology_snapshot s "
        "ON s.digest=h.snapshot WHERE h.crystal=%s AND h.snapshot=%s ORDER BY generation DESC LIMIT 1",
        (crystal, checksum),
    ).fetchone()
    if not row:
        raise ValueError("unknown branch revision")
    # a snapshot is trusted by its digest; built-in bytes of an earlier release come back as a foreign schema
    raw = bytes(row[1])
    return artifact.foreign(row[0], raw), raw


def _candidate(conn, crystal, request, *, network):
    if not isinstance(request, dict) or set(request) - {
        "builtin",
        "lock",
        "artifact",
        "rollback",
        "ancestor",
        "folder",
        "library",
        "renames",
        "git",
    }:
        raise ValueError("invalid ontology proposal")
    if len({"builtin", "lock", "rollback", "library", "git"} & request.keys()) != 1:
        raise ValueError("select one source")
    if "git" in request:
        return _from_git(request["git"], network=network)
    if "library" in request:
        if request["library"] is not True:
            raise ValueError("library must be true")
        pin, raw, _ = registry.library(conn)
        return pin, raw
    if "builtin" in request:
        pin, raw = artifact.builtin(request["builtin"])
        if request["builtin"] == "core":
            # the two kinds that every base has out of the box go with the core
            core = decode(raw, ARTIFACT_LIMIT)
            full = registry.with_box(conn, core)
            if full is not core:
                doc = {**full, "id": "installed"}
                raw = encode(doc)
                pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
        return pin, raw
    if "rollback" in request:
        return _past(conn, crystal, request["rollback"])
    lock = request["lock"]
    pin = parse_lock(lock)
    upload = request.get("artifact")
    if upload is not None and not isinstance(upload, str):
        raise ValueError("artifact must contain the original JSON text")

    def cached(checksum):
        row = conn.execute(
            "SELECT s.artifact FROM ontology_history h JOIN ontology_snapshot s ON s.digest=h.snapshot "
            "WHERE h.crystal=%s AND s.digest=%s LIMIT 1",
            (crystal, checksum),
        ).fetchone()
        return bytes(row[0]) if row else None

    _, raw = artifact.load(
        lock, upload=upload.encode() if upload is not None else None, cached=cached, fetch_git=network
    )
    return artifact.foreign({"format": "amemo.crystal-lock/1", "ontology": pin}, raw), raw


def _from_git(spec, *, network):
    if not isinstance(spec, dict) or set(spec) != {"url", "ref", "path"}:
        raise ValueError("a Git source needs url, ref and path")
    check_path(spec["path"])
    if not network:
        raise ValueError("a Git source needs the network")
    source = {"kind": "git", "url": spec["url"], "path": spec["path"]}
    source["commit"] = artifact.resolve_ref(spec["url"], spec["ref"])
    raw = artifact.git_blob(source)
    doc = decode(raw, ARTIFACT_LIMIT)
    if not isinstance(doc, dict) or not all(isinstance(doc.get(k), str) for k in ("id", "version", "core")):
        raise ValueError("incompatible ontology")
    return make_lock(doc, raw, source), raw


def _facts(conn, crystal, folder):
    records = conn.execute(
        "SELECT a.id::text,a.crystal::text,a.kind,a.status,r.id::text,r.payload FROM atom a "
        "LEFT JOIN atom_current r ON r.atom_id=a.id WHERE (a.crystal=%s OR "
        "(%s::text IS NOT NULL AND (a.folder=%s OR starts_with(a.folder,%s || '/')) AND a.crystal=amemo_main_crystal())) "
        + f"AND {visibility.sql('a')} ORDER BY a.id",
        (crystal, folder, folder, folder),
    ).fetchall()
    ids = [r[0] for r in records]
    edges = conn.execute(
        "SELECT id::text,rel,src_atom::text,dst_atom::text FROM link WHERE retired_at IS NULL "
        f"AND {visibility.edge_sql('src_atom', 'dst_atom')} AND (src_atom=ANY(%s::uuid[]) OR dst_atom=ANY(%s::uuid[])) ORDER BY id",
        (ids, ids),
    ).fetchall()
    return records, edges


def _impact(conn, crystal, pin, raw, folder, renames, owner):
    doc = artifact.verify(encode(pin), raw)
    kinds = {c.code: c.model_dump(exclude_none=True) for c in artifact.core().concepts if c.scheme == "kind"}
    kinds.update((c["code"], c) for c in doc["concepts"] if c["scheme"] == "kind")
    relations = {c.code: c.model_dump(exclude_none=True) for c in artifact.core().concepts if c.scheme == "rel"}
    relations.update((c["code"], c) for c in doc["concepts"] if c["scheme"] == "rel")
    active = templates.normalize(
        {
            **{t.code: t.model_dump(mode="json", exclude_none=True) for t in artifact.core().templates},
            **{t["code"]: t for t in doc["templates"]},
        }
    )
    records, edges = _facts(conn, crystal, folder)
    problems = set()
    outgoing = {}
    kind_of = {row[0]: renames.get(row[2], row[2]) for row in records}
    endpoint_ids = {endpoint for edge in edges for endpoint in edge[2:]} - kind_of.keys()
    external = {
        uid: (kind, home)
        for uid, kind, home in conn.execute(
            "SELECT id::text,kind,crystal FROM atom WHERE id=ANY(%s::uuid[])", (list(endpoint_ids),)
        )
    }
    kind_of.update((uid, item[0]) for uid, item in external.items())
    revisions = conn.execute(
        "SELECT id::text,atom_id::text,review_state,content_hash FROM atom_revision r "
        f"WHERE atom_id=ANY(%s::uuid[]) AND {visibility.revision_sql('r')} ORDER BY id",
        ([r[0] for r in records],),
    ).fetchall()
    pending = {atom for _, atom, state, _ in revisions if state == "pending"}
    transforms = []
    report = Report()
    validator = _Level1(conn, report, None, crystal)
    for _, rel, src, dst in edges:
        if rel not in relations:
            problems.add("rel." + rel)
        for endpoint in (src, dst):
            if endpoint in external:
                counterpart = registry.concept(conn, external[endpoint][1], "rel", rel)
                if not counterpart or not registry.same_relation(rel, counterpart[0], relations.get(rel)):
                    problems.add("incompatible_rel." + rel)
        outgoing.setdefault(src, []).append((rel, dst))
        if relations.get(rel, {}).get("symmetric"):
            outgoing.setdefault(dst, []).append((rel, src))
    families = {c: v.get("family") for c, v in kinds.items()}
    properties = {c.code for c in artifact.core().concepts if c.scheme == "property"} | {
        c["code"] for c in doc["concepts"] if c["scheme"] == "property"
    }
    for uid, home, original_kind, status, revision, body in records:
        kind = original_kind
        if kind in renames:
            dest = renames[kind]
            if uid in pending or not revision or home != str(crystal):
                problems.add("unresolved_rename." + kind)
            # the new kind is only in the candidate ontology: its family comes from there
            if team_kinds.refusals(conn, [(uid, dest, crystals.as_id(uid))], crystal=crystal, agent=owner,
                                   families=families):
                problems.add("kind_not_allowed." + dest)
            transforms.append({"record": uid, "revision": revision, "from": kind, "to": dest})
            kind = dest
        if kind not in kinds:
            problems.add("kind." + kind)
            continue
        if not body:
            continue
        rules = templates.rules_for(active, "atom", kind, families=families)
        field_rules = rules
        if home == str(crystal) and kind == original_kind:
            # Existing records keep their historical bodies. Recheck fields
            # whose effective rule changes, including inherited template rules.
            old_fields = validator.rules("atom", kind, applied=False).fields
            changed = {
                path: rule for path, rule in rules.fields.items()
                if old_fields.get(path) != rule or (renames and (rule.get("kinds") or rule.get("entity_classes")))
            }
            field_rules = replace(rules, fields=changed)
        validator.field_rules(kind, "atom", body, field_rules)
        for group in ((body.get("content") or {}).get("values") or [], body.get("qualifiers") or []):
            for entry in group:
                if entry.get("property") and entry["property"] not in properties:
                    problems.add("property." + entry["property"])
        links = list(outgoing.get(uid, []))
        for rel, definition in relations.items():
            field = definition.get("via_field")
            for ref in body.get(field) or []:
                node = validator.node(ref)
                if node:
                    dst = str(node.identity[-1])
                    kind_of.setdefault(dst, node.code)
                    links.append((rel, dst))
        if rules.allowed is not None and any(r not in rules.allowed for r, _ in links):
            problems.add(kind + ".links.allowed")
        if status != "draft":
            for req in rules.required_links:
                if req.get("severity") != "warning" and not any(
                    r == req["rel"] and (not req.get("to_kinds") or kind_of.get(dst) in req["to_kinds"])
                    for r, dst in links
                ):
                    problems.add(kind + ".links." + req["rel"])
    problems.update(i.where for i in report.issues if i.severity == "violation")
    fingerprint = digest(encode([[r[:5] for r in records], edges, revisions, kind_of]))
    moves = ["atm:" + r[0] for r in records if r[1] != str(crystal)]
    return fingerprint, sorted(problems), len(records), len(edges), moves, transforms, [r[0] for r in revisions]


def _authorize(conn, crystal, *, edit=True):
    crystal = crystals.as_id(crystal)
    allowed = visibility.current()
    if allowed is not None and (crystal not in allowed or visibility.current_atoms() is not None):
        raise api.Forbidden("crystal-wide access is required")
    crystals.require_active(conn, crystal)
    if edit and conn.execute("SELECT 1 FROM remote WHERE crystal=%s", (crystal,)).fetchone():
        raise api.Forbidden("the team server controls its ontology")
    return crystal


def preview(conn, crystal, request, *, owner, network=True):
    crystal = _authorize(conn, crystal)
    pin, raw = _candidate(conn, crystal, request, network=network)
    folder = request.get("folder")
    if folder is not None and (
        not isinstance(folder, str) or not folder or len(folder) > 1024 or visibility.current() is not None
    ):
        raise ValueError("invalid folder selection")
    with conn.transaction():
        current = registry.state(conn, crystal, locked=True)
        old = registry.document(conn, current["digest"])
        doc = artifact.verify(encode(pin), raw)
        conflicts = []
        base = None
        if "ancestor" in request:
            base_pin, base_raw = _past(conn, crystal, request["ancestor"])
            base = artifact.verify(encode(base_pin), base_raw)
        elif request.get("builtin") in JOINING:
            # a built-in pack of kinds joins the crystal's own definitions. Its own codes found in the crystal are
            # the ancestor, so the same pack of a later release replaces its earlier words instead of conflicting
            target, source, rel = artifact.BUILTIN_KINDS[request["builtin"]]
            mine = {("kind", target), ("kind", source), ("rel", rel)}
            base = {
                "concepts": [c for c in old["concepts"] if (c["scheme"], c["code"]) in mine],
                "templates": [t for t in old["templates"] if t["code"] == source],
            }
        elif "library" in request:
            # «Добавить в кристалл» adds: the library's keys the crystal already has are the ancestor, so its newer
            # words replace theirs, new keys are added and what only the crystal has stays; it cannot conflict
            keys = index(doc).keys()
            base = {
                "concepts": [c for c in old["concepts"] if ("concept", c["scheme"], c["code"]) in keys],
                "templates": [t for t in old["templates"] if ("template", t["target"], t["code"]) in keys],
            }
        if base is not None:
            merged, conflicts = merge(base, old, doc)
            if not conflicts and index(merged) != index(doc):
                doc, raw = merged, encode(merged)
                pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
        renames = request.get("renames", {})
        old_kinds = {c["code"] for c in old["concepts"] if c["scheme"] == "kind"}
        new_kinds = {c["code"] for c in doc["concepts"] if c["scheme"] == "kind"}
        if (
            not isinstance(renames, dict)
            or any(
                not isinstance(target, str)
                or source not in old_kinds - new_kinds
                or target not in new_kinds - old_kinds
                for source, target in renames.items()
            )
            or len(set(renames.values())) != len(renames)
        ):
            raise ValueError("rename must identify one removed kind and one added kind")
        stamp, issues, atoms, edges, moves, transforms, versions = _impact(
            conn, crystal, pin, raw, folder, renames, owner
        )
        before, after = index(old), index(doc)
        diff = {
            "added": sorted(".".join(k) for k in after.keys() - before.keys()),
            "removed": sorted(".".join(k) for k in before.keys() - after.keys()),
            "changed": sorted(".".join(k) for k in before.keys() & after.keys() if before[k] != after[k]),
        }
        token = None
        if not conflicts and not issues:
            token = uuid7()
            conn.execute("DELETE FROM ontology_preview WHERE expires_at<now()")
            conn.execute(
                "INSERT INTO ontology_preview(id,crystal,owner,generation,lock,artifact,impact,folder,renames) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (token, crystal, owner, current["generation"], Jsonb(pin), raw, stamp, folder, Jsonb(renames)),
            )
        return {
            "preview": str(token) if token else None,
            "generation": current["generation"],
            "digest": pin["ontology"]["sha256"],
            "source": pin["ontology"]["source"],
            "diff": diff,
            "conflicts": conflicts + issues,
            "records": atoms,
            "links": edges,
            "move": len(moves),
            "definitions": doc,
            "transforms": transforms,
            "revisions": versions,
        }


def preview_for_ontologist(conn, crystal, request, *, owner):
    step = scope.current_step()
    if (
        step is None
        or step.owner != owner
        or visibility.current() != frozenset({crystals.as_id(crystal)})
        or visibility.current_atoms() is not None
        or not isinstance(request, dict)
        or {"folder", "library"} & request.keys()
    ):
        raise api.Forbidden("an explicit crystal-wide ontology command is required")
    scope.recheck(conn)
    return preview(conn, crystal, request, owner=owner, network=False)


def apply(conn, crystal, token, *, owner):
    if scope.current_step() is not None:
        raise api.Forbidden("ontology activation requires the owner's confirmation")
    crystal = _authorize(conn, crystal)
    with conn.transaction():
        # Include incoming links, folder moves and newly inserted revisions in the fence.
        try:
            conn.execute("LOCK TABLE atom,atom_revision,link IN SHARE ROW EXCLUSIVE MODE NOWAIT")
            conn.execute("SELECT 1 FROM crystal_ontology WHERE crystal=%s FOR UPDATE NOWAIT", (crystal,))
        except LockNotAvailable as exc:
            raise api.Conflict("another write is active", code="ontology_changed") from exc
        current = registry.state(conn, crystal)
        row = conn.execute(
            "DELETE FROM ontology_preview WHERE crystal=%s AND id=%s AND owner=%s AND expires_at>now() "
            "RETURNING lock,artifact,impact,generation,folder,renames",
            (crystal, crystals.as_id(token), owner),
        ).fetchone()
        if not row or current["generation"] != row[3]:
            raise api.Conflict("this preview has expired", code="ontology_changed")
        pin, raw, stamp, _, folder, renames = row
        now, problems, _, _, moves, transforms, _ = _impact(conn, crystal, pin, bytes(raw), folder, renames, owner)
        if problems or now != stamp:
            raise api.Conflict("records or links changed since preview", code="ontology_changed")
        checksum = registry.store(conn, pin, bytes(raw))
        conn.execute(
            "UPDATE crystal_ontology SET snapshot=%s,lock=%s,generation=generation+1 WHERE crystal=%s",
            (checksum, Jsonb(pin), crystal),
        )
        if transforms:
            items = []
            for change in transforms:
                (body,) = conn.execute(
                    "SELECT payload FROM atom_revision WHERE id=%s", (change["revision"],)
                ).fetchone()
                items.append(record_store.Item("atom", {**body, "kind": change["to"]}, record_id=change["record"]))
            record_store.commit(conn, items, agent=owner, reason="Apply confirmed ontology kind renames")
        if moves:
            crystals.move(conn, crystal, moves, agent=owner)
        from .. import search

        for (uid,) in conn.execute("SELECT id FROM atom WHERE crystal=%s ORDER BY id", (crystal,)):
            search.refresh_record(conn, "atom", uid)
        return registry.state(conn, crystal)
