import { createHash } from "node:crypto";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { TopBar } from "../../app/shell/TopBar";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { continueFromList } from "../../test/drafts";
import { renderWithApp } from "../../test/render";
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
  window.localStorage.clear();
  resetQueue();
});

async function startCapture() {
  await userEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  const sheet = await screen.findByRole("dialog");
  return within(sheet).getByRole("textbox");
}

test("the editor says saved on device only after the durable write answers", async () => {
  let release!: () => void;
  deviceHandlers(() => new Promise<Response>((done) => (release = () => done(ok()))));
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Мысль без сети" } });
  const sheet = screen.getByRole("dialog");
  expect(await within(sheet).findByText("Сохраняется…")).toBeVisible();
  expect(within(sheet).queryByText("Сохранено")).toBeNull();
  await waitFor(() => expect(puts).toHaveLength(1));
  // a text being typed: the service keeps the copy and does not make it a record
  expect(puts[0]).toMatchObject({ text: "Мысль без сети", slot: "ru", about: null, typing: true });
  expect(puts[0]?.id).toMatch(/^[0-9a-f]{32}$/);
  release();
  expect(await within(sheet).findByText("Сохранено")).toBeVisible();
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
  await userEvent.click(
    within(alert.closest("p") as HTMLElement).getByRole("button", {
      name: "Повторить сохранение на устройстве",
    }),
  );
  expect(await within(sheet).findByText("Сохранено")).toBeVisible();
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
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  const sheet = screen.getByRole("dialog");
  const retry = await within(sheet).findByRole("button", { name: "Повторить" });
  await userEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(first).not.toBeNull();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  const id = puts[0]?.id;
  expect(keys[0]).toBe(`draft:${id}:${sha16(text)}`);
  // «Готово» and «Повторить» are decisions: the service may deliver these copies by itself
  expect(puts.map((p) => p.typing)).toEqual([undefined, undefined]);
  await waitFor(() => expect(deletes).toContain(id));
  expect(await screen.findByText("Сохранено в кристалле")).toBeVisible();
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
  // no answer: the service may deliver the copy at its next start, and «Повторить» must be the same batch
  await within(screen.getByRole("dialog")).findByRole("button", { name: "Повторить" });
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ about: gleb, also: [anna], links: [dew] });
  expect(puts[0]?.typing).toBeUndefined();
  expect(sent[0]?.proposals[0]?.payload.about).toEqual([gleb, anna]);
  expect(sent[0]?.links).toEqual([{ rel: "see_also", src: "@n0", dst: dew }]);
});

test("a refused thought is a draft again on the device", async () => {
  deviceHandlers();
  server.use(
    http.post("/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Rejected by the check", code: "check_rejected", status: 422 },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  fireEvent.change(field, { target: { value: "Не прошла проверку" } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(puts.map((p) => p.typing)).toEqual([undefined, true]));
  expect(field).toHaveValue("Не прошла проверку");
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
