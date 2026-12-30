"""Stub agent client for acceptance tests: a real process that reads the argv the runner built, starts the amemo MCP
server named in it (stdio, inheriting AMEMO_RUN_CREDENTIAL) and plays a script, then prints output shaped like the
real client's (Claude `-p --output-format json` result with modelUsage; Codex `exec --json` events).

AMEMO_FAKE_SCRIPT — JSON list of steps: "changes" pages amemo_link_changes to the end; "accept_all" claims up to 20
proposals and accepts each; ["call", tool, args] calls one tool. AMEMO_FAKE_MODEL — the model to report (unset: the
requested --model; empty: none). AMEMO_FAKE_EXIT — exit code. AMEMO_STUB_LOG — file to append tool results to.
"""
import json
import os
import sys
import uuid

import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


def _server(argv):
    if "--standalone" in argv:
        cfg = json.loads(os.environ["OPENCODE_CONFIG_CONTENT"])
        command = cfg["mcp"]["servers"]["amemo"]["command"]
        return command[0], command[1:]
    if "--mcp-config" in argv:
        cfg = json.loads(open(argv[argv.index("--mcp-config") + 1], encoding="utf-8").read())["mcpServers"]["amemo"]
        return cfg["command"], cfg.get("args", [])
    command = args = None
    for a in argv:
        if a.startswith("mcp_servers.amemo.command="):
            command = json.loads(a.split("=", 1)[1])
        if a.startswith("mcp_servers.amemo.args="):
            args = json.loads(a.split("=", 1)[1])
    return command, args or []


def _data(result):
    text = "".join(getattr(c, "text", "") for c in result.content)
    try:
        return json.loads(text)
    except ValueError:
        return {"text": text}


async def main(client: str, argv: list[str]) -> int:
    if "--help" in argv:
        print("--json --config --ephemeral --ignore-user-config --ignore-rules --standalone --archived --format --model")
        return 0
    script = json.loads(os.environ.get("AMEMO_FAKE_SCRIPT", "[]"))
    log = os.environ.get("AMEMO_STUB_LOG")
    command, args = _server(argv)
    params = StdioServerParameters(command=command, args=args, env=dict(os.environ))
    results = []
    async with stdio_client(params) as (r, w), ClientSession(r, w) as s:
        await s.initialize()

        async def call(tool, arguments):
            res = await s.call_tool(tool, arguments)
            results.append({"tool": tool, "error": getattr(res, "is_error", getattr(res, "isError", False)), "data": _data(res)})
            return res

        for step in script:
            if step == "changes":
                cursor = None
                while True:
                    res = await call("amemo_link_changes", {"limit": 2, **({"cursor": cursor} if cursor else {})})
                    page = _data(res)
                    if getattr(res, "is_error", getattr(res, "isError", False)) or page.get("complete"):
                        break
                    cursor = page["next"]
            elif step == "accept_all":
                res = await call("amemo_link_review_claim", {"limit": 20})
                data = _data(res)
                for item in (data.get("items", data) if isinstance(data, dict) else data) or []:
                    await call("amemo_link_review_resolve", {"proposal": item["proposal_id"], "verdict": "accept",
                                                             "reason": "the answer closes the question"})
            else:
                await call(step[1], step[2])
    if log:
        with open(log, "a", encoding="utf-8") as f:
            f.write(json.dumps({"client": client, "results": results}) + "\n")
    requested = argv[argv.index("--model") + 1] if "--model" in argv else argv[argv.index("-m") + 1]
    model = os.environ.get("AMEMO_FAKE_MODEL", requested)
    if 'model_provider="amemo"' in argv:
        import urllib.request
        assert "OPENAI_API_KEY" not in os.environ
        base = next(a.split("=", 1)[1] for a in argv if a.startswith("model_providers.amemo.base_url="))
        body = json.dumps({"model": requested, "stream": True}).encode()
        req = urllib.request.Request(json.loads(base) + "/responses", data=body,
                                     headers={"Authorization": "Bearer " + os.environ["AMEMO_CODEX_RELAY_TOKEN"]})
        with urllib.request.urlopen(req) as response:
            response.read()
        print(json.dumps({"type": "thread.started", "thread_id": str(uuid.uuid4())}))
        print(json.dumps({"type": "turn.started"}))
        print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 1}}))
    elif client == "opencode":
        for r in results:
            print(json.dumps({"type": "tool_use", "part": {"type": "tool", "tool": "amemo_" + r["tool"], "state": {
                "status": "error" if r["error"] else "completed"}}}))
        print(json.dumps({"type": "text", "part": {"text": "ready"}}))
    elif client == "claude":
        # like the real client: every run has its own session, so two runs never print the same bytes
        print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "terminal_reason": "completed",
                          "result": "ok", "session_id": str(uuid.uuid4()),
                          "modelUsage": {model: {"inputTokens": 1, "canonicalModel": model}} if model else {}}))
    else:
        print(json.dumps({"type": "thread.started", "thread_id": str(uuid.uuid4())}))
        print(json.dumps({"type": "turn.completed", "usage": {"input_tokens": 1}}))
    return int(os.environ.get("AMEMO_FAKE_EXIT", "0"))


if __name__ == "__main__":
    try:
        sys.exit(anyio.run(main, sys.argv[1], sys.argv[2:]))
    except Exception:
        import traceback
        if os.environ.get("AMEMO_STUB_LOG"):
            with open(os.environ["AMEMO_STUB_LOG"] + ".err", "a", encoding="utf-8") as f:
                traceback.print_exc(file=f)
        raise
