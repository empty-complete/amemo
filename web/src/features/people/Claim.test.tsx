import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { shownId } from "../settings/identity/api";
import type { PersonPage } from "./api";
import { Claim } from "./Claim";
import ru from "./i18n/ru.json";

const c = ru.people.claim;
const OLD = "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";
const NEW = "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA";

function page(claim: Partial<NonNullable<PersonPage["claim"]>>): PersonPage {
  return {
    who: NEW,
    name: "Анна",
    num: null,
    label: null,
    met: [],
    removed: false,
    also: [],
    me: false,
    // the first id is another one of this person: the window shows the id of the card that says it
    ids: [
      { id: "4HMSxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA", now: true, by: "Дом" },
      { id: NEW, now: true, by: null },
    ],
    like: null,
    same_id: null,
    card: null,
    claims: 0,
    claim: {
      was: OLD,
      id: NEW,
      who: OLD,
      name: "Анна",
      met: [{ crystal: "Лаборатория", host: null }],
      check: true,
      old: true,
      before: { name: "Анна", about: "anna.example.org", at: "2026-03-03" },
      denied: null,
      writes: null,
      ...claim,
    },
  } as PersonPage;
}

test("an unknown old id is a grey line without «Проверить»", async () => {
  await renderWithApp(<Claim page={page({ check: false, old: false })} onSame={() => {}} onNo={() => {}} />);
  // the short form is the beginning of the id the Profile shows, not of the raw key id
  expect(
    screen.getByText(`Говорит: раньше ${shownId(OLD).slice(0, 4)} · Не встречались`),
  ).toBeInTheDocument();
  expect(screen.getByText(c.no_old)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: c.check })).toBeNull();
});

test("both cards name each other: the line itself offers «Один человек» and «Нет» (read-28)", async () => {
  const user = userEvent.setup();
  const said: string[] = [];
  const both = page({ check: false, both: true, before: null });
  await renderWithApp(
    <Claim page={both} onSame={(o) => said.push(`same ${o}`)} onNo={(o) => said.push(`no ${o}`)} />,
  );
  expect(
    screen.getByText(`Говорит: раньше ${shownId(OLD).slice(0, 4)} · Анна · Лаборатория`),
  ).toBeInTheDocument();
  expect(screen.queryByText(c.no_old)).toBeNull();
  await user.click(screen.getByRole("button", { name: c.same }));
  await user.click(screen.getByRole("button", { name: c.no }));
  expect(said).toEqual([`same ${OLD}`, `no ${OLD}`]);
});

test("«Проверить» draws the old card, the new id as the Profile shows it, one line and two buttons; «Один человек» joins", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const joined: string[] = [];
  await renderWithApp(<Claim page={page({})} onSame={(o) => joined.push(o)} onNo={() => {}} />);
  await user.click(screen.getByRole("button", { name: c.check }));
  const dialog = await screen.findByRole("dialog", { name: c.check });
  const card = await within(dialog).findByRole("article", { name: "Pass Card: Анна" });
  expect(within(card).getByText("anna.example.org")).toBeInTheDocument();
  expect(within(dialog).getByText(`Новый номер: ${shownId(NEW)}`)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Скопировать" }));
  expect(write).toHaveBeenCalledWith(shownId(NEW));
  expect(await within(dialog).findByText("Скопировано")).toBeInTheDocument();
  expect(within(dialog).getByText(c.find)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: c.no })).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: c.same }));
  expect(joined).toEqual([OLD]);
});
