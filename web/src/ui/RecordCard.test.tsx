import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { i18n } from "../app/i18n";
import { server } from "../mocks/node";
import { renderWithApp } from "../test/render";
import { RecordCard, RecordCards } from "./RecordCard";

const known = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  await i18n.changeLanguage("ru");
});

test("a card shows the title and the record's own text and opens the record", async () => {
  await renderWithApp(<RecordCards label="Records" items={[{ ref: known, summary: { label: "Hint" } }]} />);
  const card = await screen.findByRole("link", { name: /В-2 завышает влажность при обмерзании/ });
  expect(card.getAttribute("href")).toContain(encodeURIComponent(known));
  expect(screen.getByRole("list", { name: "Records" })).toBeInTheDocument();
  expect(card.querySelector(".reccard__text")?.textContent).not.toBe("");
  expect(card.querySelector("time")).not.toBeNull();
});

test("a card of a news answer says what happened and who did it, beside the record's own text", async () => {
  const event = "Decision · Boris · 2026-12-20";
  await renderWithApp(<RecordCard refId={known} summary={{ label: "Hint", snippet: event, event }} />);
  const card = await screen.findByRole("link", { name: /В-2 завышает влажность при обмерзании/ });
  expect(card.querySelector(".reccard__event")?.textContent).toBe(event);
  expect(card.querySelector(".reccard__text")?.textContent).not.toBe(event);
});

test("a missing record is a plain disabled card with the reason", async () => {
  await renderWithApp(
    <RecordCard refId="atm:0193b7c2-5e1a-7d40-9f2e-0000000fffff" summary={{ label: "Old note" }} />,
  );
  expect(await screen.findByText("This record no longer exists.")).toBeInTheDocument();
  expect(screen.getByText("Old note").closest("[aria-disabled]")).not.toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
});

test("a record the person may not open says so", async () => {
  server.use(
    http.get("/api/v1/records/:ref", () =>
      HttpResponse.json(
        { type: "about:blank", title: "Forbidden", status: 403, code: "forbidden", detail: "no" },
        { status: 403, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<RecordCard refId={known} />);
  expect(await screen.findByText("You cannot open this record.")).toBeInTheDocument();
  expect(screen.queryByRole("link")).toBeNull();
});
