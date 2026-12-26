import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { db } from "../../mocks/db";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { type CardChoice, ConnectCard } from "./ConnectCard";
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
