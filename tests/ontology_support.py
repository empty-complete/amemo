from amemo import crystals
from amemo.ontology import changes, registry
from amemo.ontology.lock import encode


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
