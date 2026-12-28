import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import synthetic from "../maintenance/synthetic.json";
import { AgentChat } from "./AgentChat";

const agents = {
  activity: { state: "idle", reason: null },
  enabled: false,
  paused: false,
  independent_review: false,
  agents: [
    {
      slot: "linker",
      client: "claude-code",
      model: "claude-opus-5-5",
      connected: true,
      available: true,
      source: "settings",
      reason: null,
    },
  ],
};

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })),
    http.get("/api/v1/chat/agents", () => HttpResponse.json(agents)),
  );
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

async function panel() {
  await renderWithApp(<AgentChat onClose={() => {}} />);
  return within(await screen.findByRole("region", { name: "Catalyst" }));
}

test("the header has icon buttons with names and no model: the status bar tells it", async () => {
  const p = await panel();
  await p.findByRole("textbox", { name: "Ask about your records" });
  for (const name of ["New chat", "Chats", "Questions", "Close Catalyst"])
    expect(p.getByRole("button", { name })).toBeInTheDocument();
  expect(p.queryByText(/claude-opus/)).toBeNull();
});

test("Escape closes just the panel and reopening it restores the unsent question", async () => {
  const close = vi.fn();
  const user = userEvent.setup();
  const first = await renderWithApp(<AgentChat onClose={close} />);
  const field = await screen.findByRole("textbox", { name: "Ask about your records" });
  await user.type(field, "Keep this");
  expect(fireEvent.keyDown(field, { key: "Escape" })).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
  first.unmount();
  const reopened = await panel();
  const question = await reopened.findByRole("textbox", { name: "Ask about your records" });
  expect(question).toHaveValue("Keep this");
  await user.clear(question);
});

test("Enter sends, Shift+Enter makes a new line, and the field keeps focus", async () => {
  const user = userEvent.setup();
  const p = await panel();
  const field = await p.findByRole("textbox", { name: "Ask about your records" });
  const send = p.getByRole("button", { name: "Send" });
  expect(send).toHaveAttribute("aria-disabled", "true");
  expect(send).not.toBeDisabled();
  expect(p.getByRole("button", { name: "Speak" })).toBeInTheDocument();
  const long = "x".repeat(4001);
  fireEvent.change(field, { target: { value: long } });
  expect(field).toHaveValue(long);
  expect(send).toHaveAttribute("aria-disabled", "true");
  expect(p.getByRole("alert")).toHaveTextContent("Use up to 4,000 characters.");
  await user.clear(field);
  await user.keyboard("First line{Shift>}{Enter}{/Shift}second line");
  expect(field).toHaveValue("First line\nsecond line");
  expect(p.queryByText("Sample reply / Ответ на примере")).toBeNull();
  await user.keyboard("{Enter}");
  expect(await p.findByText("Sample reply / Ответ на примере")).toBeInTheDocument();
  expect(field).toHaveValue("");
  expect(field).toHaveFocus();
  expect(field.style.resize).toBe("");
});

test("suggestions never show while an answer is being written", async () => {
  const user = userEvent.setup();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  server.use(
    http.post("/api/v1/chat/conversations/:slot", async ({ request }) => {
      const body = (await request.json()) as {
        client_key: string;
        message: string;
        task: string;
      };
      await gate;
      return HttpResponse.json({
        id: body.client_key,
        question: body.message,
        answer: "Here.",
        created_at: new Date().toISOString(),
        sources: [],
        task: body.task,
        thread: "0193b7c2-5e1a-7d40-9f2e-0000000000ab",
        followups: ["What next?"],
      });
    }),
  );
  const p = await panel();
  const start = await p.findByRole("button", { name: "Where do I start?" });
  expect(p.getByRole("list", { name: "What to ask" })).toBeInTheDocument();
  await user.click(start);
  expect(await p.findByText("Catalyst is working…")).toBeInTheDocument();
  expect(p.getByRole("textbox")).toHaveAttribute("readonly");
  expect(p.getByRole("button", { name: "Send" })).toHaveAttribute("aria-busy", "true");
  expect(p.queryByRole("list", { name: "What to ask" })).toBeNull();
  expect(p.queryByRole("list", { name: "Ask next" })).toBeNull();
  release();
  expect(await p.findByRole("button", { name: "What next?" })).toBeInTheDocument();
});

test("an error says what happened and offers to try again", async () => {
  const user = userEvent.setup();
  let calls = 0;
  server.use(
    http.post("/api/v1/chat/conversations/:slot", async ({ request }) => {
      calls += 1;
      const body = (await request.json()) as {
        client_key: string;
        message: string;
      };
      if (calls === 1)
        return HttpResponse.json(
          { type: "about:blank", title: "x", status: 503, code: "timeout", detail: "x" },
          { status: 503, headers: { "Content-Type": "application/problem+json" } },
        );
      await delay(1);
      return HttpResponse.json({
        id: body.client_key,
        question: body.message,
        answer: "Now it works.",
        created_at: new Date().toISOString(),
        sources: [],
        task: "ask",
        thread: "0193b7c2-5e1a-7d40-9f2e-0000000000ac",
        followups: [],
      });
    }),
  );
  const p = await panel();
  await user.type(await p.findByRole("textbox"), "Hello{Enter}");
  const alert = await p.findByRole("alert");
  expect(alert).toHaveTextContent("No reply in time.");
  expect(p.getByRole("textbox")).toHaveValue("Hello");
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await p.findByText("Now it works.")).toBeInTheDocument();
});

/** The service restarted while the panel was open: it knows the window again after one more GET /session. stays:
 * the browser keeps the new cookie. */
function restarted(stays = true) {
  const asked: string[] = [];
  let old = true;
  server.use(
    http.get("/api/v1/session", () => {
      if (asked.length && stays) old = false;
      return HttpResponse.json({ ...session, owner: true, local: true });
    }),
    http.post("/api/v1/chat/conversations/:slot", async ({ request }) => {
      const body = (await request.json()) as { client_key: string; message: string };
      asked.push(body.message);
      if (old) return problem(403, "session_old");
      return HttpResponse.json({
        id: body.client_key,
        question: body.message,
        answer: "Twelve meters.",
        created_at: new Date().toISOString(),
        sources: [],
        task: "ask",
        thread: "0193b7c2-5e1a-7d40-9f2e-0000000000ad",
        followups: [],
      });
    }),
  );
  return asked;
}

test("after a restart of the service the question goes once more by itself, with no error", async () => {
  const user = userEvent.setup();
  const asked = restarted();
  const p = await panel();
  await user.type(await p.findByRole("textbox"), "How high is the mast?{Enter}");
  expect(await p.findByText("Twelve meters.")).toBeInTheDocument();
  expect(asked).toEqual(["How high is the mast?", "How high is the mast?"]);
  expect(p.queryByRole("alert")).toBeNull();
});

test("a window that stays out of date says so with one button; the question stays in the field", async () => {
  const user = userEvent.setup();
  restarted(false);
  const p = await panel();
  await user.type(await p.findByRole("textbox"), "How high is the mast?{Enter}");
  const line = await p.findByRole("alert");
  expect(line).toHaveTextContent("This window is out of date.");
  const buttons = within(line).getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["Reload"]);
  const field = p.getByRole("textbox");
  expect(field).toHaveValue("How high is the mast?");
  await user.clear(field);
});

test("a reload brings a failed question back into the field, not one that is being answered", async () => {
  const user = userEvent.setup();
  const text = "How deep is the well?";
  let asked = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  server.use(
    http.post("/api/v1/chat/conversations/:slot", async () => {
      asked += 1;
      await gate;
      return problem(503, "timeout");
    }),
  );
  const kept = () => {
    window.dispatchEvent(new Event("pagehide"));
    return sessionStorage.getItem("amemo.chat.drafts") ?? "";
  };
  const p = await panel();
  const field = await p.findByRole("textbox");
  await user.type(field, text);
  expect(kept()).toContain(text);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(asked).toBe(1));
  expect(kept()).not.toContain(text);
  release();
  await p.findByRole("alert");
  expect(kept()).toContain(text);
  await user.clear(field);
  sessionStorage.clear();
});

test("chats can be renamed and deleted; delete asks once", async () => {
  const user = userEvent.setup();
  const p = await panel();
  await user.type(await p.findByRole("textbox"), "About pumps{Enter}");
  await p.findByText("Sample reply / Ответ на примере");
  await user.click(p.getByRole("button", { name: "Chats" }));
  const list = await p.findByRole("list", { name: "Chats" });
  await user.click(within(list).getByRole("button", { name: "Rename" }));
  const input = within(list).getByRole("textbox", { name: "Rename" });
  await user.clear(input);
  await user.type(input, "Pumps{Enter}");
  expect(await within(list).findByText("Pumps")).toBeInTheDocument();
  await user.click(within(list).getByRole("button", { name: "Delete" }));
  const confirm = within(list).getByRole("group", { name: "Delete this chat?" });
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(within(list).getByText("Pumps")).toBeInTheDocument();
  await user.click(within(list).getByRole("button", { name: "Delete" }));
  await user.click(
    within(within(list).getByRole("group", { name: "Delete this chat?" })).getByRole("button", {
      name: "Delete",
    }),
  );
  expect(await p.findByText("No chats yet.")).toBeInTheDocument();
});

test("Questions answer from the glossary without a model, and Esc goes back", async () => {
  const user = userEvent.setup();
  let asked = 0;
  server.use(
    http.post("/api/v1/chat/conversations/:slot", () => {
      asked += 1;
      return HttpResponse.json({});
    }),
  );
  const p = await panel();
  await user.click(await p.findByRole("button", { name: "Questions" }));
  await user.click(p.getByText("What can Catalyst do?"));
  expect(p.getByText(/finds your records, explains the numbers/)).toBeVisible();
  expect(p.getByText("pass")).toBeInTheDocument();
  expect(p.getByText(/A pass is a background run/)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(p.queryByText("Frequent questions")).toBeNull());
  expect(asked).toBe(0);
});

test("not connected: one sentence and a button to the Catalyst settings", async () => {
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({ ...agents, activity: { state: "disconnected", reason: null }, agents: [] }),
    ),
  );
  const p = await panel();
  expect(await p.findByText("Catalyst has no model yet.")).toBeInTheDocument();
  expect(p.getByRole("button", { name: "Connect a model" })).toBeInTheDocument();
  expect(p.queryByRole("textbox")).toBeNull();
});

test("records of an answer are cards, and the bare [n] marks never show as text", async () => {
  const ref = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
  const thread = "0193b7c2-5e1a-7d40-9f2e-0000000000ad";
  server.use(
    http.get("/api/v1/chat/threads/:slot", () =>
      HttpResponse.json({
        threads: [
          {
            id: thread,
            title: "Latest",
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
            id: "0193b7c2-5e1a-7d40-9f2e-0000000000ae",
            created_at: "2026-12-05T05:10:00Z",
            question: "Latest notes",
            answer: "Two notes are about humidity [1], [2]. [9]",
            sources: [
              { ref, revision: 1, label: "Icing", snippet: "x" },
              { ref: "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b", revision: 1, label: "Error", snippet: "y" },
            ],
            task: "ask",
            thread,
            followups: [],
          },
        ],
      }),
    ),
  );
  const p = await panel();
  const cards = await p.findByRole("list", { name: "Records of the answer" });
  expect(await within(cards).findByRole("link", { name: /В-2 завышает влажность/ })).toBeInTheDocument();
  expect(within(cards).getAllByRole("listitem")).toHaveLength(2);
  // a list of citations becomes the cards: the text keeps no marks and no chips
  const text = p.getByText(/Two notes are about humidity/);
  expect(text.textContent).not.toMatch(/\[\d\]/);
  expect(text.querySelector("a.chat-ref")).toBeNull();
});

test("a running pass is visible: what Catalyst does, and the start button cannot be pressed twice", async () => {
  server.use(http.get("/api/v1/maintenance", () => HttpResponse.json(synthetic.running)));
  const p = await panel();
  const button = await p.findByRole("button", { name: "Catalyst is looking for links…" });
  expect(button).toBeDisabled();
  expect(
    await p.findByText(/Catalyst (is looking for links|is checking the links it found)$/),
  ).toBeInTheDocument();
  expect(p.getByText(/so far$/)).toBeInTheDocument();
});

test("a pass with progress shows how far it is", async () => {
  server.use(
    http.get("/api/v1/maintenance", () =>
      HttpResponse.json({ ...synthetic.running, progress: { done: 34, total: 120 } }),
    ),
  );
  const p = await panel();
  expect(await p.findByText("34 of 120")).toBeInTheDocument();
});
