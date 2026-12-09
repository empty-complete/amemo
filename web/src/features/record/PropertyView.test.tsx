import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { MentionsWidget, PropertyView } from "./PropertyView";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const NOTE = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";

test("a kind with a profile shows its properties: summary in words and every field state", async () => {
  await renderWithApp(<PropertyView recordRef={A3} />, `/atom/${A3}`);
  const region = await screen.findByRole("region", { name: "Свойства" });
  const line = "Известно 2 из 7. 1 расхождение, 1 открытый вопрос, нет 1 обязательного поля.";
  expect(within(region).getByRole("img", { name: line })).toBeInTheDocument();
  expect(within(region).getByText(line)).toBeInTheDocument();
  expect(within(region).getByText("Какие поля не заполнены")).toBeInTheDocument();
  // group titles come from the pack vocabulary, which may arrive after the card
  const measure = await within(region).findByRole("region", { name: "Измерение" });
  expect(within(measure).getByText("0…100 %")).toBeInTheDocument();
  expect(within(measure).getByText("Не применяется")).toBeInTheDocument();
  const cond = within(region).getByRole("region", { name: "Условия" });
  expect(within(cond).getByText("Нужно")).toBeInTheDocument();
  expect(within(cond).getByText(/Где искать: паспорт датчика/)).toBeInTheDocument();
  expect(within(cond).getByText("Вопрос открыт")).toBeInTheDocument();
  expect(within(cond).getByRole("link", { name: "вопрос задан — открыть" })).toBeInTheDocument();
  expect(within(region).getByText("по умолчанию 60 с")).toBeInTheDocument();
});

test("a conflict opens and shows both quotes", async () => {
  await renderWithApp(<PropertyView recordRef={A3} />, `/atom/${A3}`);
  const btn = await screen.findByRole("button", { name: /2 значения/ });
  await userEvent.click(btn);
  const list = screen.getByRole("list", { name: "Кандидаты" });
  expect(list).toHaveTextContent("Погрешность ±2 % в диапазоне от 10 до 90 %");
  expect(list).toHaveTextContent("расхождение до 12 % при инее");
});

test("a kind without a profile and without values shows nothing", async () => {
  const { container } = await renderWithApp(<PropertyView recordRef={NOTE} />, `/atom/${NOTE}`);
  await screen.findByTestId("property-view-empty");
  expect(container.querySelector("[role=region]")).toBeNull();
});

test("mentions list the records about the record", async () => {
  await renderWithApp(<MentionsWidget recordRef={A3} />, `/atom/${A3}`);
  const region = await screen.findByRole("region", { name: "Упоминания" });
  expect(within(region).getByText("Погрешность влажности В-2: ±2 %")).toBeInTheDocument();
});
