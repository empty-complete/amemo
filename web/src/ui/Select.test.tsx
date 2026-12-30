// The quiet word of an entry (data-note) belongs to the list: the closed field says only the name.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../test/render";
import { selectTrigger } from "../test/select";
import { Select } from "./Select";

test("an entry says its note in the list and is still read by its name", async () => {
  await renderWithApp(
    <Select label="Аккаунт" value="own" onChange={() => {}}>
      <option value="own" data-note="вход">
        Вера
      </option>
      <option value="drop" data-tone="bad">
        Удалить
      </option>
    </Select>,
  );
  await userEvent.click(selectTrigger("Аккаунт"));
  const own = await screen.findByRole("option", { name: /^Вера\s*вход$/ });
  expect(own.querySelector(".crymenu__note")?.textContent).toBe("вход");
  const drop = screen.getByRole("option", { name: "Удалить" });
  expect(drop.querySelector(".crymenu__note")).toBeNull();
  expect(drop.querySelector('[data-tone="bad"]')).not.toBeNull();
});
