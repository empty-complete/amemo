import { screen } from "@testing-library/react";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import { StatsCard } from "./Stats";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test.each([12, 896])("the four counts omit the old queue even with %i items", async (review_open) => {
  const stats = { atoms: 1155, entities: 0, objects: 279, links: 749, review_open, pending_proposals: 7 };
  await renderWithApp(<StatsCard stats={stats} />);
  const records = await screen.findByText("Records");
  const hint = "One thought, fact or decision with its source.";
  expect(records.closest("div")).toHaveAttribute("data-tip", hint);
  expect(screen.queryByText(/Entities|Wait for review|Open the review/)).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(3);
  expect(screen.getByRole("link", { name: "1,155" })).toHaveAttribute("href", "/records");
  expect(screen.getByRole("link", { name: "279" })).toHaveAttribute("href", "/base");
  expect(screen.getByRole("link", { name: "749" })).toHaveAttribute("href", expect.stringContaining("map"));
  expect(screen.getByRole("button", { name: "7" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check with another model" })).toBeNull();
});
