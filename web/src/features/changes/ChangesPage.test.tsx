import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { i18n } from "../../app/i18n";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { HOLD } from "../news/guard";
import { ChangesPage, pieces, what } from "./ChangesPage";
import { type ChangeEvent, visibleEvent } from "./event";

test("the day shows the person, the record and the crystal, without queue events", async () => {
  await renderWithApp(<ChangesPage who="all" since="ever" />, "/changes");
  const today = await screen.findByRole("region", { name: "Сегодня" });
  expect(within(today).getAllByText("Вы").length).toBeGreaterThan(0);
  expect(within(today).getAllByRole("link").length).toBeGreaterThan(0);
  expect(screen.queryByText(/Ждёт проверки/)).toBeNull();
  expect(screen.queryByText("Checker")).toBeNull();
});

test("the summary names a single changed value and leaves the author in the author column", () => {
  const values = (amount: number) => [
    { amount, unit: "kN" },
    { amount: 45, unit: "m" },
  ];
  const event: ChangeEvent = {
    id: "1",
    at: "2026-03-16T13:00:00Z",
    type: "revision",
    agent: "person:anna",
    changes: [{ path: "/content/values", before: values(41), after: values(46) }],
  };
  expect(what(event, i18n.t, "ru")).toBe("41 кН → 46 кН");
  const changes = ["/body", "/label"].map((path) => ({ path, before: "a", after: "b" }));
  expect(what({ ...event, changes }, i18n.t, "ru")).toBe("Текст, название");
  expect(what({ ...event, type: "link_created" }, i18n.t, "ru")).toBe("новая связь");
});

test("only changes that put a record away or bring it back are visible", () => {
  const base: ChangeEvent = { id: "1", type: "status", at: "2026-03-16T13:00:00Z" };
  expect(visibleEvent({ ...base, status: "verified" })).toBe(false);
  expect(visibleEvent({ ...base, status: "auto_verified" })).toBe(false);
  expect(visibleEvent({ ...base, status: "deprecated" })).toBe(true);
  expect(visibleEvent({ ...base, status: "verified", returned: true })).toBe(true);
  expect(visibleEvent({ ...base, type: "review", review_state: "none" })).toBe(false);
});

test("one row per record keeps its latest matching event, including links", () => {
  const events: ChangeEvent[] = [
    { type: "revision", ref: "a", id: "1", at: "2026-03-16T13:00:00Z", agent: "person:anna" },
    { type: "revision", ref: "b", id: "2", at: "2026-03-16T13:01:00Z", agent: "person:anna" },
    { type: "link_created", src: "a", id: "3", at: "2026-03-16T13:02:00Z", agent: "model:extractor" },
  ];
  expect(pieces(events, events).map((row) => row.top.id)).toEqual(["3", "2"]);
  expect(pieces(events, events.slice(0, 2)).map((row) => row.top.id)).toEqual(["2", "1"]);
});

test("a whole mixed batch asks once about the new records and the edits", async () => {
  const make = (id: string, revision = 1): ChangeEvent => ({
    at: "2026-03-16T13:00:00Z",
    type: "revision",
    id,
    revision,
    changeset: "0193b7c2-5e1a-7d40-9f2e-0000000000c5",
    agent: "model:extractor",
    whole_batch: true,
  });
  const rows = [make("a"), make("b"), make("c")];
  expect(pieces(rows, rows)[0]?.canTake).toBe(true);
  expect(pieces(rows, rows.slice(1))[0]?.canTake).toBe(false);
  const mixed = [...rows, make("d", 2)];
  expect(pieces(mixed, mixed)[0]?.canTake).toBe(true);
  server.use(
    http.get("/api/v1/changes", () =>
      HttpResponse.json({ ref: null, since: null, until: null, events: mixed }),
    ),
  );
  await renderWithApp(<ChangesPage who="model" since="ever" />, "/changes");
  expect(await screen.findByRole("button", { name: "Новые записи и правки 4" })).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Вернуть всё" }));
  expect(screen.getByText("Убрать 3 записи и вернуть 1?")).toBeVisible();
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
  expect(await screen.findByRole("button", { name: "Отменить" })).toHaveFocus();
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("button", { name: "Убрать все" })).toHaveFocus();
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Нет" })).toHaveFocus();
  await new Promise((resolve) => setTimeout(resolve, HOLD + 10));
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Убрать все" })).toHaveFocus();
});
