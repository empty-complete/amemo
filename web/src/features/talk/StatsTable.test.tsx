import { screen } from "@testing-library/react";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import { StatsTable } from "./StatsTable";
import "./i18n/load";

afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("each number leads where one works with it, and the questions to the news, not to the old queue", async () => {
  await i18n.changeLanguage("en");
  const stats = { atoms: 1155, objects: 279, links: 749, review_open: 34, pending_proposals: 7 };
  await renderWithApp(<StatsTable stats={stats} />);
  expect(await screen.findByRole("link", { name: "1,155" })).toHaveAttribute("href", "/records");
  expect(screen.getByRole("link", { name: "279" })).toHaveAttribute("href", "/base");
  expect(screen.getByRole("link", { name: "749" })).toHaveAttribute("href", expect.stringContaining("map"));
  expect(screen.getByRole("link", { name: "34" })).toHaveAttribute("href", "/news");
  expect(screen.getByRole("row", { name: "Questions for you 34" })).toBeInTheDocument();
  expect(screen.getByRole("row", { name: "Catalyst’s proposals 7" })).toBeInTheDocument();
});
