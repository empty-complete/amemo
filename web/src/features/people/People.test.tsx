import { act, screen, waitFor, within } from "@testing-library/react";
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

function many() {
  for (let i = 0; i < 20; i++) {
    const who = String(i);
    peopleMock.rows.push({ who, name: who, label: null, num: null, met: [], removed: false });
  }
}

test("an empty list leaves the introduction to the page heading", async () => {
  peopleMock.rows = [];
  await renderWithApp(<People />);
  const empty = await screen.findByText("Пока никого нет");
  expect(empty).toBeVisible();
  expect(empty.closest(".settings__row")).toContainElement(
    screen.getByRole("button", { name: ru.people.crystals }),
  );
});

test("a short list needs no search, opens a person and brings a hidden one back", async () => {
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <People />
      <Open />
    </>,
  );
  const met = await screen.findByRole("region", { name: ru.people.met });
  expect(within(met).getByText("Анна Петрова (2)")).toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(within(met).getByText("Общие кристаллы: Кухня, Лаборатория")).toBeInTheDocument();
  // every row has a small still portrait: a picture of its id, or bare plastic without a card
  await waitFor(() => expect(met.querySelectorAll("canvas.pface")).toHaveLength(3));
  await user.click(screen.getByRole("button", { name: "Скрытые · 1" }));
  expect(screen.getByText("Вера")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: ru.people.return }));
  expect(await within(met).findByText("Вера")).toBeInTheDocument();
  await user.click(within(met).getByText("Борис"));
  expect(screen.getByTestId("open").textContent).toBe("0193b000-0000-7000-8000-0000000000b0");
});

test("the search runs on the service and finds a word of the card; without hits it says so and keeps the field", async () => {
  const user = userEvent.setup();
  many();
  const boris = peopleMock.rows.find((r) => r.name === "Борис");
  if (boris) boris.about = "Повар, kitchen.example.org";
  await renderWithApp(<People />);
  const field = await screen.findByRole("searchbox", { name: ru.people.find });
  await user.type(field, "kitchen.ex");
  await waitFor(() => expect(screen.queryByText("Анна Петрова")).toBeNull());
  expect(screen.getByText("Борис")).toBeInTheDocument();
  expect(screen.getByText("Повар, kitchen.example.org")).toBeInTheDocument();
  await user.clear(field);
  await user.type(field, "никого такого");
  expect(await screen.findByText("Никого не нашлось")).toBeInTheDocument();
  expect(screen.queryByText(ru.people.nobody)).toBeNull();
  expect(screen.getByRole("searchbox", { name: ru.people.find })).toHaveValue("никого такого");
  await user.clear(field);
  expect(await screen.findByText("Анна Петрова (2)")).toBeInTheDocument();
});

test("«Показать ещё» reaches the people after the first 200", async () => {
  const user = userEvent.setup();
  peopleMock.rows = Array.from({ length: 203 }, (_, i) => ({
    who: `0193b000-0000-7000-8000-${String(i).padStart(12, "0")}`,
    name: `Гость ${i + 1}`,
    num: null,
    label: null,
    met: [{ crystal: "Лаборатория", host: null }],
    removed: false,
  }));
  await renderWithApp(<People />);
  expect(await screen.findAllByText(/^Гость \d+$/)).toHaveLength(200);
  await user.click(screen.getByText("Показать ещё"));
  await waitFor(() => expect(screen.getAllByText(/^Гость \d+$/)).toHaveLength(203));
  expect(screen.queryByText("Показать ещё")).toBeNull();
});

test("«Получать» stands before the first unknown card and after the last one, and can be turned on again", async () => {
  const user = userEvent.setup();
  peopleMock.servers = 1;
  await renderWithApp(<People />);
  const get = await screen.findByRole("checkbox", { name: ru.people.get });
  expect(get).toBeChecked();
  expect(screen.queryByRole("button", { name: ru.people.clear })).toBeNull();
  // the last server goes at the same time: what was turned off can still be turned on
  peopleMock.servers = 0;
  await user.click(get);
  await waitFor(() => expect(peopleMock.get).toBe(false));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: ru.people.get })).not.toBeChecked());
  await user.click(screen.getByRole("checkbox", { name: ru.people.get }));
  await waitFor(() => expect(peopleMock.get).toBe(true));
});

test("«Очистить» does not stand beside the number of a search", async () => {
  const user = userEvent.setup();
  many();
  const card = { num: null, label: null, met: [], removed: false };
  peopleMock.strangers = [
    { who: "K7QFxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA", name: "Глеб", ...card },
    { who: "9TRAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxA", name: "Дарья", ...card },
  ];
  await renderWithApp(<People />);
  expect(await screen.findByRole("button", { name: "Нет общих записей · 2" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: ru.people.clear })).toBeInTheDocument();
  await user.type(screen.getByRole("searchbox", { name: ru.people.find }), "глеб");
  expect(await screen.findByRole("button", { name: "Нет общих записей · 1" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.getByText("Глеб")).toBeInTheDocument();
  expect(screen.queryByText("Дарья")).toBeNull();
  expect(screen.queryByRole("button", { name: ru.people.clear })).toBeNull();
});
