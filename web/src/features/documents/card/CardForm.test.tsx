import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { renderWithApp } from "../../../test/render";
import { choose } from "../../../test/select";
import type { Bib, CardType } from "./bib";
import { CardForm } from "./CardForm";

const TYPES: CardType[] = [
  {
    code: "article",
    csl: "article-journal",
    genre: null,
    name: { ru: "Статья", en: "Article" },
    fields: ["author", "title", "container-title", "issued", "volume", "issue", "page", "DOI"],
  },
  {
    code: "standard",
    csl: "standard",
    genre: null,
    name: { ru: "Стандарт", en: "Standard" },
    fields: [
      "number",
      "title",
      "genre",
      "status",
      "publisher-place",
      "publisher",
      "issued",
      "number-of-pages",
    ],
  },
  {
    code: "thesis",
    csl: "thesis",
    genre: "диссертация",
    name: { ru: "Диссертация", en: "Thesis" },
    fields: ["author", "title", "genre", "publisher", "publisher-place", "issued", "number-of-pages"],
  },
  {
    code: "document",
    csl: "document",
    genre: null,
    name: { ru: "Документ", en: "Document" },
    fields: ["title", "publisher", "issued", "number", "number-of-pages"],
  },
];

const fieldsShown = () =>
  [...document.querySelectorAll(".card-form > .card-form__row[data-field]")].map((e) =>
    e.getAttribute("data-field"),
  );

test("each type shows its own fields at once and the language always; the rest wait under «Ещё поля»", async () => {
  const user = userEvent.setup();
  const bib: Bib = { type: "article-journal", title: "Ветер", language: "ru", ISBN: "978-5-00-000000-0" };
  await renderWithApp(<CardForm bib={bib} types={TYPES} editing />);
  expect(fieldsShown()).toEqual([
    "type",
    "author",
    "title",
    "container-title",
    "issued",
    "volume",
    "issue",
    "page",
    "DOI",
    "language",
    "citation-key",
  ]);
  expect(screen.getByLabelText("Журнал")).toBeInTheDocument();
  expect(screen.queryByLabelText("ISBN")).not.toBeInTheDocument();

  await choose(user, "Тип", "Стандарт");
  expect(screen.getByLabelText("Обозначение")).toBeInTheDocument();
  expect(screen.queryByLabelText("Журнал")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Язык")).toHaveValue("ru");

  await user.click(screen.getByRole("button", { name: "Ещё поля" }));
  expect(screen.getByLabelText("ISBN")).toHaveValue("978-5-00-000000-0");
});

test("names are rows of family and given name; only the touched fields change and an untouched date keeps its parts", async () => {
  const user = userEvent.setup();
  const saved: Bib[] = [];
  const bib: Bib = {
    type: "thesis",
    genre: "диссертация",
    title: "Нагрузки",
    issued: { "date-parts": [[2019, 3]] },
    "number-of-pages": 214,
    language: "ru",
  };
  await renderWithApp(<CardForm bib={bib} types={TYPES} editing onSave={(b) => saved.push(b)} />);
  const authors = screen.getByRole("group", { name: "Авторы" });
  await user.click(within(authors).getByRole("button", { name: "Добавить" }));
  await user.type(within(authors).getByLabelText("Фамилия"), "Иванов ");
  await user.type(within(authors).getByLabelText("Имя"), "Пётр");
  await user.click(within(authors).getByRole("button", { name: "Добавить" }));
  await user.clear(screen.getByLabelText("Название"));
  await user.type(screen.getByLabelText("Название"), "Нагрузки и воздействия");
  await user.clear(screen.getByLabelText("Язык"));
  await user.type(screen.getByLabelText("Язык"), "en");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));

  expect(saved).toEqual([
    {
      type: "thesis",
      genre: "диссертация",
      title: "Нагрузки и воздействия",
      issued: { "date-parts": [[2019, 3]] },
      "number-of-pages": 214,
      language: "en",
      // the empty second row is dropped, the parts are trimmed
      author: [{ family: "Иванов", given: "Пётр" }],
    },
  ]);
});

test("read without «Править»: the values, the type by its word, the cite label under them", async () => {
  const bib: Bib = {
    type: "standard",
    number: "СП 20.13330.2016",
    title: "Нагрузки и воздействия",
    issued: { "date-parts": [[2016]] },
    language: "ru",
    "citation-key": "sp20-2016",
  };
  await renderWithApp(<CardForm bib={bib} types={TYPES} editing={false} />);
  expect(screen.getByText("Стандарт")).toBeInTheDocument();
  expect(screen.getByText("СП 20.13330.2016")).toBeInTheDocument();
  expect(screen.getByText("2016")).toBeInTheDocument();
  // the language by its name, not by its code
  expect(screen.getByText("Русский")).toBeInTheDocument();
  expect(screen.getByText("sp20-2016")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ещё поля" })).not.toBeInTheDocument();
});

test("a card of a cloud crystal offers no field that never leaves this computer", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <CardForm bib={{ type: "article-journal", title: "Ветер" }} types={TYPES} editing cloud />,
  );
  expect(screen.queryByLabelText("Метка")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Ещё поля" }));
  expect(screen.getByLabelText("ISBN")).toBeInTheDocument();
  expect(screen.queryByLabelText("Заметка")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Аннотация")).not.toBeInTheDocument();
});

test("the Latin form of a card that is not in English is seen and corrected under «Ещё поля»", async () => {
  const user = userEvent.setup();
  const saved: [Bib, Bib][] = [];
  const bib: Bib = { type: "article-journal", title: "Ветровые нагрузки", language: "ru" };
  const en: Bib = {
    title: "Wind of change",
    author: [{ family: "Ivanov", given: "P." }],
    publisher: "Stroyizdat",
    DOI: "10.1234/wind",
  };
  await renderWithApp(
    <CardForm bib={bib} en={en} types={TYPES} editing onSave={(b, latin) => saved.push([b, latin])} />,
  );
  await user.click(screen.getByRole("button", { name: "Ещё поля" }));
  await user.clear(screen.getByLabelText("Название латиницей"));
  await user.type(screen.getByLabelText("Название латиницей"), "Wind loads");
  const authors = screen.getByRole("group", { name: "Авторы латиницей" });
  await user.clear(within(authors).getByLabelText("Имя"));
  await user.type(within(authors).getByLabelText("Имя"), "Petr");
  // a field the card has in Latin script is on the form too, and an emptied one leaves the card
  await user.clear(screen.getByLabelText("Издатель латиницей"));
  expect(screen.getByLabelText("Издатель латиницей")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(saved).toEqual([
    [bib, { title: "Wind loads", author: [{ family: "Ivanov", given: "Petr" }], DOI: "10.1234/wind" }],
  ]);
});

test("the Latin title is read without «Править»", async () => {
  const user = userEvent.setup();
  const bib: Bib = { type: "article-journal", title: "Ветер", language: "ru" };
  await renderWithApp(<CardForm bib={bib} en={{ title: "Wind" }} types={TYPES} editing={false} />);
  await user.click(screen.getByRole("button", { name: "Ещё поля" }));
  expect(screen.getByText("Название латиницей")).toBeInTheDocument();
  expect(screen.getByText("Wind")).toBeInTheDocument();
});

/** The form open while the card gets an accepted type (a button stands in for «Принять»). */
function Harness({ onSave }: { onSave: (bib: Bib) => void }) {
  const [bib, setBib] = useState<Bib>({ type: "article-journal", title: "Ветер" });
  return (
    <>
      <button type="button" onClick={() => setBib({ type: "standard", title: "Ветер" })}>
        accept
      </button>
      <CardForm bib={bib} types={TYPES} editing onSave={onSave} />
    </>
  );
}

test("a type accepted while the form is open is shown and saved, not turned back", async () => {
  const user = userEvent.setup();
  const saved: Bib[] = [];
  await renderWithApp(<Harness onSave={(b) => saved.push(b)} />);
  await user.click(screen.getByRole("button", { name: "accept" }));
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(saved).toEqual([{ type: "standard", title: "Ветер" }]);
});
