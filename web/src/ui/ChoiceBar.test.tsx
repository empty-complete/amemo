import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished, vi } from "vitest";
import { ChoiceBar } from "./ChoiceBar";

const deeds = (run: (id: string) => void) =>
  ["В папку", "Экспорт", "Список литературы"].map((label) => ({ id: label, label, run: () => run(label) }));

test("the bar of a choice says how many and names every deed", async () => {
  const user = userEvent.setup();
  const run = vi.fn();
  const clear = vi.fn();
  render(<ChoiceBar label="Выбранные" count={2} deeds={deeds(run)} onClear={clear} />);
  const bar = screen.getByRole("toolbar", { name: "Выбранные" });
  expect(within(bar).getByText("Выбрано 2")).toBeInTheDocument();
  expect(within(bar).queryByRole("button", { name: "Ещё" })).toBeNull();
  await user.click(within(bar).getByRole("button", { name: "Экспорт" }));
  expect(run).toHaveBeenCalledWith("Экспорт");
  await user.click(within(bar).getByRole("button", { name: "Снять выбор" }));
  expect(clear).toHaveBeenCalled();
});

test("what does not fit into the bar stands under «Ещё»", async () => {
  // a narrow bar: every deed but the first wraps to the second line
  const top = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    configurable: true,
    get(this: HTMLElement) {
      return this.previousElementSibling && this.parentElement?.className === "choicebar__deeds" ? 40 : 0;
    },
  });
  onTestFinished(() => {
    if (top) Object.defineProperty(HTMLElement.prototype, "offsetTop", top);
  });
  const user = userEvent.setup();
  const run = vi.fn();
  render(<ChoiceBar label="Выбранные" count={2} deeds={deeds(run)} onClear={() => {}} />);
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  expect(screen.getAllByRole("menuitem").map((x) => x.textContent)).toEqual(["Экспорт", "Список литературы"]);
  await user.click(screen.getByRole("menuitem", { name: "Список литературы" }));
  expect(run).toHaveBeenCalledWith("Список литературы");
});

test("the list keeps disabled deeds under More until a record is selected", async () => {
  const user = userEvent.setup();
  const run = vi.fn();
  const more = [{ id: "move", label: "Перенести в кристалл", run, disabled: true }];
  const bar = render(<ChoiceBar label="Выбор" count={0} deeds={[]} more={more} />);
  expect(screen.getByRole("button", { name: "Ещё" })).toBeDisabled();
  bar.rerender(<ChoiceBar label="Выбор" count={1} deeds={[]} more={[...more, ...deeds(run)]} />);
  await user.click(screen.getByRole("button", { name: "Ещё" }));
  const move = screen.getByRole("menuitem", { name: "Перенести в кристалл" });
  expect(move).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("menuitem", { name: "Экспорт" }));
  expect(run).toHaveBeenCalledWith("Экспорт");
});
