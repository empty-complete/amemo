import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../../test/render";
import type { Bib } from "../../write/card";
import CardRows from "./CardRows";

const document_ = (bib: Bib, en?: Bib) => ({
  kind: "document",
  label: { ru: "Нагрузки и воздействия" },
  bib,
  ...(en ? { bib_en: en } : {}),
});
const rows = () =>
  [...document.querySelectorAll(".facts__row")].map((x) => [...x.children].map((y) => y.textContent));
const STANDARD: Bib = {
  type: "standard",
  title: "Нагрузки и воздействия",
  number: "СП 20.13330.2016",
  issued: { "date-parts": [[2016]] },
  language: "ru",
  "citation-key": "sp20-2016",
};

test("the filled fields are read in the order of the type; the language, the Latin form and the label by a press", async () => {
  await renderWithApp(<CardRows payload={document_(STANDARD, { title: "Loads and actions" })} />);
  const more = await screen.findByRole("button", { name: "Ещё 3" });
  const seen = [
    ["Тип", "Стандарт"],
    ["Обозначение", "СП 20.13330.2016"],
    ["Год", "2016"],
  ];
  expect(rows()).toEqual(seen);
  await userEvent.click(more);
  // the language by its name, not by its code
  expect(rows()).toEqual([
    ...seen,
    ["Язык", "Русский"],
    ["Метка", "sp20-2016"],
    ["Название латиницей", "Loads and actions"],
  ]);
});

test("a retracted work says so first, and its DOI opens it", async () => {
  const bib: Bib = { type: "article-journal", title: "Ветер", status: "retracted", DOI: "10.1234/wind" };
  await renderWithApp(<CardRows payload={document_(bib)} />);
  const link = await screen.findByRole("link", { name: "10.1234/wind" });
  expect(link).toHaveAttribute("href", "https://doi.org/10.1234/wind");
  expect(rows().slice(0, 2)).toEqual([
    ["Тип", "Статья"],
    ["Статус", "Отозвана"],
  ]);
});

test("an older version is compared row by row, a seldom field too", async () => {
  const now: Bib = { ...STANDARD, issued: { "date-parts": [[2017]] }, language: "en" };
  await renderWithApp(<CardRows payload={document_(now)} base={document_(STANDARD)} />);
  await screen.findByText("2017", { selector: "ins" });
  expect(screen.getByText("2016", { selector: "del" })).toBeInTheDocument();
  expect(rows().map(([name]) => name)).toEqual(["Тип", "Обозначение", "Год", "Язык"]);
});
