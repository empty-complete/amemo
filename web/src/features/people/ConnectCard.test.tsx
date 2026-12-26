import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { db } from "../../mocks/db";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { type CardChoice, ConnectCard, useShowAfterConnect } from "./ConnectCard";
import ru from "./i18n/ru.json";

const w = ru.people.card;
beforeEach(() => peopleMock.reset());

function Host() {
  const [v, setV] = useState<CardChoice>({ on: false, about: "" });
  return <ConnectCard value={v} onChange={setV} />;
}

test("the switch «Показать визитку» is off; on, it asks «О себе» when there is no card", async () => {
  const user = userEvent.setup();
  db.key.state = "none";
  await renderWithApp(<Host />);
  const sw = await screen.findByRole("switch", { name: w.switch });
  expect(sw).not.toBeChecked();
  expect(screen.queryByRole("textbox", { name: w.about })).toBeNull();
  await user.click(sw);
  expect(screen.getByRole("textbox", { name: w.about })).toBeInTheDocument();
});

test("no card yet and a locked secret: no switch", async () => {
  db.key.state = "locked";
  await renderWithApp(<Host />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("switch")).toBeNull();
});

test("a kept «О себе» fills the field and goes into the card when the field was not touched", async () => {
  const user = userEvent.setup();
  db.key.state = "none";
  peopleMock.own.draft = { about: "Лаборатория, lab.example.org", where: [], was: [] };
  await renderWithApp(<Host />);
  await user.click(await screen.findByRole("switch", { name: w.switch }));
  expect(screen.getByRole("textbox", { name: w.about })).toHaveValue("Лаборатория, lab.example.org");
  Object.assign(peopleMock.own.crystals[1] ?? {}, { crystal_id: "0193b000-0000-7000-8000-00000000c0a2" });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useShowAfterConnect(), { wrapper });
  await result.current({ on: true, about: "" }, "0193b000-0000-7000-8000-00000000c0a2");
  await waitFor(() => expect(peopleMock.own.card?.about).toBe("Лаборатория, lab.example.org"));
});
