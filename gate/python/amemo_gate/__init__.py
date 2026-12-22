"""The amemo-gate binary for this platform (gate/main.go). amemo checks its SHA-256 against the value pinned in
amemo/service/gate.sha256.json before it runs it."""
from importlib import resources
from pathlib import Path

__version__ = "0.1.0a18"


def binary() -> Path | None:
    """Path of the binary inside this wheel; None if the wheel has none (a source checkout, or the fallback wheel for a
    platform without a helper)."""
    folder = Path(str(resources.files("amemo_gate") / "bin"))
    for name in ("amemo-gate", "amemo-gate.exe"):
        if (folder / name).is_file():
            return folder / name
    return None


def target() -> str | None:
    """The platform this wheel's binary is built for (linux-amd64, windows-arm64, …): amemo checks the checksum pinned
    for it, not for the machine (an x64 Python on Windows for ARM runs the amd64 binary). None without a binary."""
    try:
        text = (resources.files("amemo_gate") / "bin" / "TARGET").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return text or None
