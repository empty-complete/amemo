import { screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { namesThing, SameNameHint } from "./SameNameHint";

const REF = "atm:019a0000-0000-7000-8000-000000000001";
const KINDS = [
  { code: "person", label: { ru: "человек", en: "person" }, family: "object", naming: "person" },
  { code: "note", label: { ru: "заметка", en: "note" }, family: "work", naming: "none" },
];

function serve() {
  const asked: string[] = [];
  server.use(
    http.get("*/api/v1/vocab/kind", () => HttpResponse.json(KINDS)),
    http.get("*/api/v1/duplicates/candidates", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("kind") ?? "");
      return HttpResponse.json({
        items: [{ ref: REF, label: "Пальчиковский В.В.", kind: "person", rule: "same_name" }],
      });
    }),
  );
  return asked;
}

test("вид-вещь: под полем — запись того же вида с тем же названием, её можно открыть", async () => {
  serve();
  server.use(
    http.get("*/api/v1/records/:ref", ({ params }) =>
      HttpResponse.json({
        ref: String(params.ref),
        target: "atom",
        revision: 1,
        payload: { kind: "person", summary_plain: { ru: "Монтажник, участок 3." } },
        status: "verified",
        review_state: "none",
        recorded_at: "2026-12-01T10:00:00Z",
        agent: "person:alex",
        sources: [],
        open_items: [],
      }),
    ),
  );
  await renderWithApp(<SameNameHint kind="person" label="В.В. Пальчиковский" />);
  expect(await screen.findByText("Уже есть")).toBeInTheDocument();
  // вся строка ведёт на запись: название и её первая строка
  const row = screen.getByRole("link", { name: /^Пальчиковский В\.В\./ });
  expect(await within(row).findByText("Монтажник, участок 3.")).toBeInTheDocument();
});

test("заметка вещь не называет — запроса нет и подсказки нет", async () => {
  const asked = serve();
  await renderWithApp(<SameNameHint kind="note" label="Совещание" />);
  await new Promise((r) => setTimeout(r, 450));
  expect(asked).toEqual([]);
  expect(screen.queryByText("Уже есть")).not.toBeInTheDocument();
});

test("вид без naming в словаре — по семье", () => {
  expect(namesThing({ family: "object" })).toBe(true);
  expect(namesThing({ family: "work" })).toBe(false);
  expect(namesThing({ naming: "none", family: "object" })).toBe(false);
  expect(namesThing(undefined)).toBe(false);
});

test("в другом кристалле «Уже есть» ищет там, куда пишется запись", async () => {
  const LAB = "019a0000-0000-7000-8000-0000000000aa";
  const crystals: (string | null)[] = [];
  server.use(
    http.get("*/api/v1/vocab/kind", () => HttpResponse.json(KINDS)),
    http.get("*/api/v1/duplicates/candidates", ({ request }) => {
      crystals.push(new URL(request.url).searchParams.get("crystal"));
      return HttpResponse.json({
        items: [{ ref: REF, label: "Пальчиковский В.В.", kind: "person", rule: "same_name" }],
      });
    }),
  );
  await renderWithApp(<SameNameHint kind="person" label="В.В. Пальчиковский" crystal={LAB} />);
  expect(await screen.findByText("Уже есть")).toBeInTheDocument();
  expect(crystals).toEqual([LAB]);
});
