import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Fault, Gray, GrayRows, Group, Item, None, PageRow, Row, Waiting } from "./Row";

test("only a visible value takes a cell, including zero and a file error", () => {
  const { container, rerender } = render(<Row label="Список" />);
  const row = container.firstElementChild;
  for (const value of [false, "", null, undefined]) {
    rerender(<Row label="Список" value={value} />);
    expect(row).not.toHaveAttribute("data-value");
    expect(container.querySelector(".setvalue")).toBeNull();
  }
  rerender(<Row label="Список" value={0} />);
  expect(row).toHaveAttribute("data-value");
  expect(screen.getByText("0")).toHaveClass("setvalue");
  rerender(<Row label="Файл" value={<Fault role="alert">Это не файл стиля</Fault>} />);
  expect(row).toHaveAttribute("data-value");
  expect(screen.getByRole("alert").closest(".setvalue")).not.toBeNull();
});

test("a fault stands under its row: the sign with the reason, the words at once for a reader", async () => {
  const user = userEvent.setup();
  render(
    <Group title="Пишет">
      <Row label="Модель" value="Большая" fault="Не отвечает" why="Служба закрыла соединение" />
    </Group>,
  );
  const group = within(screen.getByRole("group", { name: "Пишет" }));
  const fault = group.getByRole("alert");
  expect(fault).toHaveTextContent("Не отвечает");
  expect(fault.closest(".settings__row")).toHaveTextContent("Модель");
  await user.click(within(fault).getByRole("button", { name: "Ошибка" }));
  expect(within(fault).getByRole("tooltip")).toHaveTextContent("Служба закрыла соединение");
  // a value that has no room is told whole by the hint of the program
  expect(group.getByText("Большая")).toHaveAttribute("data-tip", "");
});

test("a row that opens a page is one button; with a mark in it the mark is a button beside it", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  render(
    <>
      <PageRow label="Теги" value={12} to="atoms/tags" onOpen={open} />
      <PageRow label="Память" info="Сколько места занято" to="general/memory" onOpen={open} />
    </>,
  );
  await user.click(screen.getByRole("button", { name: /^Теги\s*12$/ }));
  expect(open).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Подсказка" }));
  expect(open).toHaveBeenCalledTimes(1);
  const memory = screen.getByRole("button", { name: "Память" });
  await user.click(memory);
  expect(open).toHaveBeenCalledTimes(2);
  // by this address the way back finds the row
  expect(memory).toHaveAttribute("data-to", "general/memory");
  expect(document.querySelector("button button")).toBeNull();
});

test("an entry of a list: what is so already has a tick in the place of its button", () => {
  render(
    <ul className="setlist">
      <Item name="Малая" state="1,2 ГБ" action={<button type="button">Выбрать</button>} />
      <Item name="Большая" state="4 ГБ" action={<button type="button">Выбрать</button>} done="Выбрана" />
      <Item name="Средняя" state="2 ГБ" fault="Не скачалась" after="вчера" />
    </ul>,
  );
  const [small, big, middle] = screen.getAllByRole("listitem") as [HTMLElement, HTMLElement, HTMLElement];
  expect(within(small).getByRole("button", { name: "Выбрать" })).toBeInTheDocument();
  expect(within(big).queryByRole("button")).toBeNull();
  expect(within(big).getByText("Выбрана")).toBeInTheDocument();
  expect(middle).toHaveTextContent("Не скачалась");
  expect(middle).toHaveTextContent("вчера");
  expect(middle).not.toHaveTextContent("2 ГБ");
});

test("waiting is told in words, the grey places are only for the eye; an empty group is one line", () => {
  render(
    <>
      <Row label="Язык">
        <Gray />
      </Row>
      <GrayRows count={2} />
      <Waiting>Скачивается</Waiting>
      <None>Пусто</None>
    </>,
  );
  expect(screen.getByText("Язык")).toBeInTheDocument();
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getAllByRole("status").map((x) => x.textContent)).toEqual(["Скачивается", "Пусто"]);
});
