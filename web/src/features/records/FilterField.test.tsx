// The picker of the lists over the mock service: kinds of one name are one choice with both codes, projects
// come from the service page by page, the period counts from the local midnight, and what an old link holds
// is not changed.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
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

const form = { family: "object", form: [], body: "wanted", widgets: [], editable: false, target: "atom" };
const kind = (code: string, ru: string, pack: string, records: number) => ({
  ...form,
  code,
  label: { ru },
  pack,
  records,
});
function kinds() {
  const all = [kind("artifact", "изделие", "core", 5), kind("part", "изделие", "meteo", 2)];
  all.push(kind("norm", "норма", "meteo", 0));
  server.use(
    http.get("*/api/v1/vocab/kind", () =>
      HttpResponse.json(all.map(({ code, label, pack }) => ({ code, label, pack, family: "object" }))),
    ),
    http.get("*/api/v1/templates", () => HttpResponse.json(all)),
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
  expect(screen.getByTitle("Изделие: основной набор, meteo")).toBeInTheDocument();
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

test("projects are all projects of the service, page by page", async () => {
  const asked: string[] = [];
  const project = (n: number) => ({
    ref: `atm:0193a000-0000-7000-8000-${String(n).padStart(12, "0")}`,
    target: "atom",
    label: n === 1 ? "Кампус" : "Старая станция",
    kind_or_class: "project",
    status: "verified",
    recorded_at: "2026-12-01T10:00:00Z",
    agent: "person:anna",
  });
  server.use(
    http.get("*/api/v1/records", ({ request }) => {
      const query = new URL(request.url).searchParams;
      asked.push(`${query.get("kind")} ${query.get("cursor") ?? "first"}`);
      return HttpResponse.json(
        query.get("cursor")
          ? { items: [project(2)], total: 2, next_cursor: null }
          : { items: [project(1)], total: 2, next_cursor: "2" },
      );
    }),
  );
  const user = userEvent.setup();
  const { seen, shown } = serve({ fields: ["project"] });
  await shown;
  // nothing is asked for a list that nobody has opened
  expect(asked).toEqual([]);
  await user.click(field());
  await user.click(await screen.findByRole("option", { name: "Старая станция" }));
  expect(asked).toEqual(["project first", "project 2"]);
  expect(seen).toHaveBeenLastCalledWith({ project: [project(2).ref] });
  expect(chips()).toEqual(["Проект: Старая станция"]);
});

test("the authors are «Я», «Агенты», «Каталист», «Другие»; one period or a day of one's own", async () => {
  const user = userEvent.setup();
  const { seen, shown } = serve({ fields: ["author", "period"], authors: { others: 0 } });
  await shown;
  await user.click(field());
  const names = screen.getAllByRole("option").map((o) => o.querySelector(".crymenu__name")?.textContent);
  expect(names.slice(0, 4)).toEqual(["Я", "Агенты", "Каталист", "Другие"]);
  expect(screen.getByTitle("Другие люди и неизвестный автор")).toHaveAttribute("data-quiet");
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
  server.use(
    http.get("*/api/v1/tags", () =>
      down ? HttpResponse.error() : HttpResponse.json([{ tag: "зима", count: 3 }]),
    ),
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
