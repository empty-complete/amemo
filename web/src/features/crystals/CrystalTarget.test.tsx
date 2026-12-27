// Where a new thought goes (choice.ts): only the pill of the capture field changes it. Looking at a crystal in a list,
// in search, on the map or in the tree does not.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { Library } from "../../app/shell/Library";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { HomeMap } from "../home/HomeMap";
import { ThoughtSuggestions } from "../home/ThoughtSuggestions";
import { RecordList } from "../records/RecordList";
import { SearchResults } from "../search/SearchResults";
import { QuickWrite } from "../write/QuickWrite";
import { captureScope } from "../write/quickDrafts";
import { rememberCrystal, rememberTarget } from "./choice";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));

const WORK = "0193b7c2-0000-7000-8000-00000000c001";
const INBOX = "0193b7c2-0000-7000-8000-00000000c002";
const STATION = "atm:0193b7c2-5e1a-7d40-9f2e-000000000001";
const LOOK = "amemo.crystal";
const TARGET = "amemo.crystal.target";
const own = (id: string, name: string) => ({
  id,
  name,
  main: false,
  created_at: "2026-12-01T10:00:00Z",
});

const scope = captureScope(session);
const field = <QuickWrite about={null} focusSearch={() => {}} home={{ scope, onSaved: () => {} }} />;
const pill = () => screen.findByRole("button", { name: /Куда пойдёт/ });

/** The crystals named by the batches sent from here on. */
function submitted() {
  const sent: (string | undefined)[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      sent.push(((await request.json()) as { crystal?: string }).crystal);
      const records = [{ ref: STATION }];
      return HttpResponse.json({ changeset_id: "c", complete: true, records, queued: [], report: {} });
    }),
  );
  return sent;
}
async function remember(user: UserEvent, text: string) {
  await user.type(screen.getByRole("textbox", { name: "Записать мысль" }), text);
  await user.click(screen.getByRole("button", { name: "Запомнить" }));
}

beforeEach(() => {
  db.crystals.push(own(WORK, "Работа"), { ...own(INBOX, "Входящие"), purpose: "inbox" });
  db.placement[STATION] = WORK;
});
afterEach(() => {
  rememberCrystal(null);
  rememberTarget(null);
  localStorage.clear();
  sessionStorage.clear();
});

test("the pill names the usual crystal; another one is chosen there, and the thought goes into it", async () => {
  db.crystals.push({ ...own("0193b7c2-0000-7000-8000-00000000c003", "Каталист"), purpose: "catalyst" });
  connectTeam({ role: "reader" });
  const sent = submitted();
  const user = userEvent.setup();
  await renderWithApp(field);
  expect(await pill()).toHaveTextContent("Входящие");
  await user.click(await pill());
  const list = within(await screen.findByRole("listbox"));
  // Catalyst's own crystal and one that is only read take no thoughts
  expect(list.getAllByRole("option").map((o) => o.textContent)).toEqual(["Основной", "Входящие", "Работа"]);
  await user.click(list.getByRole("option", { name: "Работа" }));
  await waitFor(async () => expect(await pill()).toHaveTextContent("Работа"));
  await remember(user, "мысль для работы");
  await waitFor(() => expect(sent).toEqual([WORK]));
  // what the lists show is another choice
  expect(localStorage.getItem(LOOK)).toBeNull();
});

const switched = async (user: UserEvent) => {
  await user.click(await screen.findByRole("button", { name: /Все кристаллы/ }));
  await user.click(within(await screen.findByRole("listbox")).getByRole("option", { name: "Работа" }));
};
const search = { q: "погрешность", kind: [], status: [], limit: 10, author: "all" as const };
test.each<[string, string, ReactNode, (user: UserEvent) => Promise<void>]>([
  ["the list", "/records", <RecordList key="list" folder={null} title="Все записи" />, switched],
  ["search", "/search", <SearchResults key="search" params={search} />, switched],
  ["the map", "/", <HomeMap key="map" />, switched],
  ["the list under the field", "/", <ThoughtSuggestions key="near" text="" scope={scope} />, switched],
  [
    "the tree",
    "/",
    <Library key="tree" />,
    async (user) => user.click(await screen.findByRole("link", { name: /^Работа 1$/ })),
  ],
])("a crystal looked at in %s does not take the thought", async (_name, path, place, look) => {
  const sent = submitted();
  const user = userEvent.setup();
  await renderWithApp(
    <>
      {place}
      {field}
    </>,
    path,
  );
  expect(await pill()).toHaveTextContent("Входящие");
  await look(user);
  await waitFor(() => expect(localStorage.getItem(LOOK)).toBe(WORK));
  expect(await pill()).toHaveTextContent("Входящие");
  await remember(user, "мысль мимо");
  await waitFor(() => expect(sent).toEqual([undefined]));
});

test("a crystal that is gone is no place any more: the pill names the usual one", async () => {
  rememberTarget("0193b7c2-0000-7000-8000-00000000dead");
  const sent = submitted();
  const user = userEvent.setup();
  await renderWithApp(field);
  expect(await pill()).toHaveTextContent("Входящие");
  await remember(user, "мысль после слияния");
  await waitFor(() => expect(sent).toEqual([undefined]));
});

test("up to 0.1.0a19 one choice was both: it stays the place of thoughts, and only once", async () => {
  localStorage.clear();
  localStorage.setItem(LOOK, WORK);
  vi.resetModules();
  await import("./choice");
  expect(localStorage.getItem(TARGET)).toBe(WORK);
  localStorage.setItem(LOOK, INBOX);
  vi.resetModules();
  await import("./choice");
  expect(localStorage.getItem(TARGET)).toBe(WORK);
});
