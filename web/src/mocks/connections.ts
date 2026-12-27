import { delay, HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type Connections = components["schemas"]["Connections"];
type Row = components["schemas"]["ConnectionRow"];

const base = {
  problems: [],
  detail: null,
  plugin_version: null,
  plugin_api: null,
  amemo_version: "0.1.0.dev0",
  last_seen: null,
  actions: [],
  reason: null,
  way: null,
  conflict: null,
  paste: null,
  write: null,
} satisfies Partial<Row>;

const rows = (): Row[] => [
  {
    ...base,
    id: "claude-code",
    name: "Claude Code",
    kind: "agent",
    installed: true,
    state: "connected",
    way: "plugin",
    plugin_version: "0.1.0.dev0",
    plugin_api: 2,
    last_seen: "2026-12-15T09:12:00+00:00",
    actions: ["check", "disconnect"],
  },
  {
    ...base,
    id: "claude-app",
    name: "Claude",
    kind: "agent",
    installed: true,
    state: "not_connected",
    way: "upload",
    actions: ["plugin_zip"],
  },
  {
    ...base,
    id: "codex",
    name: "Codex",
    kind: "agent",
    installed: true,
    state: "broken",
    way: "command",
    problems: ["two_servers"],
    detail: "config.toml: duplicate key mcp_servers.amemo",
    actions: ["fix"],
    conflict: {
      theirs: '[mcp_servers.amemo]\ncommand = "C:\\\\old\\\\amemo.exe"',
      ours: '[mcp_servers.amemo]\ncommand = "amemo"',
      hash: "sha256:shown",
    },
  },
  {
    ...base,
    id: "cursor",
    name: "Cursor",
    kind: "agent",
    installed: true,
    state: "not_connected",
    actions: ["connect"],
  },
  { ...base, id: "gemini", name: "Gemini CLI", kind: "agent", installed: false, state: "not_installed" },
  { ...base, id: "kimi", name: "Kimi Code", kind: "agent", installed: false, state: "not_installed" },
  {
    ...base,
    id: "chatgpt",
    name: "ChatGPT",
    kind: "cloud",
    installed: true,
    state: "unavailable",
    reason: "needs_cloud",
  },
  {
    ...base,
    id: "gigachat",
    name: "GigaChat",
    kind: "cloud",
    installed: true,
    state: "unavailable",
    reason: "no_mcp",
  },
];

let st: Connections;
export const resetConnections = (over: Partial<Connections> = {}) => {
  st = {
    amemo_version: "0.1.0.dev0",
    plugin_api: 2,
    min_plugin_api: 2,
    wizard_due: false,
    autostart: null,
    checked_at: "2026-12-15T10:00:00+03:00",
    programs: rows(),
    ...over,
  };
};
resetConnections();

const connected = (r: Row): Row => ({
  ...r,
  state: "never_called",
  problems: [],
  detail: null,
  conflict: null,
  actions: ["check", "disconnect"],
  way: r.way ?? (r.id === "cursor" ? "address" : "command"),
});

/** What a press can do, as the service judges it (connections.connect_all). */
const DOES = ["connect", "fix", "update_plugin", "plugin_zip"] as const;

/** «Подключения»: состояние в памяти мока; «Подключить всё» подключает найденные программы. */
export const handlersConnections = [
  http.get("/api/v1/connections", () => HttpResponse.json(st)),
  http.post("/api/v1/connections/connect", async ({ request }) => {
    const { program, replace } = (await request.json()) as { program: string; replace?: boolean };
    await delay(120);
    const results: components["schemas"]["ConnectionResult"][] = [];
    st = {
      ...st,
      programs: st.programs.map((r) => {
        const wanted =
          program === "all"
            ? r.installed && r.kind === "agent" && DOES.some((a) => r.actions.includes(a))
            : r.id === program;
        if (!wanted) return r;
        if (r.conflict && !replace) {
          results.push({
            program: r.id,
            ok: false,
            changed: false,
            left: "decide",
            error: "two entries",
            notes: [],
          });
          return r;
        }
        const left = r.id === "claude-app" ? "upload_plugin" : null;
        const notes = left ? ["C:\\Users\\me\\amemo-plugin.zip"] : [];
        results.push({ program: r.id, ok: true, changed: true, left, error: null, notes });
        return left ? r : connected(r);
      }),
    };
    return HttpResponse.json({ ...st, results });
  }),
  // «Отключить»: the row goes back to «не подключена»; the service removes only what amemo wrote
  http.post("/api/v1/connections/disconnect", async ({ request }) => {
    const { program } = (await request.json()) as { program: string };
    await delay(120);
    const known = st.programs.find((r) => r.id === program)?.actions.includes("disconnect");
    st = {
      ...st,
      programs: st.programs.map((r) =>
        r.id === program && known
          ? {
              ...r,
              state: "not_connected",
              way: null,
              last_seen: null,
              plugin_version: null,
              actions: ["connect"],
            }
          : r,
      ),
    };
    const result = known
      ? { program, ok: true, changed: true, left: null, error: null, notes: [] }
      : { program, ok: false, changed: false, left: null, error: "not connected by amemo", notes: [] };
    return HttpResponse.json({ ...st, results: [result] });
  }),
  http.post("/api/v1/connections/check", async ({ request }) => {
    const { program } = (await request.json()) as { program: string };
    const ok = st.programs.find((r) => r.id === program)?.state === "connected";
    return HttpResponse.json({ program, ok, reason: ok ? "ok" : "service_down", detail: null });
  }),
  // доступа из облака в этом контракте нет: служба без него отвечает 404, и шаг мастера скрыт
  http.get("/api/v1/cloud-access", () => new HttpResponse(null, { status: 404 })),
  http.post("/api/v1/connections/wizard", () => {
    st = { ...st, wizard_due: false };
    return HttpResponse.json({ wizard_due: false });
  }),
];
