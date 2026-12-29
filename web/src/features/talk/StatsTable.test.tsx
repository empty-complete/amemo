import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import { settingsWindow } from "../settings/store";
import { StatsTable } from "./StatsTable";
import "./i18n/load";

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage("ru");
});

test("each number leads where one works with it, and the questions to the news, not to the old queue", async () => {
  await i18n.changeLanguage("en");
  const stats = { atoms: 1155, objects: 279, links: 749, review_open: 34, pending_proposals: 7 };
  const show = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  const { router } = await renderWithApp(<StatsTable stats={stats} />, "/records");
  expect(await screen.findByRole("link", { name: "1,155" })).toHaveAttribute("href", "/records");
  await userEvent.click(screen.getByRole("button", { name: "279" }));
  expect(show).toHaveBeenCalledWith("storage/service");
  expect(router.state.location.pathname).toBe("/records");
  expect(screen.getByRole("link", { name: "749" })).toHaveAttribute("href", expect.stringContaining("map"));
  expect(screen.getByRole("link", { name: "34" })).toHaveAttribute("href", "/news");
  expect(screen.getByRole("row", { name: "Questions for you 34" })).toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(4);
});
