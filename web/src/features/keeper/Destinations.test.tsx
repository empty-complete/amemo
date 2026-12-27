import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { Destinations } from "./Destinations";
import "./i18n/load";

test("память Каталиста — строка без выбора; две другие записи можно перенаправить", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, owner: true })));
  await renderWithApp(<Destinations scope={["destinations-test"]} />);
  expect(await screen.findByRole("button", { name: /Ваши новые записи$/ })).toBeInTheDocument();
  expect(selectTrigger("Записи агентов")).toBeInTheDocument();
  expect(screen.getByText("Память Каталиста")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Память Каталиста$/ })).toBeNull();
  // the app's select: its trigger opens a list box
  expect(
    screen.getAllByRole("button").filter((b) => b.getAttribute("aria-haspopup") === "listbox"),
  ).toHaveLength(2);
});

test("the crystal of his memory is closed to Catalyst: the row says so and leads to where it is opened", async () => {
  const id = "0193b000-0000-7000-8000-000000000207";
  const created_at = "2026-01-10T09:00:00Z";
  db.crystals.push({ id, name: "Заметки", main: false, purpose: "catalyst", created_at });
  rightsMock.state.chosen.set(`catalyst ${id}`, "read");
  const go = vi.fn();
  await renderWithApp(<Destinations scope={["destinations-shut"]} go={go} />);
  expect(await screen.findByText("Некуда записывать")).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole("button", { name: "Выбрать" }));
  expect(go).toHaveBeenCalledWith("crystals");
});
