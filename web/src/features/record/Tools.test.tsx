import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { Tools } from "./Tools";

test("a second Ctrl+Enter that falls on the pencil opens nothing, whichever key goes up first", async () => {
  const user = userEvent.setup();
  const onToggle = vi.fn();
  await renderWithApp(
    <Tools writes shut={false} editing={false} finishing={false} opening={false} onToggle={onToggle} />,
  );
  const pencil = await screen.findByRole("button", { name: "Править" });
  act(() => pencil.focus());
  await user.keyboard("{Control>}{Enter}{/Control}");
  await user.keyboard("{Control>}{Enter>}{/Control}{/Enter}");
  expect(onToggle).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(onToggle).toHaveBeenCalledTimes(1);
});
