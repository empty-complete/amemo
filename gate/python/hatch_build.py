"""One platform wheel per binary: tools/gate.py wheels sets AMEMO_GATE_BINARY (the built file), AMEMO_GATE_TAG
(py3-none-<platform>), AMEMO_GATE_NOTICES (licences of the Go modules inside) and AMEMO_GATE_TARGET (linux-amd64 …,
written into the wheel: amemo checks the checksum pinned for that platform). Without them the build stops, except
for the one fallback wheel (AMEMO_GATE_FALLBACK=1, py3-none-any, no binary): pip takes it only where no platform wheel
fits (musl, 32-bit, other CPUs), so amemo[web] still installs and the service offers only «own address» there."""
import os
import stat
import tempfile

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class GateBinary(BuildHookInterface):
    def initialize(self, version, build_data):
        if self.target_name != "wheel":
            return
        if os.environ.get("AMEMO_GATE_FALLBACK") == "1":
            return          # py3-none-any without a binary: amemo[web] installs where no platform wheel fits
        binary, tag, notices, target = (os.environ.get(k) for k in ("AMEMO_GATE_BINARY", "AMEMO_GATE_TAG",
                                                                    "AMEMO_GATE_NOTICES", "AMEMO_GATE_TARGET"))
        if not (binary and tag and notices and target):
            raise RuntimeError("build amemo-gate wheels with tools/gate.py wheels")
        os.chmod(binary, os.stat(binary).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        name = "amemo-gate.exe" if binary.endswith(".exe") else "amemo-gate"
        build_data["force_include"][binary] = f"amemo_gate/bin/{name}"
        build_data["force_include"][notices] = "amemo_gate/THIRD_PARTY_NOTICES.txt"
        marker = os.path.join(tempfile.mkdtemp(), "TARGET")  # the platform of the binary: amemo pins its checksum
        with open(marker, "w", encoding="utf-8") as f:
            f.write(target + "\n")
        build_data["force_include"][marker] = "amemo_gate/bin/TARGET"
        build_data["tag"] = tag
        build_data["pure_python"] = False
