import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { RecordFilter } from "../../api/queries";
import { renderWithApp } from "../../test/render";
import { RecordFilters } from "./RecordFilters";

test("every author of the list has a chip, and its cross takes off that author alone", async () => {
  const user = userEvent.setup();
  const told: RecordFilter[] = [];
  function Filters() {
    const [value, setValue] = useState<RecordFilter>({ author: "mine,agents" });
    const change = (f: RecordFilter) => {
      told.push(f);
      setValue(f);
    };
    return <RecordFilters value={value} onChange={change} />;
  }
  await renderWithApp(<Filters />);
  await user.click(await screen.findByRole("button", { name: "Убрать фильтр «Я»" }));
  expect(told).toEqual([{ author: "agents" }]);
  expect(screen.queryByRole("button", { name: "Убрать фильтр «Я»" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Убрать фильтр «Агенты»" }));
  expect(told.at(-1)).toEqual({ author: undefined });
});
