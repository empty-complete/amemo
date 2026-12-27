import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { holdLeaving } from "../test/leaving";
import { InfoTip } from "./InfoTip";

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
