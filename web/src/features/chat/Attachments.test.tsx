import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import * as auth from "../../api/auth";
import { ApiError } from "../../api/errors";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import session from "../../mocks/fixtures/session.json";
import { chatHandlers } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { sampleTalk } from "../../mocks/talk";
import { renderWithApp } from "../../test/render";
import { AgentChat } from "./AgentChat";
import { Attachments, PagesRead } from "./Attachments";
import { refusal, useAttachments } from "./files";
import { ownerKey, retryQuestion } from "./results";

const create = URL.createObjectURL;
const revoke = URL.revokeObjectURL;
const picture = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "image.png");

beforeEach(async () => {
  URL.createObjectURL = () => "blob:local";
  URL.revokeObjectURL = vi.fn();
  await i18n.changeLanguage("en");
  const base = crypto.randomUUID();
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, base })),
    ...chatHandlers({ ...sampleTalk(), turns: [], unanswered: [], jobs: [] }),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  await i18n.changeLanguage("ru");
});

test("copied cells keep their text and an item-only image becomes one chip", async () => {
  await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox");
  const cells = { files: [picture()], getData: (t: string) => (t === "text/html" ? "<b>42</b>" : "42") };
  expect(fireEvent.paste(field, { clipboardData: cells })).toBe(true);
  expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  const items = [{ kind: "file", getAsFile: picture }];
  expect(fireEvent.paste(field, { clipboardData: { items } })).toBe(false);
  expect(await screen.findByRole("img", { name: "Picture" })).toBeVisible();
});

test("a thread refresh keeps the pending picture and a failure returns it", async () => {
  const user = userEvent.setup();
  const thread = sampleTalk().thread;
  let entered = false;
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  vi.spyOn(auth, "apiFetch").mockImplementation(async () =>
    HttpResponse.json({ id: crypto.randomUUID(), kind: "image" }),
  );
  server.use(
    http.get("/api/v1/chat/threads/linker", () => HttpResponse.json({ threads: entered ? [thread] : [] })),
    http.post("/api/v1/chat/conversations/linker", async () => {
      entered = true;
      await wait;
      return HttpResponse.json({ code: "timeout" }, { status: 503 });
    }),
  );
  const { client } = await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox");
  fireEvent.paste(field, { clipboardData: { files: [picture()] } });
  await screen.findByRole("img", { name: "Picture" });
  await user.type(field, "Check the picture{Enter}");
  await waitFor(() => expect(entered).toBe(true));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["chat-threads"] });
  });
  expect(within(screen.getByRole("log")).getByRole("img", { name: "Picture" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("aria-busy", "true");
  release();
  expect(await screen.findByRole("button", { name: "Remove Picture" })).toBeVisible();
  expect(field).toHaveValue("Check the picture");
  await user.clear(field);
});

test("choosing the automatically opened chat pins it without losing a chip", async () => {
  const user = userEvent.setup();
  const first = { ...sampleTalk().thread, title: "Initial chat" };
  const other = { ...first, id: crypto.randomUUID(), title: "Other chat" };
  const threads = [first];
  server.use(http.get("/api/v1/chat/threads/linker", () => HttpResponse.json({ threads })));
  const { client } = await renderWithApp(<AgentChat />);
  await screen.findByRole("textbox");
  const file = new File(["draft"], "keep.txt");
  await user.upload(screen.getByLabelText("Attach a file", { selector: "input" }), file);
  await user.click(screen.getByRole("button", { name: "Chats" }));
  await user.click(await screen.findByRole("button", { name: /Initial chat/ }));
  threads.unshift(other);
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["chat-threads"] });
  });
  expect(screen.getByRole("button", { name: "Remove keep.txt" })).toBeVisible();
});

test("opening Chats keeps the draft chip and lets an upload finish", async () => {
  const user = userEvent.setup();
  const id = crypto.randomUUID();
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const upload = vi.spyOn(auth, "apiFetch").mockImplementation(async () => {
    await wait;
    return HttpResponse.json({ id, kind: "text" });
  });
  const posted = vi.fn();
  server.use(
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      posted(await request.json());
      return HttpResponse.json({
        id: crypto.randomUUID(),
        thread: sampleTalk().thread.id,
        task: "ask",
        created_at: new Date().toISOString(),
        question: "Check this",
        answer: "Checked",
        sources: [],
        followups: [],
      });
    }),
  );
  await renderWithApp(<AgentChat />);
  await user.type(await screen.findByRole("textbox"), "Check this");
  const file = new File(["draft"], "draft.txt");
  await user.upload(screen.getByLabelText("Attach a file", { selector: "input" }), file);
  await user.click(screen.getByRole("button", { name: "Chats" }));
  await user.click(screen.getByRole("button", { name: "Back to the chat" }));
  expect(await screen.findByRole("button", { name: "Remove draft.txt" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("button", { name: "Chats" }));
  release();
  await waitFor(() => expect(posted).toHaveBeenCalledWith(expect.objectContaining({ files: [id] })));
  await user.click(screen.getByRole("button", { name: "Back to the chat" }));
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
});

test.each(["close", "switch"])("a sent upload finishes in its own chat after %s", async (leave) => {
  const user = userEvent.setup();
  const thread = { ...sampleTalk().thread, title: "Original chat" };
  const id = crypto.randomUUID();
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const upload = vi.spyOn(auth, "apiFetch").mockImplementation(async () => {
    await wait;
    return HttpResponse.json({ id, kind: "text" });
  });
  const posted: { thread: string; client_key: string; files: string[] }[] = [];
  server.use(
    http.get("/api/v1/chat/threads/linker", () => HttpResponse.json({ threads: [thread] })),
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      const body = (await request.json()) as (typeof posted)[number];
      posted.push(body);
      if (posted.length === 1) return HttpResponse.json({ code: "timeout" }, { status: 503 });
      return HttpResponse.json({
        id: body.client_key,
        thread: body.thread,
        task: "ask",
        question: "Keep sending",
        answer: "Arrived",
        sources: [],
        followups: [],
        created_at: new Date().toISOString(),
      });
    }),
  );
  const view = await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox");
  const file = new File(["draft"], "original.txt");
  await user.upload(screen.getByLabelText("Attach a file", { selector: "input" }), file);
  await user.type(field, "Keep sending{Enter}");
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  if (leave === "close") view.unmount();
  else await user.click(screen.getByRole("button", { name: "New chat" }));
  release();
  await waitFor(() => expect(posted[0]).toMatchObject({ thread: thread.id, files: [id] }));
  await waitFor(() => expect(view.client.isMutating()).toBe(0));
  if (leave === "close") await renderWithApp(<AgentChat />);
  else {
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Remove original.txt" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Chats" }));
    await user.click(await screen.findByRole("button", { name: /Original chat/ }));
  }
  expect(await screen.findByRole("button", { name: "Remove original.txt" })).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("Keep sending");
  const retry = await screen.findByRole("button", { name: "Try again" });
  await waitFor(() => expect(retry).toBeEnabled());
  await user.click(retry);
  expect(await screen.findByText("Arrived")).toBeVisible();
  expect(posted[1]).toEqual(posted[0]);
  expect(upload).toHaveBeenCalledOnce();
});

function Panel() {
  const [open, show] = useState(true);
  return (
    <>
      <button type="button" onClick={() => show(!open)}>
        Toggle
      </button>
      {open && <AgentChat />}
    </>
  );
}

test.each(["typed", "suggested", "retried"])("reopening finds the first %s text question", async (kind) => {
  const user = userEvent.setup();
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const posted = vi.fn();
  let refused = false;
  server.use(
    http.post("/api/v1/chat/conversations/linker", async () => {
      if (kind === "retried" && !refused) {
        refused = true;
        return HttpResponse.json({ code: "timeout" }, { status: 503 });
      }
      posted();
      await wait;
    }),
  );
  await renderWithApp(<Panel />);
  await screen.findByRole("textbox");
  await user.click(screen.getByRole("button", { name: "New chat" }));
  if (kind === "suggested") {
    await user.click(await screen.findByRole("button", { name: "Where do I start?" }));
  } else {
    await user.type(await screen.findByRole("textbox"), "New question{Enter}");
  }
  if (kind === "retried") await user.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(posted).toHaveBeenCalledOnce());
  const toggle = screen.getByRole("button", { name: "Toggle" });
  await user.click(toggle);
  await user.click(toggle);
  expect(await screen.findByRole("button", { name: "Send" })).toHaveAttribute("aria-busy", "true");
  release();
  expect(await screen.findByText("Sample reply / Ответ на примере")).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("");
});

test("a failed first picture follows its assigned chat and can retry from the bar", async () => {
  const user = userEvent.setup();
  const thread = { ...sampleTalk().thread, title: "Assigned chat" };
  const keys: string[] = [];
  const pictures: string[] = [];
  const base = crypto.randomUUID();
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  vi.spyOn(auth, "apiFetch").mockImplementation(async (_path, init) =>
    init?.method === "DELETE"
      ? new HttpResponse(null, { status: 204 })
      : HttpResponse.json({ id: crypto.randomUUID(), kind: "image" }),
  );
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, base })),
    http.get("/api/v1/chat/threads/linker", () =>
      HttpResponse.json({ threads: keys.length ? [thread] : [] }),
    ),
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      const { client_key, files } = (await request.json()) as { client_key: string; files: [string] };
      keys.push(client_key);
      pictures.push(files[0]);
      if (keys.length === 1) {
        await wait;
        return HttpResponse.json({ code: "timeout", question_thread: thread.id }, { status: 503 });
      }
      return HttpResponse.json({
        id: client_key,
        thread: thread.id,
        task: "ask",
        question: "My picture",
        answer: "Recovered",
        sources: [],
        followups: [],
        created_at: new Date().toISOString(),
      });
    }),
  );
  await renderWithApp(<Panel />);
  const field = await screen.findByRole("textbox");
  fireEvent.paste(field, { clipboardData: { files: [picture()] } });
  await screen.findByRole("img", { name: "Picture" });
  await user.type(field, "My picture{Enter}");
  await waitFor(() => expect(keys).toHaveLength(1));
  const toggle = screen.getByRole("button", { name: "Toggle" });
  await user.click(toggle);
  await user.click(toggle);
  expect(await screen.findByRole("button", { name: "Send" })).toHaveAttribute("aria-busy", "true");
  release();
  await screen.findByRole("button", { name: "Remove Picture" });
  await user.click(screen.getByRole("button", { name: "Chats" }));
  const current = await screen.findByRole("button", { name: /Assigned chat/ });
  expect(current.closest("li")).toHaveAttribute("aria-current", "true");
  await user.click(current);
  await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled());
  const retry = retryQuestion(ownerKey(base, session.agent), "claude-code:claude-opus-5-5");
  if (!retry) throw new Error("Missing retry");
  await act(async () => {
    await retry();
  });
  expect(await screen.findByText("Recovered")).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(pictures[1]).not.toBe(pictures[0]);
  expect(screen.getByRole("textbox")).toHaveValue("");
});

test("drop, pick and paste stay in the page until Send, then only ids travel with the question", async () => {
  const user = userEvent.setup();
  const ids: string[][] = [];
  const repeated: boolean[] = [];
  const upload = vi.spyOn(auth, "apiFetch").mockImplementation(async (_path, init) => {
    const file = (init?.body as FormData).get("file") as File;
    const image = file.name === "picture";
    return HttpResponse.json({
      id: crypto.randomUUID(),
      name: file.name,
      type: image ? "image/png" : "text/plain",
      size: file.size,
      pages: image ? 0 : 1,
      kind: image ? "image" : "text",
    });
  });
  const thread = sampleTalk().thread.id;
  server.use(
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      const body = (await request.json()) as {
        message: string;
        client_key: string;
        files?: string[];
        repeat_pictures?: boolean;
      };
      repeated.push(!!body.repeat_pictures);
      ids.push(body.files ?? []);
      const turn: components["schemas"]["ChatTurn"] = {
        id: body.client_key,
        thread,
        task: "ask",
        created_at: new Date().toISOString(),
        question: body.message,
        answer: "Reply " + ids.length,
        sources: [],
        followups: [],
        files: body.files?.map((id) => ({ id, kind: "image" })),
      };
      return HttpResponse.json(turn);
    }),
  );
  const view = await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox");
  const panel = screen.getByRole("region", { name: "Catalyst" });
  const dataTransfer = { types: ["Files"], files: [new File(["local"], "draft.txt")] };
  fireEvent.dragOver(panel, { dataTransfer });
  expect(screen.getByText("Drop the file")).toBeVisible();
  fireEvent.drop(panel, { dataTransfer });
  await user.click(await screen.findByRole("button", { name: "Remove draft.txt" }));
  await user.upload(screen.getByLabelText("Attach a file", { selector: "input" }), picture());
  await user.click(await screen.findByRole("button", { name: "Remove image.png" }));
  fireEvent.paste(field, { clipboardData: { files: [picture()] } });
  expect(await screen.findByRole("img", { name: "Picture" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("aria-disabled", "true");
  expect(upload).not.toHaveBeenCalled();
  await user.type(field, "Describe it{Enter}");
  await screen.findByText("Reply 1");
  expect(screen.queryByRole("button", { name: "Remove Picture" })).toBeNull();
  expect(within(screen.getByRole("log")).getByRole("img", { name: "Picture" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Chats" }));
  await user.click(screen.getByRole("button", { name: "Back to the chat" }));
  await user.type(await screen.findByRole("textbox"), "Which side?{Enter}");
  await screen.findByText("Reply 2");
  expect(upload).toHaveBeenCalledTimes(2);
  expect(ids[0]).toHaveLength(1);
  expect(ids[1]).toHaveLength(1);
  expect(ids[0]).not.toEqual(ids[1]);
  expect(repeated).toEqual([false, true]);
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await user.type(await screen.findByRole("textbox"), "New question{Enter}");
  await waitFor(() => expect(ids[2]).toEqual([]));
  expect(upload).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalled();
}, 15_000);

test("an intervening document keeps the carried picture in the same room only", async () => {
  const { result, rerender } = renderHook((room: string) => useAttachments(true, room), {
    initialProps: "one",
  });
  const post = vi.fn().mockResolvedValue({});
  let number = 0;
  vi.spyOn(auth, "apiFetch").mockImplementation(async () => {
    number++;
    return HttpResponse.json({ id: String(number), kind: number === 2 ? "text" : "image" });
  });
  for (const file of [picture(), new File(["text"], "test.txt")]) {
    act(() => result.current.add([file]));
    await waitFor(() => expect(result.current.chips[0]?.checking).toBe(false));
    await act(async () => {
      await result.current.send("Read", false, post);
    });
  }
  await act(async () => {
    await result.current.send("Again", false, post);
  });
  expect(post).toHaveBeenLastCalledWith(["3"], true);
  rerender("two");
  await act(async () => {
    await result.current.send("Elsewhere", false, post);
  });
  expect(post).toHaveBeenLastCalledWith([]);
});

test("the combined picture limit clears when a picture is removed", async () => {
  const { result } = renderHook(() => useAttachments(true));
  const large = new File([picture(), new Uint8Array(4_000_000)], "large.png");
  act(() => result.current.add([large, large]));
  await waitFor(() => expect(result.current.chips[1]?.problem).toBe("pictures_too_large"));
  const first = result.current.chips[0];
  if (!first) throw new Error();
  act(() => result.current.remove(first.id));
  expect(result.current.chips[0]?.problem).toBeUndefined();
});

test("pictures reach the minimum edge before reducing quality", async () => {
  const bitmap = { width: 2576, height: 1288, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
  const drawImage = vi.fn();
  const context = { drawImage } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
  const sizes: number[][] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
    type,
    quality,
  ) {
    sizes.push([this.width, Number(quality)]);
    callback(new Blob([new Uint8Array(Number(quality) < 0.9 ? 100 : 1_500_000)], { type }));
  });
  const { result } = renderHook(() => useAttachments(true));
  const large = new File([picture(), new Uint8Array(2_000_000)], "large.png");
  act(() => result.current.add([large]));
  await waitFor(() => expect(result.current.chips[0]?.size).toBe(100));
  expect(sizes.at(-2)).toEqual([1568, 0.9]);
  expect(sizes.at(-1)).toEqual([1568, 0.8]);
  expect(bitmap.close).toHaveBeenCalled();
});

test("restaging the same picture reuses the question key and restores the original preview", async () => {
  const user = userEvent.setup();
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  let sent = 0;
  const keys: string[] = [];
  const sentFiles: string[][] = [];
  vi.spyOn(auth, "apiFetch").mockImplementation(async (_path, init) =>
    init?.method === "DELETE"
      ? new HttpResponse(null, { status: 204 })
      : HttpResponse.json({ id: ids[sent++], kind: "image" }),
  );
  server.use(
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      const { client_key, files } = (await request.json()) as { client_key: string; files: string[] };
      keys.push(client_key);
      sentFiles.push(files);
      if (keys.length === 1) return HttpResponse.json({ code: "timeout" }, { status: 503 });
      return HttpResponse.json({
        id: client_key,
        thread: sampleTalk().thread.id,
        question: "Read it",
        task: "ask",
        answer: "Saved answer",
        files: [{ id: ids[0], kind: "image" }],
        sources: [],
        followups: [],
        created_at: new Date().toISOString(),
      });
    }),
  );
  await renderWithApp(<AgentChat />);
  const field = await screen.findByRole("textbox");
  fireEvent.paste(field, { clipboardData: { files: [picture()] } });
  await screen.findByRole("img", { name: "Picture" });
  await user.type(field, "Read it{Enter}");
  const retry = await screen.findByRole("button", { name: "Try again" });
  await waitFor(() => expect(retry).toBeEnabled());
  await user.click(retry);
  await screen.findByText("Saved answer");
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(sentFiles).toEqual(ids.map((id) => [id]));
  expect(within(screen.getByRole("log")).getByRole("img", { name: "Picture" })).toBeVisible();
});

test("a reply lost after upload retries with the original text id", async () => {
  const id = crypto.randomUUID();
  const meta = { id, name: "test.txt", kind: "text", type: "text/plain", pages: 1, size: 4 };
  const upload = vi.spyOn(auth, "apiFetch").mockImplementation(async () => HttpResponse.json(meta));
  const { result } = renderHook(() => useAttachments(false));
  act(() => result.current.add([new File(["text"], "test.txt")]));
  await waitFor(() => expect(result.current.chips[0]?.checking).toBe(false));
  const post = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce({});
  await act(async () => {
    await result.current.send("Read", true, post);
  });
  await act(async () => {
    await result.current.send("Read", true, post);
  });
  expect(post.mock.calls).toEqual([[[id]], [[id]]]);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(result.current.chips).toHaveLength(0);
});

test("the first-page refusal stays on the selected file", async () => {
  const { result } = renderHook(() => useAttachments(false));
  const file = new File(["text"], "test.txt");
  vi.spyOn(auth, "apiFetch").mockImplementation(async () => HttpResponse.json({ id: "one", kind: "text" }));
  act(() => result.current.add([file]));
  await waitFor(() => expect(result.current.chips[0]?.checking).toBe(false));
  const post = vi.fn().mockRejectedValue(new ApiError(422, "", "", "file_input_limit"));
  await act(async () => {
    await result.current.send("Read", true, post);
  });
  const { chips } = result.current;
  await renderWithApp(<Attachments files={chips} />);
  expect(screen.getByRole("alert")).toHaveTextContent("The first pages do not fit in this request");
});

test("a refusal recovers each expired text once without uploading its neighbour twice", async () => {
  const { result } = renderHook(() => useAttachments(false));
  const names: string[] = [];
  vi.spyOn(auth, "apiFetch").mockImplementation(async (_path, init) => {
    if (init?.method === "DELETE") return new HttpResponse(null, { status: 204 });
    const file = (init?.body as FormData).get("file") as File;
    names.push(file.name);
    return HttpResponse.json({ id: String(names.length), kind: "text" });
  });
  const missing = new ApiError(404, "", "", "file_gone", [], { file_id: "1" });
  const post = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, "", "", "selection_changed"))
    .mockRejectedValueOnce(missing)
    .mockRejectedValueOnce(new ApiError(404, "", "", "file_gone", [], { file_id: "2" }))
    .mockResolvedValueOnce({});
  for (const name of ["A", "B"]) {
    act(() => result.current.add([new File([name], name)]));
    await waitFor(() => expect(result.current.chips.at(-1)?.checking).toBe(false));
    await act(async () => {
      await result.current.send("Read", true, post);
    });
  }
  expect(names).toEqual(["A", "B", "A", "B"]);
  expect(post.mock.calls.map(([ids]) => ids.join())).toEqual(["1", "1,2", "3,2", "3,4"]);
  expect(result.current.chips).toHaveLength(0);
});

test("a failed repeat shows the Russian file error and retries the same ids without the draft", async () => {
  await i18n.changeLanguage("ru");
  const user = userEvent.setup();
  const talk = sampleTalk();
  const first = talk.turns[0];
  if (!first) throw new Error();
  const id = crypto.randomUUID();
  const files = [{ id, kind: "text" as const, name: "Notes.txt" }];
  const posted: unknown[] = [];
  server.use(...chatHandlers({ ...talk, turns: [{ ...first, files }], unanswered: [], jobs: [] }));
  server.use(
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json(
        { code: "file_gone", file_id: id, detail: "the file is not on this computer" },
        { status: 404 },
      );
    }),
  );
  await renderWithApp(<AgentChat />);
  await user.click(await screen.findByRole("button", { name: "Спросить снова" }));
  expect(await screen.findByText("Файла нет на этом компьютере")).toBeVisible();
  const retry = screen.getByRole("button", { name: "Повторить" });
  expect(retry).toBeEnabled();
  await user.click(retry);
  await waitFor(() => expect(posted).toHaveLength(2));
  expect(posted[0]).toMatchObject({ files: [id] });
  expect(posted[1]).toEqual(posted[0]);
});

test.each(["answered", "refused"])("a text question after a failed repeat is %s", async (outcome) => {
  const user = userEvent.setup();
  const talk = sampleTalk();
  const first = talk.turns[0];
  if (!first) throw new Error();
  const files = [{ id: crypto.randomUUID(), kind: "text" as const, name: "Notes.txt" }];
  const posted: { message: string; client_key: string; files?: string[] }[] = [];
  server.use(...chatHandlers({ ...talk, turns: [{ ...first, files }], unanswered: [], jobs: [] }));
  server.use(
    http.post("/api/v1/chat/conversations/linker", async ({ request }) => {
      posted.push((await request.clone().json()) as (typeof posted)[number]);
      if (posted.length === 1) return HttpResponse.json({ code: "file_gone" }, { status: 404 });
      if (outcome === "refused" && posted.length === 2) {
        return HttpResponse.json({ code: "timeout" }, { status: 503 });
      }
    }),
  );
  await renderWithApp(<AgentChat />);
  await user.click(await screen.findByRole("button", { name: "Ask again" }));
  await screen.findByText("The file is not on this computer");
  const log = within(screen.getByRole("log"));
  expect(log.getAllByText(first.question)).toHaveLength(2);
  await user.type(screen.getByRole("textbox"), "New question{Enter}");
  if (outcome === "refused") {
    await screen.findByText("No reply in time.");
    expect(log.getByText("New question")).toBeVisible();
    expect(log.getAllByText(first.question)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
    await user.type(screen.getByRole("textbox"), "{Enter}");
    await waitFor(() => expect(posted).toHaveLength(3));
    expect(posted[2]).toEqual(posted[1]);
  }
  expect(await log.findByRole("button", { name: "Next? / Дальше?" })).toBeVisible();
  expect(log.getAllByText(first.question)).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(posted[0]?.files).toEqual([files[0]?.id]);
  expect(posted[1]?.files).toBeUndefined();
  expect(posted[1]?.message).toBe("New question");
  expect(posted[1]?.client_key).not.toBe(posted[0]?.client_key);
});

test("a sent document saves through the signed-in desktop window", async () => {
  const save = vi.spyOn(auth, "saveFile").mockResolvedValue(true);
  const file = { id: crypto.randomUUID(), kind: "text" as const, name: "Sheet.pdf" };
  await renderWithApp(<Attachments files={[file]} />);
  vi.stubGlobal("__TAURI__", {});
  expect(fireEvent.click(screen.getByRole("link", { name: /Sheet/ }))).toBe(false);
  expect(save).toHaveBeenCalledWith(`/api/v1/chat/files/${file.id}`, undefined);
});

test("pictures are refused on the chip and old turns have a word or a muted missing file", async () => {
  const image = { id: "one", kind: "image" as const };
  expect(refusal(image, true, true, false)).toBe("file_scoped");
  expect(refusal(image, false, false, false)).toBe("file_no_images");
  const text = { id: "two", kind: "text" as const, name: "Notes.txt", read: 1, total: 3, missing: true };
  expect(refusal(text, true, false, false)).toBeUndefined();
  await renderWithApp(
    <>
      <Attachments files={[image, text]} />
      <PagesRead files={[text]} />
    </>,
  );
  expect(screen.getByText("Picture")).toBeVisible();
  expect(screen.getByTitle("The file is not on this computer")).toHaveTextContent("Notes");
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText("Pages read: 1 of 3")).toBeVisible();
});
