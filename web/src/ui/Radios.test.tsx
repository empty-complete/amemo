import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Radios } from "./Radios";

function Folders() {
  const [to, setTo] = useState<string | null>(null);
  return (
    <Radios
      label="Папка"
      value={to}
      onChange={setTo}
      options={[
        { value: "a", label: "Обходы", detail: "3 записи" },
        { value: "a/b", label: "Весна", depth: 1 },
        { value: "c", label: "Чужая", disabled: true },
      ]}
    />
  );
}

test("one of several: a row says its name and its second line; one that cannot be taken stays", async () => {
  const user = userEvent.setup();
  render(<Folders />);
  const first = screen.getByRole("radio", { name: "Обходы 3 записи" });
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  await user.click(screen.getByText("3 записи"));
  expect(first).toBeChecked();
  // the arrows go over the one that cannot be taken
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("radio", { name: "Весна" })).toBeChecked();
  await user.keyboard("{ArrowDown}");
  expect(first).toBeChecked();
  await user.click(screen.getByText("Чужая"));
  expect(first).toBeChecked();
  // a folder in a folder stands further right
  expect(screen.getByText("Весна").closest("label")?.style.paddingInlineStart).toContain("1rem");
});

test("a press that acts at once: the chosen row can be pressed too, the arrows change nothing", async () => {
  const user = userEvent.setup();
  const act = vi.fn();
  render(
    <Radios
      atOnce
      label="Заголовок"
      value="now"
      onChange={act}
      options={[
        { value: "now", label: "Мачта" },
        { value: "mine", label: "Мачта М-2" },
      ]}
    />,
  );
  await user.click(screen.getByText("Мачта"));
  expect(act.mock.calls).toEqual([["now"]]);
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("radio", { name: "Мачта М-2" })).toHaveFocus();
  expect(act).toHaveBeenCalledTimes(1);
  await user.keyboard(" ");
  expect(act.mock.calls).toEqual([["now"], ["mine"]]);
  expect(screen.getByRole("radio", { name: "Мачта" })).toBeChecked();
});
