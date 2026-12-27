import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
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
