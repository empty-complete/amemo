import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { ContextChips } from "./ContextChips";
import type { Entry } from "./context";
import "./dialogue-i18n/CatalystTexts";

const atom = "0193b7c2-0000-7000-8000-0000000000a1";
const source: Entry = {
  kind: "source",
  wholeAtom: true,
  title: "Точка росы",
  source: {
    atom,
    revision: "0193b7c2-0000-7000-8000-0000000000b1",
    crystal: "0193b7c2-0000-7000-8000-0000000000c1",
    number: 1,
    field: "body",
    language: "ru",
    start: 0,
    end: 9,
    quote: "Температура",
  },
};
const mention: Entry = { kind: "mention", type: "atom", id: atom, label: "Точка росы" };
const file: Entry = {
  kind: "document",
  object: "0193b7c2-0000-7000-8000-0000000000d1",
  version: 1,
  name: "СП.pdf",
};

test("одна выбранная запись — один чип; без последней записи уходят и чипы её файлов", async () => {
  const user = userEvent.setup();
  const changes: Entry[][] = [];
  await renderWithApp(
    <ContextChips
      visible
      entries={[mention, source, file]}
      change={(next) => changes.push(next)}
      refresh={() => {}}
    />,
  );
  const region = await screen.findByRole("region", { name: "Контекст сообщения" });
  const chips = within(region).getAllByRole("listitem");
  // the mention stands behind its source: «Точка росы» once, and the file
  expect(chips.map((li) => li.textContent)).toEqual([
    expect.stringContaining("Точка росы"),
    expect.stringContaining("СП.pdf"),
  ]);
  expect(within(region).getAllByText("Точка росы")).toHaveLength(1);
  await user.click(within(chips[0] as HTMLElement).getByRole("button", { name: "Убрать" }));
  // the record goes with its mention, and a file is read only through its record
  expect(changes.at(-1)).toEqual([]);
});

test("запись с двумя текстами — один чип: оба видны, закрепляются и убираются вместе", async () => {
  const user = userEvent.setup();
  const decided: Entry = {
    ...source,
    source: { ...source.source, field: "description", quote: "Поставили М12" },
  };
  const changes: Entry[][] = [];
  await renderWithApp(
    <ContextChips
      visible
      entries={[source, decided]}
      change={(next) => changes.push(next)}
      refresh={() => {}}
    />,
  );
  const region = await screen.findByRole("region", { name: "Контекст сообщения" });
  const [chip, ...rest] = within(region).getAllByRole("listitem");
  expect(rest).toEqual([]);
  expect(chip).toHaveTextContent("Температура");
  expect(chip).toHaveTextContent("Поставили М12");
  await user.click(within(chip as HTMLElement).getByRole("button", { name: "Закрепить" }));
  expect(changes.at(-1)).toEqual([
    { ...source, pinned: true },
    { ...decided, pinned: true },
  ]);
  await user.click(within(chip as HTMLElement).getByRole("button", { name: "Убрать" }));
  expect(changes.at(-1)).toEqual([]);
});

test("без записи файл остаётся, пока есть другая запись", async () => {
  const user = userEvent.setup();
  const other: Entry = {
    ...source,
    title: "Магнус",
    source: { ...source.source, atom: atom.replace("a1", "a2") },
  };
  const changes: Entry[][] = [];
  await renderWithApp(
    <ContextChips
      visible
      entries={[source, other, file]}
      change={(next) => changes.push(next)}
      refresh={() => {}}
    />,
  );
  const region = await screen.findByRole("region", { name: "Контекст сообщения" });
  await user.click(
    within(within(region).getAllByRole("listitem")[0] as HTMLElement).getByRole("button", { name: "Убрать" }),
  );
  expect(changes.at(-1)).toEqual([other, file]);
});
