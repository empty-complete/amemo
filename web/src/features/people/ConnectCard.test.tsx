import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { db } from "../../mocks/db";
import { noKey, peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { type CardChoice, ConnectCard, useShowAfterConnect } from "./ConnectCard";
import ru from "./i18n/ru.json";

const w = ru.people.card;
const ABOUT = "Чем занимаетесь";
beforeEach(() => peopleMock.reset());

const KITCHEN = "0193b000-0000-7000-8000-00000000c0a2";
/** What the connect window calls after the connection. */
function connected() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  Object.assign(peopleMock.own.crystals[1] ?? {}, { crystal_id: KITCHEN });
  return renderHook(() => useShowAfterConnect(), { wrapper }).result.current;
}

function Host({ name = "anna" }: { name?: string }) {
  const [v, setV] = useState<CardChoice>({ on: false, about: "" });
  return <ConnectCard value={v} name={name} onChange={setV} />;
}

test("«Показать Pass Card» is off; on, it shows the card others will see, and asks one line when there is none", async () => {
  const user = userEvent.setup();
  noKey();
  await renderWithApp(<Host />);
  const sw = await screen.findByRole("switch", { name: w.switch });
  expect(sw).not.toBeChecked();
  expect(screen.queryByRole("article")).toBeNull();
  await user.click(sw);
  await user.type(screen.getByRole("textbox", { name: ABOUT }), "Гидролог");
  const card = await screen.findByRole("article", { name: "Pass Card: anna" });
  expect(within(card).getByText("Гидролог")).toBeInTheDocument();
});

test("a card signed at the first step goes to the new crystal as it is: no field, no password", async () => {
  const user = userEvent.setup();
  db.key.state = "locked";
  await renderWithApp(<Host />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  expect(await screen.findByRole("article", { name: "Pass Card: anna" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
  await connected()({ on: true, about: "" }, KITCHEN);
  expect(peopleMock.own.crystals.map((c) => c.want)).toEqual([false, true]);
});

test("another name in the window stands on the card before it is signed", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Host name="Анна Петрова" />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  const card = await screen.findByRole("article", { name: "Pass Card: Анна Петрова" });
  expect(card).not.toHaveAttribute("data-signed");
});

test("no card yet and a locked secret: no switch", async () => {
  noKey();
  db.key.state = "locked";
  const { client } = await renderWithApp(<Host />);
  await waitFor(() => expect(client.getQueryData(["identity"])).toBeDefined());
  await waitFor(() => expect(client.getQueryData(["people", "me"])).toBeDefined());
  expect(screen.queryByRole("switch")).toBeNull();
});

test("a kept draft fills the card and is signed when the field was not touched", async () => {
  const user = userEvent.setup();
  noKey();
  const kept = { about: "Лаборатория, lab.example.org", site: "lab.example.org" };
  peopleMock.own.draft = { ...kept, where: [], was: [] };
  await renderWithApp(<Host />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  expect(screen.getByRole("textbox", { name: ABOUT })).toHaveValue(kept.about);
  const card = await screen.findByRole("article", { name: "Pass Card: anna" });
  expect(within(card).getByText(kept.site)).toBeInTheDocument();
  await connected()({ on: true, about: "" }, KITCHEN);
  await waitFor(() => expect(peopleMock.own.card).toMatchObject(kept));
});

test("only what the screen shows is signed: a text that waits in the draft stays there", async () => {
  db.key.state = "locked"; // a new text would ask for the password
  peopleMock.own.draft = { about: "Лаборатория", site: "lab.example.org", where: [], was: [] };
  await connected()({ on: true, about: "" }, KITCHEN);
  expect(peopleMock.own.crystals.map((c) => c.want)).toEqual([false, true]);
  expect(peopleMock.own.card).toMatchObject({ about: null, site: null });
  expect(peopleMock.own.draft).toMatchObject({ about: "Лаборатория", site: "lab.example.org" });
  expect(peopleMock.own.draft.link).toBeUndefined();
});

test("a crystal the card cannot reach is no silence: the window hears of it", async () => {
  const show = connected();
  await expect(show({ on: true, about: "" }, "0193b000-0000-7000-8000-00000000c0ff")).rejects.toThrow();
  expect(peopleMock.own.crystals.some((c) => c.want)).toBe(false);
});
