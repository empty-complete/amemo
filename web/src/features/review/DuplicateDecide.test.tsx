// The decision bar of a pair: no text under the buttons; what a button does is only in its tooltip.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DuplicateDecide } from "./DuplicateDecide";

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
  await renderWithApp(<DuplicateDecide itemId="019a0000-0000-7000-8000-0000000000d1" onSkip={() => {}} onDone={() => {}} />);
  const merge = await screen.findByRole("button", { name: /Объединить/ });
  await screen.findByRole("button", { name: /Это разные/ });
  expect(screen.queryByText("Можно отменить.")).toBeNull();
  expect(screen.queryByText(/останется в очереди/)).toBeNull();
  for (let i = 0; i < 5 && document.activeElement !== merge; i++) await user.tab();
  expect(merge).toHaveFocus();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Можно отменить.");
});
