import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { AgentChat } from "./AgentChat";
import { AgentSettings } from "./AgentSettings";
import { AgentStatusBar } from "./AgentStatusBar";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("one personal keeper serves the panel and status bar, including when a separate reviewer is connected", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <AgentSettings />
      <AgentChat />
      <AgentStatusBar />
    </>,
  );
  const first = await screen.findByRole("group", { name: /Personal agent/ });
  await user.click(within(first).getByRole("button", { name: "Connect an agent" }));
  const panel = await screen.findByRole("region", { name: "Vault keeper" });
  const conversation = within(panel);
  const input = await conversation.findByRole("textbox");
  await user.type(input, "Where did I record the time?{Enter}");
  expect(await conversation.findByText("Sample reply / Ответ на примере")).toBeInTheDocument();
  await user.click(screen.getByText("Independent review", { selector: "summary" }));
  const second = await screen.findByRole("group", { name: /Independent reviewer/ });
  await user.selectOptions(within(second).getByRole("combobox"), "claude-code");
  await user.click(within(second).getByRole("button", { name: "Connect an agent" }));
  await waitFor(() =>
    expect(
      within(screen.getByRole("group", { name: /Independent reviewer/ })).getByRole("button", {
        name: "Disconnect",
      }),
    ).toBeVisible(),
  );
  const bar = screen.getByRole("contentinfo");
  expect(bar).toHaveTextContent("Codex");
  expect(bar).toHaveTextContent("Idle");
  expect(bar).not.toHaveTextContent("Claude");
  expect(conversation.queryByRole("combobox")).not.toBeInTheDocument();
  expect(conversation.getByText("Where did I record the time?")).toBeInTheDocument();
  await user.click(conversation.getByRole("button", { name: "Clear conversation" }));
  await user.click(conversation.getByRole("button", { name: "Cancel" }));
  expect(conversation.getByText("Where did I record the time?")).toBeInTheDocument();
  await user.click(conversation.getByRole("button", { name: "Clear conversation" }));
  await user.click(conversation.getByRole("button", { name: "Clear conversation" }));
  await waitFor(() =>
    expect(conversation.queryByText("Where did I record the time?")).not.toBeInTheDocument(),
  );
});

test("shows source links on replies and leaves private history hidden from other users", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { unmount } = await renderWithApp(<AgentChat />);
  expect(await screen.findByText(/available to the vault owner/)).toBeInTheDocument();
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
        clients: [],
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
    http.get("/api/v1/chat/conversations/:slot", () =>
      HttpResponse.json({
        turns: [
          {
            id: "0193b7c2-5e1a-7d40-9f2e-00000000000f",
            created_at: "2026-12-05T05:10:00Z",
            question: "What time?",
            answer: "At nine [1].",
            sources: [{ ref: source, revision: 1, label: "Seminar", snippet: "At nine" }],
          },
        ],
      }),
    ),
  );
  await renderWithApp(<AgentChat />);
  const link = await screen.findByRole("link", { name: "Seminar" });
  expect(link.getAttribute("href")).toContain(encodeURIComponent(source));
});
