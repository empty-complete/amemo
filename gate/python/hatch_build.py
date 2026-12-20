"""One platform wheel per binary: tools/gate.py wheels sets AMEMO_GATE_BINARY (the built file), AMEMO_GATE_TAG
(py3-none-<platform>) and AMEMO_GATE_NOTICES (licences of the Go modules inside). Without them the build stops:
a wheel without the binary is of no use."""
import os
import stat

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class GateBinary(BuildHookInterface):
    def initialize(self, version, build_data):
        if self.target_name != "wheel":
            return
        binary, tag, notices = (os.environ.get(k) for k in ("AMEMO_GATE_BINARY", "AMEMO_GATE_TAG",
                                                            "AMEMO_GATE_NOTICES"))
        if not (binary and tag and notices):
            raise RuntimeError("build amemo-gate wheels with tools/gate.py wheels")
        os.chmod(binary, os.stat(binary).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        name = "amemo-gate.exe" if binary.endswith(".exe") else "amemo-gate"
        build_data["force_include"][binary] = f"amemo_gate/bin/{name}"
        build_data["force_include"][notices] = "amemo_gate/THIRD_PARTY_NOTICES.txt"
        build_data["tag"] = tag
        build_data["pure_python"] = False
