import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { takeCorrection, takeOwn } from "../record/arrival";
import DocumentQuestions from "./DocumentQuestions";

const a = "0193b7c2-5e1a-7d40-9f2e-000000000001";
const b = "0193b7c2-5e1a-7d40-9f2e-000000000002";
const item = { id: a, ref: `atm:${a}`, kind_or_class: "document", label: "Расчёт" };

test("the card with more records stays by default and the title receives focus after a choice", async () => {
  const user = userEvent.setup();
  const answers: unknown[] = [];
  server.use(
    http.get("*/api/v1/review/queue", () =>
      HttpResponse.json({ items: [{ ...item, kind_or_class: "note" }, item] }),
    ),
    http.get("*/api/v1/review/items/:id", () =>
      HttpResponse.json({ item, pair: { other: { ref: `atm:${b}` } } }),
    ),
    http.get("*/api/v1/documents/:id", ({ params }) =>
      HttpResponse.json({
        label: params.id === a ? "A" : "B",
        records: params.id === a ? 1 : 7,
        files: [],
        bib: {},
      }),
    ),
    http.get("*/api/v1/merges/preview", () => HttpResponse.json({ conflicts: [] })),
    http.post("*/api/v1/merges", async ({ request }) => {
      answers.push(await request.json());
      return HttpResponse.json({ id: b });
    }),
  );
  await renderWithApp(<DocumentQuestions kind="duplicates" close={() => {}} />);
  const radios = await screen.findAllByRole("radio");
  expect(radios[1]).toBeChecked();
  if (!radios[0]) throw new Error("Missing first card");
  await user.click(radios[0]);
  expect(radios[0]).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Объединить" }));
  expect(await screen.findByText("Повторов больше нет")).toBeInTheDocument();
  expect(screen.getByText("Повторы")).toHaveFocus();
  expect(answers).toEqual([{ survivor: item.ref, retired: `atm:${b}`, choices: {}, review_item: item.id }]);
});

test("a missing card does not block the next pair", async () => {
  const c = "0193b7c2-5e1a-7d40-9f2e-000000000003";
  server.use(
    http.get("*/api/v1/review/queue", () =>
      HttpResponse.json({ items: [item, { ...item, id: c, ref: `atm:${c}` }] }),
    ),
    http.get("*/api/v1/review/items/:id", () =>
      HttpResponse.json({ item, pair: { other: { ref: `atm:${b}` } } }),
    ),
    http.get("*/api/v1/documents/:id", ({ params }) =>
      params.id === a
        ? HttpResponse.json({ code: "not_found" }, { status: 404 })
        : HttpResponse.json({ label: params.id, records: 0, files: [], bib: {} }),
    ),
  );
  await renderWithApp(<DocumentQuestions kind="duplicates" close={() => {}} />);
  expect(await screen.findByText(c)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Объединить" })).toBeEnabled();
});

test("the changed text is shown alongside the record and the current file page", async () => {
  const writes: unknown[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      writes.push(await request.json());
      return HttpResponse.json({ records: [] });
    }),
    http.get("*/api/v1/review/queue", () => HttpResponse.json({ items: [item] })),
    http.get("*/api/v1/review/items/:id", () =>
      HttpResponse.json({
        item,
        record: {
          ref: item.ref,
          target: "atom",
          revision: 2,
          payload: { label: { ru: "Доля 1/13" }, sources: [{ object: b, quote: "1/13" }] },
        },
        changed_quotes: [{ position: 0, object: b, quote: "1/13", anchor: "1/15", version: 3, page: 5 }],
      }),
    ),
  );
  await renderWithApp(<DocumentQuestions kind="changed" close={() => {}} />);
  expect(await screen.findByText(/1\/13.*1\/15/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /5/ }).getAttribute("href")).toContain("#page=5");
  await userEvent.click(screen.getByRole("button", { name: "Исправить по файлу" }));
  await waitFor(() => expect(writes).toHaveLength(1));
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
  server.use(
    http.post("*/api/v1/submit", () => HttpResponse.json({ code: "check_rejected" }, { status: 422 })),
    http.get("*/api/v1/review/queue", () => HttpResponse.json({ items: [item] })),
    http.get("*/api/v1/review/items/:id", () =>
      HttpResponse.json({
        item,
        record: {
          ref: item.ref,
          target: "atom",
          revision: 2,
          payload: { label: "0,5", sources: [{ object: b, quote: "0,5" }] },
        },
        changed_quotes: [{ position: 0, object: b, quote: "0,5", anchor: "0,6", version: 3 }],
      }),
    ),
  );
  const { router } = await renderWithApp(<DocumentQuestions kind="changed" close={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Исправить по файлу" }));
  await waitFor(() => expect(router.state.location.pathname).toContain("/atom/"));
  expect(takeOwn(item.ref)).toBe("text");
  expect(takeCorrection(item.ref)).toMatchObject({
    revision: 2,
    sources: [{ object: b, quote: "0,6", object_version: 3 }],
  });
});
