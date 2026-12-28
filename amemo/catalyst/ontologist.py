"""/ontology in plain words: one ontologist run whose answer is a schema proposal for the crystal.

The model answers with definitions only; they join the crystal's current schema and go through the same preview as
the ontology wizard (artifact.verify checks them against the model of amemo_v1.schema.json). The run stores a
preview token, never a schema: the person applies it with a press in that preview, or leaves it. An answer that is
not a valid schema ends as {"invalid": true} and stores nothing."""

import json
from dataclasses import asdict
from importlib.resources import files
from uuid import UUID

from .. import private, visibility
from ..ontology import changes, registry as ontology
from ..ontology import artifact
from ..ontology.lock import encode, make_lock
from . import scope, tariffs
from .dispatch import Outcome, Refused, Step, StepType
from .orchestrator import atom_ids, pinned_rules

ANSWER = """
Answer with one JSON object and nothing else: {"concepts": [...], "templates": [...]}.
A concept is {"scheme": "kind" | "rel", "code": "snake_case", "label": {"ru": ..., "en": ...},
"definition": {"ru": ..., "en": ...}}; a kind may add "family": "work"; a relation adds "pairs": ["atom>atom"] and
may add "inverse_label". A template is {"code": <kind code>, "target": "atom", "version": "1.0.0",
"applies_to": <kind code>, "links": {"required": [{"rel": <rel code>, "to_kinds": [<kind codes>],
"severity": "warning"}]}}. Use only new codes; the inputs list the codes the crystal has."""


def _current(conn, crystal):
    state = ontology.state(conn, crystal)
    return state, ontology.document(conn, state["digest"])


def resolve(conn, owner, context, *, connections=tariffs.candidates):
    # the shape of DialogueContext: no sources, the whole crystal is the scope
    if (not isinstance(context, dict) or set(context) - {"ui_language", "sources"} != {"scope", "message"}
            or context.get("sources", []) != []):
        raise Refused("invalid_context")
    selection, message = context["scope"], context["message"]
    if (not isinstance(selection, dict) or set(selection) != {"crystals", "atoms"} or selection["atoms"] is not None
            or not isinstance(selection["crystals"], list) or len(selection["crystals"]) != 1):
        raise Refused("invalid_scope")
    if (not isinstance(message, str) or not 3 <= len(message.strip()) <= 2000 or private.marked(message)):
        raise Refused("invalid_context")
    crystal = atom_ids(selection["crystals"])[0]
    if visibility.current() != frozenset({UUID(crystal)}) or visibility.current_atoms() is not None:
        raise Refused("scope_unavailable", 403)
    if conn.execute("SELECT 1 FROM remote WHERE crystal=%s", (crystal,)).fetchone():
        raise Refused("cloud_ontology", 409)       # the server changes its schema: refused before any model run
    _, doc = _current(conn, crystal)
    known = [{"scheme": c["scheme"], "code": c["code"], "label": c.get("label")} for c in doc["concepts"]]
    known += [{"scheme": c.scheme, "code": c.code} for c in artifact.core().concepts if c.scheme in ("kind", "rel")]
    return {
        "scope": selection,
        "revision": {"rules": {crystal: pinned_rules(conn, UUID(crystal))}, "tariff": tariffs.VERSION,
                     "connections": [asdict(c) for c in connections(conn)]},
        "inputs": {"message": message, "crystal": crystal, "known": known,
                   "language": context.get("ui_language", "ru")},
        "tools": ["ontology_proposal"],
    }


def parse(text):
    """The definitions of the answer, or None when it is not the asked JSON shape."""
    try:
        value = json.loads(text.strip().removeprefix("```json").removeprefix("```").removesuffix("```"))
    except (ValueError, AttributeError):
        return None
    if (not isinstance(value, dict) or set(value) != {"concepts", "templates"}
            or not all(isinstance(value[k], list) and len(value[k]) <= 64 for k in value)
            or not all(isinstance(item, dict) for k in value for item in value[k])):
        return None
    return value


def _named(definitions, entries):
    """The definitions that the changes and the obstacles name: concept.kind.<code>, template.atom.<code>, kind.<code>.
    A rule takes the kind it is for along: the screen calls it by the name of the kind."""
    concepts = {tuple(entry.removeprefix("concept.").split(".", 1)) for entry in entries}
    rules = {name[1].split(".", 1)[-1] for name in concepts if name[0] == "template" and len(name) == 2}
    concepts |= {("kind", code) for code in rules}
    return {
        **definitions,
        "concepts": [c for c in definitions.get("concepts", []) if (c["scheme"], c["code"]) in concepts],
        "templates": [t for t in definitions.get("templates", []) if t["code"] in rules],
    }


def propose(conn, owner, snapshot, args):
    """Join the proposed definitions to the crystal's schema and open the wizard's preview for it."""
    crystal = snapshot["inputs"]["crystal"]
    if set(args) != {"concepts", "templates"}:
        raise Refused("invalid_arguments")
    _, doc = _current(conn, crystal)
    try:
        codes = {(c["scheme"], c["code"]) for c in args["concepts"] if isinstance(c.get("code"), str)}
        names = {t["code"] for t in args["templates"] if isinstance(t.get("code"), str)}
        joined = {
            "format": "amemo.ontology/1",
            # the crystal's own ontology, changed: its id and version stay, the digest tells the two apart
            "id": doc["id"],
            "version": doc["version"],
            "core": artifact.schema_core(),
            "concepts": [c for c in doc["concepts"] if (c["scheme"], c["code"]) not in codes] + args["concepts"],
            "templates": [t for t in doc["templates"] if t["code"] not in names] + args["templates"],
        }
        raw = encode(joined)
        lock = make_lock(joined, raw, {"kind": "local", "path": "ontology.json"})
        artifact.verify(encode(lock), raw)
        step = scope.current_step()
        preview = changes.preview_for_ontologist(
            conn, crystal, {"lock": encode(lock).decode(), "artifact": raw.decode()}, owner=step.owner
        )
    except (ValueError, TypeError, KeyError):
        return {"crystal": crystal, "invalid": True}
    # the ids of every revision of the crystal only fence applying, which needs the stored token alone; kept, they
    # outgrow the 64000 bytes of a step answer on an ordinary crystal, and so do the starting texts of its other kinds
    entries = [entry for part in (*preview["diff"].values(), preview["conflicts"]) for entry in part]
    shown = {**preview, "definitions": _named(preview.get("definitions") or {}, entries)}
    return {"crystal": crystal, "preview": {k: v for k, v in shown.items() if k != "revisions"}}


def register(registry, *, connections=tariffs.candidates):
    instruction = files("amemo.catalyst").joinpath("roles", "ontologist.md").read_text(encoding="utf-8") + ANSWER

    def run(envelope):
        definitions = parse(envelope.generate())
        if definitions is None:
            return Outcome({"crystal": envelope.inputs["crystal"], "invalid": True})
        return Outcome(envelope.call("ontology_proposal", definitions))

    registry.register_operation("ontology_proposal", propose)
    registry.register_step("ontologist", StepType("ontologist", instruction, frozenset({"ontology_proposal"}), run))
    registry.dynamic_connections["ontologist"] = connections
    registry.register_dialogue_intent(
        "ontology",
        lambda snap: [Step("ontologist", "ontologist")],
        resolve=lambda conn, owner, context: resolve(conn, owner, context, connections=connections),
    )
