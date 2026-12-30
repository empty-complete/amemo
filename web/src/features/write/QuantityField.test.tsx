// The number of a property: what is typed stays as it is typed, and a value from outside (another person set it in a
// shared text) takes its place.
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import templates from "../../mocks/fixtures/templates.json";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { FieldControl, FormRow } from "./fields";
import { type Draft, emptyDraft, type Quantity, type Template } from "./proposal";

const parameter = (templates as Template[]).find((t) => t.code === "parameter");
type Outside = { set: (value: Quantity) => void; now: () => unknown };

function Form({ outside }: { outside: Outside }) {
  const [d, setD] = useState<Draft>({
    ...emptyDraft("parameter"),
    values: { value: { amount: 2, unit: "%" } },
  });
  outside.set = (value) => setD((was) => ({ ...was, values: { ...was.values, value } }));
  outside.now = () => d.values.value;
  const field = parameter?.form.find((f) => f.key === "value");
  if (!field) throw new Error("Missing value field");
  const p = { template: parameter, draft: d, labels: {}, issues: {}, onChange: setD };
  return (
    <dl className="facts facts--edit">
      <FormRow p={p} f={field} />
    </dl>
  );
}

test("empty selects show the words of the field", async () => {
  const outside: Outside = { set: () => {}, now: () => null };
  await renderWithApp(
    <>
      <Form outside={outside} />
      <FieldControl
        f={{ key: "place", path: "place", type: "choice", label: { ru: "Место" } }}
        value=""
        labels={{}}
        onChange={() => {}}
      />
    </>,
  );
  act(() => outside.set({}));
  for (const word of ["Величина", "Единица", "Место"]) expect(selectTrigger(word)).toHaveTextContent(word);
});

test("a number half typed stays as typed; a value set elsewhere is shown", async () => {
  const user = userEvent.setup();
  const outside: Outside = { set: () => {}, now: () => null };
  await renderWithApp(<Form outside={outside} />);
  const field = await screen.findByRole("textbox", { name: "Значение" });
  expect(field.closest("dd")).toBeInTheDocument();
  expect(field).toHaveValue("2");
  await user.clear(field);
  await user.type(field, "1,");
  expect(field).toHaveValue("1,");
  await user.type(field, "50");
  expect(field).toHaveValue("1,50");
  expect(outside.now()).toMatchObject({ amount: 1.5, unit: "%" });
  act(() => outside.set({ amount: 7.5, unit: "%" }));
  expect(field).toHaveValue("7,5");
  act(() => outside.set({ value_text: "около 8", unit: "%" }));
  expect(field).toHaveValue("около 8");
});
