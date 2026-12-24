import { screen, within } from "@testing-library/react";
import { i18n } from "../../app/i18n";
import { renderWithApp } from "../../test/render";
import { StatsCard } from "./Stats";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("each number is a link with a glossary word and a hover sentence; the dead entity count is gone", async () => {
  await renderWithApp(
    <StatsCard
      stats={{
        atoms: 1155,
        entities: 0,
        objects: 279,
        links: 749,
        review_open: 12,
        pending_proposals: 7,
      }}
    />,
  );
  await screen.findByText("Atoms");
  expect(screen.queryByText(/Entities/)).toBeNull();
  const review = screen
    .getByText("Wait for review")
    .closest("div") as HTMLElement;
  expect(review).toHaveAttribute(
    "title",
    "Records and edits that a person must check.",
  );
  expect(within(review).getByRole("link", { name: "12" })).toHaveAttribute(
    "href",
    "/review",
  );
  expect(screen.getByRole("link", { name: "1,155" })).toHaveAttribute(
    "href",
    "/records",
  );
  expect(screen.getByRole("button", { name: "7" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Check with another model" }),
  ).toBeNull();
});

test("a large review queue offers only to open the queue", async () => {
  await renderWithApp(
    <StatsCard
      stats={{
        atoms: 1155,
        objects: 279,
        links: 749,
        review_open: 896,
        pending_proposals: 7,
      }}
    />,
  );
  expect(
    await screen.findByRole("link", { name: "Open the review" }),
  ).toHaveAttribute("href", "/review");
  expect(
    screen.queryByRole("button", { name: "Check with another model" }),
  ).toBeNull();
});
