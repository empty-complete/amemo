import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Field, type Wrong } from "./Field";

function Form() {
  const [name, setName] = useState("");
  const [wrong, setWrong] = useState<Wrong | null>(null);
  return (
    <>
      <Field label="Имя" wrong={wrong}>
        {(input) => (
          <input
            {...input}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setWrong(null);
            }}
          />
        )}
      </Field>
      <button type="button" onClick={() => !name && setWrong({ text: "Напишите имя" })}>
        Готово
      </button>
    </>
  );
}

test("what is wrong stands under its field after a press, and every press puts the cursor there", async () => {
  const user = userEvent.setup();
  render(<Form />);
  const field = screen.getByRole("textbox", { name: "Имя" });
  const done = screen.getByRole("button", { name: "Готово" });
  expect(field).not.toHaveAttribute("aria-invalid");
  await user.click(done);
  expect(field).toHaveFocus();
  expect(field).toBeInvalid();
  expect(field).toHaveAccessibleDescription("Напишите имя");
  expect(screen.getByRole("alert")).toHaveTextContent("Напишите имя");
  await user.click(done);
  expect(field).toHaveFocus();
  await user.type(field, "А");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(field).not.toHaveAccessibleDescription();
});
