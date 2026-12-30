import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IconButton } from "./IconButton";

test("an icon button is named by its label and shows the same text as a tooltip on keyboard focus", async () => {
  const onPress = vi.fn();
  render(<IconButton icon="remember" label="Запомнить" onPress={onPress} />);
  const button = screen.getByRole("button", { name: "Запомнить" });
  expect(button).toHaveTextContent("");
  await userEvent.tab();
  expect(button).toHaveFocus();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Запомнить");
  await userEvent.keyboard("{Enter}");
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("Esc ends the hint and goes on to what stands under it", async () => {
  const heard = vi.fn();
  const hear = (e: KeyboardEvent) => heard(e.key, e.defaultPrevented);
  document.body.addEventListener("keydown", hear);
  onTestFinished(() => document.body.removeEventListener("keydown", hear));
  render(
    <>
      <IconButton icon="merge" label="Влить" />
      <IconButton icon="remember" label="Запомнить" />
    </>,
  );
  await userEvent.tab();
  await screen.findByRole("tooltip", { name: "Влить" });
  // the second one comes at once
  await userEvent.tab();
  await screen.findByRole("tooltip", { name: "Запомнить" });
  await userEvent.keyboard("{Escape}");
  expect(heard).toHaveBeenLastCalledWith("Escape", false);
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  await userEvent.tab();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("a disabled icon button keeps its name and does not act", async () => {
  const onPress = vi.fn();
  render(<IconButton icon="merge" label="Влить в другой кристалл" isDisabled onPress={onPress} />);
  const button = screen.getByRole("button", { name: "Влить в другой кристалл" });
  expect(button).toBeDisabled();
  await userEvent.click(button);
  expect(onPress).not.toHaveBeenCalled();
});
