import type { components, operations } from "../api/schema";
import { resetConnections, SAMPLES } from "./connections";

async function post(
  body: operations["connectPrograms"]["requestBody"]["content"]["application/json"],
  action = "connect",
): Promise<components["schemas"]["ConnectionsDone"]> {
  const origin = typeof location === "undefined" ? "http://localhost" : location.origin;
  const response = await fetch(`${origin}/api/v1/connections/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

afterEach(() => resetConnections());

test("the Claude app manifest confirms an upload or leaves its update to the person", async () => {
  const app = SAMPLES.waiting()[0].programs?.find((r) => r.id === "claude-desktop");
  if (!app) throw new Error("Missing Claude app sample");
  const place = async (state: "connected" | "old_version") => {
    resetConnections({ programs: [{ ...app, state, way: "upload", actions: ["check"] }] });
    return (await post({ program: "all" })).families[0]?.places[0];
  };
  expect(await place("connected")).toMatchObject({ state: "connected", last_seen: null });
  expect(await place("old_version")).toMatchObject({ state: "failed", reason: "old_plugin", action: null });
});

test("a family looks in WSL, all uses known places, disconnect keeps the place", async () => {
  resetConnections({ programs: [] });
  expect((await post({ program: "all" })).results).toEqual([]);
  const program = "claude-code@wsl:Debian";
  const first = await post({ program: "all", family: "claude" });
  expect(first.results).toMatchObject([{ program, left: "restart", changed: true }]);
  expect(first.families[0]?.places[0]).toMatchObject({ id: program, state: "waiting", last_seen: null });
  expect(first.connect_all).toEqual(["codex@wsl:Debian"]);
  expect((await post({ program: "all" })).results).toMatchObject([{ program: "codex@wsl:Debian" }]);
  const after = await post({ program }, "disconnect");
  expect(after.connect_all).toEqual([program]);
  expect(after.families[0]?.places[0]).toMatchObject({ id: program, action: "connect" });
});

test("a failed removal leaves its command in the reply and clears the WSL place", async () => {
  const program = "codex@wsl:work";
  const distros = [{ name: "work", inside: ["codex"], waiting: ["codex"], seen: { codex: "2026-12-15" } }];
  resetConnections({ programs: [] }, { distros, fail: [program] });
  const after = await post({ program }, "disconnect");
  expect(after.results).toMatchObject([{ ok: false, left: "command", command: "codex mcp remove amemo" }]);
  expect(after.families[1]?.places[0]).toMatchObject({ id: program, action: "connect", step: null });
});

test("a conflict waits for confirmation and a failed command can be copied", async () => {
  const program = "codex@wsl:work";
  const conflicts = { codex: { theirs: "old", ours: "new", hash: "sha256:shown" } };
  const distros = [{ name: "work", inside: ["claude-code", "codex"], looked: true, conflicts }];
  resetConnections({ programs: [] }, { distros, fail: ["claude-code@wsl:work"] });
  const first = await post({ program: "all" });
  expect(first.results).toMatchObject([{ left: "command", code: "refused" }, { left: "decide" }]);
  expect(first.families[0]?.places[0]?.step?.text).toContain("claude mcp add");
  expect(first.families[1]?.places[0]?.state).toBe("choose");
  const left = await post({ program }, "disconnect");
  expect(left.results).toMatchObject([
    { code: "other_entry", left: "command", command: "codex mcp remove amemo" },
  ]);
  expect(left.families[1]?.places[0]).toMatchObject({ action: "connect", step: null });
  const stale = await post({ program, replace: true, shown: "sha256:stale" });
  expect(stale.results).toMatchObject([{ changed: false, code: "changed", left: "decide" }]);
  const done = await post({ program, replace: true, shown: "sha256:shown" });
  expect(done.results).toMatchObject([{ changed: true, left: "restart" }]);
});
