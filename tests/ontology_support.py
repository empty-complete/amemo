from amemo import crystals
from amemo.ontology import changes, registry
from amemo.ontology.lock import encode


def activate_library(conn, *, source=None, crystal=None):
    """Confirm a library or a verified copy through the normal owner workflow."""
    home = crystal or crystals.main_id(conn)
    request = {"library": True}
    if source is not None:
        state = registry.state(source, crystals.main_id(source))
        request = {
            "lock": encode(state["lock"]).decode(),
            "artifact": registry.cached(source, state["digest"]).decode(),
        }
    proposal = changes.preview(conn, home, request, owner="person:owner")
    assert not proposal["conflicts"], proposal
    return changes.apply(conn, home, proposal["preview"], owner="person:owner")
