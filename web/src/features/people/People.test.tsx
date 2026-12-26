import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import ru from "./i18n/ru.json";
import People from "./People";
import { personPage, usePersonPage } from "./store";

beforeEach(() => {
  peopleMock.reset();
  act(() => personPage.enable(true));
});
afterEach(() => act(() => personPage.enable(false)));

function Open() {
  return <span data-testid="open">{usePersonPage() ?? ""}</span>;
}

test("«Люди»: you, «Знакомы» with numbers and crystals, «Убраны: 1»; a row opens the person", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <People />
      <Open />
    </>,
  );
  expect(await screen.findByText(ru.people.you)).toBeInTheDocument();
  const met = screen.getByRole("region", { name: ru.people.met });
  expect(within(met).getByText("Анна Петрова (2)")).toBeInTheDocument();
  expect(within(met).getByText("Кухня, Лаборатория")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Убраны: 1" }));
  expect(screen.getByText("Вера")).toBeInTheDocument();
  await user.type(screen.getByRole("searchbox", { name: ru.people.find }), "бор");
  expect(within(met).queryByText("Анна Петрова (2)")).toBeNull();
  await user.click(within(met).getByText("Борис"));
  expect(screen.getByTestId("open").textContent).toBe("0193b000-0000-7000-8000-0000000000b0");
});
