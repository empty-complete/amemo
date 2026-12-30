import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { createRef } from "react";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { continueFromList } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { chooseValue, selectTrigger } from "../../test/select";
import { isDocument } from "../documents/documentTypes";
import type { CaptureFile } from "./captureFileStore";
import { type CaptureCommands, QuickWrite } from "./QuickWrite";
import { newQuickDraft, readQuickDrafts, storeQuickDraft } from "./quickDrafts";
import { uploadObject } from "./uploadObject";

const bytes = new Map<string, File>();
vi.mock("./captureFileStore", () => ({
  stageCaptureFile: async (_draft: string, file: File) => {
    const id = crypto.randomUUID();
    bytes.set(id, file);
    const role = isDocument(file.name) ? "source" : "attachment";
    return { id, name: file.name, size: file.size, type: file.type, role };
  },
  readCaptureFile: async (_draft: string, entry: CaptureFile) => {
    const file = bytes.get(entry.id);
    if (!file) throw new Error("Missing file");
    return file;
  },
  dropCaptureFile: async (_draft: string, id: string) => {
    bytes.delete(id);
  },
  clearCaptureFiles: async (_draft: string, entries: CaptureFile[]) => {
    for (const entry of entries) bytes.delete(entry.id);
  },
}));
vi.mock("./uploadObject", () => ({ uploadObject: vi.fn() }));

const submitted = {
  changeset_id: "c",
  complete: true,
  records: [{ ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ff" }],
  report: {},
  queued: [],
};
const version = {
  id: "00000000-0000-7000-8000-000000000001",
  uploaded_version: 1,
  versions: [
    { n: 1, digest: "sha256:a" },
    { n: 2, digest: "sha256:b" },
  ],
} as Awaited<ReturnType<typeof uploadObject>>;

function home(scope = JSON.stringify([session.base, session.agent])) {
  return <QuickWrite about={null} focusSearch={() => {}} home={{ scope, onSaved: vi.fn() }} />;
}
async function pick(...files: File[]) {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
  await screen.findByText(files[0]?.name ?? "");
}
beforeEach(() => {
  vi.mocked(uploadObject).mockReset().mockResolvedValue(version);
});
afterEach(() => {
  bytes.clear();
  localStorage.clear();
  sessionStorage.clear();
});

test("files stay local until Save, roles survive reload, and a file alone names the new note", async () => {
  const posts: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(submitted);
    }),
  );
  const first = await renderWithApp(home());
  await pick(
    new File(["one"], "One.pdf", { type: "application/pdf" }),
    new File(["two"], "Two.txt"),
    new File(["three"], "Three.txt"),
  );
  // a document is a source from the start (П6.21); a quote that is too short waits for the rest of it
  expect(selectTrigger("Роль файла One.pdf")).toHaveAccessibleName("Источник Роль файла One.pdf");
  expect(selectTrigger("Роль файла Two.txt")).toHaveAccessibleName("Вложение Роль файла Two.txt");
  fireEvent.change(screen.getByLabelText("Цитата"), { target: { value: "Коротко" } });
  expect(screen.getByRole("button", { name: "Запомнить" })).toHaveAttribute("aria-disabled", "true");
  fireEvent.change(screen.getByLabelText("Цитата"), { target: { value: "Достаточно длинная цитата" } });
  fireEvent.change(screen.getByLabelText("Страница"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Убрать Three.txt" }));
  expect(vi.mocked(uploadObject)).not.toHaveBeenCalled();
  first.unmount();
  const other = await renderWithApp(home("guest"));
  expect(screen.queryAllByRole("button", { name: /Роль файла/ })).toHaveLength(0);
  other.unmount();
  await renderWithApp(home());
  expect(screen.getByLabelText("Страница")).toHaveValue(3);
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({
    proposals: [
      {
        target: "atom",
        payload: {
          body: { en: "One.pdf" },
          label: { en: "One.pdf" },
          sources: [
            {
              object: `obj:${version.id}`,
              object_version: 1,
              digest: "sha256:a",
              selectors: [{ type: "page", value: "3" }],
              quote: "Достаточно длинная цитата",
            },
          ],
          attachments: [
            { object: `obj:${version.id}`, object_version: 1, digest: "sha256:a", name: "Two.txt" },
          ],
        },
      },
    ],
  });
  await waitFor(() => expect(bytes.size).toBe(0));
  expect(readQuickDrafts()).toHaveLength(0);
});

test.each([
  { field: "Цитата", modifier: { ctrlKey: true } },
  { field: "Страница", modifier: { metaKey: true } },
])("only modified Enter sends from the source field $field", async ({ field, modifier }) => {
  const posts: unknown[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(submitted);
    }),
  );
  await renderWithApp(home());
  await pick(new File(["one"], "One.pdf", { type: "application/pdf" }));
  const quote = "Достаточно длинная цитата";
  fireEvent.change(screen.getByLabelText("Цитата"), { target: { value: quote } });
  const input = screen.getByLabelText(field);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(posts).toHaveLength(0);
  expect(fireEvent.keyDown(input, { key: "Enter", ...modifier })).toBe(false);
  await waitFor(() => expect(bytes.size).toBe(0));
  expect(posts).toMatchObject([{ proposals: [{ payload: { sources: [{ quote }] } }] }]);
});

test("a PDF without a quote does not hold the thought back: the note takes it as a file", async () => {
  const posts: { proposals: { payload: Record<string, unknown> }[] }[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      posts.push((await request.json()) as (typeof posts)[number]);
      return HttpResponse.json(submitted);
    }),
  );
  await renderWithApp(home());
  await pick(new File(["one"], "One.pdf", { type: "application/pdf" }), new File(["two"], "Two.docx"));
  await chooseValue(userEvent.setup(), "Роль файла Two.docx", "attachment");
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(posts).toHaveLength(1));
  const payload = posts[0]?.proposals[0]?.payload;
  expect(payload).toMatchObject({
    basis: "author",
    attachments: [{ name: "One.pdf" }, { name: "Two.docx" }],
  });
  expect(payload).not.toHaveProperty("sources");
});

test("a failed second upload keeps the first file reference for a retry, including after reload", async () => {
  const first = await renderWithApp(home());
  await pick(new File(["one"], "A.txt"), new File(["two"], "B.txt"));
  vi.mocked(uploadObject).mockResolvedValueOnce(version).mockRejectedValueOnce(new Error("network"));
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await screen.findByText(/Не удалось загрузить «B.txt»/);
  expect(readQuickDrafts()[0]?.files?.[0]?.uploaded?.object).toBe(`obj:${version.id}`);
  first.unmount();
  await renderWithApp(home());
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(bytes.size).toBe(0));
  expect(vi.mocked(uploadObject).mock.calls.map(([f]) => f.name)).toEqual(["A.txt", "B.txt", "B.txt"]);
});

test("publishing public text keeps all file bytes with the private original", async () => {
  await renderWithApp(home());
  await pick(new File(["private document"], "Local.txt"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Открыто <private>личное</private>" } });
  expect(screen.getByText("Скрытое и файлы останутся здесь")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(readQuickDrafts()[0]?.delivery).toBe("published"));
  expect(uploadObject).not.toHaveBeenCalled();
  expect(bytes.size).toBe(1);
  expect(readQuickDrafts()[0]?.text).toContain("<private>");
});

test("if startup already saved the text, attach to its exact receipt and pin the update to the created revision", async () => {
  const calls: {
    client_key: string;
    proposals: { record_id?: string; base_revision?: number; payload: Record<string, unknown> }[];
  }[] = [];
  const previous = {
    ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ff",
    record_id: "0193b7c2-5e1a-7d40-9f2e-0000000000ff",
    created: true,
  };
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as (typeof calls)[number];
      calls.push(body);
      if (calls.length === 1)
        return HttpResponse.json(
          { type: "about:blank", title: "Conflict", status: 409, code: "client_key_reused" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({ ...submitted, records: [previous], replayed: calls.length === 2 });
    }),
  );
  await renderWithApp(home());
  await pick(new File(["one"], "One.txt"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "A thought" } });
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[0]?.client_key).toBe(calls[1]?.client_key);
  expect(calls[1]?.proposals[0]?.payload).not.toHaveProperty("attachments");
  expect(calls[2]?.client_key).not.toBe(calls[0]?.client_key);
  expect(calls[2]?.proposals[0]).toMatchObject({
    record_id: previous.record_id,
    base_revision: 1,
    payload: { attachments: [{ object: `obj:${version.id}` }] },
  });
  expect(calls[2]?.proposals[0]?.payload).not.toHaveProperty("ref");
  await waitFor(() => expect(bytes.size).toBe(0));
});

test("the drafts list holds this vault's file drafts and earlier plain sheet drafts; the capture field has no drafts", async () => {
  storeQuickDraft({ ...newQuickDraft(null), text: "Older plain sheet thought" });
  storeQuickDraft({
    ...newQuickDraft(null),
    text: "Other vault's file thought",
    homeScope: JSON.stringify(["elsewhere", "person:elsewhere"]),
    files: [{ id: "old", name: "elsewhere.txt", type: "text/plain", size: 5, role: "attachment" }],
  });
  const commands = createRef<CaptureCommands>();
  const first = await renderWithApp(<QuickWrite ref={commands} about={null} />);
  act(() => commands.current?.open());
  await pick(new File(["one"], "Sheet.txt"));
  const fileDraft = readQuickDrafts().find((d) => d.files?.[0]?.name === "Sheet.txt");
  expect(fileDraft?.homeScope).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  act(() => commands.current?.open());
  const sheet = await screen.findByRole("dialog");
  expect(within(sheet).queryByText("Черновики")).toBeNull();
  first.unmount();
  const { field } = await continueFromList("Sheet.txt");
  expect(field).toHaveValue("");
  expect(await screen.findByRole("button", { name: /Роль файла Sheet\.txt$/ })).toBeVisible();
  expect(screen.queryByText("Черновики")).toBeNull();
});

test("switching vaults after file selection cannot send its bytes to the new vault", async () => {
  await renderWithApp(home());
  await pick(new File(["private to this vault"], "Context.txt"));
  server.use(
    http.get("*/api/v1/session", () =>
      HttpResponse.json({ ...session, base: "0193b000-0000-7000-8000-000000000002" }),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  await screen.findByText(/Черновик из другого кристалла или входа/);
  expect(uploadObject).not.toHaveBeenCalled();
  expect(bytes.size).toBe(1);
});

test("pasting cells with an image preview inserts the text without staging a file", async () => {
  const user = userEvent.setup();
  await renderWithApp(home());
  const field = screen.getByRole("textbox");
  await user.click(field);
  const text = "Понедельник\t12";
  const image = new File(["cells"], "cells.png", { type: "image/png" });
  await user.paste({
    files: [image],
    getData: (type: string) => (type === "text/html" ? "<table><tr><td>12</td></tr></table>" : text),
  } as unknown as DataTransfer);
  expect(field).toHaveValue(text);
  expect(screen.queryByText("cells.png")).toBeNull();
  expect(bytes.size).toBe(0);
});

test("pasting a file with its name as plain text attaches the file", async () => {
  const user = userEvent.setup();
  await renderWithApp(home());
  const field = screen.getByRole("textbox");
  await user.click(field);
  const file = new File(["photo"], "photo.png", { type: "image/png" });
  await user.paste({
    files: [file],
    getData: (type: string) => (type === "text/plain" || type === "text" ? file.name : ""),
  } as unknown as DataTransfer);
  await screen.findByText(file.name);
  expect(field).toHaveValue("");
  expect([...bytes.values()]).toEqual([file]);
});

test.each([true, false])("a pasted image is staged once, clipboard files present: %s", async (hasFiles) => {
  await renderWithApp(home());
  const field = screen.getByRole("textbox");
  const file = new File(["image"], "image.png", { type: "image/png" });
  const items = [{ kind: "file", getAsFile: () => file }];
  expect(fireEvent.paste(field, { clipboardData: { files: hasFiles ? [file] : [], items } })).toBe(false);
  await screen.findByText("image.png");
  expect(bytes.size).toBe(1);
  expect(uploadObject).not.toHaveBeenCalled();
  const words = { items: [{ kind: "string" }], getData: () => "" };
  expect(fireEvent.paste(field, { clipboardData: words })).toBe(true);
});
