"""Resolve a preview into an explicit ceiling. Only an omitted selection means all."""

from uuid import UUID

from ... import visibility
from .. import jobs, orchestrator, scope
from ..dispatch import Refused


def selection(conn, owner, body):
    if (
        set(body) != {"scope", "sources", "mode", "language"}
        or body["mode"] not in ("full", "incremental")
        or body["language"] not in ("ru", "en")
        or not isinstance(body["sources"], list)
        or len(body["sources"]) > orchestrator.SOURCES
    ):
        raise Refused("invalid_revision")
    principal = owner.partition("/")[2]
    selected = body["scope"]
    if selected is None:
        if body["sources"]:
            raise Refused("invalid_scope")
        modes, _ = scope.policy_for(conn, principal)
        selected = {"atoms": None, "crystals": sorted(str(c) for c in scope.effective(modes, modes, None))}
    selected = jobs.normalized({"scope": selected})["scope"]
    if not selected["crystals"] or selected["atoms"] == []:
        raise Refused("empty_selection")
    return selected


def fragments(conn, selected, sources):
    if not sources:
        return {}
    if selected["atoms"] is None:
        raise Refused("invalid_selection")
    result = {}
    for source in sources:
        if not isinstance(source, dict) or source.get("atom") not in selected["atoms"]:
            raise Refused("invalid_selection")
        atom = source["atom"]
        row = orchestrator.projection(conn, [atom], source.get("language"))[atom]
        value = orchestrator.excerpt(
            atom, row, source.get("field"), source.get("language"), source.get("start"), source.get("end")
        )
        if value != source or visibility.clean(conn, value) != value:
            raise Refused("selection_changed", 409)
        result.setdefault(atom, []).append(
            {k: value[k] for k in ("revision", "language", "field", "start", "end")}
        )
    return result


def report_id(value):
    try:
        return UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise Refused("invalid_revision") from None
