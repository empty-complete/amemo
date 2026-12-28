import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import views from "../../mocks/fixtures/records-b.json";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { sampleTalk } from "../../mocks/talk";
import { renderWithApp } from "../../test/render";
import { KeeperSettings } from "../keeper/KeeperSettings";
import { RecordPage } from "../record/RecordPage";
import { CATALYST_TEAM, settingsWindow, useSettingsWindow } from "../settings/store";
import { StatusBar } from "../statusbar/StatusBar";
import { AgentChat } from "./AgentChat";
import { draftKey, updateDraft } from "./context";
import { DialogueComposer } from "./DialogueComposer";
import { GroupingProposal } from "./GroupingProposal";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  server.use(...chatHandlers());
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("the ontology command only previews the explicit crystal and discards a stale preview", async () => {
  const crystal = "01a292a2-77b1-7888-8989-000000000001";
  const key = draftKey("ontology-fixture", null);
  const user = userEvent.setup();
  updateDraft(key, {
    text: "/ontology &Lab research",
    entries: [{ kind: "mention", type: "crystal", id: crystal, label: "Lab" }],
    scoped: true,
  });
  server.use(
    http.post("/api/v1/catalyst/dialogue/preview", async ({ request }) => {
      expect(await request.json()).toEqual({
        command: "ontology",
        crystal,
        request: { builtin: "research" },
      });
      return HttpResponse.json({
        preview: {
          preview: "01a292a2-77b1-7888-8989-000000000002",
          generation: 1,
          digest: "a".repeat(64),
          records: 2,
          links: 0,
          move: 0,
          source: {},
          definitions: {},
          diff: { added: ["kind.hypothesis"], removed: [], changed: [] },
          conflicts: [],
        },
      });
    }),
  );
  await renderWithApp(
    <DialogueComposer
      owner="ontology-fixture"
      thread={null}
      onThread={vi.fn()}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  const input = await screen.findByRole("textbox", { name: "Ask about your records" });
  await user.click(input);
  await user.keyboard("{Enter}");
  expect(await screen.findByText("New: kind “hypothesis”")).toBeVisible();
  expect(screen.queryByRole("button", { name: i18n.t("ontology.apply") })).toBeNull();
  expect(screen.queryByText("01a292a2-77b1-7888-8989-000000000002")).toBeNull();
  await user.clear(input);
  expect(screen.queryByText(/hypothesis/)).toBeNull();
});

test("/ontology in plain words starts one ontologist run for the crystal, with no preview of its own", async () => {
  const crystal = "01a292a2-77b1-7888-8989-000000000001";
  const key = draftKey("ontologist-fixture", null);
  const user = userEvent.setup();
  updateDraft(key, {
    text: "/ontology &Lab samples for glue tests",
    entries: [{ kind: "mention", type: "crystal", id: crystal, label: "Lab" }],
    scoped: true,
  });
  const started: unknown[] = [];
  const previewed = vi.fn();
  server.use(
    http.post("/api/v1/catalyst/dialogue/preview", () => {
      previewed();
      return HttpResponse.json({}, { status: 500 });
    }),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      started.push(await request.json());
      return HttpResponse.json({
        thread: "01a292a2-77b1-7888-8989-000000000003",
        id: "01a292a2-77b1-7888-8989-000000000004",
        state: "queued",
        version: 1,
      });
    }),
  );
  const onThread = vi.fn();
  await renderWithApp(
    <DialogueComposer
      owner="ontologist-fixture"
      thread={null}
      onThread={onThread}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  await user.click(await screen.findByRole("textbox", { name: "Ask about your records" }));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(onThread).toHaveBeenCalled());
  expect(previewed).not.toHaveBeenCalled();
  expect(started).toEqual([
    expect.objectContaining({
      intent: "ontology",
      context: {
        scope: { crystals: [crystal], atoms: null },
        message: "samples for glue tests",
        sources: [],
        ui_language: "en",
      },
    }),
  ]);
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
  const figure = await within(bar).findByRole("button", { name: "Catalyst" });
  expect(within(bar).queryByText(/GPT-5/)).toBeNull();
  const draft = conversation.getByRole("textbox");
  await user.type(draft, "Where");
  await user.click(figure);
  const popup = within(await screen.findByRole("dialog", { name: "Catalyst" }));
  await popup.findByRole("button", { name: /Model.*GPT-5.5 Codex/ });
  await user.click(popup.getByRole("button", { name: "Ask" }));
  await waitFor(() => expect(draft).toHaveFocus());
  expect(draft).toHaveValue("Where");
  await user.clear(draft);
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
}, 15_000);

function ChatFromBar({ initial = false }: { initial?: boolean }) {
  const [open, show] = useState(initial);
  return (
    <>
      {open && <AgentChat />}
      <StatusBar onChat={() => show(true)} />
    </>
  );
}

function failedTalk() {
  const sample = sampleTalk();
  const question = sample.unanswered.find((q) => q.state === "failed");
  if (!question) throw new Error("Missing failed question");
  const thread = { ...sample.thread, id: crypto.randomUUID(), title: "Previous question" };
  const failed = { ...question, thread: thread.id, reason: "timeout" };
  return { failed, talk: { thread, turns: [], jobs: [], unanswered: [failed] } };
}

test("Try again reads the chat list after a failed first request", async () => {
  const user = userEvent.setup();
  let reads = 0;
  server.use(...chatHandlers({ ...sampleTalk(), turns: [], unanswered: [], jobs: [] }));
  server.use(
    http.get("/api/v1/chat/threads/linker", () => {
      reads++;
      if (reads === 1) return HttpResponse.json({ code: "timeout" }, { status: 503 });
      return HttpResponse.json({ threads: [] });
    }),
  );
  await renderWithApp(<AgentChat />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("No reply in time.");
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("textbox")).toBeVisible();
  expect(reads).toBe(2);
});

test.each(["Questions", "Chats"])("a first answer follows the choice made in %s", async (view) => {
  const { talk } = failedTalk();
  const user = userEvent.setup();
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const posted = vi.fn();
  server.use(...chatHandlers({ ...talk, unanswered: [] }));
  server.use(
    http.post("/api/v1/chat/conversations/linker", async () => {
      posted();
      await wait;
    }),
  );
  const { client } = await renderWithApp(<AgentChat />);
  await user.click(await screen.findByRole("button", { name: "New chat" }));
  await user.type(await screen.findByRole("textbox"), "New question{Enter}");
  await waitFor(() => expect(posted).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("button", { name: view }));
  if (view === "Chats") await user.click(await screen.findByRole("button", { name: /Previous question/ }));
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  if (view === "Questions") {
    await user.click(screen.getByRole("button", { name: "Back to the chat" }));
    expect(await screen.findByText("Sample reply / Ответ на примере")).toBeVisible();
  } else {
    await user.click(screen.getByRole("button", { name: "Chats" }));
    const previous = await screen.findByRole("button", { name: /Previous question/ });
    expect(previous.closest("li")).toHaveAttribute("aria-current", "true");
  }
});

test("repeating a first question from the bar leaves the draft in its saved chat intact", async () => {
  const { failed, talk } = failedTalk();
  const user = userEvent.setup();
  server.use(...chatHandlers({ ...talk, unanswered: [] }));
  server.use(
    http.get("/api/v1/chat/threads/linker", () => HttpResponse.json({ threads: [] })),
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      const first = (await request.json()) as { client_key: string };
      failed.id = first.client_key;
      server.use(...chatHandlers(talk));
      return HttpResponse.json({ code: "timeout" }, { status: 504 });
    }),
  );
  const { client } = await renderWithApp(<ChatFromBar initial />);
  const panel = within(await screen.findByRole("region", { name: "Catalyst" }));
  await user.click(await panel.findByRole("button", { name: "New chat" }));
  await user.type(await panel.findByRole("textbox"), `${failed.question}{Enter}`);
  await panel.findByRole("alert");
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["chat-threads"] });
  });
  await user.click(panel.getByRole("button", { name: "Chats" }));
  await user.click(await panel.findByRole("button", { name: /Previous question/ }));
  await panel.findByText(failed.question);
  await user.type(panel.getByRole("textbox"), "Still typing");
  const bar = within(screen.getByRole("contentinfo"));
  await user.click(await bar.findByRole("button", { name: /Catalyst: Claude did not answer in time/ }));
  const popup = within(await screen.findByRole("dialog"));
  await user.click(popup.getByRole("button", { name: "Try again" }));
  await panel.findByText("Sample reply / Ответ на примере");
  expect(panel.getByRole("textbox")).toHaveValue("Still typing");
  await user.click(panel.getByRole("button", { name: "New chat" }));
  expect(panel.getByRole("textbox")).toHaveValue(failed.question);
  await user.clear(panel.getByRole("textbox"));
});

test("a later job moves another chat first but Try again still opens the failed question", async () => {
  const { failed, talk } = failedTalk();
  const recent = { ...talk.thread, id: crypto.randomUUID(), title: "Later job" };
  const user = userEvent.setup();
  server.use(...chatHandlers(talk));
  server.use(
    http.get("/api/v1/chat/threads/linker", () => HttpResponse.json({ threads: [recent, talk.thread] })),
    http.get("/api/v1/chat/conversations/linker", ({ request }) => {
      if (new URL(request.url).searchParams.get("thread") === recent.id)
        return HttpResponse.json({ thread: recent, turns: [], unanswered: [] });
    }),
  );
  await renderWithApp(<ChatFromBar />);
  await user.click(await screen.findByRole("button", { name: /Catalyst: Claude did not answer in time/ }));
  const popup = within(await screen.findByRole("dialog"));
  await user.click(popup.getByRole("button", { name: "Try again" }));
  const panel = within(await screen.findByRole("region", { name: "Catalyst" }));
  await panel.findByText(failed.question);
  expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
});

const failedAgent = (thread?: string) =>
  http.get("/api/v1/chat/agents", () =>
    HttpResponse.json({
      activity: { state: "error", reason: "timeout", thread },
      enabled: true,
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
    }),
  );

test("a failure in another chat leaves an answer newer than this chat's failure in place", async () => {
  const { failed, talk } = failedTalk();
  const turn = sampleTalk().turns.at(-1);
  if (!turn) throw new Error("Missing answer");
  const later = { ...turn, thread: talk.thread.id, followups: ["What comes next?"] };
  server.use(...chatHandlers({ ...talk, turns: [later] }));
  server.use(failedAgent(crypto.randomUUID()));
  await renderWithApp(<AgentChat />);
  await screen.findByText(later.question);
  expect(screen.queryByText(failed.question)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "What comes next?" })).toBeVisible();
});

test("Try again falls back to the latest chat if the failed chat was pruned", async () => {
  const { failed, talk } = failedTalk();
  const user = userEvent.setup();
  server.use(...chatHandlers(talk));
  server.use(failedAgent(crypto.randomUUID()));
  await renderWithApp(<ChatFromBar />);
  await user.click(await screen.findByRole("button", { name: /Catalyst: Claude did not answer in time/ }));
  const popup = within(await screen.findByRole("dialog"));
  await user.click(popup.getByRole("button", { name: "Try again" }));
  const panel = within(await screen.findByRole("region", { name: "Catalyst" }));
  expect(await panel.findByText(failed.question)).toBeVisible();
  expect(panel.getByRole("alert")).toHaveTextContent("No reply in time.");
});

test("an older service opens the latest chat and waits for a click before sending again", async () => {
  const { failed, talk } = failedTalk();
  const user = userEvent.setup();
  const requests: unknown[] = [];
  server.use(...chatHandlers(talk));
  server.use(
    failedAgent(),
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      requests.push(await request.clone().json());
    }),
  );
  await renderWithApp(<ChatFromBar />);
  await user.click(await screen.findByRole("button", { name: /Catalyst: Claude did not answer in time/ }));
  const popup = within(await screen.findByRole("dialog"));
  await user.click(popup.getByRole("button", { name: "Try again" }));
  const panel = within(await screen.findByRole("region", { name: "Catalyst" }));
  await panel.findByText(failed.question);
  expect(panel.getByRole("alert")).toHaveTextContent("No reply in time.");
  expect(requests).toEqual([]);
  const draft = panel.getByRole("textbox");
  fireEvent.change(draft, { target: { value: failed.question } });
  await user.click(panel.getByRole("button", { name: "Try again" }));
  await panel.findByText("Sample reply / Ответ на примере");
  await waitFor(() => expect(draft).not.toHaveAttribute("readonly"));
  expect(draft).toHaveValue(failed.question);
  await user.clear(draft);
  expect(requests).toEqual([
    expect.objectContaining({ thread: failed.thread, client_key: failed.id, message: failed.question }),
  ]);
});

test("a long chat stays whole after a question", async () => {
  const user = userEvent.setup();
  const talk = sampleTalk();
  const turns = talk.turns.slice(0, 1).flatMap((turn) =>
    Array.from({ length: 45 }, (_, n) => ({
      ...turn,
      id: crypto.randomUUID(),
      question: `Question ${n}`,
      answer: "Yes.",
      sources: [],
    })),
  );
  server.use(...chatHandlers({ ...talk, turns, unanswered: [], jobs: [] }));
  await renderWithApp(<AgentChat />);
  expect(await screen.findByText("Question 0")).toBeInTheDocument();
  await user.type(screen.getByRole("textbox"), "And now?{Enter}");
  expect(await screen.findByText("Sample reply / Ответ на примере")).toBeInTheDocument();
  expect(screen.getAllByText("Yes.")).toHaveLength(45);
  expect(screen.getByText("Question 0")).toBeInTheDocument();
}, 15_000);

test("the header names the model's effort in words of the interface", async () => {
  await i18n.changeLanguage("ru");
  const agent = (slot: string, on: boolean) => ({
    slot,
    connected: on,
    client: on ? "codex" : "",
    model: on ? "gpt-5.5" : "",
    effort: on ? "high" : null,
    source: "settings",
    available: on,
    reason: on ? null : "agent_not_connected",
  });
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        enabled: false,
        paused: false,
        independent_review: false,
        activity: { state: "idle", reason: null },
        agents: [agent("linker", true), agent("reviewer", false)],
      }),
    ),
  );
  await renderWithApp(<AgentChat />);
  expect(await screen.findByText("gpt-5.5 · Высокое")).toBeInTheDocument();
  expect(screen.queryByText(/· high$/)).toBeNull();
});

test("shows source links on replies and leaves private history hidden from other users", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: false })));
  const { unmount } = await renderWithApp(<AgentChat />);
  expect(await screen.findByText(/Only the crystal owner can see this/)).toBeInTheDocument();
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
          {
            id: "0193b7c2-5e1a-7d40-9f2e-000000000010",
            created_at: "2026-12-05T05:11:00Z",
            question: "Find duplicates",
            answer: "",
            withheld: true,
            sources: [],
            task: "ask",
            thread: "0193b7c2-5e1a-7d40-9f2e-0000000000aa",
            followups: [],
            duplicates: [],
          },
        ],
      }),
    ),
  );
  await renderWithApp(<AgentChat />);
  const link = await screen.findByRole("link", { name: "Seminar" });
  expect(link.getAttribute("href")).toContain(encodeURIComponent(source));
  // M14: ответ, назвавший запись, которую читающий больше не видит, скрыт
  expect(screen.getByText("Answer hidden: it named a record you can no longer see.")).toBeVisible();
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
  expect(await screen.findByRole("alert")).toHaveTextContent("A note changed");
  expect(submitted).toEqual([{ profile, proposal_id: group.id, confirm: true }]);
  expect(applied).not.toHaveBeenCalled();
});

function NoteWorkspace({ firstRef, secondRef }: { firstRef: string; secondRef: string }) {
  const [ref, setRef] = useState(firstRef);
  return (
    <>
      <button type="button" onClick={() => setRef(secondRef)}>
        Switch note
      </button>
      <RecordPage recordRef={ref} />
      <AgentChat />
    </>
  );
}

test("a draft sends the second equal phrase of the original revision after switching notes", async () => {
  const user = userEvent.setup();
  const first = Object.values(views)[0]!;
  const base = crypto.randomUUID();
  const secondRef = "atm:" + crypto.randomUUID();
  const revision = crypto.randomUUID();
  const submitted: components["schemas"]["DialogueStart"][] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, base })),
    http.get("/api/v1/records/:ref", ({ params }) =>
      HttpResponse.json({
        ...first,
        ref: params.ref,
        revision_id: revision,
        crystal: { id: session.base, name: "Test crystal" },
        payload: {
          kind: "note",
          label: { en: params.ref === first.ref ? "First note" : "Second note" },
          body: { en: params.ref === first.ref ? "😀 same same" : "Different content" },
        },
      }),
    ),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      submitted.push((await request.json()) as components["schemas"]["DialogueStart"]);
      return HttpResponse.json({
        id: crypto.randomUUID(),
        thread: crypto.randomUUID(),
        state: "queued",
        version: 1,
      });
    }),
  );
  await renderWithApp(<NoteWorkspace firstRef={first.ref} secondRef={secondRef} />);
  const field = await screen.findByRole("textbox", { name: "Ask about your records" });
  const paragraph = await screen.findByText("😀 same same", { selector: ".prose p" });
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 8);
  range.setEnd(paragraph.firstChild!, 12);
  await act(async () => {
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  const chips = await screen.findByRole("region", { name: "Message context" });
  expect(within(chips).getByText("same")).toBeVisible();
  await user.type(field, "Compare the excerpt");
  await user.click(screen.getByText("Switch note"));
  await screen.findByRole("heading", { name: "Second note" });
  expect(submitted).toHaveLength(0);
  await user.click(field);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(submitted[0]?.context.sources).toEqual([
    {
      atom: first.ref.slice(4),
      crystal: session.base,
      number: first.revision,
      revision,
      language: "en",
      field: "body",
      start: 7,
      end: 11,
      quote: "same",
    },
  ]);
});

test("Enter after a picked name sends just that mention even if a longer name starts with it", async () => {
  const user = userEvent.setup();
  const anna = { id: crypto.randomUUID(), label: "Анна" };
  const names = [anna, { id: crypto.randomUUID(), label: "Анна Петрова" }];
  const submitted: components["schemas"]["DialogueStart"][] = [];
  server.use(
    http.get("/api/v1/catalyst/dialogue/mentions", ({ request }) => {
      const q = new URL(request.url).searchParams.get("q") ?? "";
      return HttpResponse.json({ items: names.filter((item) => item.label.includes(q)), next: null });
    }),
    http.post("/api/v1/catalyst/dialogue/context", () =>
      HttpResponse.json({ nodes: [], edges: [], sources: [] }),
    ),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      submitted.push((await request.json()) as components["schemas"]["DialogueStart"]);
      return HttpResponse.json({
        id: crypto.randomUUID(),
        thread: crypto.randomUUID(),
        state: "queued",
        version: 1,
      });
    }),
  );
  const panel = (
    <DialogueComposer owner="picked-name" thread={null} onThread={vi.fn()} threadsKey={[]} legacyReady />
  );
  const first = await renderWithApp(panel);
  const field = await screen.findByRole("textbox", { name: "Ask about your records" });
  await user.type(field, "@Анна");
  await screen.findByRole("button", { name: "Анна" });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(field).toHaveValue("@Анна "));
  const end = "@Анна ".length;
  fireEvent.select(field, { target: { selectionStart: end, selectionEnd: end } });
  expect(document.querySelector("div.chat-chips")).toBeNull();
  await user.keyboard("а{Backspace}");
  expect(field).toHaveValue("@Анна ");
  expect(document.querySelector("div.chat-chips")).toBeNull();
  first.unmount();
  await renderWithApp(panel);
  const reopened = await screen.findByRole("textbox", { name: "Ask about your records" });
  await user.click(reopened);
  fireEvent.select(reopened, { target: { selectionStart: end, selectionEnd: end } });
  expect(document.querySelector("div.chat-chips")).toBeNull();
  const send = screen.getByRole("button", { name: "Send" });
  await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(submitted[0]?.context.message).toBe("@Анна");
  expect(submitted[0]?.context.mentions).toEqual([{ kind: "object", id: anna.id }]);
});

test("paginated suggestions bind the chosen atom and role alias to their ids", async () => {
  const user = userEvent.setup();
  const atom = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    base = crypto.randomUUID(),
    thread = crypto.randomUUID();
  const queries: number[] = [];
  const submitted: components["schemas"]["DialogueStart"][] = [];
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, base })),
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
    http.get("/api/v1/catalyst/dialogue/mentions", ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.get("kind") === "role")
        // a built-in role without a name of the person's own comes with its id as the label
        return HttpResponse.json({ items: [{ id: "dialectician", label: "dialectician" }], next: null });
      const offset = Number(q.get("offset"));
      queries.push(offset);
      return HttpResponse.json({
        items: [{ id: offset ? atom : base, label: "Equal label" }],
        next: offset ? null : 25,
      });
    }),
    http.post("/api/v1/catalyst/dialogue/context", () =>
      HttpResponse.json({
        nodes: [{ atom, revision, number: 2, degree: 0 }],
        edges: [],
        sources: [
          {
            atom,
            revision,
            crystal: base,
            number: 2,
            field: "body",
            language: "en",
            start: 0,
            end: 4,
            quote: "Text",
          },
        ],
      }),
    ),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      submitted.push((await request.json()) as components["schemas"]["DialogueStart"]);
      return HttpResponse.json({ id: crypto.randomUUID(), thread, state: "queued", version: 1 });
    }),
  );
  await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox", { name: "Ask about your records" });
  await user.click(field);
  await user.paste("[[Equal");
  await user.click(await screen.findByRole("button", { name: "Show more" }));
  // the list shows titles, never ids: of two equal titles the second page's one is the later button
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Equal label" })).toHaveLength(2));
  await user.click(screen.getAllByRole("button", { name: "Equal label" })[1] as HTMLElement);
  await waitFor(() => expect(field).toHaveValue("[[Equal label]] "));
  await user.click(field);
  await user.paste("$dia");
  // the role is listed by its name in the language of the screen, never by its id
  await screen.findByRole("button", { name: "Dialectician" });
  await user.keyboard("{Enter}");
  await waitFor(() => expect(field).toHaveValue("[[Equal label]] $Dialectician "));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(queries).toContain(25);
  expect(submitted[0]?.context.mentions).toEqual([
    { kind: "atom", id: atom },
    { kind: "role", id: "dialectician" },
  ]);
  expect(submitted[0]?.context.scope.atoms).toEqual([atom]);
  // one source with a role of the pair runs the pair, as /compare does
  expect(submitted[0]?.intent).toBe("compare");
});

test("a check of the base is asked about in a card and starts only the snapshot it named", async () => {
  const { DialogueComposer } = await import("./DialogueComposer");
  const user = userEvent.setup();
  const report = crypto.randomUUID();
  const scope = { crystals: [crypto.randomUUID()], atoms: null };
  const previews: unknown[] = [];
  const starts: components["schemas"]["DialogueStart"][] = [];
  server.use(
    http.post("/api/v1/catalyst/revision/preview", async ({ request }) => {
      const body = (await request.json()) as { mode: "incremental" | "full" };
      previews.push(body);
      return HttpResponse.json({
        report,
        scope,
        atoms: 25,
        crystal_names: ["Library"],
        mode: body.mode,
        max_calls: 21,
        max_cost: 42,
        days: 6,
      });
    }),
    http.post("/api/v1/catalyst/dialogue", async ({ request }) => {
      starts.push((await request.json()) as components["schemas"]["DialogueStart"]);
      return HttpResponse.json({
        id: crypto.randomUUID(),
        thread: crypto.randomUUID(),
        state: "queued",
        version: 1,
      });
    }),
  );
  await renderWithApp(
    <DialogueComposer
      owner={crypto.randomUUID()}
      thread={null}
      onThread={() => {}}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  const field = screen.getByRole("textbox");
  await user.type(field, "/deep_revision{Enter}");
  const card = await screen.findByRole("region", { name: "Check the crystal “Library”?" });
  // the command is in the card now, the field is free
  expect(field).toHaveValue("");
  expect(within(card).getByText("25 records, about 6 days")).toBeVisible();
  await user.click(within(card).getByRole("checkbox", { name: "Read everything again" }));
  await waitFor(() => expect(previews).toHaveLength(2));
  expect(previews).toEqual([
    { scope: null, sources: [], language: "en", mode: "incremental" },
    { scope: null, sources: [], language: "en", mode: "full" },
  ]);
  expect(starts).toHaveLength(0);
  // a press that can spend money says the sum
  await user.click(await within(card).findByRole("button", { name: "Start, up to $0.42" }));
  await waitFor(() => expect(starts).toHaveLength(1));
  expect(starts[0]).toMatchObject({
    intent: "deep_revision",
    context: { scope, report, sources: [], confirm: true },
  });
  await waitFor(() => expect(card).not.toBeInTheDocument());
});

test("in the browser a job says to open the app; «/team» and a half-typed command do not", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("*/api/v1/catalyst/jobs", () => HttpResponse.json({ jobs: [], active: 0, session: false })),
  );
  await renderWithApp(
    <DialogueComposer
      owner={crypto.randomUUID()}
      thread={null}
      onThread={() => {}}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  const note = "It will start when you open the amemo app.";
  const field = screen.getByRole("textbox");
  await user.type(field, "/compare height");
  expect(await screen.findByText(note)).toBeInTheDocument();
  for (const text of ["/deep", "/team style"]) {
    await user.clear(field);
    await user.type(field, text);
    expect(screen.queryByText(note)).toBeNull();
  }
});

test("выбор команды возвращает фокус в поле, «Команда» сразу открывает своё место в настройках", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })));
  await renderWithApp(
    <DialogueComposer
      owner={crypto.randomUUID()}
      thread={null}
      onThread={() => {}}
      threadsKey={[]}
      legacyReady={false}
    />,
  );
  const field = screen.getByRole("textbox");
  await user.type(field, "/");
  await user.click(await screen.findByRole("button", { name: "Find contradictions /deep_revision" }));
  await waitFor(() => expect(field).toHaveFocus());
  await user.keyboard("now");
  expect(field).toHaveValue("/deep_revision now");
  const { result: opened } = renderHook(() => useSettingsWindow());
  await user.clear(field);
  await user.type(field, "/te");
  await user.click(await screen.findByRole("button", { name: "Team /team" }));
  expect(opened.current).toBe(CATALYST_TEAM);
  expect(field).toHaveValue("");
  act(() => settingsWindow.close());
  // the same by hand, whatever stands after it
  await user.type(field, "/team style{Enter}");
  expect(opened.current).toBe(CATALYST_TEAM);
  act(() => settingsWindow.close());
});
