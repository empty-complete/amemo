import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { holdLeaving } from "../test/leaving";
import { InfoTip } from "./InfoTip";

afterEach(() => vi.restoreAllMocks());

test("a closed tip stays while it fades out and takes no room after that", async () => {
  const leave = holdLeaving();
  const user = userEvent.setup();
  render(<InfoTip>Пояснение</InfoTip>);
  const button = screen.getByRole("button", { name: "Подсказка" });
  const bubble = screen.getByRole("tooltip");
  expect(bubble).not.toHaveAttribute("data-exiting");
  await user.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Escape}");
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(bubble).toHaveAttribute("data-exiting");
  await leave.done();
  expect(bubble).not.toHaveAttribute("data-exiting");
});

test("a tip that would lie on the buttons of its window opens above", async () => {
  const user = userEvent.setup();
  render(
    <div className="modal">
      <InfoTip>Пояснение</InfoTip>
      <div className="modal__foot" />
    </div>,
  );
  const places = { infotip: new DOMRect(40, 200, 28, 28), infotip__text: new DOMRect(40, 234, 200, 60) };
  let foot = 250;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.className === "modal__foot") return new DOMRect(0, foot, 400, 40);
    return places[this.className as keyof typeof places] ?? new DOMRect(0, 0, 400, 400);
  });
  const button = screen.getByRole("button", { name: "Подсказка" });
  await user.click(button);
  expect(button.parentElement).toHaveAttribute("data-place", "above");
  // nothing under it: the usual place
  await user.keyboard("{Escape}");
  foot = 320;
  await user.click(button);
  expect(button.parentElement).toHaveAttribute("data-place", "below");
});
