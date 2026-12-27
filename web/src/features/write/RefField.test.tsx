import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { RefField } from "./fields";
import type { FormField } from "./proposal";

const field: FormField = {
  key: "tests",
  path: "links.tests",
  label: { ru: "Проверяет", en: "Tests" },
  type: "record",
};
const ONE = "atm:01a292a2-77b1-7888-8989-000000000009";
const TWO = "atm:01a292a2-77b1-7888-8989-000000000010";

function Host() {
  const [value, setValue] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  return (
    <>
      <RefField
        f={field}
        value={value}
        labels={labels}
        onChange={(v, l) => {
          setValue(v);
          setLabels(l);
        }}
      />
      <button type="button">После поля</button>
    </>
  );
}

test("after a pick the empty list closes and the rest of the page stays readable", async () => {
  const user = userEvent.setup();
  // the only record: once picked, the list for the empty query is empty
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([{ ref: ONE, target: "atom", kind_or_class: "hypothesis", label: "Клей держит" }]),
    ),
  );
  await renderWithApp(<Host />);
  await user.type(screen.getByRole("combobox", { name: "Проверяет" }), "Кле");
  await user.click(await screen.findByRole("option", { name: "Клей держит" }));
  expect(await screen.findByText("Клей держит")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  // nothing hides the page from a screen reader: the button after the field is still in the tree
  expect(screen.getByRole("button", { name: "После поля" })).toBeInTheDocument();
});

test("a pick closes the list, so Tab adds nothing from under the pointer", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("*/api/v1/suggest", () =>
      HttpResponse.json([
        { ref: ONE, target: "atom", kind_or_class: "hypothesis", label: "Клей держит" },
        { ref: TWO, target: "atom", kind_or_class: "hypothesis", label: "Клей не держит" },
      ]),
    ),
  );
  await renderWithApp(<Host />);
  await user.type(screen.getByRole("combobox", { name: "Проверяет" }), "Кле");
  await user.click(await screen.findByRole("option", { name: "Клей держит" }));
  expect(await screen.findByRole("button", { name: "Убрать Клей держит" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  await user.tab();
  expect(screen.queryByRole("button", { name: "Убрать Клей не держит" })).toBeNull();
});
