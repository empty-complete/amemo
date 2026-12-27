import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DuplicateDecide } from "./DuplicateDecide";

const ITEM = "0193b7c2-5e1a-7d40-9f2e-0000000000e1";
const OLDER = "atm:019a0000-0000-7000-8000-000000000001";
const NEWER = "atm:019a0000-0000-7000-8000-000000000002";
const card = (ref: string, note: string) => ({
  ref,
  target: "atom",
  revision: 1,
  payload: {
    kind: "document",
    label: { ru: "СП 20.13330.2016" },
    bib: { type: "standard", number: "СП 20.13330.2016", note },
  },
  status: "draft",
  review_state: "none",
  recorded_at: "2026-12-20T10:00:00Z",
  agent: "person:ann",
  sources: [],
  open_items: [],
});

test("«Другая редакция» refused for other values opens the choice window and sends the choice", async () => {
  const user = userEvent.setup();
  const sent: Record<string, unknown>[] = [];
  const done = vi.fn();
  server.use(
    http.get(`/api/v1/review/items/${ITEM}`, () =>
      HttpResponse.json({
        item: {
          id: ITEM,
          ref: NEWER,
          reason: "duplicate",
          state: "queued",
          created_at: "2026-12-20T10:00:00Z",
        },
        record: card(NEWER, "Изменения 1-6 учтены"),
        pair: {
          other: card(OLDER, "Действует с 2017 года"),
          rule: "same_name",
          same: ["label"],
          differs: [],
        },
      }),
    ),
    http.get("/api/v1/merges/preview", () =>
      HttpResponse.json({
        survivor: OLDER,
        retired: NEWER,
        revision: 1,
        body: { kind: "document", label: { ru: "СП 20.13330.2016" } },
        same: [],
        differs: ["bib"],
        conflicts: [
          { field: "bib.note", survivor: "Действует с 2017 года", retired: "Изменения 1-6 учтены" },
        ],
      }),
    ),
    http.post("/api/v1/duplicates/distinct", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      if (!body.choices)
        return HttpResponse.json(
          { type: "about:blank", title: "choose", status: 409, code: "merge_choice_required" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({ a: OLDER, b: NEWER, reason: "another edition" }, { status: 201 });
    }),
  );
  await renderWithApp(<DuplicateDecide itemId={ITEM} onSkip={() => {}} onDone={done} />);
  await user.click(await screen.findByRole("button", { name: "Другая редакция" }, { timeout: 10_000 }));
  const dialog = await screen.findByRole("dialog", {}, { timeout: 10_000 });
  await user.click(await within(dialog).findByText("Изменения 1-6 учтены", {}, { timeout: 10_000 }));
  await user.click(screen.getAllByRole("button", { name: "Другая редакция" }).at(-1) as HTMLElement);
  await waitFor(() => expect(done).toHaveBeenCalledWith("Две редакции одной работы."), {
    timeout: 10_000,
  });
  // the card the window showed as staying goes along: the server orders the pair otherwise (read-9 live-screens-2)
  expect(sent.at(-1)).toMatchObject({
    answer: "edition",
    choices: { "bib.note": "retired" },
    survivor: OLDER,
  });
  expect(dialog).not.toBeInTheDocument();
}, 40_000);

// The decision bar of a pair: no text under the buttons; what a button does is only in its tooltip.
const view = (ref: string) => ({
  ref,
  target: "atom",
  revision: 1,
  payload: { kind: "person", label: { ru: "Пальчиковский В.В." } },
  status: "auto_verified",
  review_state: "none",
  recorded_at: "2026-11-15T10:00:00Z",
  agent: "person:owner",
  sources: [],
  open_items: [],
});

test("под кнопками пары нет текста; «Объединить» объясняет подсказка", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/v1/review/items/:id", () =>
      HttpResponse.json({
        item: {
          id: "019a0000-0000-7000-8000-0000000000d1",
          reason: "duplicate",
          state: "queued",
          ref: "atm:b",
          created_at: "2026-11-15T10:00:00Z",
        },
        record: view("atm:b"),
        pair: { other: view("atm:a"), rule: "same_name", same: [], differs: [], proposal: null },
      }),
    ),
  );
  await renderWithApp(
    <DuplicateDecide itemId="019a0000-0000-7000-8000-0000000000d1" onSkip={() => {}} onDone={() => {}} />,
  );
  const merge = await screen.findByRole("button", { name: /Объединить/ });
  await screen.findByRole("button", { name: /Это разные/ });
  expect(screen.queryByText("Можно отменить.")).toBeNull();
  expect(screen.queryByText(/останется в очереди/)).toBeNull();
  for (let i = 0; i < 5 && document.activeElement !== merge; i++) await user.tab();
  expect(merge).toHaveFocus();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Можно отменить.");
});
