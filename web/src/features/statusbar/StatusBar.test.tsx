import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import base from "../../mocks/fixtures/base.json";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { resetUpdates } from "../../mocks/handlers-u";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { passRequest } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";
import { useSettingsWindow } from "../settings/store";
import { StatusBar } from "./StatusBar";
import { UsageFigure } from "./UsageFigure";
import { type ProviderUsage, pollEvery, untilReset, usagePolling } from "./usage";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
  resetUpdates();
  usagePolling.set(true);
});
afterEach(async () => {
  passRequest.set(null);
  await i18n.changeLanguage("ru");
  localStorage.clear();
});

function SettingsProbe() {
  return <output data-testid="settings">{useSettingsWindow() ?? ""}</output>;
}

async function bar(onChat = () => {}) {
  const out = await renderWithApp(
    <>
      <StatusBar onChat={onChat} />
      <SettingsProbe />
    </>,
  );
  return { ...out, bar: await screen.findByRole("contentinfo") };
}

const remote = (over: Record<string, unknown>) => ({
  name: "team",
  url: "https://team.example",
  role: "member",
  sync: true,
  busy: false,
  member: null,
  device: null,
  state: "in_sync",
  error: null,
  unsent: 0,
  rejected: 0,
  diverged: 0,
  parked: 0,
  parked_reasons: [],
  incomplete: [],
  lost: 0,
  synced_at: null,
  ...over,
});
const crystals = (r: Record<string, unknown> | null) =>
  http.get("/api/v1/crystals", () =>
    HttpResponse.json({
      crystals: [
        {
          id: "0193b000-0000-7000-8000-0000000000c1",
          name: "Meteo",
          main: false,
          atoms: 3,
          created_at: "2026-12-01T00:00:00Z",
          remote: r && remote(r),
        },
      ],
    }),
  );

test("Catalyst shows its state and opens the panel; the model opens Catalyst settings", async () => {
  const user = userEvent.setup();
  const onChat = vi.fn();
  const { bar: footer } = await bar(onChat);
  const catalyst = await within(footer).findByRole("button", { name: /^Catalyst: Not connected/ });
  expect(within(footer).getByRole("status")).toHaveTextContent("Not connected");
  await user.click(catalyst);
  expect(onChat).toHaveBeenCalledOnce();
  expect(within(footer).queryByRole("button", { name: /^(Claude|OpenAI), / })).toBeNull();
});

test("not connected, the bar names the program the Catalyst is set to run", async () => {
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        activity: { state: "disconnected", reason: null },
        enabled: false,
        paused: false,
        independent_review: false,
        agents: [
          {
            slot: "linker",
            connected: false,
            client: "claude-code",
            model: "claude-opus-5-5",
            source: "settings",
            available: false,
            reason: "agent_not_connected",
          },
        ],
      }),
    ),
  );
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Claude Code not connected/ });
});

test("a working Catalyst names its step; a failed read is an error", async () => {
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        activity: { state: "organizing", reason: null },
        enabled: true,
        paused: false,
        independent_review: false,
        agents: [
          {
            slot: "linker",
            connected: true,
            client: "claude-code",
            model: "claude-opus-5-5",
            source: "keeper",
            available: true,
            reason: null,
          },
        ],
      }),
    ),
  );
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Organizing notes…/ });
  const model = within(footer).getByRole("button", { name: /^Claude, claude-opus-5-5/ });
  await user.click(model);
  expect(screen.getByTestId("settings")).toHaveTextContent("keeper");
});

test("the agents read failing shows the error state", async () => {
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Internal Server Error", status: 500, code: "internal" },
        { status: 500, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Error/ });
});

test("usage per provider: mark, bar, percent and time to reset; refresh reads again", async () => {
  let refreshed = 0;
  server.use(
    http.get("/api/v1/chat/usage", ({ request }) => {
      if (new URL(request.url).searchParams.get("refresh") === "true") refreshed++;
      return undefined;
    }),
  );
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  expect(await within(footer).findByText("Used")).toBeInTheDocument();
  const claude = within(footer).getByRole("button", { name: /Claude limit usage/ });
  expect(claude).toHaveTextContent("2% 3h 30m · 33% 6d · 33% Fable");
  expect(claude).toHaveAccessibleName(
    "2% 3h 30m · 33% 6d · 33% Fable: Claude limit usage. Session: 2% used, resets in 3h 30m. Week: 33% used, resets in 6d. Week, Fable: 33% used, resets in 6d",
  );
  expect(within(footer).getByRole("button", { name: /OpenAI limit usage/ })).toHaveTextContent("44% 4d 13h");
  await user.click(within(footer).getByRole("button", { name: "Refresh limit usage" }));
  await waitFor(() => expect(refreshed).toBe(1));
});

test("a silent client does not hide the figures of the other and is asked again soon", async () => {
  const claude: ProviderUsage = {
    provider: "claude",
    name: "Claude",
    client: "claude-code",
    state: "ok",
    windows: [{ kind: "week", percent: 33, resets_at: null, minutes: 10080, scope: null }],
    read_at: null,
  };
  const codex: ProviderUsage = {
    provider: "openai",
    name: "OpenAI",
    client: "codex",
    state: "reading",
    windows: [],
    read_at: null,
  };
  server.use(http.get("/api/v1/chat/usage", () => HttpResponse.json({ providers: [claude, codex] })));
  const { bar: footer } = await bar();
  expect(await within(footer).findByRole("button", { name: /Claude limit usage/ })).toHaveTextContent("33%");
  expect(within(footer).queryByRole("button", { name: /OpenAI limit usage/ })).toBeNull();
  expect(pollEvery([claude, codex])).toBe(3_000);
  expect(pollEvery([claude, { ...codex, state: "ok" }])).toBe(300_000);
});

test("usage is hidden when nothing is known or reading is off", async () => {
  server.use(
    http.get("/api/v1/chat/usage", () =>
      HttpResponse.json({
        providers: [
          {
            provider: "opencode",
            name: "OpenCode",
            client: "opencode",
            state: "unsupported",
            windows: [],
            read_at: null,
          },
        ],
      }),
    ),
  );
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst/ });
  await waitFor(() => expect(within(footer).queryByText("Used")).toBeNull());
  expect(within(footer).queryByRole("button", { name: "Refresh limit usage" })).toBeNull();
});

test("reading off asks nothing", async () => {
  let asked = 0;
  server.use(
    http.get("/api/v1/chat/usage", () => {
      asked++;
      return undefined;
    }),
  );
  usagePolling.set(false);
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst/ });
  expect(within(footer).queryByText("Used")).toBeNull();
  expect(asked).toBe(0);
});

test("records waiting for review: the count opens the review queue", async () => {
  server.use(http.get("/api/v1/base", () => HttpResponse.json({ ...base, review_open: 3 })));
  const user = userEvent.setup();
  const { bar: footer, router } = await bar();
  const review = await within(footer).findByRole("button", { name: "Waiting for review: 3" });
  expect(review).toHaveTextContent("3");
  await user.click(review);
  await waitFor(() => expect(router.state.location.pathname).toBe("/review"));
});

test("a pending update opens the update section; a failed one says so", async () => {
  resetUpdates({ state: "available", latest: { version: "0.2.0", url: null } });
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  const update = await within(footer).findByRole("button", {
    name: "Update 0.2.0 available",
  });
  await user.click(update);
  expect(screen.getByTestId("settings")).toHaveTextContent("updates");
});

test("a failed update says so", async () => {
  resetUpdates({ state: "failed", latest: null });
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: "The update did not install" });
});

test.each([
  [{ state: "in_sync" }, "“Meteo”: in sync", false],
  [{ state: "in_sync", unsent: 4 }, "“Meteo”: 4 not sent", false],
  [{ state: "in_sync", diverged: 2 }, "“Meteo”: 2 diverged", true],
  [{ state: "partial" }, "“Meteo”: received in part", true],
  [{ state: "offline" }, "“Meteo”: no connection to the server", true],
  [{ state: "offline", unsent: 3 }, "“Meteo”: no connection to the server, 3 not sent", true],
  [{ state: "partial", unsent: 2 }, "“Meteo”: received in part, 2 not sent", true],
  [{ state: "revoked" }, "“Meteo”: access revoked", true],
  [{ state: "history_changed" }, "“Meteo”: exchange stopped", true],
  // one state with the crystal list (linkState): no check mark before the first exchange or with held records
  [{ state: null }, "“Meteo”: waiting for the first exchange", false],
  [{ state: "in_sync", parked: 2 }, "“Meteo”: received in part", true],
  [{ state: "in_sync", busy: true }, "“Meteo”: exchanging", false],
])("a team crystal %o reads «%s»", async (r, words, attention) => {
  server.use(crystals(r));
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  const item = await within(footer).findByRole("button", { name: words });
  expect(item.hasAttribute("data-attention")).toBe(attention);
  await user.click(item);
  expect(screen.getByTestId("settings")).toHaveTextContent("storage");
});

test("a personal crystal shows no exchange", async () => {
  server.use(crystals(null));
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst/ });
  await waitFor(() => expect(within(footer).queryByRole("button", { name: /Meteo/ })).toBeNull());
});

test("a migration in progress shows its progress", async () => {
  localStorage.setItem(
    "amemo.migration",
    JSON.stringify({ id: "0193b000-0000-7000-8000-0000000000f1", picked: { source: "obsidian" } }),
  );
  server.use(
    http.get("/api/v1/migrations/:id", ({ params }) =>
      HttpResponse.json({
        id: params.id,
        source: "obsidian",
        state: "running",
        crystal: { id: "0193b000-0000-7000-8000-0000000000c2", name: "Vault" },
        progress: { phase: "notes", done: 30, total: 120 },
        started_at: "2026-12-14T10:00:00Z",
      }),
    ),
  );
  const { bar: footer } = await bar();
  const item = await within(footer).findByRole("button", {
    name: "25%: moving into “Vault”, 30 of 120",
  });
  expect(item).toHaveTextContent("25%");
});

test("a person who is not the owner gets no status bar", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  await renderWithApp(<StatusBar onChat={() => {}} />);
  await waitFor(() => expect(screen.queryByRole("contentinfo")).toBeNull());
});

test("the account row figure: bar, used share of the fullest window and its reset", async () => {
  await renderWithApp(<UsageFigure provider="openai" />);
  expect(await screen.findByText("44% used")).toBeInTheDocument();
  expect(screen.getByText("resets in 4d 13h")).toBeInTheDocument();
});

test("time to reset is short and empty once passed", () => {
  const t = i18n.getFixedT("en");
  const now = Date.parse("2026-12-14T00:00:00Z");
  expect(untilReset(t, "2026-12-14T00:12:00Z", now)).toBe("12m");
  expect(untilReset(t, "2026-12-14T03:00:00Z", now)).toBe("3h");
  expect(untilReset(t, "2026-12-16T05:00:00Z", now)).toBe("2d 5h");
  expect(untilReset(t, "2026-12-13T00:00:00Z", now)).toBe("");
  expect(untilReset(t, null, now)).toBe("");
});

const keeper = (state: string) =>
  http.get("/api/v1/chat/agents", () =>
    HttpResponse.json({
      activity: { state, reason: null },
      enabled: true,
      paused: false,
      independent_review: false,
      agents: [
        {
          slot: "linker",
          connected: true,
          client: "claude-code",
          model: "claude-opus-5-5",
          source: "keeper",
          available: true,
          reason: null,
        },
      ],
    }),
  );
const maintenance = (body: Record<string, unknown>) =>
  http.get("/api/v1/maintenance", () => HttpResponse.json(body));

test("a requested pass shows at once, before the service starts it", async () => {
  server.use(keeper("idle"), maintenance(synthetic.idle));
  passRequest.set(Date.now());
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Pass requested/ });
});

test("a running pass names its step until it ends", async () => {
  const running = structuredClone(synthetic.running);
  running.runs = running.runs.map((r, i) => ({ ...r, state: i === 0 ? "running" : "done", role: "linker" }));
  server.use(keeper("organizing"), maintenance(running));
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Finding links/ });
});

test("a turn over the notes says that he reads them, without a pass", async () => {
  server.use(keeper("reading"), maintenance(synthetic.idle));
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Reading notes/ });
});

test("a reviewer run is named as checking links; a running pass clears the request", async () => {
  const running = structuredClone(synthetic.running);
  running.runs = running.runs.map((r, i) => ({
    ...r,
    state: i === 0 ? "running" : "done",
    role: "reviewer",
  }));
  server.use(keeper("idle"), maintenance(running));
  passRequest.set(Date.now());
  const { bar: footer } = await bar();
  await within(footer).findByRole("button", { name: /^Catalyst: Checking links/ });
});

test("a verifier run says it checks records against sources, with its batch progress", async () => {
  const running = structuredClone(synthetic.running);
  running.runs = running.runs.map((r, i) => ({
    ...r,
    state: i === 0 ? "running" : "done",
    role: "verifier",
  }));
  server.use(
    keeper("idle"),
    maintenance(running),
    http.get("/api/v1/maintenance/progress", () =>
      HttpResponse.json({
        running: true,
        run: { id: running.runs[0]?.id, role: "verifier", started_at: "2026-12-15T09:00:00Z" },
        phase: "verifying",
        total: 25,
        seen: 7,
        recent: [],
        events: [],
        proposed: { links: 0, groups: 0, other: 0, verdicts: 0 },
        last: null,
      }),
    ),
  );
  const { bar: footer } = await bar();
  const item = await within(footer).findByRole("button", {
    name: /^Catalyst: Checking records against sources · 7 of 25/,
  });
  expect(item.textContent).not.toContain("statusbar.");
});

test("cloud access on: a cloud icon that opens Connections; off — no icon", async () => {
  const cloud = {
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    action_url: null,
    detail: null,
    grants: 0,
    window_until: null,
    one_button: true,
    own_address: false,
  };
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/cloud-access", () => HttpResponse.json(cloud)),
  );
  const { bar: footer } = await bar();
  const icon = await within(footer).findByRole("button", {
    name: "Cloud chats can reach amemo",
  });
  // stays on narrow windows too (the narrow rule hides only items without data-attention); no warning tone
  expect(icon).toHaveAttribute("data-attention");
  expect(icon).not.toHaveAttribute("data-tone");
  await userEvent.setup().click(icon);
  await waitFor(() => expect(screen.getByTestId("settings")).toHaveTextContent("connections/cloud"));
});

test("cloud access on but not ready: the same icon with a visible tone; a dead address — the danger tone", async () => {
  const cloud = {
    enabled: true,
    state: "needs_sign_in",
    address: null,
    connector_url: null,
    action_url: "https://login.tailscale.com/a/x",
    detail: null,
    grants: 0,
    window_until: null,
    one_button: true,
    own_address: false,
  };
  let body: Record<string, unknown> = cloud;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/cloud-access", () => HttpResponse.json(body)),
  );
  const { bar: footer } = await bar();
  const wait = await within(footer).findByRole("button", { name: /cloud chats/i });
  expect(wait).toHaveAttribute("data-attention");
  expect(wait).toHaveAttribute("data-tone", "accent");
  body = { ...cloud, state: "error", action_url: null, detail: "the public address stopped working" };
  await waitFor(
    () =>
      expect(within(footer).getByRole("button", { name: /cloud chats/i })).toHaveAttribute(
        "data-tone",
        "danger",
      ),
    { timeout: 7000 },
  );
}, 10_000);

test("cloud access on: the icon keeps following the service, so a lost address turns it to the danger tone", async () => {
  const on = {
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    action_url: null,
    detail: null,
    grants: 0,
    window_until: null,
    one_button: true,
    own_address: false,
  };
  let body: Record<string, unknown> = on;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/cloud-access", () => HttpResponse.json(body)),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { bar: footer } = await bar();
    const icon = await within(footer).findByRole("button", { name: /cloud chats/i });
    expect(icon).not.toHaveAttribute("data-tone");
    body = { ...on, state: "error", detail: "the public address stopped working: amemo is trying again" };
    await vi.advanceTimersByTimeAsync(31_000);
    await waitFor(() =>
      expect(within(footer).getByRole("button", { name: /cloud chats/i })).toHaveAttribute(
        "data-tone",
        "danger",
      ),
    );
  } finally {
    vi.useRealTimers();
  }
}, 10_000);

test("cloud access off: no cloud icon", async () => {
  await bar();
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("button", { name: /cloud chats/i })).toBeNull();
});

test("a session that cannot be read keeps the bar and is not asked in a circle", async () => {
  let asked = 0;
  server.use(
    http.get("/api/v1/session", () => {
      asked += 1;
      return HttpResponse.error();
    }),
  );
  const { bar: footer } = await bar();
  const before = asked;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(footer).toBeInTheDocument();
  // the bar asks once more when it appears; the old one left and came back with two questions a second
  expect(asked - before).toBeLessThanOrEqual(1);
});
