import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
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
    ids: [{ id: NEW, now: true, by: null }],
    like: null,
    same_id: null,
    card: null,
    claims: 0,
    claim: {
      was: OLD,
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
  expect(screen.getByText(c.no_old)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: c.check })).toBeNull();
});

test("«Проверить» shows the old card, one line and two buttons; «Один человек» joins", async () => {
  const user = userEvent.setup();
  const joined: string[] = [];
  await renderWithApp(<Claim page={page({})} onSame={(o) => joined.push(o)} onNo={() => {}} />);
  await user.click(screen.getByRole("button", { name: c.check }));
  const dialog = await screen.findByRole("dialog", { name: c.check });
  expect(within(dialog).getByText("anna.example.org")).toBeInTheDocument();
  expect(within(dialog).getByText(c.find)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: c.no })).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: c.same }));
  expect(joined).toEqual([OLD]);
});
