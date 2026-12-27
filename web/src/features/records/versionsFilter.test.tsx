// The filter «Версии» belongs to one cloud crystal (the service answers 400 or not_cloud otherwise).
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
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
  const records = vi.fn();
  server.use(
    http.get("/api/v1/records", () => {
      records();
      return HttpResponse.json({ items: [] });
    }),
  );
  await renderWithApp(
    <RecordFilters value={{ versions: "look" }} onChange={onChange} />,
    `/records?crystal=${TEAM}`,
  );
  await userEvent.click(await screen.findByRole("button", { name: /^Версии:/ }));
  expect(await screen.findAllByRole("option")).toHaveLength(6);
  expect(records).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalledWith({ versions: undefined });
});
