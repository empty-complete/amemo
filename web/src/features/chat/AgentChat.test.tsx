import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { KeeperSettings } from "../keeper/KeeperSettings";
import { StatusBar } from "../statusbar/StatusBar";
import { AgentChat } from "./AgentChat";
import { GroupingProposal } from "./GroupingProposal";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("one keeper chosen in settings serves the panel and the status bar", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <KeeperSettings />
      <AgentChat />
      <StatusBar onChat={() => {}} />
    </>,
  );
  await user.click(await screen.findByRole("button", { name: /Provider/ }));
  await user.click(await screen.findByRole("option", { name: "OpenAI" }));
  await user.click(await screen.findByRole("button", { name: /Model/ }));
  await user.click(await screen.findByRole("option", { name: /GPT-5\.5 Codex/ }));
  const panel = await screen.findByRole("region", { name: "Catalyst" });
  const conversation = within(panel);
  const input = await conversation.findByRole("textbox");
  await user.type(input, "Where did I record the time?{Enter}");
  expect(await conversation.findByText("Sample reply / Ответ на примере")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Check with another model" })).not.toBeChecked();
  const bar = screen.getByRole("contentinfo");
  expect(within(bar).getByRole("button", { name: /^Catalyst: Idle/ })).toBeInTheDocument();
  expect(within(bar).getByRole("status")).toHaveTextContent("Idle");
  expect(
    within(bar).getByRole("button", { name: /^Catalyst model: OpenAI, gpt-5.5-codex/ }),
  ).toBeInTheDocument();
  expect(within(bar).queryByRole("button", { name: /^Catalyst model: Claude/ })).toBeNull();
  expect(conversation.queryByRole("combobox")).not.toBeInTheDocument();
  expect(conversation.getByText("Where did I record the time?")).toBeInTheDocument();
  // the answer offers the predicted next question; choosing it sends it in the same chat
  await user.click(await conversation.findByRole("button", { name: "Next? / Дальше?" }));
  expect(await conversation.findByText("Next? / Дальше?", { selector: ".chat-q" })).toBeInTheDocument();
  expect(conversation.getAllByText("Sample reply / Ответ на примере")).toHaveLength(2);
  // a new chat is empty and offers the starter questions from the service
  await user.click(conversation.getByRole("button", { name: "New chat" }));
  expect(conversation.queryByText("Where did I record the time?")).not.toBeInTheDocument();
  expect(await conversation.findByRole("button", { name: "Where do I start?" })).toBeInTheDocument();
  // the list of chats opens the earlier one
  await user.click(conversation.getByRole("button", { name: "Chats" }));
  await user.click(await conversation.findByRole("button", { name: /Where did I record the time\?/ }));
  expect(await conversation.findByText("Where did I record the time?")).toBeInTheDocument();
});

test("shows source links on replies and leaves private history hidden from other users", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { unmount } = await renderWithApp(<AgentChat />);
  expect(await screen.findByText(/available to the crystal owner/)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  unmount();
  const source = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        activity: { state: "idle", reason: null },
        enabled: false,
        paused: false,
        independent_review: false,
        agents: [
          {
            slot: "linker",
            client: "codex",
            model: "gpt-5.5-codex",
            connected: true,
            available: true,
            source: "settings",
            reason: null,
          },
        ],
      }),
    ),
    http.get("/api/v1/chat/threads/:slot", () =>
      HttpResponse.json({
        threads: [
          {
            id: "0193b7c2-5e1a-7d40-9f2e-0000000000aa",
            title: "What time?",
            created_at: "2026-12-05T05:10:00Z",
            updated_at: "2026-12-05T05:10:00Z",
          },
        ],
      }),
    ),
    http.get("/api/v1/chat/conversations/:slot", () =>
      HttpResponse.json({
        thread: null,
        turns: [
          {
            id: "0193b7c2-5e1a-7d40-9f2e-00000000000f",
            created_at: "2026-12-05T05:10:00Z",
            question: "What time?",
            answer: "At nine [1].",
            sources: [{ ref: source, revision: 1, label: "Seminar", snippet: "At nine" }],
            task: "ask",
            thread: "0193b7c2-5e1a-7d40-9f2e-0000000000aa",
            followups: [],
          },
        ],
      }),
    ),
  );
  await renderWithApp(<AgentChat />);
  const link = await screen.findByRole("link", { name: "Seminar" });
  expect(link.getAttribute("href")).toContain(encodeURIComponent(source));
});

test("the keeper shows the proposed revisions and reports when confirmation finds a changed note", async () => {
  const user = userEvent.setup();
  const profile = "codex:gpt-5.5-codex";
  const sources = ["Workshop", "Experiment"].map((label, n) => ({
    label,
    snippet: `Excerpt from ${label}`,
    revision: n + 4,
    ref: `atm:${crypto.randomUUID()}`,
  }));
  const group = {
    id: crypto.randomUUID(),
    name: "Experiments",
    rationale: "One workshop",
    members: sources.map(({ ref, revision }) => ({ ref, revision })),
    molecule_id: null,
  };
  const turn = {
    id: crypto.randomUUID(),
    question: "Organize",
    answer: "See [1], [2].",
    created_at: new Date().toISOString(),
    sources,
    grouping: group,
    task: "organize" as const,
    thread: crypto.randomUUID(),
    followups: [],
  };
  const submitted: unknown[] = [];
  server.use(
    http.post(`/api/v1/chat/conversations/linker/turns/${turn.id}/apply`, async ({ request }) => {
      submitted.push(await request.json());
      return HttpResponse.json(
        { type: "about:blank", title: "Conflict", status: 409, code: "stale_grouping" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  const applied = vi.fn();
  await renderWithApp(
    <GroupingProposal turn={turn} group={group} profile={profile} slot="linker" onApplied={applied} />,
  );
  expect(screen.getByText("revision 4")).toBeVisible();
  expect(screen.getByText("revision 5")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Review group" }));
  expect(screen.getByText("Excerpt from Workshop")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(submitted).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Review group" }));
  await user.click(screen.getByRole("button", { name: "Create group" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("A proposed note changed");
  expect(submitted).toEqual([{ profile, proposal_id: group.id, confirm: true }]);
  expect(applied).not.toHaveBeenCalled();
});
