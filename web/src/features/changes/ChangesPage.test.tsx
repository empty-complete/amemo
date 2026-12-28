import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { HOLD } from "../news/guard";
import { ChangesPage, pieces } from "./ChangesPage";
import { type ChangeEvent, visibleEvent } from "./event";

test("the day shows the person, the record and the crystal, without queue events", async () => {
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  const today = await screen.findByRole("region", { name: "Сегодня" });
  expect(within(today).getAllByText("Вы").length).toBeGreaterThan(0);
  expect(within(today).getAllByRole("link").length).toBeGreaterThan(0);
  expect(screen.queryByText(/Ждёт проверки/)).toBeNull();
  expect(screen.queryByText("Checker")).toBeNull();
});

test("only changes that put a record away or bring it back are visible", () => {
  const base: ChangeEvent = { id: "1", type: "status", at: "2026-03-16T13:00:00Z" };
  expect(visibleEvent({ ...base, status: "verified" })).toBe(false);
  expect(visibleEvent({ ...base, status: "auto_verified" })).toBe(false);
  expect(visibleEvent({ ...base, status: "deprecated" })).toBe(true);
  expect(visibleEvent({ ...base, status: "verified", returned: true })).toBe(true);
  expect(visibleEvent({ ...base, type: "review", review_state: "none" })).toBe(false);
});

test("a partial or mixed batch never offers to revert records the person did not see", () => {
  const make = (id: string, revision = 1): ChangeEvent => ({
    at: "2026-03-16T13:00:00Z",
    type: "revision",
    id,
    revision,
    changeset: "batch",
    agent: "model:extractor",
    whole_batch: true,
  });
  const rows = [make("a"), make("b"), make("c")];
  expect(pieces(rows, rows)[0]?.canTake).toBe(true);
  expect(pieces(rows, rows.slice(1))[0]?.canTake).toBe(false);
  const mixed = [...rows, make("d", 2)];
  expect(pieces(mixed, mixed)[0]?.canTake).toBe(false);
});

test("remove all asks in place and the new action ignores the second press", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ChangesPage who="model" since="ever" />, "/changes");
  const take = await screen.findByRole("button", { name: "Убрать все" });
  await user.dblClick(take);
  expect(screen.getByText("Убрать 2 записи?")).toBeVisible();
  const confirm = screen.getByRole("button", { name: "Убрать" });
  await user.click(confirm);
  expect(confirm).toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  await user.click(confirm);
  expect(await screen.findByRole("button", { name: "Отменить" })).toBeVisible();
});
