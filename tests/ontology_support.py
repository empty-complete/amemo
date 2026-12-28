import contextlib

from amemo import crystals
from amemo.ontology import artifact, changes, own, registry
from amemo.ontology.lock import encode, make_lock


@contextlib.contextmanager
def release_a19(monkeypatch):
    """What 0.1.0a19 does with a base: no kinds out of the box, and a saved kind goes into the library only."""
    with monkeypatch.context() as patch:
        patch.setattr(artifact, "BOX_KINDS", ())
        for name in ("put", "drop", "upgrade"):
            patch.setattr(own, name, lambda *_args: None)
        yield


def schema(conn, crystal=None):
    """The document of the schema that acts in a crystal, by default in the main one."""
    return registry.document(conn, registry.state(conn, crystal)["digest"])


def kinds_in(conn, crystal=None):
    return {c["code"] for c in schema(conn, crystal)["concepts"] if c["scheme"] == "kind"}


def uploaded(doc):
    """The request of a person who puts this schema in as a file."""
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    return {"lock": encode(pin).decode(), "artifact": raw.decode()}


def activate_library(conn, *, source=None, crystal=None, replace=False):
    """Confirm a library or a verified copy through the normal owner workflow. The library joins the kinds of the
    crystal; replace=True puts it in their place, as a chosen file of an ontology does."""
    home = crystal or crystals.main_id(conn)
    request = {"library": True}
    if replace:
        pin, raw, _ = registry.library(conn)
        request = {"lock": encode(pin).decode(), "artifact": raw.decode()}
    if source is not None:
        state = registry.state(source, crystals.main_id(source))
        request = {
            "lock": encode(state["lock"]).decode(),
            "artifact": registry.cached(source, state["digest"]).decode(),
        }
    proposal = changes.preview(conn, home, request, owner="person:owner")
    assert not proposal["conflicts"], proposal
    return changes.apply(conn, home, proposal["preview"], owner="person:owner")
