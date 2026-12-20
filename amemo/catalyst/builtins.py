"""Role IDs are stable. Only operations with an installed server handler are available."""
from types import MappingProxyType

ROLES = MappingProxyType({
    "catalyst": frozenset({"usage", "read"}),
    "archivist": frozenset({"read"}), "librarian": frozenset({"read"}),
    "linker": frozenset({"read"}), "analyst": frozenset({"read"}),
    "dialectician": frozenset({"read"}), "researcher": frozenset({"read"}),
    "verifier": frozenset({"read"}), "reviewer": frozenset({"read"}),
    "profiler": frozenset({"read"}), "ontologist": frozenset({"read"}),
})
