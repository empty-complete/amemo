// The bibliography of a document in the open editor, without the page around it: the fields in the places of reading,
// the rest under «Все поля», and what of them goes into the draft.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { renderWithApp } from "../../../test/render";
import { choose } from "../../../test/select";
import { type Bib, cardOf, type TypedCard } from "../../write/card";
import { RowLook } from "../../write/fields";
import { type Draft, fromPayload } from "../../write/proposal";
import en from "../i18n/en.json";
import CardFields from "./CardFields";

test("a book edition is distinct from the journal title in English", () => {
  expect(en.docs.field.edition).toBe("Edition");
  expect(en.docs.field["container-title"]).toBe("Published in");
});

const HERE = "Под текстом";
const ALL = "Все поля";

interface FormProps {
  payload: Record<string, unknown>;
  cloud: boolean;
  onType: (card: TypedCard | undefined) => void;
}

/** Both parts as the page mounts them. */
function Form({ payload, cloud, onType }: FormProps) {
  const [draft, setDraft] = useState<Draft>(() => fromPayload(payload as never, undefined, "atom"));
  const [stored] = useState(() => cardOf(payload));
  const change = (next: Draft) => {
    setDraft(next);
    onType(next.card);
  };
  const part = { typed: { draft, change }, began: { stored, card: stored }, cloud };
  return (
    <RowLook.Provider value="page">
      <section aria-label={HERE}>
        <CardFields {...part} place="here" />
      </section>
      <section aria-label={ALL}>
        <CardFields {...part} place="all" />
      </section>
    </RowLook.Provider>
  );
}

async function open(bib: Bib, { en, cloud = false }: { en?: Bib; cloud?: boolean } = {}) {
  const typed: (TypedCard | undefined)[] = [];
  const payload = { kind: "document", label: { ru: "Ветер" }, bib, ...(en ? { bib_en: en } : {}) };
  await renderWithApp(<Form payload={payload} cloud={cloud} onType={(card) => typed.push(card)} />);
  await within(screen.getByRole("region", { name: ALL })).findAllByRole("textbox");
  const names = (part: string) =>
    [...screen.getByRole("region", { name: part }).querySelectorAll("dt")].map((x) => x.textContent);
  return { typed, names, user: userEvent.setup() };
}

test("a filled field is typed where it is read, the empty and the seldom ones under «Все поля»", async () => {
  const { names, user } = await open({
    type: "article-journal",
    title: "Ветер",
    "container-title": "Вестник",
    language: "ru",
  });
  // the title is that of the page
  expect(names(HERE)).toEqual(["Тип", "Журнал"]);
  expect(names(ALL).slice(0, 3)).toEqual(["Авторы", "Год", "Том"]);
  expect(names(ALL)).toEqual(expect.arrayContaining(["Язык", "Метка", "Название латиницей"]));
  expect(screen.getByLabelText("Язык")).toHaveValue("ru");
  await choose(user, "Тип", "Стандарт");
  // the value stays in its place under the word of the other type, whose own fields come first
  expect(names(HERE)).toEqual(["Тип", "В издании"]);
  expect(names(ALL)[0]).toBe("Обозначение");
  expect(screen.getByLabelText("В издании")).toHaveValue("Вестник");
});

test("only the touched fields change: a date keeps its parts, a number stays a number, a name gets its rows", async () => {
  const bib: Bib = {
    type: "report",
    title: "Нагрузки",
    issued: { "date-parts": [[2019, 3]] },
    "number-of-pages": 214,
    language: "ru",
  };
  const { typed, user } = await open(bib);
  const year = screen.getByLabelText("Год");
  await user.type(year, "-05");
  expect(typed.at(-1)?.bib.issued).toEqual({ "date-parts": [[2019, 3, 5]] });
  // typed back to what the record says: nothing of the bibliography is in the draft
  await user.clear(year);
  await user.type(year, "2019-03");
  expect(typed.at(-1)).toBeUndefined();
  const authors = screen.getByRole("group", { name: "Авторы" });
  await user.click(within(authors).getByRole("button", { name: "Добавить" }));
  await user.type(within(authors).getByLabelText("Фамилия"), "Иванов ");
  await user.type(within(authors).getByLabelText("Имя"), "Пётр");
  await user.click(within(authors).getByRole("button", { name: "Добавить" }));
  expect(within(authors).getAllByLabelText("Фамилия")).toHaveLength(2);
  // the empty second row is only on the screen
  expect(typed.at(-1)).toEqual({ bib: { ...bib, author: [{ family: "Иванов", given: "Пётр" }] }, en: {} });
});

test("a document of a cloud crystal offers no field that never leaves this computer", async () => {
  const { names } = await open({ type: "article-journal", title: "Ветер" }, { cloud: true });
  expect(names(ALL)).toContain("ISBN");
  for (const own of ["Метка", "Заметка", "Аннотация"]) expect(names(ALL)).not.toContain(own);
});

test("the Latin form is corrected under «Все поля», and an emptied field of it leaves the card", async () => {
  const bib: Bib = { type: "article-journal", title: "Ветровые нагрузки", language: "ru" };
  const en: Bib = {
    title: "Wind of change",
    author: [{ family: "Ivanov", given: "P." }],
    publisher: "Stroyizdat",
    DOI: "10.1234/wind",
  };
  const { typed, user } = await open(bib, { en });
  await user.clear(screen.getByLabelText("Название латиницей"));
  await user.type(screen.getByLabelText("Название латиницей"), "Wind loads");
  const given = within(screen.getByRole("group", { name: "Авторы латиницей" })).getByLabelText("Имя");
  await user.clear(given);
  await user.type(given, "Petr");
  await user.clear(screen.getByLabelText("Издатель латиницей"));
  expect(screen.getByLabelText("Издатель латиницей")).toHaveValue("");
  const latin = { title: "Wind loads", author: [{ family: "Ivanov", given: "Petr" }], DOI: "10.1234/wind" };
  expect(typed.at(-1)).toEqual({ bib, en: latin });
});
