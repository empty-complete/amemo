import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api } from "../../api/client";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import update from "../../mocks/fixtures/updates.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { resetUpdates } from "../../mocks/handlers-u";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { finishJob, followJob, openedJob, ownerKey, rememberRetry } from "../chat/results";
import { passRequest } from "../maintenance/api";
import synthetic from "../maintenance/synthetic.json";
import { settingsWindow, useSettingsWindow } from "../settings/store";
import type { Remote } from "../team/state";
import { type ProviderUsage, pollEvery, untilReset, usagePolling } from "./limits";
import { footprint } from "./Outline";
import { StatusBar } from "./StatusBar";
import { type Entry, words } from "./troubleRows";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers(), crystals(null), maintenance(synthetic.idle));
  resetUpdates({ latest: null, state: "idle" });
  usagePolling.set(true);
});
afterEach(async () => {
  settingsWindow.close();
  passRequest.set(null);
  resetUpdates();
  vi.unstubAllGlobals();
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

const remote = (over: Partial<Remote>): Remote => ({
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
const crystals = (r: Partial<Remote> | null) =>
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

const keeper = (state: string, reason: string | null = null) =>
  http.get("/api/v1/chat/agents", () =>
    HttpResponse.json({
      activity: { state, reason },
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
  await within(footer).findByRole("button", { name: /^Catalyst: Starting soon/ });
});

test("a turn over the notes is named at the figure and in its window, without a pass", async () => {
  const user = userEvent.setup();
  server.use(keeper("reading"), maintenance(synthetic.idle));
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst: Reading notes" }));
  const win = within(await screen.findByRole("dialog"));
  expect(await win.findByText("Reading notes")).toBeVisible();
  expect(win.getByRole("button", { name: "Run" })).toBeDisabled();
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
    name: /^Catalyst: Comparing records, 7 of 25/,
  });
  expect(item.textContent).not.toContain("statusbar.");
  expect(item.querySelector(".sbar__shown")?.textContent).toBe("");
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

test("a person who is not the owner gets no status bar", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  await renderWithApp(<StatusBar onChat={() => {}} />);
  await waitFor(() => expect(screen.queryByRole("contentinfo")).toBeNull());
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
  const figure = await within(footer).findByRole("button", { name: /amemo is not answering/ });
  expect(figure.querySelector(".sbar__shown")?.textContent).toBe("");
  expect(footer).toBeInTheDocument();
  // the bar asks once more when it appears; the old one left and came back with two questions a second
  expect(asked - before).toBeLessThanOrEqual(1);
});

test("healthy exchange, empty limits and what «Новое» asks leave only the figure", async () => {
  usagePolling.set(false);
  let asked = false;
  let own = false;
  const ids = { waiting: 1, last: "2026-12-26T10:00:00Z", name: "Anna" };
  server.use(
    keeper("idle"),
    crystals({ role: "admin", team: { pass_on: false, joined: null, name: null, asks: 2, ids } }),
    // the bar shows nothing of it, but only this reading brings the answers to the own requests
    http.get("/api/v1/asks", () => {
      own = true;
      return HttpResponse.json({ asks: [] });
    }),
    http.get("/api/v1/chat/usage", () => {
      asked = true;
      return HttpResponse.json({ providers: [] });
    }),
  );
  const user = userEvent.setup();
  const onChat = vi.fn();
  const { bar: footer, client } = await bar(onChat);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const figure = within(footer).getByRole("button", { name: "Catalyst" });
  expect(within(footer).getAllByRole("button")).toEqual([figure]);
  expect(figure.querySelector(".sbar__shown")?.textContent).toBe("");
  expect(asked).toBe(false);
  expect(own).toBe(true);
  await user.click(figure);
  const win = await screen.findByRole("dialog", { name: "Catalyst" });
  expect(onChat).not.toHaveBeenCalled();
  expect(screen.getByTestId("settings")).toBeEmptyDOMElement();
  await user.click(within(win).getByRole("button", { name: "Ask" }));
  expect(onChat).toHaveBeenCalledOnce();
});

const runDay = synthetic.idle.last_run.finished_at.slice(0, 10);

test("the last thing Catalyst did can belong to the smaller group", async () => {
  const user = userEvent.setup();
  const row = (hour: number) => ({
    at: `${runDay}T${hour}:00:00Z`,
    key: String(hour),
    refs: [],
    quote: null,
    rel: null,
    before: null,
    after: null,
  });
  const groups = [
    { group: "linked", n: 2, rows: [row(13), row(12)] },
    { group: "typos", n: 1, rows: [row(14)] },
  ];
  server.use(
    keeper("idle"),
    http.get("/api/v1/catalyst/done", () => HttpResponse.json({ days: [{ day: runDay, groups }] })),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  await within(await screen.findByRole("dialog")).findByText(/corrected 1 typo/);
});

test("the last pass names the records it tidied in both languages", async () => {
  const user = userEvent.setup();
  const groups = [{ group: "tidied", n: 12, rows: null }];
  server.use(
    keeper("idle"),
    http.get("/api/v1/catalyst/done", () => HttpResponse.json({ days: [{ day: runDay, groups }] })),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  const win = within(await screen.findByRole("dialog"));
  await win.findByText(/tidied 12 records/);
  await act(async () => {
    await i18n.changeLanguage("ru");
  });
  expect(await win.findByText(/прибрал 12 записей/)).toBeVisible();
});

test("a failed reading of Catalyst's work cannot say there was nothing new", async () => {
  const user = userEvent.setup();
  const fail = vi.fn(() => HttpResponse.error());
  server.use(keeper("idle"), http.get("/api/v1/catalyst/done", fail));
  const { bar: footer, client } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  const win = within(await screen.findByRole("dialog"));
  await waitFor(() => expect(fail).toHaveBeenCalled());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(win.queryByText(/nothing new/)).toBeNull();
});

test("work from an earlier day is not the result of the last run", async () => {
  const user = userEvent.setup();
  const days = [{ day: "2026-12-01", groups: [{ group: "tidied", n: 12, rows: null }] }];
  server.use(
    keeper("idle"),
    http.get("/api/v1/catalyst/done", () => HttpResponse.json({ days })),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  await within(await screen.findByRole("dialog")).findByText(/nothing new/);
});

test.each([
  // the base writes the moment in its own zone: on this computer it is the next day already
  ["2026-12-04T22:00:00-05:00", "2026-12-04T22:30:00-05:00", "2026-12-05T03:30:00Z"],
  // the work was done before midnight, the pass ended after it
  ["2026-12-04T12:00:00Z", "2026-12-05T12:00:00Z", "2026-12-04T12:00:00Z"],
])("a pass of %s to %s keeps its work, whatever date its end has", async (started_at, finished_at, at) => {
  const user = userEvent.setup();
  const local = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${local.getFullYear()}-${two(local.getMonth() + 1)}-${two(local.getDate())}`;
  const days = [{ day, groups: [{ group: "tidied", n: 12, rows: null }] }];
  server.use(
    keeper("idle"),
    maintenance({ ...synthetic.idle, last_run: { ...synthetic.idle.last_run, started_at, finished_at } }),
    http.get("/api/v1/catalyst/done", () => HttpResponse.json({ days })),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  await within(await screen.findByRole("dialog")).findByText(/tidied 12 records/);
});

test("a refused pass cannot take the place of a finished pass", async () => {
  const user = userEvent.setup();
  server.use(
    keeper("idle"),
    http.get("/api/v1/catalyst/done", () => HttpResponse.json({ days: [] })),
  );
  const { bar: footer, client } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst" }));
  const win = within(await screen.findByRole("dialog"));
  await win.findByText(/nothing new/);
  const setResult = (result: string) => {
    act(() => {
      client.setQueryData(["maintenance"], {
        ...synthetic.idle,
        last_run: { ...synthetic.idle.last_run, result },
      });
    });
  };
  setResult("refused");
  await waitFor(() => expect(win.queryByText(/nothing new/)).toBeNull());
  setResult("partial");
  await win.findByText(/nothing new/);
});

test("signed in without an agent, the still figure says nothing and its window turns him on", async () => {
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  const button = await within(footer).findByRole("button", { name: "Catalyst is off" });
  expect(button.querySelector(".sbar__shown")?.textContent).toBe("");
  expect(button.querySelector("[data-catalyst]")).toHaveAttribute("data-state", "sleeping");
  expect(footer.querySelector(".sbar__usage")).toBeNull();
  await user.click(button);
  const win = within(await screen.findByRole("dialog"));
  expect(win.getByText("Catalyst is off")).toBeVisible();
  await user.click(win.getByRole("button", { name: "Turn on" }));
  await win.findByRole("button", { name: /Model.*Opus 5\.5/ });
  expect((await api.GET("/chat/agents")).data?.agents[0]?.connected).toBe(true);
});

test("the figure opens a window first when there is no usable account", async () => {
  server.use(...chatHandlers(undefined, { signedOut: ["claude", "openai"] }));
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  const button = await within(footer).findByRole("button", { name: "Catalyst: Not connected" });
  expect(button.querySelector(".sbar__shown")).toHaveTextContent(/^Not connected$/);
  expect(footer.querySelector(".sbar__usage")).toBeNull();
  await user.click(button);
  expect(screen.getByTestId("settings")).toBeEmptyDOMElement();
  await user.click(await screen.findByRole("button", { name: "Sign in" }));
  expect(screen.getByTestId("settings")).toHaveTextContent("keeper");
});

test("a failed answer puts the yellow circle at the figure, the reason in its name and window", async () => {
  const user = userEvent.setup();
  server.use(keeper("error", "provider_timeout"));
  const { bar: footer } = await bar();
  const figure = await within(footer).findByRole("button", { name: /Claude did not answer in time/ });
  expect(figure.querySelector("[data-dot=needs]")).toBeInTheDocument();
  expect(figure.querySelector(".sbar__shown")?.textContent).toBe("");
  expect(await within(footer).findByRole("button", { name: /^Limits/ })).toBeVisible();
  await user.click(figure);
  const win = within(await screen.findByRole("dialog"));
  expect(win.getByText("Claude did not answer in time")).toBeVisible();
});

test.each(["signed_in", "api_key"])("a sign-in window can be reopened and refreshed to %s", async (state) => {
  const user = userEvent.setup();
  let asked = 0;
  let refreshed = 0;
  let signedIn = false;
  server.use(
    keeper("offline", "auth_required"),
    http.get("/api/v1/chat/providers", ({ request }) => {
      if (new URL(request.url).searchParams.has("refresh")) refreshed++;
      return HttpResponse.json({
        providers: [
          {
            id: "claude",
            name: "Claude",
            client: "claude-code",
            installed: true,
            account: { state: signedIn ? state : "signed_out", label: null },
            accounts: [{ id: "system", kind: "system", label: null, hint: null, active: true }],
            api_keys: true,
            login: "claude /login",
          },
        ],
      });
    }),
    http.post("/api/v1/chat/providers/claude/login", () => {
      asked++;
      return HttpResponse.json({ opened: asked === 1, command: "claude /login" });
    }),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst: Not connected" }));
  const win = within(await screen.findByRole("dialog"));
  const button = win.getByRole("button", { name: "Sign in" });
  await user.click(button);
  await win.findByText("Finish signing in in the open window");
  await waitFor(() => expect(refreshed).toBe(1));
  await waitFor(() => expect(button).not.toHaveAttribute("data-pending"));
  await user.click(button);
  const code = await win.findByText("claude /login", { selector: "code" });
  expect(code.parentElement).toHaveTextContent("Run in a terminal: claude /login");
  expect(asked).toBe(2);
  await waitFor(() => expect(refreshed).toBe(2));
  signedIn = true;
  fireEvent.focus(window);
  await win.findByRole("button", { name: "Try again" });
  expect(refreshed).toBe(3);
  expect(win.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(win.queryByText("claude /login")).toBeNull();
});

test("a refused stored login needs a new sign-in, including after a refused retry", async () => {
  const user = userEvent.setup();
  const person = ownerKey(session.base, session.agent);
  const profile = "claude-code:claude-opus-5-5";
  const repeat = vi.fn().mockRejectedValue(new Error("auth_required"));
  rememberRetry(person, profile, repeat);
  const refreshed = vi.fn();
  server.use(
    keeper("error", "auth_required"),
    http.get("/api/v1/chat/providers", ({ request }) => {
      if (new URL(request.url).searchParams.has("refresh")) refreshed();
    }),
  );
  try {
    const { bar: footer } = await bar();
    await user.click(await within(footer).findByRole("button", { name: "Catalyst: Not connected" }));
    const win = within(await screen.findByRole("dialog"));
    await win.findByRole("button", { name: /Model/ });
    expect(win.getByText("Not connected")).toBeVisible();
    const signIn = win.getByRole("button", { name: "Sign in" });
    await user.click(signIn);
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    await waitFor(() => expect(signIn).not.toHaveAttribute("data-pending"));
    expect(win.getByText(/\/login$/, { selector: "code" })).toBeVisible();
    expect(win.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.focus(window);
    const retry = await win.findByRole("button", { name: "Try again" });
    expect(refreshed).toHaveBeenCalledTimes(2);
    expect(win.getByText("Did not work out")).toBeVisible();
    await user.click(retry);
    await waitFor(() => expect(repeat).toHaveBeenCalledOnce());
    expect(await win.findByRole("button", { name: "Sign in" })).toBeVisible();
  } finally {
    rememberRetry(person, profile);
  }
});

test("a refused background pass signs in its own agent, not the own model of the panel", async () => {
  const user = userEvent.setup();
  const asked = vi.fn();
  const idle = structuredClone(synthetic.idle);
  Object.assign(idle.executors.linker, { client: "codex", model: "gpt-5.5-codex" });
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        activity: { state: "background_error", reason: "auth_required" },
        enabled: true,
        paused: false,
        independent_review: false,
        agents: [
          {
            slot: "linker",
            connected: true,
            client: "own",
            model: "qwen3:8b",
            source: "keeper",
            available: true,
            reason: null,
          },
        ],
      }),
    ),
    maintenance(idle),
    http.post("/api/v1/chat/providers/:provider/login", ({ params }) => {
      asked(params.provider);
      return HttpResponse.json({ opened: true, command: "codex login" });
    }),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Catalyst: Not connected" }));
  const win = within(await screen.findByRole("dialog"));
  expect(await win.findByText("Not connected")).toBeVisible();
  expect(win.getByRole("button", { name: /Model/ })).toHaveTextContent("qwen3:8b");
  await user.click(win.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(asked).toHaveBeenCalledExactlyOnceWith("openai"));
});

test("signing in outside the bar also clears a refusal after a signed-out reading", async () => {
  const user = userEvent.setup();
  server.use(keeper("error", "auth_required"));
  const { bar: footer, client } = await bar();
  const providers = (state: string) => ({
    providers: [
      {
        id: "claude",
        name: "Claude",
        client: "claude-code",
        account: { state },
        installed: true,
        accounts: [],
      },
    ],
  });
  client.setQueryData(["chat-providers"], providers("signed_out"));
  await user.click(await within(footer).findByRole("button", { name: "Catalyst: Not connected" }));
  const win = within(await screen.findByRole("dialog"));
  await win.findByRole("button", { name: "Sign in" });
  act(() => {
    client.setQueryData(["chat-providers"], providers("api_key"));
  });
  expect(await win.findByRole("button", { name: "Try again" })).toBeVisible();
});

test("a pass keeps its progress and Pause while the Catalyst switch is off", async () => {
  const user = userEvent.setup();
  await api.PUT("/chat/agents", { body: { slot: "linker", profile: "claude-code:claude-opus-5-5" } });
  await api.PUT("/catalyst/settings", { body: { enabled: false } });
  const { bar: footer, client } = await bar();
  const figure = await within(footer).findByRole("button", { name: "Catalyst is off" });
  await waitFor(() => expect(client.getQueryData(["maintenance"])).toBeDefined());
  server.use(maintenance(synthetic.running));
  await client.invalidateQueries({ queryKey: ["maintenance"] });
  await waitFor(() => expect(figure).toHaveAccessibleName(/^Catalyst: Looking for links/));
  expect(figure.querySelector("[data-catalyst]")).toHaveAttribute("data-state", "thinking");
  await user.click(figure);
  const win = within(await screen.findByRole("dialog"));
  expect(win.getByText(/^Looking for links/)).toBeVisible();
  expect(win.getByRole("button", { name: "Pause" })).toBeEnabled();
  expect(win.queryByRole("button", { name: "Turn on" })).toBeNull();
});

test("a running pass replaces the previous sign-in failure with its progress and Pause", async () => {
  const user = userEvent.setup();
  server.use(keeper("background_error", "auth_required"), maintenance(synthetic.running));
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: /^Catalyst: Looking for links/ }));
  const win = within(await screen.findByRole("dialog"));
  expect(win.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(win.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(win.queryByRole("button", { name: "Sign in" })).toBeNull();
});

test("pause stops the pass and Run resumes it, without closing the window", async () => {
  const user = userEvent.setup();
  const calls: unknown[] = [];
  server.use(
    keeper("idle"),
    maintenance(synthetic.running),
    http.put("/api/v1/maintenance", async ({ request }) => {
      const body = (await request.json()) as { paused: boolean };
      calls.push(body);
      return HttpResponse.json(body.paused ? synthetic.paused : synthetic.idle);
    }),
    http.post("/api/v1/maintenance/stop", () => {
      calls.push("stop");
      return HttpResponse.json(synthetic.paused);
    }),
    http.post("/api/v1/maintenance/run", () => {
      calls.push("run");
      return HttpResponse.json(synthetic.running, { status: 202 });
    }),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: /^Catalyst: Looking for links/ }));
  const win = within(await screen.findByRole("dialog"));
  await user.click(win.getByRole("button", { name: "Pause" }));
  await win.findByText("Paused");
  await waitFor(() => expect(calls).toEqual([{ paused: true }, "stop"]));
  expect(footer.querySelector(".cr")).toHaveAttribute("data-state", "sleeping");
  const run = await win.findByRole("button", { name: "Run" });
  await waitFor(() => expect(run).toBeEnabled());
  await user.click(run);
  await win.findByRole("button", { name: "Pause" });
  expect(calls).toEqual([{ paused: true }, "stop", { paused: false }, "run"]);
});

test("a ready conversation survives a pause, its circle is a ring once it is seen", async () => {
  const job = { thread: "thread", id: "read" };
  followJob(ownerKey(session.base, session.agent), job, "Estimate");
  finishJob(job.id, "partial");
  server.use(keeper("idle"), maintenance(synthetic.paused));
  const user = userEvent.setup();
  const { bar: footer } = await bar();
  try {
    const figure = await within(footer).findByRole("button", { name: /Ready: “Estimate”/ });
    expect(figure.querySelector("[data-dot=new]")).toBeInTheDocument();
    followJob(ownerKey(session.base, session.agent), job, "Estimate");
    act(() => finishJob(job.id, "completed"));
    await user.click(figure);
    await screen.findByRole("button", { name: "Open" });
    expect(figure.querySelector("[data-dot=seen]")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(figure).toHaveFocus());
    expect(figure).toHaveAccessibleName(/Estimate/);
    act(() => openedJob(job.id));
    await waitFor(() => expect(figure).toHaveAccessibleName("Catalyst: Paused"));
    expect(figure.querySelector("[data-dot]")).toBeNull();
  } finally {
    act(() => openedJob(job.id));
  }
});

test("what he has to say makes his circle blue, and the window leads to it and nowhere else", async () => {
  const user = userEvent.setup();
  server.use(keeper("idle"), ...chatHandlers(undefined, { says: ["links"] }));
  const { bar: footer } = await bar();
  const figure = await within(footer).findByRole("button", { name: "Catalyst: Has a message" });
  expect(figure.querySelector("[data-dot=new]")).toBeInTheDocument();
  await user.click(figure);
  const win = within(await screen.findByRole("dialog"));
  expect(await win.findByText("Look for links once a week?")).toBeInTheDocument();
  expect(win.getByRole("button", { name: "Open" })).toBeVisible();
  expect(win.queryByRole("button", { name: "Run" })).toBeNull();
});

const provider = (percent: number): ProviderUsage => ({
  provider: "claude",
  name: "Claude",
  client: "claude-code",
  state: "ok",
  windows: [{ kind: "week", percent, resets_at: null, minutes: 10080, scope: null }],
  read_at: "2026-12-01T14:05:00Z",
});

test("one limits button, one fullest window and model, pale figures after a failed refresh", async () => {
  const user = userEvent.setup();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    keeper("idle"),
    http.get("/api/v1/chat/usage", async ({ request }) => {
      if (!new URL(request.url).searchParams.has("refresh")) return;
      await held;
      return HttpResponse.error();
    }),
  );
  const { bar: footer } = await bar();
  const limits = await within(footer).findByRole("button", { name: /^Limits\. Claude:.*OpenAI:/ });
  const figure = within(footer).getByRole("button", { name: "Catalyst" });
  expect(footer.querySelector(".sbar__item")).toBe(figure);
  expect(figure.nextElementSibling).toBe(limits);
  const seen = limits.querySelector(".sbar__shown");
  expect(seen).not.toHaveTextContent("Limits");
  expect(seen).toHaveTextContent(/33 %.*6d.*33 % Fable.*44 %/);
  expect(seen).not.toHaveTextContent("2 %");
  expect(limits).toHaveAccessibleName(/5\s+hours: 2\s+% used, resets in 3h 30m/);
  await user.click(limits);
  const win = within(await screen.findByRole("dialog", { name: "Limits" }));
  expect(screen.getByTestId("settings")).toBeEmptyDOMElement();
  const refresh = win.getByRole("button", { name: "Refresh" });
  await user.click(refresh);
  try {
    expect(refresh.parentElement).toHaveAttribute("aria-busy", "true");
    const loading = win.getByText(/^Loading/, { selector: '[role="status"]' });
    expect(loading.closest("[aria-busy]")).toBeNull();
    expect(win.getAllByText(/resets in/)).not.toHaveLength(0);
  } finally {
    release();
  }
  await waitFor(() => expect(win.getAllByText(/No answer, read at/)).toHaveLength(2));
  expect(refresh.parentElement).not.toHaveAttribute("aria-busy");
  expect(win.queryByText(/resets in/)).toBeNull();
  expect(refresh).toHaveFocus();
  expect(limits.querySelectorAll("[data-stale]")).toHaveLength(2);
  await user.click(win.getByRole("button", { name: "Usage" }));
  expect(screen.getByTestId("settings")).toHaveTextContent("keeper/usage");
});

test("three limits keep the compact layout while one or all are loading", async () => {
  vi.stubGlobal("innerWidth", 1024);
  const pending: ProviderUsage = { ...provider(0), state: "reading", windows: [] };
  const second = { ...pending, provider: "openai", name: "OpenAI" };
  const third = { ...pending, provider: "opencode", name: "OpenCode" };
  let providers = [pending, second, third];
  server.use(
    keeper("idle"),
    http.get("/api/v1/chat/usage", () => HttpResponse.json({ providers })),
  );
  const { bar: footer, client } = await bar();
  await waitFor(() => expect(footer.querySelector(".sbar__reserve")).toHaveAttribute("data-tight"));
  expect(footer.querySelector(".sbar__usage")).toBeNull();
  providers = [provider(25), second, { ...provider(50), provider: "opencode", name: "OpenCode" }];
  await act(() => client.invalidateQueries({ queryKey: ["provider-usage"] }));
  const limits = await within(footer).findByRole("button", { name: /^Limits/ });
  expect(limits.querySelector(".sbar__reserve")).toHaveAttribute("data-tight");
  expect(limits).not.toHaveAccessibleName(/OpenAI/);
});

test.each([89, 90])("the meter and his figure use the same threshold at %s", async (n) => {
  const silent: ProviderUsage = {
    ...provider(0),
    provider: "openai",
    name: "OpenAI",
    state: "reading",
    windows: [],
  };
  const providers = [provider(n), silent];
  expect(pollEvery(providers)).toBe(3_000);
  expect(pollEvery([provider(n)])).toBe(300_000);
  // with the bar switched off «Расходы» waits for a program that is slow to answer, and asks no more
  expect(pollEvery(providers, false)).toBe(3_000);
  expect(pollEvery([provider(n)], false)).toBe(false);
  server.use(
    keeper("idle"),
    http.get("/api/v1/chat/usage", () => HttpResponse.json({ providers })),
  );
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <StatusBar onChat={() => {}} />
      <CatalystCrystal size={40} />
    </>,
  );
  const limits = await screen.findByRole("button", { name: /^Limits/ });
  expect(limits).not.toHaveAccessibleName(/OpenAI/);
  expect(limits.querySelector(".sbar__reserve")).toBeInTheDocument();
  const meters = () => document.querySelectorAll(".sbar__meter[data-high]");
  await waitFor(() => expect(meters()).toHaveLength(n === 90 ? 1 : 0));
  const figure = await screen.findByRole("button", { name: /^Catalyst/ });
  // yellow in the bar and wherever else he stands
  await waitFor(() => expect(!!figure.querySelector("[data-dot=needs]")).toBe(n === 90));
  expect(document.querySelectorAll(".cr[data-dot=needs]")).toHaveLength(n === 90 ? 2 : 0);
  await user.click(figure);
  const run = await screen.findByRole("button", { name: "Run" });
  if (n === 90) expect(run).toBeDisabled();
  else expect(run).toBeEnabled();
});

test("the outline covers its button, including three limits and a wide trouble", () => {
  expect(footprint(12, 52, false, 1440, 1)).toEqual({ left: 12, width: 352 });
  expect(footprint(52, 472, false, 1024, 1)).toEqual({ left: 52, width: 420 });
  expect(footprint(52, 632, false, 1440, 1)).toEqual({ left: 52, width: 580 });
  expect(footprint(1046, 1430, true, 1440, 1)).toEqual({ left: 1046, width: 384 });
  expect(footprint(566, 810, true, 820, 1)).toEqual({ left: 458, width: 352 });
  const narrow = footprint(48, 177, false, 400, 1);
  expect(narrow.width).toBe(352);
  expect(narrow.left + narrow.width).toBeLessThanOrEqual(392);
});

test("one window at a time, closed by Escape, its item and an outside press", async () => {
  const user = userEvent.setup();
  server.use(keeper("idle"));
  const { bar: footer } = await bar();
  const limits = await within(footer).findByRole("button", { name: /^Limits/ });
  await user.click(limits);
  await screen.findByRole("dialog", { name: "Limits" });
  expect(limits).toHaveAttribute("data-foot");
  expect(document.querySelector(".small__shape")).toHaveAttribute("aria-hidden", "true");
  expect(document.querySelectorAll("[data-catalyst]")).toHaveLength(1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(limits).toHaveFocus());
  await waitFor(() => expect(limits).not.toHaveAttribute("data-foot"));
  await user.click(limits);
  await screen.findByRole("dialog", { name: "Limits" });
  await user.click(limits);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(limits);
  await user.click(within(footer).getByRole("button", { name: /^Catalyst/ }));
  await screen.findByRole("dialog", { name: "Catalyst" });
  await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  expect(document.querySelectorAll("[data-catalyst]")).toHaveLength(1);
  await user.click(document.body);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test.each([
  [1, "только чтение", "read only", "warn", "shield", null],
  [2, "обмен остановлен", "exchange stopped", "warn", "warn", "Try again"],
  [3, "Обновление не установилось", "Update failed", "warn", "warn", "Try again"],
  [4, "нет связи, не отправлено 12", "no connection, 12 not sent", "warn", "cloudOff", "Try again"],
  [5, "Адрес MCP не отвечает", "The MCP address does not answer", "warn", "cloud", "Check"],
  [6, "получено не всё", "not all received", "warn", "warn", "Try again"],
  [7, "нет связи", "no connection", "muted", "cloudOff", "Try again"],
  [8, "Перенос 43 %", "Moving 43 %", "ink-2", "upload", null],
  [9, "Обновить до 0.1.0a21", "Update to 0.1.0a21", "ink", "download", "Update"],
] as const)("trouble %s in both languages", (order, ru, en, tone, icon, deed) => {
  const entry: Entry = { order, id: "sample", version: "0.1.0a21" };
  if ([1, 2, 4, 6, 7].includes(order))
    entry.crystal = { name: "Build", remote: remote({ unsent: 12 }) } as Entry["crystal"];
  if (order === 8)
    entry.moving = {
      progress: { done: 516, total: 1200 },
      crystal: { name: "Build" },
    } as Entry["moving"];
  const row = words(i18n.getFixedT("en"), entry, "en", false);
  expect(row).toMatchObject({ tone, icon, deed });
  expect(row.label).toContain(en);
  expect(words(i18n.getFixedT("ru"), entry, "ru", true).label).toContain(ru);
  if (order === 8) expect(row.head).toBe("Moving: Build");
});

test("an error of the server is told in our words only", () => {
  const crystal = { name: "Build", remote: remote({ state: "conflict", error: "the base differs" }) };
  const row = words(i18n.getFixedT("en"), { order: 2, id: "sample", crystal } as Entry, "en", false);
  expect(row.sentence).toBe("The server answered with an error.");
});

test("the reason for a stopped exchange does not repeat its heading", () => {
  for (const state of ["other_server", "history_changed", "format_newer", "ontology_changed"] as const) {
    const crystal = { name: "Build", remote: remote({ state }) } as Entry["crystal"];
    for (const lang of ["ru", "en"]) {
      const t = i18n.getFixedT(lang);
      const row = words(t, { order: 2, id: "sample", crystal }, lang, false);
      expect(row.head).toContain(t("statusbar.stopped"));
      expect(t(`team.state.${state}`).toLowerCase()).toContain(t("statusbar.stopped"));
      expect(row.sentence).toBeTruthy();
      expect(row.sentence.toLowerCase()).not.toContain(t("statusbar.stopped"));
    }
  }
});

test.each([
  ["history_changed", "Meteo: exchange stopped", "Update failed"],
  ["partial", "Update failed", "Meteo: not all received"],
] as const)("the bar and each warning heading share one round sign for %s", async (state, head, other) => {
  const user = userEvent.setup();
  resetUpdates({ state: "failed" });
  server.use(crystals({ state }));
  const { bar: footer } = await bar();
  const first = await within(footer).findByRole("button", { name: `${head} · 1 more` });
  const sign = '.roundsign[data-tone="warning"][aria-hidden="true"]';
  expect(first.querySelectorAll(sign)).toHaveLength(1);
  await user.click(first);
  const win = within(await screen.findByRole("dialog", { name: head }));
  for (const name of [head, other]) {
    const heading = win.getByRole("heading", { name });
    expect(heading.querySelectorAll(sign)).toHaveLength(1);
    expect(heading.querySelector("svg")).toBeNull();
  }
});

test("one trouble per crystal, heaviest first, one More and no automatic navigation", async () => {
  const user = userEvent.setup();
  resetUpdates({ state: "failed" });
  server.use(crystals({ state: "revoked", unsent: 12, lost: 1 }));
  const { bar: footer } = await bar();
  const first = await within(footer).findByRole("button", { name: "Meteo: read only · 1 more" });
  expect(first.querySelector(".roundsign")).toBeNull();
  expect(first.querySelector("svg")).toBeInTheDocument();
  await user.click(first);
  const win = within(await screen.findByRole("dialog", { name: "Meteo: read only" }));
  expect(screen.getByTestId("settings")).toBeEmptyDOMElement();
  const heads = win.getAllByRole("heading").map((h) => h.textContent);
  expect(heads).toEqual(["Meteo: read only", "Update failed"]);
  expect(win.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  await user.click(win.getByRole("button", { name: "More" }));
  expect(screen.getByTestId("settings")).toHaveTextContent("storage");
});

test.each([{ rejected: 1 }, { diverged: 1 }, { unsent: 2, rejected: 1 }])(
  "a single record issue does not stop exchange: %o",
  async (issue) => {
    server.use(crystals({ state: "in_sync", ...issue }));
    const { bar: footer, client } = await bar();
    await waitFor(() => expect(client.getQueryData(["crystals"])).toBeDefined());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(footer.querySelector(".sbar__trouble")).toBeNull();
  },
);

test("a connection must stay down for twenty seconds", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    server.use(crystals({ state: "offline", unsent: 3 }));
    const { bar: footer, client } = await bar();
    await waitFor(() => expect(client.getQueryData(["crystals"])).toBeDefined());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(18_000);
    });
    expect(footer.querySelector(".sbar__trouble")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    await within(footer).findByRole("button", { name: "Meteo: no connection, 3 not sent" });
  } finally {
    vi.useRealTimers();
  }
});

test("Check answers in place, keeps focus after failure and hands it to Catalyst after success", async () => {
  const user = userEvent.setup();
  const cloud = {
    enabled: true,
    state: "error",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
    action_url: null,
    detail: null,
    grants: 0,
    window_until: null,
    one_button: true,
    own_address: false,
  };
  let attempts = 0;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/cloud-access", () => HttpResponse.json(cloud)),
    http.post("/api/v1/cloud-access/check", () => {
      if (++attempts === 2) cloud.state = "on";
      return HttpResponse.json(cloud);
    }),
  );
  const { bar: footer } = await bar();
  const item = await within(footer).findByRole("button", { name: "The MCP address does not answer" });
  await user.click(item);
  const check = await screen.findByRole("button", { name: "Check" });
  await user.click(check);
  await screen.findByText("It did not work again");
  expect(check).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(item).toHaveFocus());
  await user.click(item);
  const retry = await screen.findByRole("button", { name: "Check" });
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(retry);
  await screen.findByRole("button", { name: "Done" });
  expect(retry).toHaveFocus();
  await waitFor(() => expect(item).not.toBeInTheDocument(), { timeout: 2500 });
  await waitFor(() => expect(footer.querySelector(".sbar__catalyst")).toHaveFocus());
});

test("a failed retry expires with the trouble even when the window stays open", async () => {
  const user = userEvent.setup();
  resetUpdates({ state: "failed" });
  server.use(
    crystals({ state: "revoked" }),
    http.post("/api/v1/updates/install", () => HttpResponse.error()),
  );
  const { bar: footer, client } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Meteo: read only · 1 more" }));
  const win = within(await screen.findByRole("dialog"));
  const fail = async () => {
    await user.click(win.getByRole("button", { name: "Try again" }));
    await win.findByRole("alert");
  };
  const change = (state: string) => {
    act(() => {
      client.setQueryData(["updates"], { ...update, state });
    });
  };
  await fail();
  change("idle");
  await waitFor(() => expect(win.queryByText("Update failed")).toBeNull());
  change("failed");
  await win.findByText("Update failed");
  expect(win.queryByRole("alert")).toBeNull();
  await fail();
  change("available");
  await win.findByText("Update to 0.1.0a2");
  expect(win.queryByRole("alert")).toBeNull();
});

test("the update refusal names the backup remedy in the trouble window", async () => {
  const user = userEvent.setup();
  resetUpdates();
  server.use(
    http.post("/api/v1/updates/install", () =>
      problem(409, "backup_required", { detail: "raw diagnosis", backup_issue: "no_space" }),
    ),
  );
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Update to 0.1.0a2" }));
  const win = within(await screen.findByRole("dialog"));
  await user.click(win.getByRole("button", { name: "Update" }));
  const alert = await win.findByRole("alert");
  expect(alert).toHaveTextContent("Free up space for the backup.");
  expect(alert).not.toHaveTextContent("raw diagnosis");
});

test("the browser waits for the install result before saying Done", async () => {
  const user = userEvent.setup();
  resetUpdates();
  const { bar: footer, client } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Update to 0.1.0a2" }));
  const win = within(await screen.findByRole("dialog"));
  const button = win.getByRole("button", { name: "Update" });
  await user.click(button);
  await waitFor(() => expect(client.getQueryData(["updates"])).toMatchObject({ state: "installing" }));
  expect(button.parentElement).toHaveAttribute("aria-busy", "true");
  expect(button).toHaveTextContent("Update");
  const working = win.getByText("Working", { selector: '[role="status"]' });
  expect(working.closest("[aria-busy]")).toBeNull();
  await win.findByRole("button", { name: "Done" }, { timeout: 4_000 });
  expect(button.parentElement).not.toHaveAttribute("aria-busy");
  expect(button).toHaveFocus();
});

test("an install postponed by the service gives the reason and keeps Update available", async () => {
  const user = userEvent.setup();
  const message = "Update to 0.1.0a2 postponed: PyPI is unavailable";
  resetUpdates();
  server.use(
    http.post("/api/v1/updates/install", () => {
      resetUpdates({ state: "available", message });
      return HttpResponse.json({ ...update, state: "installing" }, { status: 202 });
    }),
  );
  const { bar: footer, client } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Update to 0.1.0a2" }));
  const win = within(await screen.findByRole("dialog"));
  const button = win.getByRole("button", { name: "Update" });
  await user.click(button);
  await waitFor(() => expect(client.getQueryData(["updates"])).toMatchObject({ state: "installing" }));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["updates"] });
  });
  const alert = await win.findByRole("alert");
  expect(alert).toHaveTextContent("It did not work again");
  expect(alert).toHaveTextContent(message);
  expect(button).toHaveFocus();
  expect(button.parentElement).not.toHaveAttribute("aria-busy");
  expect(win.queryByRole("button", { name: "Done" })).toBeNull();
});

test("the app updates only from the action in the window and shows a refusal there", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn().mockResolvedValue(null);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  resetUpdates({ install: "source", auto_locked: true });
  const { bar: footer } = await bar();
  await user.click(await within(footer).findByRole("button", { name: "Update to 0.1.0a2" }));
  expect(invoke).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("button", { name: "Update" }));
  expect(invoke).toHaveBeenCalledWith("update_now", {});
  await screen.findByText("It did not work again");
});

test("phone has the figure in the head and limits in its sheet", async () => {
  vi.stubGlobal("innerWidth", 390);
  server.use(keeper("idle"));
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <header>
        <span id="status-keeper" />
      </header>
      <StatusBar onChat={() => {}} />
    </>,
  );
  const figure = await within(screen.getByRole("banner")).findByRole("button", { name: "Catalyst" });
  expect(screen.queryByRole("contentinfo")).toBeNull();
  await user.click(figure);
  const limits = await screen.findByRole("button", { name: /Limits.*33\s+%.*44\s+%/ });
  expect(document.querySelectorAll("[data-catalyst]")).toHaveLength(1);
  expect(document.querySelector(".small__shape")).toBeNull();
  await user.click(limits);
  const sheet = await screen.findByRole("dialog", { name: "Limits" });
  await user.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(figure).toHaveFocus());
});
