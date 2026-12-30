"""The settings wizard and chat submit the same versioned, owner-confirmed change."""

from copy import deepcopy
from dataclasses import asdict
from uuid import UUID

from psycopg.types.json import Jsonb

from ...ids import uuid7
from .. import resources
from ..builtins import ROLES
from ..dispatch import Refused
from ..jobs import digest
from . import history, packages, portable, registry, styles

SUMMARIES = {
    "role": "Save specialist definition",
    "temporary": "Prepare a temporary specialist",
    "local": "Update local specialist assignment",
    "select": "Select Catalyst work style",
    "style": "Save custom work style",
    "reset": "Restore factory behavior",
    "restore": "Restore reviewed settings",
    "import": "Import portable team settings",
    "package": "Import pinned specialist",
    "publish": "Publish portable team settings",
    "task": "Rewrite the task of a helper",
    "remove": "Remove a helper",
    "file": "Take the helpers from a file",
}


def row(conn, owner, lock=False):
    if lock:
        conn.execute("INSERT INTO catalyst_team(owner) VALUES (%s) ON CONFLICT DO NOTHING", (owner,))
    value = conn.execute(
        "SELECT generation,head,config FROM catalyst_team WHERE owner=%s" + (" FOR UPDATE" if lock else ""), (owner,)
    ).fetchone()
    generation, head, config = value or (0, None, {})
    return generation, head, portable.defaults() | config


ACTIONS = {summary: op for op, summary in SUMMARIES.items()}


def state(conn, owner, runtime, repo=None):
    generation, head, config = row(conn, owner)
    history_rows = conn.execute(
        "SELECT sha,summary FROM catalyst_team_commit WHERE owner=%s ORDER BY generation DESC LIMIT 100", (owner,)
    ).fetchall()
    # the screen names each entry by its action and its date; the date is the commit's own
    dates = history.dates(repo, [c for c, _ in history_rows]) if repo is not None else {}
    return dict(
        generation=generation,
        head=head,
        roles=registry.catalog(conn, owner, runtime),
        styles=list((styles.presets() | config["styles"]).values()),
        style=config["style"],
        language=config["language"],
        choices=choices(conn, runtime),
        file=portable.helpers_file(config),
        history=[dict(commit=c, summary=s, action=ACTIONS.get(s), at=dates.get(c)) for c, s in history_rows],
    )


def choices(conn, runtime):
    provide = runtime.dynamic_connections.get("team_specialist")
    try:
        return [resources.identity(asdict(c)) for c in provide(conn)] if provide else []
    except Refused:
        return []


def fields(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= value.keys() <= set(required) | set(optional):
        raise Refused("invalid_team_request")


def change_role(config, definition, *, edit=False):
    role = registry.validate_role(definition)
    key = role["id"]
    if (key in config["roles"]) != edit:
        raise Refused("role_identity_conflict", 409)
    config["roles"][key] = role
    config["lock"].pop(key, None)
    config["package_files"].pop(key, None)


def local(conn, owner, runtime, patch, key):
    fields(patch, [], ("alias", "pinned", "archived", "connection_id", "read_selected"))
    alias = patch.get("alias")
    if alias is not None and (
        not isinstance(alias, str) or not 1 <= len(alias.strip()) <= 80 or not alias.isprintable()
    ):
        raise Refused("invalid_alias")
    if any(type(patch[k]) is not bool for k in ("archived", "pinned", "read_selected") if k in patch):
        raise Refused("invalid_role_state")
    if key in ROLES and patch.get("read_selected"):
        raise Refused("reserved_role")
    if key == "catalyst" and patch.get("archived"):
        raise Refused("reserved_role")
    if patch.get("archived") and registry.role_states(conn, owner).get(key, {}).get("running"):
        raise Refused("role_in_use", 409)
    binding = patch.get("connection_id")
    if binding is not None and (key in ROLES or not any(binding == choice_key(c) for c in choices(conn, runtime))):
        raise Refused("invalid_local_assignment")


def choice_key(choice):
    return "|".join(choice[k] or "" for k in ("id", "client", "model", "effort"))


def run_examples(role):
    # A local deterministic control: exercise the exact source filter on a synthetic selection,
    # including a denied document. No model call or private example is needed for preview.
    from .runtime import filter_inputs

    sample = dict(
        message=role["example_input"],
        sources=[{"quote": "Sample selection"}],
        drafts=["Sample draft"],
        documents=[{"object": "sample"}],
        edges=[],
        recorded_at={},
        mentions=[],
    )
    projected = filter_inputs(role, sample)
    return dict(
        input=projected["message"],
        expected=role["example_output"],
        visible=[k for k in ("sources", "drafts", "documents") if projected[k]],
        tools=[],
    )


def prepare(conn, owner, runtime, repo, body, remote_factory):
    fields(body, ("action", "generation", "data"))
    op, data = body["action"], body["data"]
    if op not in SUMMARIES or not isinstance(data, dict):
        raise Refused("invalid_team_request")
    gen, head, before = row(conn, owner, lock=True)
    if type(body["generation"]) is not int or body["generation"] != gen:
        raise Refused("team_changed", 409)
    config = deepcopy(before)
    proposal = dict(action=op, config=config, local={}, matches=[], control=None, remote=None)
    if op in ("role", "temporary", "package"):
        if op == "package":
            fields(data, ("pin",))
            role, package_text = packages.package(remote_factory(), data["pin"])
        else:
            fields(data, ("role",), ("edit", "local"))
            role = registry.validate_role(data["role"])
        key = role["id"]
        if key in runtime.intents:
            raise Refused("reserved_role")
        existing = registry.catalog(conn, owner, runtime)
        if any(r["id"] == key and r["temporary"] for r in existing):
            raise Refused("role_identity_conflict", 409)
        if op == "temporary":
            if key in config["roles"] or data.get("edit"):
                raise Refused("role_identity_conflict", 409)
            proposal["temporary"] = role
        else:
            change_role(config, role, edit=data.get("edit") is True)
        if op == "package":
            config["lock"][key] = data["pin"]
            config["package_files"][key] = package_text
        proposal["matches"] = [
            r["id"]
            for r in existing
            if not r["archived"]
            and r["id"] != key
            and set(r["purpose"].lower().split()).intersection(role["purpose"].lower().split())
            - {"a", "an", "to", "the", "and", "of"}
        ]
        proposal["control"] = run_examples(role)
        patch = {"connection_id": None, "read_selected": False, **data.get("local", {})}
        local(conn, owner, runtime, patch, key)
        proposal["local"][key] = patch
    elif op == "local":
        fields(data, ("id", "patch"))
        if data["id"] not in {r["id"] for r in registry.catalog(conn, owner, runtime)}:
            raise Refused("unknown_role")
        local(conn, owner, runtime, data["patch"], data["id"])
        proposal["local"][data["id"]] = data["patch"]
    elif op == "task":
        fields(data, ("id", "task"))
        if data["id"] not in ROLES or data["id"] == "catalyst":
            raise Refused("unknown_role")
        config["tasks"].pop(data["id"], None)
        if data["task"] is not None:
            config["tasks"][data["id"]] = registry.words(data["task"], registry.TASK)
    elif op == "remove":
        fields(data, ("id",))
        if data["id"] not in config["roles"]:
            raise Refused("unknown_role")
        if registry.role_states(conn, owner).get(data["id"], {}).get("running"):
            raise Refused("role_in_use", 409)
        for part in ("roles", "lock", "package_files"):
            config[part].pop(data["id"], None)
    elif op == "file":
        # only the helpers and their tasks: how he answers, the switches and the chosen models stay
        fields(data, ("file",))
        config.update(portable.from_file(data["file"]), lock={}, package_files={})
        proposal["local"] = {key: {} for key in config["roles"]}
    elif op == "select":
        fields(data, ("style", "language"))
        config.update(data)
    elif op == "style":
        fields(data, ("base", "patch"), ("id", "copy"))
        base = (styles.presets() | config["styles"])[data["base"]]
        new = base["builtin"] or data.get("copy") is True
        key = registry.identifier(data.get("id", "style-" + str(uuid7()))) if new else base["id"]
        if new and key in (styles.presets() | config["styles"]):
            raise Refused("style_identity_conflict", 409)
        config["styles"][key] = styles.customize({**base, "builtin": new}, data["patch"], key)
        config["style"] = key
    elif op in ("reset", "restore", "import"):
        if op == "import":
            fields(data, ("url",))
            remote = remote_factory()
            current = packages.inspect_remote(remote, data["url"])
            if current is None and getattr(remote, "cli", "ready") != "ready":
                # without a gh sign-in a private repository reads as missing
                raise Refused(remote.refusal(), 409)
            if current is None or current["config"] is None:
                raise Refused("remote_unavailable", 404)
            target = current["config"]
            proposal["remote"] = dict(url=data["url"], head=current["head"], visibility=current["visibility"])
        elif op == "restore":
            fields(data, ("commit",))
            if not conn.execute(
                "SELECT 1 FROM catalyst_team_commit WHERE owner=%s AND sha=%s", (owner, data["commit"])
            ).fetchone():
                raise Refused("unknown_commit")
            target = history.read(repo, data["commit"])
        else:
            fields(data, ())
            target = portable.defaults()
        config.update(target)
        config["styles"] = before["styles"] | target["styles"]
        config["roles"] = before["roles"] | target["roles"]
        config["lock"] = {**{k: v for k, v in before["lock"].items() if k not in target["roles"]}, **target["lock"]}
        config["package_files"] = {
            **{k: v for k, v in before["package_files"].items() if k not in target["roles"]},
            **target["package_files"],
        }
        for key in (*ROLES, *config["roles"]):
            proposal["local"][key] = dict(
                archived=key not in ROLES and key not in target["roles"],
                connection_id=None,
                read_selected=False,
                alias=None,
                pinned=False,
            )
    elif op == "publish":
        fields(data, ("url", "visibility"))
        if data["visibility"] not in ("private", "public"):
            raise Refused("invalid_visibility")
        remote = remote_factory()
        if getattr(remote, "cli", "ready") != "ready":
            # publishing always needs a gh sign-in: say so now, not after the confirmation
            raise Refused(remote.refusal(), 409)
        current = packages.inspect_remote(remote, data["url"])
        if current and (
            current["visibility"] != data["visibility"]
            or (data["visibility"] == "public" and current["config"] is not None)
        ):
            raise Refused("new_repository_required", 409)
        proposal["remote"] = {
            **data,
            "previous": current,
            "history": (
                "initial README and one settings commit" if current["config"] is None else "existing private history"
            )
            if current
            else "new repository with initial README and one settings commit",
        }
    if set(config["roles"]) & runtime.intents.keys():
        raise Refused("reserved_role")
    if op in ("restore", "import", "file") and any(
        r["temporary"] and r["id"] in config["roles"] for r in registry.catalog(conn, owner, runtime)
    ):
        raise Refused("role_identity_conflict", 409)
    portable.export_settings(config)
    return gen, head, before, proposal


def preview(conn, owner, runtime, repo, body, remote_factory=packages.GitHub):
    with conn.transaction():
        gen, head, before, p = prepare(conn, owner, runtime, repo, body, remote_factory)
        conn.execute("DELETE FROM catalyst_team_preview WHERE owner=%s AND expires_at<=now()", (owner,))
        if conn.execute("SELECT count(*) FROM catalyst_team_preview WHERE owner=%s", (owner,)).fetchone()[0] >= 128:
            raise Refused("too_many_previews", 429)
        id_ = uuid7()
        conn.execute(
            "INSERT INTO catalyst_team_preview(owner,id,generation,proposal) VALUES (%s,%s,%s,%s)",
            (owner, id_, gen, Jsonb(p)),
        )
        return dict(
            id=str(id_),
            fingerprint=digest([owner, gen, str(id_), p]),
            generation=gen,
            summary=SUMMARIES[p["action"]],
            action=p["action"],
            before=portable.documents(before),
            files=portable.documents(p["config"]),
            matches=p["matches"],
            local=p["local"],
            control=p["control"],
            remote=p["remote"],
            temporary=p.get("temporary"),
        )


def apply(conn, owner, runtime, repo, body, remote_factory=packages.GitHub):
    fields(body, ("id", "fingerprint", "confirm"))
    if body["confirm"] is not True:
        raise Refused("confirmation_required")
    with conn.transaction():
        gen, parent, _ = row(conn, owner, lock=True)
        if not isinstance(body["id"], str):
            raise Refused("invalid_team_request")
        id_ = UUID(body["id"])
        found = conn.execute(
            "SELECT generation,proposal FROM catalyst_team_preview WHERE owner=%s AND id=%s "
            "AND expires_at>now() FOR UPDATE",
            (owner, id_),
        ).fetchone()
        if not found or found[0] != gen or body["fingerprint"] != digest([owner, gen, str(id_), found[1]]):
            raise Refused("team_changed", 409)
        p = found[1]
        config, op = portable.export_settings(p["config"]), p["action"]
        for key, patch in p["local"].items():
            local(conn, owner, runtime, patch, key)
            conn.execute(
                "INSERT INTO catalyst_role_state(owner,role_id) VALUES (%s,%s) ON CONFLICT DO NOTHING", (owner, key)
            )
            for field, value in patch.items():
                # Field names have passed the closed local() allowlist above.
                conn.execute(
                    f"UPDATE catalyst_role_state SET {field}=%s WHERE owner=%s AND role_id=%s", (value, owner, key)
                )
        if op == "temporary":
            role = p["temporary"]
            conn.execute(
                "UPDATE catalyst_role_state SET definition=%s,expires_at=now()+interval '1 day' "
                "WHERE owner=%s AND role_id=%s",
                (Jsonb(role), owner, role["id"]),
            )
        if op == "publish":
            remote = p["remote"]
            packages.publish(
                remote_factory(), remote["url"], remote["visibility"], remote["previous"], portable.documents(config)
            )
        elif op not in ("temporary", "local") or parent is None:
            parent = history.save(repo, config, parent, SUMMARIES[op])
            conn.execute(
                "INSERT INTO catalyst_team_commit(owner,generation,sha,summary) VALUES (%s,%s,%s,%s)",
                (owner, gen + 1, parent, SUMMARIES[op]),
            )
        conn.execute(
            "UPDATE catalyst_team SET config=%s,head=%s,generation=generation+1 WHERE owner=%s",
            (Jsonb(config), parent, owner),
        )
        conn.execute("DELETE FROM catalyst_team_preview WHERE owner=%s AND id=%s", (owner, id_))
        return state(conn, owner, runtime, repo)


SETS = ("tools", "sources")
PREFERENCES = ("style", "language", "model_policy")


def _fields(before, after):
    def norm(key, value):
        return sorted(value) if key in SETS and isinstance(value, list) else value

    return [
        dict(field=k, before=before.get(k), after=after.get(k))
        for k in sorted(before.keys() | after.keys())
        if norm(k, before.get(k)) != norm(k, after.get(k))
    ]


def compare(conn, owner, repo, body):
    """Entries that differ between two saved versions: roles, styles, pins by id and preferences, with only the
    changed fields. Tools and sources are sets. Nothing is changed."""
    fields(body, ("from", "to"))
    shas = [body["from"], body["to"]]
    if not all(isinstance(s, str) for s in shas):
        raise Refused("invalid_commit")
    known = {
        s for (s,) in conn.execute(
            "SELECT sha FROM catalyst_team_commit WHERE owner=%s AND sha=ANY(%s)", (owner, shas)
        )
    }
    if set(shas) - known:
        raise Refused("unknown_commit")
    old, new = (portable.defaults() | history.read(repo, s) for s in shas)
    for version in (old, new):
        version["tasks"] = {key: {"task": text} for key, text in version["tasks"].items()}
    result = []
    for section, key in (("roles", "roles"), ("tasks", "tasks"), ("styles", "styles"), ("pins", "lock")):
        a, b = old[key], new[key]
        added, removed = sorted(b.keys() - a.keys()), sorted(a.keys() - b.keys())
        for gone in list(removed):
            # a removed and an added entry that differ only in id read as a rename
            twin = next((n for n in added if _fields({**a[gone], "id": n}, b[n]) == []), None)
            if twin:
                added.remove(twin)
                removed.remove(gone)
                result.append(dict(section=section, id=twin, change="renamed", previous=gone, fields=[]))
        result += [dict(section=section, id=k, change="added", previous=None, fields=[]) for k in added]
        result += [dict(section=section, id=k, change="removed", previous=None, fields=[]) for k in removed]
        for k in sorted(a.keys() & b.keys()):
            changed = _fields(a[k], b[k])
            if changed:
                result.append(dict(section=section, id=k, change="changed", previous=None, fields=changed))
    for k in PREFERENCES:
        if old.get(k) != new.get(k):
            result.append(dict(section="preferences", id=k, change="changed", previous=None,
                               fields=[dict(field=k, before=old.get(k), after=new.get(k))]))
    return dict(changes=result)
