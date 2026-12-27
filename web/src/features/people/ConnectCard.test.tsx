import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { db } from "../../mocks/db";
import { noKey, peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { type CardChoice, ConnectCard, useShowAfterConnect } from "./ConnectCard";
import ru from "./i18n/ru.json";

const w = ru.people.card;
beforeEach(() => peopleMock.reset());

const KITCHEN = "0193b000-0000-7000-8000-00000000c0a2";
/** What the connect window calls after the connection. */
function connected() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useShowAfterConnect(), { wrapper }).result.current;
}

function Host() {
  const [v, setV] = useState<CardChoice>({ on: false, about: "" });
  return <ConnectCard value={v} onChange={setV} />;
}

test("the switch «Показать Pass Card» is off; on, it asks «О себе» when there is no card", async () => {
  const user = userEvent.setup();
  noKey();
  await renderWithApp(<Host />);
  const sw = await screen.findByRole("switch", { name: w.switch });
  expect(sw).not.toBeChecked();
  expect(screen.queryByRole("textbox", { name: w.about })).toBeNull();
  await user.click(sw);
  expect(screen.getByRole("textbox", { name: w.about })).toBeInTheDocument();
});

test("a card signed at the first step goes to the new crystal as it is: no field, no password", async () => {
  const user = userEvent.setup();
  db.key.state = "locked";
  await renderWithApp(<Host />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  expect(screen.queryByRole("textbox", { name: w.about })).toBeNull();
  Object.assign(peopleMock.own.crystals[1] ?? {}, { crystal_id: KITCHEN });
  await connected()({ on: true, about: "" }, KITCHEN);
  expect(peopleMock.own.crystals.map((c) => c.want)).toEqual([false, true]);
});

test("no card yet and a locked secret: no switch", async () => {
  noKey();
  db.key.state = "locked";
  await renderWithApp(<Host />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("switch")).toBeNull();
});

test("a kept «О себе» fills the field and goes into the card when the field was not touched", async () => {
  const user = userEvent.setup();
  noKey();
  peopleMock.own.draft = { about: "Лаборатория, lab.example.org", where: [], was: [] };
  await renderWithApp(<Host />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  expect(screen.getByRole("textbox", { name: w.about })).toHaveValue("Лаборатория, lab.example.org");
  Object.assign(peopleMock.own.crystals[1] ?? {}, { crystal_id: KITCHEN });
  await connected()({ on: true, about: "" }, KITCHEN);
  await waitFor(() => expect(peopleMock.own.card?.about).toBe("Лаборатория, lab.example.org"));
});

test("only what the screen shows is signed: a text that waits in the draft stays there", async () => {
  db.key.state = "locked"; // a new text would ask for the password
  peopleMock.own.draft = { about: "Лаборатория", site: "lab.example.org", where: [], was: [] };
  Object.assign(peopleMock.own.crystals[1] ?? {}, { crystal_id: KITCHEN });
  await connected()({ on: true, about: "" }, KITCHEN);
  expect(peopleMock.own.crystals.map((c) => c.want)).toEqual([false, true]);
  expect(peopleMock.own.card).toMatchObject({ about: null, site: null });
  expect(peopleMock.own.draft).toMatchObject({ about: "Лаборатория", site: "lab.example.org" });
});
