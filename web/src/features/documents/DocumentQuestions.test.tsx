import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import views from "../../mocks/fixtures/records-b.json";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { takeCorrection, takeOwn } from "../record/arrival";
import { flushAll, resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import DocumentQuestions from "./DocumentQuestions";

const a = "0193b7c2-5e1a-7d40-9f2e-000000000001";
const b = "0193b7c2-5e1a-7d40-9f2e-000000000002";
const view = views["atm:0193b7c2-5e1a-7d40-9f2e-00000000000b"];
const item = {
  id: a,
  ref: `atm:${a}`,
  kind_or_class: "document",
  label: "Расчёт",
  reason: "duplicate",
  state: "queued",
  created_at: view.recorded_at,
};
const queue = (items: (typeof item)[]) =>
  HttpResponse.json({
    items,
    next_cursor: null,
    counts: { total: items.length, person: items.length, model: 0 },
    facets: { docs: [], about: [] },
  });
const record = { ...view, ref: item.ref, revision: 2 };
const pair = {
  other: { ...view, ref: `atm:${b}` },
  rule: "same_name",
  same: [],
  differs: [],
};
const card = (id: string, label: string, records: number) =>
  HttpResponse.json({
    id,
    card: id,
    revision: b,
    label,
    records,
    files: [],
    type: "book",
    status: "checked",
    bib: id === a ? { author: [{ family: "Ветров" }] } : {},
    bib_by: {},
    bib_en: null,
    proposals: 0,
  });

afterEach(() => resetQueue());

test("the card with more records stays by default and the title receives focus after a choice", async () => {
  const user = userEvent.setup();
  const answers: unknown[] = [];
  const merge = { survivor: item.ref, retired: pair.other.ref, revision: 1 };
  server.use(
    http.get("*/api/v1/review/queue", () => queue([{ ...item, kind_or_class: "note" }, item])),
    http.get("*/api/v1/review/items/:id", () => HttpResponse.json({ item, record, pair })),
    http.get("*/api/v1/documents/:id", ({ params }) => (params.id === a ? card(a, "A", 1) : card(b, "B", 7))),
    http.get("*/api/v1/merges/preview", () =>
      HttpResponse.json({ ...merge, body: {}, same: [], differs: [], conflicts: [] }),
    ),
    http.post("*/api/v1/merges", async ({ request }) => {
      answers.push(await request.json());
      return HttpResponse.json({ ...merge, id: b, changeset_id: a, moved: [], auto: false }, { status: 201 });
    }),
  );
  await renderWithApp(
    <>
      <DocumentQuestions kind="duplicates" close={() => {}} />
      <UndoToasts />
    </>,
  );
  const radios = await screen.findAllByRole("radio");
  expect(screen.getAllByText("Оставить эту")).toHaveLength(2);
  expect(radios[0]).toHaveAccessibleName("Оставить эту · A");
  expect(screen.queryByText(/1 из 1/)).toBeNull();
  expect(screen.queryByRole("rowheader", { name: "Год" })).toBeNull();
  expect(screen.getByText("Ветров").closest("tr")).toHaveTextContent("—");
  expect(screen.getAllByRole("rowheader")).toHaveLength(3);
  expect(radios[1]).toBeChecked();
  if (!radios[0]) throw new Error("Missing first card");
  await user.click(radios[0]);
  expect(radios[0]).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Объединить" }));
  await waitFor(() => expect(screen.getByText("Повторов больше нет")).toHaveFocus());
  expect(screen.getByText("Объединено")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Готово" })).toHaveClass("button--outline");
  expect(answers).toEqual([{ survivor: item.ref, retired: `atm:${b}`, choices: {}, review_item: item.id }]);
});

test("a missing card does not block the next pair", async () => {
  const c = "0193b7c2-5e1a-7d40-9f2e-000000000003";
  server.use(
    http.get("*/api/v1/review/queue", () => queue([item, { ...item, id: c, ref: `atm:${c}` }])),
    http.get("*/api/v1/review/items/:id", () => HttpResponse.json({ item, record, pair })),
    http.get("*/api/v1/documents/:id", ({ params }) =>
      params.id === a ? problem(404, "Gone", "", "not_found") : card(String(params.id), String(params.id), 0),
    ),
    http.post("*/api/v1/duplicates/distinct", async ({ request }) =>
      HttpResponse.json({ ...((await request.json()) as object), reason: "" }, { status: 201 }),
    ),
  );
  await renderWithApp(
    <>
      <DocumentQuestions kind="duplicates" close={() => {}} />
      <UndoToasts />
    </>,
  );
  expect(await screen.findByText(c)).toBeInTheDocument();
  expect(screen.getByText("2 из 2")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Объединить" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Оставить обе" }));
  expect(await screen.findByText("Остались обе")).toBeInTheDocument();
});

function Closable() {
  const [open, setOpen] = useState(true);
  return (
    <>
      {open && <DocumentQuestions kind="changed" close={() => setOpen(false)} />}
      <UndoToasts />
    </>
  );
}

function changedQuestion(closable = false) {
  const change = { ...item, reason: "source_changed" };
  const payload = { label: { ru: "Доля 1/13" }, sources: [{ object: b, quote: "1/13" }] };
  const quote = { position: 0, object: b, quote: "1/13", anchor: "1/15", version: 3, page: 5, digest: null };
  server.use(
    http.get("*/api/v1/review/queue", () => queue([change])),
    http.get("*/api/v1/review/items/:id", () =>
      HttpResponse.json({ item: change, record: { ...record, payload }, changed_quotes: [quote] }),
    ),
  );
  return renderWithApp(closable ? <Closable /> : <DocumentQuestions kind="changed" close={() => {}} />);
}

test("a correction can be taken back until sent and only the service answer confirms it", async () => {
  const writes: unknown[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      writes.push(await request.json());
      return HttpResponse.json({ changeset_id: a, records: [], queued: [], report: {}, complete: true });
    }),
  );
  await changedQuestion();
  expect(await screen.findByText(/1\/13.*1\/15/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /5/ }).getAttribute("href")).toContain("#page=5");
  const correct = () => userEvent.click(screen.getByRole("button", { name: "Исправить по файлу" }));
  await correct();
  expect(writes).toHaveLength(0);
  expect(screen.queryByText("Исправлена по файлу")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Вернуть" }));
  expect(writes).toHaveLength(0);
  await correct();
  act(flushAll);
  expect(await screen.findByText("Исправлена по файлу")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    proposals: [
      {
        base_revision: 2,
        payload: { label: { ru: "Доля 1/15" }, sources: [{ object: b, quote: "1/15", object_version: 3 }] },
      },
    ],
  });
});

test("a refusal opens the record with the corrected quote", async () => {
  server.use(http.post("*/api/v1/submit", () => problem(422, "Rejected", "", "check_rejected")));
  const { router } = await changedQuestion();
  await userEvent.click(await screen.findByRole("button", { name: "Исправить по файлу" }));
  act(flushAll);
  await waitFor(() => expect(router.state.location.pathname).toContain("/atom/"));
  expect(takeOwn(item.ref)).toBe("text");
  expect(takeCorrection(item.ref)).toMatchObject({
    revision: 2,
    sources: [{ object: b, quote: "1/15", object_version: 3 }],
  });
});

test("a refusal after the window closes waits for an explicit press to open the record", async () => {
  server.use(http.post("*/api/v1/submit", () => problem(422, "Rejected", "", "check_rejected")));
  const { router } = await changedQuestion(true);
  const before = router.state.location.pathname;
  await userEvent.click(await screen.findByRole("button", { name: "Исправить по файлу" }));
  await userEvent.click(screen.getByRole("button", { name: "Готово" }));
  act(flushAll);
  const open = await screen.findByRole("button", { name: "Открыть" });
  expect(router.state.location.pathname).toBe(before);
  await userEvent.click(open);
  await waitFor(() => expect(router.state.location.pathname).toContain("/atom/"));
  expect(takeOwn(item.ref)).toBe("text");
  expect(takeCorrection(item.ref)?.sources).toMatchObject([{ quote: "1/15" }]);
});

test.each([
  [409, "review_closed", "Уже решено."],
  [503, "db_unavailable", "База недоступна."],
] as const)("a refused answer shows its reason after closing (%i)", async (status, code, why) => {
  const answers: unknown[] = [];
  server.use(
    http.post("*/api/v1/review/items/:id/resolve", async ({ request }) => {
      answers.push(await request.json());
      return problem(status, "Refused", "", code);
    }),
  );
  await changedQuestion(true);
  const keep = status === 409;
  if (keep) await userEvent.click(await screen.findByRole("button", { name: "Оставить" }));
  else {
    await userEvent.click(await screen.findByRole("button", { name: "Ещё" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Убрать запись" }));
  }
  await userEvent.click(await screen.findByRole("button", { name: "Готово" }));
  act(flushAll);
  expect(await screen.findByRole("alert")).toHaveTextContent(why);
  const outcome = keep ? "confirmed" : "refuted";
  expect(answers).toEqual([{ outcome, shown_files: [{ object: b, version: 3 }] }]);
});
