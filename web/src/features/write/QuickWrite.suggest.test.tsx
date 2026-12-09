import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { TopBar } from "../../app/shell/TopBar";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { resetQueue } from "./submitQueue";

vi.mock("../map/MapCanvas", () => ({ default: () => null }));

const HUMIDITY = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const MAST = "atm:0193b7c2-5e1a-7d40-9f2e-000000000005";

afterEach(() => {
  window.localStorage.clear();
  resetQueue();
});

async function startCapture() {
  await userEvent.click(screen.getByRole("button", { name: "Запомнить" }));
  const sheet = await screen.findByRole("dialog");
  return within(sheet).getByRole("textbox");
}

const noteWith = (text: string) =>
  db.records.find(
    (r) =>
      r.kind_or_class === "note" &&
      (db.views[r.ref]?.payload as { body?: { ru?: string } })?.body?.ru === text,
  );

test("@ suggests objects only; the pick becomes a removable «О чём» pill sent in about", async () => {
  const puts: { about: string | null }[] = [];
  server.use(
    http.put("/api/v1/drafts/:id", async ({ request }) => {
      puts.push((await request.json()) as { about: string | null });
      return HttpResponse.json({ id: "x", saved: "device", updated: "2026-12-09T00:00:00.000Z" });
    }),
  );
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Проверить @влажн");
  const humidity = await screen.findByRole("option", { name: "Датчик влажности В-2" });
  // parameters, lessons and other non-object atoms that mention the word are not objects
  expect(screen.queryByRole("option", { name: /Погрешность влажности/ })).toBeNull();
  await userEvent.click(humidity);
  expect(field).toHaveValue("Проверить ");
  expect(screen.getByText("О чём: Датчик влажности В-2")).toBeVisible();
  expect(screen.queryByRole("listbox")).toBeNull();

  await userEvent.type(field, "@мачт");
  await userEvent.click(await screen.findByRole("option", { name: "Мачта М-2" }));
  await userEvent.type(field, "и крепление");
  expect(screen.getByText("О чём: Мачта М-2")).toBeVisible();
  // the device copy holds one reference: the first picked object
  await waitFor(() => expect(puts.at(-1)?.about).toBe(HUMIDITY));

  await userEvent.type(field, " @станц");
  await userEvent.click(await screen.findByRole("option", { name: "Метеостанция МС-1" }));
  await userEvent.click(screen.getByRole("button", { name: "Убрать Метеостанция МС-1" }));
  expect(screen.queryByText("О чём: Метеостанция МС-1")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(noteWith("Проверить и крепление ")).toBeDefined());
  expect(noteWith("Проверить и крепление ")?.about.map((a) => a.ref)).toEqual([HUMIDITY, MAST]);
});

test("# suggests tags with their counts and inserts the tag", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Иней #мет");
  await userEvent.click(await screen.findByRole("option", { name: /#метео/ }));
  expect(field).toHaveValue("Иней #метео ");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("[[ suggests records and inserts a link", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  // [ opens a key descriptor in user-event: [[ types one bracket
  await userEvent.type(field, "См. [[[[Точка");
  await userEvent.click(await screen.findByRole("option", { name: "Точка росы" }));
  expect(field).toHaveValue("См. [[Точка росы]] ");
});

test("Escape closes the list and keeps the text and the sheet", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Про @мачт");
  await screen.findByRole("option", { name: "Мачта М-2" });
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(field).toHaveValue("Про @мачт");
  // typing again reopens the list
  await userEvent.type(field, "а");
  expect(await screen.findByRole("option", { name: "Мачта М-2" })).toBeVisible();
});

test("arrows and Enter pick a suggestion; Enter never submits while the list is open", async () => {
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Про @датчик");
  const first = await screen.findByRole("option", { name: "Датчик температуры Т-1" });
  expect(first).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowDown}");
  const second = screen.getByRole("option", { name: "Датчик влажности В-2" });
  expect(second).toHaveAttribute("aria-selected", "true");
  expect(field).toHaveAttribute("aria-activedescendant", second.id);
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(screen.getByText("О чём: Датчик влажности В-2")).toBeVisible();
  expect(field).toHaveValue("Про ");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(db.submits).toBe(0);
});

test("a private span sends no search with its text", async () => {
  const asked: string[] = [];
  const record = ({ request }: { request: Request }) => {
    asked.push(new URL(request.url).searchParams.get("q") ?? "");
    return HttpResponse.json([]);
  };
  server.use(http.get("/api/v1/suggest", record), http.get("/api/v1/tags", record));
  await renderWithApp(<TopBar />);
  const field = await startCapture();
  await userEvent.type(field, "Открыто <private>тайна @секрет #скрыт");
  await new Promise((done) => setTimeout(done, 600));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(asked.join(" ")).not.toMatch(/секрет|скрыт/);
  // after the span closes, the public word is searched again
  await userEvent.type(field, "</private> @мачт");
  await waitFor(() => expect(asked).toContain("мачт"));
  expect(asked.join(" ")).not.toMatch(/секрет|скрыт/);
});
