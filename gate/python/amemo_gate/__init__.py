"""The amemo-gate binary for this platform (gate/main.go). amemo checks its SHA-256 against the value pinned in
amemo/service/gate.sha256.json before it runs it."""
from importlib import resources
from pathlib import Path

__version__ = "0.1.0a18"


def binary() -> Path | None:
    """Path of the binary inside this wheel; None if the wheel has none (a source checkout)."""
    folder = Path(str(resources.files("amemo_gate") / "bin"))
    for name in ("amemo-gate", "amemo-gate.exe"):
        if (folder / name).is_file():
            return folder / name
    return None
