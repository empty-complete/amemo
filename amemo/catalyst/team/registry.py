"""Specialist identities and owner-local eligibility. Definitions never contain grants. The person rewrites the task of
a built-in one in their own words (tasks of the settings); its factory instruction stays under them."""

import json
import re
from importlib.resources import files

from ... import private
from .. import tariffs
from ..builtins import ROLES
from ..dispatch import Refused

ID = re.compile(r"[a-z][a-z0-9-]{0,62}")
TEXT_KEYS = ("name", "purpose", "instruction", "input", "output", "example_input", "example_output")
PRIVATE = re.compile(
    r"-----BEGIN |(?:sk-|github_pat_|gh[pousr]_|AKIA)[A-Za-z0-9_-]{8,}|"
    r"(?i:\b(?:bearer|password|token|secret|api[_ -]?key)\s*[:= ]\s*\S+)|"
    r"(?i:\b(?:https?|file|ssh)://)|[\\/](?:home|Users|root|tmp|etc)[\\/]|"
    r"[A-Za-z]:[\\/]|~/|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|"
    r"\b[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}\b"
)


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value) or private.secret_like(value) or value.startswith("sk-"):
        raise Refused("invalid_identifier")
    return value


TASK = 600                  # characters of a rewritten task


def words(value, most=2400):
    """The words of the person, in any language. They may leave the computer in a file: no key, address or path."""
    if (
        not isinstance(value, str)
        or not 1 <= len(value.strip()) <= most
        or any(not c.isprintable() and c != "\n" for c in value)
        or PRIVATE.search(value)
        or private.marked(value)
        or private.secret_like(value)
    ):
        raise Refused("helper_text_refused")
    return value


def validate_role(value):
    if not isinstance(value, dict) or set(value) != {"id", *TEXT_KEYS, "tools", "sources", "model", "effort"}:
        raise Refused("invalid_role_fields")
    if identifier(value["id"]) in ROLES:
        raise Refused("reserved_role")
    for field in TEXT_KEYS:
        words(value[field])
    for key, allowed in (("tools", ("open_sources",)), ("sources", ("selection", "draft", "document"))):
        items = value[key]
        if (
            not isinstance(items, list)
            or len(items) > len(allowed)
            or any(v not in allowed for v in items)
            or len(set(items)) != len(items)
        ):
            raise Refused("invalid_role_capabilities")
    if value["model"] not in ("inherit", "economy", "quality", *tariffs.RATES) or value["effort"] not in (
        "inherit",
        "low",
        "medium",
        "high",
    ):
        raise Refused("invalid_model_policy")
    return value


def factory():
    assets = files("amemo.catalyst")
    purpose = json.loads(assets.joinpath("team", "factory.json").read_text(encoding="utf-8"))
    roles = {}
    for key, tools in ROLES.items():
        doc = assets.joinpath("roles", key + ".md")
        roles[key] = dict(
            id=key,
            name=key.title(),
            purpose=purpose[key],
            input="A question and selected evidence",
            output="A finding with evidence and limitations",
            example_input="Compare two public labels.",
            example_output="The labels agree on the date.",
            sources=["selection"],
            model="inherit",
            effort="inherit",
            tools=["open_sources"] if "read" in tools else [],
            instruction=doc.read_text(encoding="utf-8").strip()
            if doc.is_file()
            else purpose[key] + ". Use only the selected evidence.",
        )
    return roles


def task(conn, owner, key) -> str | None:
    """What the person wrote instead of the task of this built-in helper."""
    return config_for(conn, owner).get("tasks", {}).get(key)


def told(text) -> str:
    """The part of an instruction for a rewritten task; nothing for one that stands as it came."""
    return "" if not text else (
        "\nThe owner rewrote the task of this helper. Where it differs from the above, follow it, and keep the "
        "required form of the answer and the tools. The task: " + json.dumps(text, ensure_ascii=False)
    )


def works(conn, owner, key) -> bool:
    """The switch «Работает» of a helper."""
    row = conn.execute(
        "SELECT archived FROM catalyst_role_state WHERE owner=%s AND role_id=%s", (owner, key)
    ).fetchone()
    return not (row and row[0])


def archive_candidate(idle_days, *, pinned, running):
    return idle_days >= 90 and not pinned and not running


def config_for(conn, owner):
    row = conn.execute("SELECT config FROM catalyst_team WHERE owner=%s", (owner,)).fetchone()
    return row[0] if row else {}


def role_states(conn, owner):
    rows = conn.execute(
        """
        SELECT s.role_id,s.alias,s.pinned,(s.archived OR coalesce(s.expires_at<=now(),false) OR s.job_id IS NOT NULL),
               s.connection_id,s.read_selected,s.definition IS NOT NULL,
               extract(day FROM now()-coalesce(s.last_used,s.created))::integer,
               EXISTS (SELECT FROM catalyst_job j, jsonb_each(j.plan) p WHERE j.owner=s.owner
                       AND j.state IN ('queued','running','waiting_user','waiting_budget','paused','interrupted')
                       AND p.value->>'role'=s.role_id)
        FROM catalyst_role_state s WHERE s.owner=%s""",
        (owner,),
    ).fetchall()
    return {
        r: dict(
            alias=a,
            pinned=p,
            archived=x,
            connection_id=c,
            read_selected=grant,
            temporary=bool(j),
            running=busy,
            archive_suggested=r not in ROLES and not x and not j and archive_candidate(days, pinned=p, running=busy),
        )
        for r, a, p, x, c, grant, j, days, busy in rows
    }


def catalog(conn, owner, registry):
    config = config_for(conn, owner)
    states = role_states(conn, owner)
    temporary = dict(
        conn.execute(
            "SELECT role_id,definition FROM catalyst_role_state WHERE owner=%s AND definition IS NOT NULL", (owner,)
        ).fetchall()
    )
    implemented = (
        {s.role for k, s in registry.steps.items() if k != "team_specialist"}
        | registry.dialogue_intents
        | registry.previews.keys()
    )
    if "ontology" in registry.previews:
        implemented.add("ontologist")
    return [
        {
            **role,
            "builtin": key in ROLES,
            "task": config.get("tasks", {}).get(key),
            "available": key in implemented or key not in ROLES,
            **(
                {
                    "archived": False,
                    "pinned": False,
                    "alias": None,
                    "connection_id": None,
                    "read_selected": False,
                    "archive_suggested": False,
                    "temporary": False,
                    "running": False,
                }
                | states.get(key, {})
            ),
        }
        for key, role in (factory() | config.get("roles", {}) | temporary).items()
    ]


def aliases(conn, owner, registry):
    return {
        r["id"]: r["alias"] or registry.dialogue_roles.get(r["id"], r["name"])
        for r in catalog(conn, owner, registry)
        if not r["archived"]
    }
