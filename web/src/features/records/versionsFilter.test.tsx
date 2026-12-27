// The filter «Версии» belongs to one cloud crystal (the service answers 400 or not_cloud otherwise).
import { screen, waitFor } from "@testing-library/react";
import { MAIN_CRYSTAL } from "../../mocks/db";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { RecordFilters } from "./RecordFilters";

beforeEach(() => connectTeam());

test("a personal crystal drops the versions filter", async () => {
  const onChange = vi.fn();
  await renderWithApp(
    <RecordFilters value={{ versions: "look" }} onChange={onChange} />,
    `/records?crystal=${MAIN_CRYSTAL}`,
  );
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ versions: undefined }));
});

test("a cloud crystal keeps the versions filter", async () => {
  const onChange = vi.fn();
  await renderWithApp(
    <RecordFilters value={{ versions: "look" }} onChange={onChange} />,
    `/records?crystal=${TEAM}`,
  );
  await screen.findByRole("button", { name: /^Версии:/ });
  expect(onChange).not.toHaveBeenCalledWith({ versions: undefined });
});
