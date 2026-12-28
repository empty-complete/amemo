import { act, render, screen } from "@testing-library/react";
import { Switch } from "react-aria-components";
import { IconButton } from "../ui/IconButton";
import { Window } from "../ui/Window";
import { applyTheme, readTheme, toggleTheme } from "./theme";

/** The theme fades from now on, and <html> takes every press; the returned call presses what lies under it. */
function underPictures() {
  let at: Element = document.body;
  const skipTransition = vi.fn();
  Object.assign(document, {
    startViewTransition: (step: () => void) => {
      step();
      return { skipTransition, finished: new Promise(() => {}), ready: Promise.resolve() };
    },
    elementFromPoint: () => at,
  });
  onTestFinished(() => {
    delete (document as Partial<Document>).startViewTransition;
    delete (document as Partial<Document>).elementFromPoint;
  });
  const press = (to: Element, pointerType = "mouse") => {
    at = to;
    const how = { bubbles: true, cancelable: true, composed: true, detail: 1, width: 1, height: 1 };
    const events = [
      new PointerEvent("pointerdown", { ...how, pointerType }),
      new MouseEvent("mousedown", how),
      new PointerEvent("pointerup", { ...how, pointerType }),
      new MouseEvent("mouseup", how),
      new PointerEvent("click", { ...how, pointerType }),
    ];
    act(() => {
      for (const event of events) document.documentElement.dispatchEvent(event);
    });
  };
  return { press, skipTransition };
}

test("a press into the fade of the theme is a whole press of what lies under the pictures", () => {
  applyTheme("light");
  onTestFinished(() => applyTheme("system"));
  const onPress = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <Window title="Окно" onOpenChange={onOpenChange}>
      <Switch onChange={toggleTheme}>Тёмная тема</Switch>
      <IconButton icon="remember" label="Запомнить" onPress={onPress} />
      <input aria-label="Имя" />
    </Window>,
  );
  const { press, skipTransition } = underPictures();
  const again = () => act(toggleTheme);
  const button = screen.getByRole("button", { name: "Запомнить" });

  again();
  expect(readTheme()).toBe("dark");
  press(screen.getByText("Тёмная тема"));
  expect(skipTransition).toHaveBeenCalledTimes(1);
  expect(readTheme()).toBe("light");
  // the switch has begun a fade of its own
  press(button.firstElementChild as Element);
  expect(onPress).toHaveBeenCalledTimes(1);
  again();
  press(button, "touch");
  expect(onPress).toHaveBeenCalledTimes(2);
  again();
  press(screen.getByRole("textbox", { name: "Имя" }));
  expect(screen.getByRole("textbox", { name: "Имя" })).toHaveFocus();
  // all of it was in the window; a press beside it closes it as ever
  expect(onOpenChange).not.toHaveBeenCalled();
  again();
  press(document.querySelector(".modal-overlay") as Element);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
