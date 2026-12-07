"""OpenCode 2 standalone headless sessions, with only the tools granted for this job."""
from __future__ import annotations

import json
from pathlib import Path

from ..maintenance import attest


def command(model, prompt=None):
    cmd = ["opencode", "run", "--standalone", "--archived", "--title", "amemo", "--format", "json", "--model",
           attest.pin(model, client="opencode")]
    return cmd if prompt is None else [*cmd, "--", prompt]


def environment(env, cwd: Path, amemo=None):
    def rule(action, resource, effect):
        return {"action": action, "resource": resource, "effect": effect}

    policies = [rule(a, "*", "deny") for a in ("tool.use", "mcp.use", "skill.use", "plugin.use", "websearch.use")]
    permissions = [rule("*", "*", "deny")]
    config = {"policies": policies, "permissions": permissions, "automations": False, "snapshots": False,
              "share": "disabled", "update": "disable"}
    if amemo:
        config["mcp"] = {"servers": {"amemo": {"type": "local", "command": [*amemo, "mcp"], "codemode": False}}}
        policies.extend([rule("mcp.use", "amemo", "allow"), rule("tool.use", "amemo_*:*", "allow")])
        permissions.append(rule("amemo_*", "*", "allow"))
    return {**env, "OPENCODE_CONFIG_CONTENT": json.dumps(config), "OPENCODE_CONFIG_DIR": str(cwd / "config"),
            "OPENCODE_DISABLE_PROJECT_CONFIG": "true", "OPENCODE_DISABLE_CLAUDE_CODE": "true"}


def answer(stdout):
    chunks = []
    for line in stdout.splitlines():
        event = json.loads(line)
        if event["type"] == "text":
            chunks.append(event["part"]["text"])
    return "".join(chunks)
