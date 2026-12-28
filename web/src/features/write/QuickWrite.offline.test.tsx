import { createHash } from "node:crypto";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { TopBar } from "../../app/shell/TopBar";
import { db } from "../../mocks/db";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { continueFromList, DraftsOrHome, draftRow } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
import { DeliverDrafts } from "../drafts/DeliverDrafts";
import { drainOutbox } from "./outbox";
import { captureScope, readQuickDrafts } from "./quickDrafts";
import { resetQueue } from "./submitQueue";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));

type Put = {
  id: string;
  text: string;
  slot: string;
  about: string | null;
  also?: string[];
  links?: string[];
  typing?: boolean;
};

const puts: Put[] = [];
const deletes: string[] = [];

function deviceHandlers(put: (body: Put) => Promise<Response> | Response = () => ok()) {
  server.use(
    http.put("/api/v1/drafts/:id", async ({ request, params }) => {
      const body = { ...((await request.json()) as Omit<Put, "id">), id: String(params.id) };
      puts.push(body);
      return put(body);
    }),
    http.delete("/api/v1/drafts/:id", ({ request, params }) => {
      // the editor deletes only the generation it saved (ok() answers this updated)
      expect(new URL(request.url).searchParams.get("updated")).toBe("2026-12-04T00:00:00.000Z");
      deletes.push(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

function ok() {
  return HttpResponse.json({ id: "x", saved: "device", updated: "2026-12-04T00:00:00.000Z" });
}

const sha16 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);

beforeEach(() => {
  puts.length = 0;
  deletes.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.localStorage.clear();
  resetQueue();
});

async function startCapture() {
  fireEvent.keyDown(window, { code: "KeyN", ctrlKey: true });
  const sheet = await screen.findByRole("dialog");
  return within(sheet).getByRole("textbox");
}

test("device writes are silent while typing and after confirmation", async () => {
  let release!: () => void;
  deviceHandlers(() => new Promise<Response>((done) => (release = () => done(ok()))));
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Мысль без сети" } });
  const sheet = screen.getByRole("dialog");
  expect(within(sheet).queryByText("Сохраняется…")).toBeNull();
  expect(within(sheet).queryByText("Сохранено")).toBeNull();
  await waitFor(() => expect(puts).toHaveLength(1));
  // a text being typed: the service keeps the copy and does not make it a record
  expect(puts[0]).toMatchObject({ text: "Мысль без сети", slot: "ru", about: null, typing: true });
  expect(puts[0]?.id).toMatch(/^[0-9a-f]{32}$/);
  release();
  await waitFor(() => expect(sessionStorage.getItem(`amemo.device-generation:${puts[0]?.id}`)).toBeTruthy());
  expect(within(sheet).queryByText("Сохранено")).toBeNull();
});

test("a failed device write keeps the text and offers Retry", async () => {
  let fail = true;
  deviceHandlers(() =>
    fail
      ? HttpResponse.json(
          {
            type: "about:blank",
            title: "Service unavailable",
            status: 503,
            code: "unavailable",
            detail: "stopped",
          },
          { status: 503, headers: { "content-type": "application/problem+json" } },
        )
      : ok(),
  );
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Не потерять" } });
  const sheet = screen.getByRole("dialog");
  const alert = await within(sheet).findByText(/Не сохранено на устройстве/);
  expect(field).toHaveValue("Не потерять");
  fail = false;
  const line = within(alert.closest("p") as HTMLElement);
  await userEvent.click(line.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(puts).toHaveLength(2));
  expect(within(sheet).queryByRole("alert")).toBeNull();
});

test.each([
  { role: "member", owner: false, off: ["drafts"] },
  { local: false, off: [] },
])("a session without device drafts keeps the text and shows the refusal, %o", async (login) => {
  deviceHandlers(() => new HttpResponse(null, { status: 403 }));
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, ...login })),
    http.post("/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Rejected", code: "check_rejected", status: 422 },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  const first = await renderWithApp(<DraftsOrHome />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Проверить" } });
  first.unmount();
  await renderWithApp(<DraftsOrHome />);
  const field = await screen.findByRole("textbox");
  expect(field).toHaveValue("Проверить");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(await screen.findByText("Отклонено проверкой.")).toBeVisible();
  expect(screen.queryByText(/Не сохранено на устройстве/)).toBeNull();
  expect(puts).toHaveLength(0);
  expect(field).toHaveValue("Проверить");
});

test.each([422, 500])("a queued thought refused with %i reopens in Drafts", async (status) => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  let attempts = 0;
  const code = status === 500 ? "internal" : "check_rejected";
  server.use(
    http.post("/api/v1/submit", () => {
      attempts++;
      return HttpResponse.json(
        { type: "about:blank", title: "Rejected", code, status },
        { status, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  await renderWithApp(
    <>
      <DeliverDrafts />
      <DraftsOrHome />
    </>,
  );
  const field = await screen.findByRole("textbox");
  expect(screen.getByRole("button", { name: "Сказать" })).toBeDisabled();
  fireEvent.change(field, { target: { value: "Первая" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Ждёт связи: 1");
  expect(attempts).toBe(0);
  expect(field).toHaveValue("");
  fireEvent.change(field, { target: { value: "Вторая" } });
  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  await screen.findByText(/Не принято: 1/);
  expect(attempts).toBe(1);
  expect(field).toHaveValue("Вторая");
  expect(readQuickDrafts().find((d) => d.text === "Первая")?.refused).toBe(true);
  await userEvent.click(screen.getByRole("link", { name: "Открыть" }));
  expect(await draftRow("Первая")).toBeVisible();
  expect(readQuickDrafts().map((d) => d.text)).toContain("Вторая");
});

test("a pending send survives a reload without overwriting the next home draft", async () => {
  deviceHandlers();
  let release!: () => void;
  const gate = new Promise<void>((done) => {
    release = done;
  });
  let attempts = 0;
  server.use(
    http.post("/api/v1/submit", async () => {
      attempts++;
      await gate;
      return HttpResponse.error();
    }),
  );
  const first = await renderWithApp(<DraftsOrHome />);
  const field = await screen.findByRole("textbox");
  fireEvent.change(field, { target: { value: "Старая" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(attempts).toBe(1));
  expect(readQuickDrafts()[0]).toMatchObject({ text: "Старая", delivery: "queued" });
  expect(field).toHaveAttribute("readonly");
  await waitFor(() => expect(document.querySelector(".field-row__wheel")).toBeInTheDocument());
  await drainOutbox(first.client, captureScope(session));
  expect(attempts).toBe(1);
  first.unmount();
  const next = await renderWithApp(<DraftsOrHome />);
  const fresh = await screen.findByRole("textbox");
  expect(fresh).toHaveValue("");
  fireEvent.change(fresh, { target: { value: "Новая" } });
  release();
  await screen.findByText("Ждёт связи: 1");
  next.unmount();
  await renderWithApp(<DraftsOrHome />);
  expect(await screen.findByRole("textbox")).toHaveValue("Новая");
});

test("a retry after a lost response reuses the delivery key and the base keeps one copy", async () => {
  deviceHandlers();
  const keys: string[] = [];
  let lose = true;
  let first: unknown = null;
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { client_key?: string };
      keys.push(body.client_key ?? "");
      if (lose) {
        lose = false;
        db.submits += 1;
        first = body;
        return HttpResponse.error();
      }
      return HttpResponse.json({
        changeset_id: "c",
        complete: true,
        records: [{ ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000ff", label: "x" }],
        queued: [],
        report: {},
        replayed: true,
      });
    }),
  );
  const text = "Одна мысль\n\n  второй абзац  ";
  const { client } = await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await screen.findByText("Ждёт связи: 1");
  expect(field).toHaveValue("");
  fireEvent.change(field, { target: { value: "Следующая мысль" } });
  await act(() => drainOutbox(client, captureScope(session)));
  expect(field).toHaveValue("Следующая мысль");
  expect(readQuickDrafts().map((d) => d.text)).toEqual(["Следующая мысль"]);
  expect(first).not.toBeNull();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  const id = puts[0]?.id;
  expect(keys[0]).toBe(`draft:${id}:${sha16(text)}`);
  expect(puts[0]?.typing).toBeUndefined();
  await waitFor(() => expect(deletes).toContain(id));
});

test("replay waits for both the people list and link lookup before sending typed names", async () => {
  const [first] = db.records;
  if (!first) throw new Error("no sample records");
  const gleb = "atm:0193b7c2-5e1a-7d40-9f2e-000000000a01";
  db.records.push({ ...first, kind_or_class: "person", ref: gleb, label: "Глеб", about: [], tags: [] });
  const dew = db.records.find((r) => r.label === "Точка росы")?.ref;
  const sent: unknown[] = [];
  let people = false;
  let online = false;
  server.use(
    http.get("/api/v1/records", ({ request }) => {
      if (!people && new URL(request.url).searchParams.has("kind")) return HttpResponse.error();
    }),
    http.get("/api/v1/suggest", () => {
      if (!online) return HttpResponse.error();
    }),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(await request.clone().json());
      if (!online) return HttpResponse.error();
    }),
  );
  const { client } = await renderWithApp(<DraftsOrHome />);
  const field = await screen.findByRole("textbox");
  fireEvent.change(field, { target: { value: "@Глеб про [[Точка росы]]" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Ждёт связи: 1");
  expect(readQuickDrafts()[0]?.outbox?.found).toBeUndefined();
  people = true;
  await act(() => drainOutbox(client, captureScope(session)));
  expect(readQuickDrafts()[0]?.delivery).toBe("queued");
  expect(readQuickDrafts()[0]?.outbox?.found).toBeUndefined();
  expect(sent).toHaveLength(0);
  online = true;
  await act(() => drainOutbox(client, captureScope(session)));
  expect(sent).toMatchObject([
    { proposals: [{ payload: { about: [gleb] } }], links: [{ rel: "see_also", src: "@n0", dst: dew }] },
  ]);
  expect(readQuickDrafts()).toHaveLength(0);
});

test("replay looks up a typed tag again after losing the spelling lookup", async () => {
  const sent: unknown[] = [];
  let online = false;
  server.use(
    http.get("/api/v1/tags", () =>
      online ? HttpResponse.json([{ tag: "Работа", count: 1 }]) : HttpResponse.error(),
    ),
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push(await request.clone().json());
      if (!online) return HttpResponse.error();
    }),
  );
  const { client } = await renderWithApp(<DraftsOrHome />);
  const field = await screen.findByRole("textbox");
  fireEvent.change(field, { target: { value: "План #работа на завтра" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Ждёт связи: 1");
  expect(readQuickDrafts()[0]?.outbox?.found).toBeUndefined();
  await act(() => drainOutbox(client, captureScope(session)));
  expect(readQuickDrafts()[0]?.delivery).toBe("queued");
  expect(sent).toHaveLength(0);
  online = true;
  await act(() => drainOutbox(client, captureScope(session)));
  expect(sent).toMatchObject([{ proposals: [{ payload: { tags: ["Работа"] } }] }]);
  expect(readQuickDrafts()).toHaveLength(0);
});

test("the copy of a saved thought names the same records as its submission", async () => {
  deviceHandlers();
  const sent: { proposals: { payload: { about?: string[] } }[]; links: { dst: string }[] }[] = [];
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent.push((await request.json()) as (typeof sent)[number]);
      return HttpResponse.error();
    }),
  );
  const [first] = db.records;
  if (!first) throw new Error("no sample records");
  const person = { ...first, kind_or_class: "person", about: [], tags: [] };
  const gleb = "atm:0193b7c2-5e1a-7d40-9f2e-000000000a01";
  const anna = "atm:0193b7c2-5e1a-7d40-9f2e-000000000a02";
  db.records.push({ ...person, ref: gleb, label: "Глеб" }, { ...person, ref: anna, label: "Анна" });
  const dew = db.records.find((r) => r.label === "Точка росы")?.ref;
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "@Глеб и @Анна про [[Точка росы]]" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await screen.findByText("Ждёт связи: 1");
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ about: gleb, also: [anna], links: [dew] });
  expect(puts[0]?.typing).toBeUndefined();
  expect(sent[0]?.proposals[0]?.payload.about).toEqual([gleb, anna]);
  expect(sent[0]?.links).toEqual([{ rel: "see_also", src: "@n0", dst: dew }]);
});

test.each([
  { status: 422, code: "check_rejected", message: "Отклонено проверкой." },
  { status: 500, code: "internal", message: "Внутренняя ошибка службы." },
  { status: 507, code: "quota_exceeded", message: "Место под подборки и загрузки исчерпано." },
])("a $status refusal keeps the thought editable on the device", async ({ status, code, message }) => {
  deviceHandlers();
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Rejected", code, status },
        { status, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Не прошла проверку" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(puts.map((p) => p.typing)).toEqual([undefined, true]));
  expect(field).toHaveValue("Не прошла проверку");
  expect(screen.getByText(message)).toBeVisible();
  expect(readQuickDrafts()[0]?.delivery).toBeUndefined();
});

test("two quick captures are two device drafts with their own IDs", async () => {
  deviceHandlers();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Первая" } });
  await waitFor(() => expect(puts).toHaveLength(1));
  fireEvent.keyDown(field, { code: "KeyN", ctrlKey: true });
  await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("textbox")).toHaveValue(""));
  fireEvent.change(within(screen.getByRole("dialog")).getByRole("textbox"), { target: { value: "Вторая" } });
  await waitFor(() => expect(puts).toHaveLength(2));
  expect(new Set(puts.map((p) => p.id)).size).toBe(2);
  expect(puts.map((p) => p.text)).toEqual(["Первая", "Вторая"]);
});

test("a private span never reaches the device and turning private forgets the earlier copy", async () => {
  deviceHandlers();
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Открыто" } });
  await waitFor(() => expect(puts).toHaveLength(1));
  fireEvent.change(field, { target: { value: "Открыто <private>тайна</private>" } });
  await waitFor(() => expect(deletes).toEqual([puts[0]?.id]));
  await new Promise((r) => setTimeout(r, 400));
  expect(puts).toHaveLength(1);
  expect(puts.some((p) => p.text.includes("тайна"))).toBe(false);
});

test("clearing the text while the first device write is running still forgets the device copy", async () => {
  let release!: () => void;
  deviceHandlers(() => new Promise<Response>((done) => (release = () => done(ok()))));
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Передумал" } });
  await waitFor(() => expect(puts).toHaveLength(1));
  fireEvent.change(field, { target: { value: "" } });
  release();
  await waitFor(() => expect(deletes).toEqual([puts[0]?.id]));
});

test("a held draft of this vault is offered for recovery as a new draft and its held copy goes after the base confirms", async () => {
  const heldId = "9".repeat(32);
  const token = `held/${heldId}.0000abcd.json`;
  const removed: string[] = [];
  deviceHandlers();
  server.use(
    http.get("/api/v1/drafts", () =>
      HttpResponse.json({
        drafts: [
          {
            v: 1,
            id: heldId,
            text: "Сохранённый при конфликте ключа",
            slot: "ru",
            about: null,
            updated: "2026-12-04T00:00:00.000Z",
            file: token,
            state: "conflict",
            held: { reason: "conflict" },
          },
          {
            v: 1,
            id: "8".repeat(32),
            slot: "ru",
            updated: null,
            file: `${"8".repeat(32)}.json`,
            state: "private",
          },
        ],
      }),
    ),
    http.delete(`/api/v1/drafts/${heldId}`, ({ request }) => {
      removed.push(new URL(request.url).searchParams.get("file") ?? "");
      return new HttpResponse(null, { status: 204 });
    }),
  );
  // the held thought is in the drafts list; it continues in the home capture field as a new draft
  const { field } = await continueFromList("Сохранённый при конфликте ключа");
  expect(field).toHaveValue("Сохранённый при конфликте ключа");
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(removed).toEqual([token]));
  expect(puts.every((p) => p.id !== heldId)).toBe(true);
});

test("a window out of date is said under the field, with «Обновить» alone; the text stays", async () => {
  deviceHandlers(() => problem(403, "session_old"));
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  await renderWithApp(<DraftsOrHome />);
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Не потерять" } });
  const line = await screen.findByText("Окно устарело.");
  const buttons = within(line).getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual(["Обновить"]);
  expect(readQuickDrafts()[0]?.text).toBe("Не потерять");
});
