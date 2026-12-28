// Kinds of one name share their counts and codes. An old link keeps its choices.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { FilterField } from "./FilterField";
import { FILTERS, type FilterValue, listStart, periodStart } from "./useFilterOptions";

const field = () => screen.getByRole("combobox", { name: "Фильтры" });
const chips = () => [...document.querySelectorAll(".chipfield__text")].map((c) => c.textContent);

type Given = Partial<Parameters<typeof FilterField>[0]> & { start?: FilterValue };
function Screen({ start = {}, seen, ...rest }: Given & { seen: (v: FilterValue) => void }) {
  const [value, setValue] = useState(start);
  return (
    <FilterField
      fields={FILTERS}
      value={value}
      onChange={(v) => {
        seen(v);
        setValue(v);
      }}
      {...rest}
    />
  );
}
function serve(given: Given) {
  const seen = vi.fn();
  return { seen, shown: renderWithApp(<Screen {...given} seen={seen} />) };
}

function kinds() {
  const all = [
    { code: "artifact", label: { ru: "изделие" }, pack: "core" },
    { code: "part", label: { ru: "изделие" }, pack: "meteo" },
    { code: "norm", label: { ru: "норма" }, pack: "meteo" },
  ];
  const items = ["artifact", "part"].map((id) => ({ id, n: id === "artifact" ? 5 : 2 }));
  server.use(
    http.get("*/api/v1/vocab/kind", () => HttpResponse.json(all.map((k) => ({ ...k, family: "object" })))),
    http.get("*/api/v1/records/counts", () => HttpResponse.json({ kind: { items, more: false } })),
  );
}

test("two kinds named «изделие» are one line that gives both codes; an empty kind waits for typing", async () => {
  kinds();
  const user = userEvent.setup();
  const { seen, shown } = serve({ fields: ["kind", "status"] });
  await shown;
  expect(field()).toHaveAttribute("placeholder", "Вид, статус…");
  await user.click(field());
  // the numbers of both kinds together
  const line = await screen.findByRole("option", { name: /^Изделие\s*7$/ });
  expect(line.querySelector(".crymenu__name")).toHaveAttribute("data-tip", "Изделие: основной набор, meteo");
  expect(screen.queryByRole("option", { name: /Норма/ })).toBeNull();
  await user.click(line);
  expect(seen).toHaveBeenLastCalledWith({ kind: ["artifact", "part"] });
  await user.keyboard("норма{Enter}чернов{Enter}");
  expect(seen).toHaveBeenLastCalledWith({ kind: ["artifact", "part", "norm"], status: ["draft"] });
  expect(chips()).toEqual(["Изделие", "Норма", "Черновик"]);
});

test("an old link with one of the two codes shows the chip and stays as it is", async () => {
  kinds();
  const user = userEvent.setup();
  const start: FilterValue = { kind: ["part"], tag: ["зима"] };
  const { seen, shown } = serve({ fields: ["kind", "tag"], start });
  await shown;
  await waitFor(() => expect(chips()).toEqual(["Изделие", "#зима"]));
  await user.click(screen.getByRole("button", { name: /^Убрать #зима/ }));
  expect(seen).toHaveBeenLastCalledWith({ kind: ["part"], tag: [] });
});

test("project names and numbers come together when the picker opens", async () => {
  const asked: string[] = [];
  const id = "atm:0193a000-0000-7000-8000-000000000002";
  const items = [{ id, name: "Старая станция", n: 4 }];
  server.use(
    http.get("*/api/v1/records/counts", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("by") ?? "");
      return HttpResponse.json({ project: { items, more: false } });
    }),
  );
  const user = userEvent.setup();
  const { seen, shown } = serve({ fields: ["project"] });
  await shown;
  expect(asked).toEqual([]);
  await user.click(field());
  const station = await screen.findByRole("option", { name: /^Старая станция\s*4$/ });
  expect(asked).toEqual(["project"]);
  await user.click(station);
  expect(seen).toHaveBeenLastCalledWith({ project: [id] });
  expect(chips()).toEqual(["Проект: Старая станция"]);
});

test("typing in the shared picker searches only groups with more values", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  const start = { project: ["atm:west"] };
  server.use(
    http.get("*/api/v1/records/counts", ({ request }) => {
      const params = new URL(request.url).searchParams;
      calls.push(`${params.get("by")} ${params.get("q")}`);
      const tag = { items: [{ id: "зима", n: 3 }], more: false };
      if (params.has("q")) {
        const items = [{ id: "atm:north", name: "Исток", n: 1 }];
        return HttpResponse.json({ project: { items, more: false } });
      }
      const items = [{ id: "atm:south", name: "Юг", n: 1 }];
      return HttpResponse.json({ tag, project: { items, more: true } });
    }),
    http.get("*/api/v1/records/:ref", () =>
      HttpResponse.json({ ...Object.values(db.views)[0], payload: { label: { ru: "Запад" } } }),
    ),
  );
  await serve({ fields: ["project", "tag"], start }).shown;
  await waitFor(() => expect(chips()).toEqual(["Проект: Запад"]));
  await user.click(field());
  await screen.findByRole("option", { name: /Юг/ });
  await user.paste("исток");
  expect(await screen.findByRole("option", { name: /Исток/ })).toBeVisible();
  expect(chips()).toEqual(["Проект: Запад"]);
  expect(calls).toEqual(["tag,project null", "project исток"]);
});

test("the authors are «Я», «Агенты», «Каталист», «Другие»; one period or a day of one's own", async () => {
  const user = userEvent.setup();
  const { seen, shown } = serve({ fields: ["author", "period"], authors: { others: 0 } });
  await shown;
  await user.click(field());
  const names = screen.getAllByRole("option").map((o) => o.querySelector(".crymenu__name")?.textContent);
  expect(names.slice(0, 4)).toEqual(["Я", "Агенты", "Каталист", "Другие"]);
  const others = screen.getByText("Другие", { selector: ".crymenu__name" });
  expect(others).toHaveAttribute("data-tip", "Другие люди и неизвестный автор");
  expect(others).toHaveAttribute("data-quiet");
  await user.click(screen.getByRole("option", { name: "Агенты" }));
  await user.click(screen.getByRole("option", { name: "За неделю" }));
  await user.click(screen.getByRole("option", { name: "За год" }));
  expect(seen).toHaveBeenLastCalledWith({ author: ["agents"], period: ["year"] });
  await user.click(screen.getByRole("option", { name: "С даты…" }));
  const day = screen.getByLabelText("С даты");
  await waitFor(() => expect(day).toHaveFocus());
  await user.type(day, "2026-12-01{Enter}");
  expect(seen).toHaveBeenLastCalledWith({ author: ["agents"], period: ["2026-12-01"] });
  expect(seen).toHaveBeenCalledTimes(4);
  expect(chips()).toEqual(["Агенты", expect.stringMatching(/^С 1 дек/)]);
  expect(screen.queryByLabelText("С даты")).toBeNull();
  expect(field()).toHaveFocus();
});

test("a source that does not answer leaves the other groups and offers «Повторить»", async () => {
  let down = true;
  const tag = { items: [{ id: "зима", n: 3 }], more: false };
  server.use(
    http.get("*/api/v1/records/counts", () => (down ? HttpResponse.error() : HttpResponse.json({ tag }))),
  );
  const user = userEvent.setup();
  await serve({ fields: ["tag", "status"] }).shown;
  await user.click(field());
  const again = await screen.findByRole("option", { name: /Повторить/ });
  expect(screen.getByRole("option", { name: "Черновик" })).toBeInTheDocument();
  down = false;
  await user.click(again);
  expect(await screen.findByRole("option", { name: /#зима/ })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /Повторить/ })).toBeNull();
});

test("a period starts at the local midnight; a month before the 31st ends with its own last day", () => {
  const now = new Date(2027, 2, 31, 15, 40);
  expect(periodStart("today", now)).toEqual(new Date(2027, 2, 31));
  expect(periodStart("week", now)).toEqual(new Date(2027, 2, 24));
  expect(periodStart("month", now)).toEqual(new Date(2027, 1, 28));
  expect(listStart("year", now)).toEqual(new Date(2027, 0, 1));
  expect(periodStart("year", now)).toEqual(new Date(2026, 2, 31));
  expect(periodStart("2026-12-01", now)).toEqual(new Date(2026, 11, 1));
  expect(periodStart("when", now)).toBeNull();
});
