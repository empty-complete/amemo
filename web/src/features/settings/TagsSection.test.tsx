import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { settingsWindow } from "./store";
import { TagsSection } from "./TagsSection";

const TEAM = "0190a000-0000-7000-8000-00000000c0de";

const asLocalPerson = () =>
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
/** Tags on the first records of the sample: one list per record. */
const tagged = (...lists: string[][]) =>
  lists.forEach((tags, i) => {
    const r = db.records[i];
    if (r) r.tags = tags;
  });
const rows = () => within(screen.getByRole("list", { name: "Теги" })).getAllByRole("listitem");
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail: code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );
const answer = (body: Record<string, unknown>) =>
  HttpResponse.json({ merged: false, changed: 1, links_retired: 0, skipped: [], ...body });

beforeEach(() => {
  for (const r of db.records) r.tags = [];
});

test("every tag by name with its count; the search narrows by any part, # and case aside", async () => {
  tagged(["метрология", "зима"], ["метрология"], ["Зима2"], ["зима10"], ["авиа"]);
  await renderWithApp(<TagsSection />);
  await waitFor(() => expect(rows()).toHaveLength(5));
  expect(rows().map((r) => r.querySelector(".setitem__name")?.textContent)).toEqual([
    "#авиа",
    "#зима",
    "#Зима2",
    "#зима10",
    "#метрология",
  ]);
  expect(rows()[4]).toHaveTextContent("2 записи");
  const user = userEvent.setup();
  const search = screen.getByRole("searchbox", { name: "Найти тег" });
  await user.type(search, "#МЕТ");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent("#метрология");
  await user.clear(search);
  await user.type(search, "олог");
  expect(rows()).toHaveLength(1);
  await user.type(search, "x");
  expect(screen.getByText("Ничего не нашлось")).toBeInTheDocument();
});

test("no tags at all says how to make one", async () => {
  await renderWithApp(<TagsSection />);
  expect(await screen.findByText("Тегов пока нет. Напишите #тег в заметке.")).toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("past 500 rows the list stops and says so", async () => {
  server.use(
    http.get("*/api/v1/tags", () =>
      HttpResponse.json(Array.from({ length: 600 }, (_, i) => ({ tag: `t${i}`, count: 1 }))),
    ),
  );
  await renderWithApp(<TagsSection />);
  await waitFor(() => expect(rows()).toHaveLength(500));
  expect(screen.getByText("Показаны первые 500 из 600. Уточните поиск.")).toBeInTheDocument();
});

test("a failed load offers a retry", async () => {
  server.use(http.get("*/api/v1/tags", () => problem(500, "internal")));
  await renderWithApp(<TagsSection />);
  expect(await screen.findByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("«Переименовать» is there only for the person of the app on this machine", async () => {
  tagged(["метрология"]);
  await renderWithApp(<TagsSection />);
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(screen.queryByRole("button", { name: "Переименовать #метрология" })).toBeNull();
});

test("rename in the row: Esc cancels and keeps Settings open, the same name sends nothing", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  const sent = vi.fn();
  server.events.on("request:start", ({ request }) => {
    if (request.method === "POST") sent(request.url);
  });
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  const button = await screen.findByRole("button", { name: "Переименовать #метрология" });
  expect(button).toHaveTextContent(/^Переименовать$/);
  await user.click(button);
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  expect(field).toHaveFocus();
  expect(field).toHaveValue("метрология");
  const outer = vi.fn();
  document.addEventListener("keydown", outer);
  await user.keyboard("{Escape}");
  document.removeEventListener("keydown", outer);
  expect(outer).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Переименовать #метрология" })).toHaveFocus(),
  );
  await user.click(screen.getByRole("button", { name: "Переименовать #метрология" }));
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(sent).not.toHaveBeenCalled();
  server.events.removeAllListeners("request:start");
});

test("a name the editor would not read as a tag is said under the row; an existing tag passes", async () => {
  asLocalPerson();
  tagged(["метрология"], ["проект/кампус"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #метрология" }));
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  await user.clear(field);
  await user.type(field, "два слова");
  expect(screen.getByRole("alert")).toHaveTextContent("Только буквы, цифры, _ и -");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.clear(field);
  await user.type(field, "проект/кампус");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeEnabled();
});

test("Enter renames: the line of what changed, the search cleared, the focus on the new tag", async () => {
  asLocalPerson();
  tagged(["метрология"], ["метрология", "зима"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.type(await screen.findByRole("searchbox", { name: "Найти тег" }), "метр");
  await user.click(screen.getByRole("button", { name: "Переименовать #метрология" }));
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  await user.clear(field);
  await user.type(field, "#metrology{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent(
    "#метрология → #metrology. Изменено записей: 2",
  );
  expect(screen.getByRole("searchbox", { name: "Найти тег" })).toHaveValue("");
  await waitFor(() => expect(screen.getByRole("button", { name: "Переименовать #metrology" })).toHaveFocus());
  expect(db.records[1]?.tags).toEqual(["metrology", "зима"]);
});

test("the reasons a record kept the tag are links to those records, and the links Catalyst dropped", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  server.use(
    http.post("*/api/v1/tags/rename", () =>
      answer({
        from: "метрология",
        to: "metrology",
        changed: 4,
        links_retired: 2,
        skipped: [
          { why: "pending", count: 3 },
          { why: "team", count: 2, crystal: "Команда", crystal_id: TEAM },
        ],
      }),
    ),
  );
  const close = vi.spyOn(settingsWindow, "close");
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #метрология" }));
  await user.type(screen.getByRole("textbox"), "x{Enter}");
  const status = await screen.findByRole("status");
  const pending = within(status).getByRole("link", {
    name: "Ждут вашего решения в «Новом», тег остался: 3",
  });
  expect(pending.getAttribute("href")).toContain("/records?tag=");
  expect(decodeURIComponent(pending.getAttribute("href") ?? "")).toContain("метрология");
  expect(pending.getAttribute("href")).not.toContain("crystal=");
  const team = within(status).getByRole("link", { name: "«Команда» — облачный кристалл, тег остался: 2" });
  // the records of the cloud crystal open there, whatever the switcher says
  expect(team.getAttribute("href")).toContain(`crystal=${TEAM}`);
  expect(status).toHaveTextContent("Снято связей Каталиста с этим тегом: 2.");
  rememberCrystal(TEAM);
  await user.click(pending);
  expect(close).toHaveBeenCalled();
  expect(localStorage.getItem("amemo.crystal")).toBeNull();
});

test("nothing changed says so; a gone tag closes the edit; another error stays under the row", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  let reply = () => answer({ from: "метрология", to: "metrology", changed: 0 });
  server.use(http.post("*/api/v1/tags/rename", () => reply()));
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  const rename = async () => {
    await user.click(await screen.findByRole("button", { name: "Переименовать #метрология" }));
    await user.type(screen.getByRole("textbox"), "x{Enter}");
  };
  await rename();
  expect(await screen.findByRole("status")).toHaveTextContent("#метрология: ничего не изменено");
  reply = () => problem(500, "internal");
  await rename();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toBeInTheDocument();
  reply = () => problem(404, "tag_not_found");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
  expect(screen.getByRole("status")).toHaveTextContent("Тега #метрология уже нет");
});

test("a name another tag has asks to merge into the tag the service names", async () => {
  asLocalPerson();
  tagged(["yfxer"], ["Научка"], ["Научка"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #yfxer" }));
  const field = screen.getByRole("textbox");
  await user.clear(field);
  await user.type(field, "научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Объединить #yfxer с #Научка?");
  expect(dialog).toHaveTextContent("1 запись получит #Научка.");
  expect(dialog).not.toHaveTextContent("останется");
  expect(dialog).toHaveTextContent("Разделить обратно будет нельзя.");
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Отмена" })).toHaveFocus());
  const leave = holdLeaving();
  await user.keyboard("{Escape}");
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await waitFor(() => expect(field).toHaveFocus());
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("научка");
  expect(db.records[0]?.tags).toEqual(["yfxer"]);
  // the edit stays open and takes the focus back
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
  await user.keyboard("{Enter}");
  const again = await screen.findByRole("alertdialog");
  await user.click(within(again).getByRole("button", { name: /Объединить/ }));
  await waitFor(() => expect(again.closest(".modal-overlay")).toHaveAttribute("inert"));
  await leave.done();
  expect(await screen.findByRole("status")).toHaveTextContent("#yfxer → #Научка. Изменено записей: 1");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(db.records[0]?.tags).toEqual(["Научка"]);
  // once the dialog is gone the focus is on the button of the merged tag
  await waitFor(() => expect(screen.getByRole("button", { name: "Переименовать #Научка" })).toHaveFocus());
});

test("the merge question says how many records change and how many keep the old tag", async () => {
  asLocalPerson();
  tagged(["yfxer"], ["Научка"]);
  server.use(
    http.post("*/api/v1/tags/rename", () =>
      problem(409, "tag_exists", { target: { tag: "Научка", count: 1, change: 4, stay: 3 } }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #yfxer" }));
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "Научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("4 записи получат #Научка. У 3 останется #yfxer.");
});

test("a merge into a tag with a space asks to rename that tag first", async () => {
  asLocalPerson();
  tagged(["yfxer"], ["два слова"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #yfxer" }));
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "два слова{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Сначала переименуйте «два слова»: #тег пишут без пробелов и знаков.",
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(db.records[0]?.tags).toEqual(["yfxer"]);
});

test("Esc on the edit buttons cancels the edit only, and does nothing while the rename runs", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  let release = () => {};
  server.use(
    http.post(
      "*/api/v1/tags/rename",
      () =>
        new Promise<Response>((done) => {
          release = () => done(answer({ from: "метрология", to: "metrology", changed: 1 }));
        }),
    ),
  );
  const escaped = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(
    // biome-ignore lint/a11y/noStaticElementInteractions: stands for the settings window that Esc would close
    <div onKeyDown={(e) => e.key === "Escape" && escaped()}>
      <TagsSection />
    </div>,
  );
  await user.click(await screen.findByRole("button", { name: "Переименовать #метрология" }));
  await user.type(screen.getByRole("textbox"), "x");
  await user.tab();
  expect(screen.getByRole("button", { name: "Сохранить" })).toHaveFocus();
  // the first Esc may only close the tooltip of the focused button
  await user.keyboard("{Escape}");
  if (screen.queryByRole("textbox")) await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(escaped).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Переименовать #метрология" }));
  await user.type(screen.getByRole("textbox"), "x{Enter}");
  // the field waits for the answer; Esc while it runs keeps the edit
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveAttribute("aria-busy", "true"));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("textbox")).toBeInTheDocument();
  expect(escaped).not.toHaveBeenCalled();
  release();
  expect(await screen.findByText(/Изменено записей: 1/)).toBeInTheDocument();
});

test("the edited row stays while the search hides the others; a new edit clears the last result", async () => {
  asLocalPerson();
  tagged(["метрология"], ["зима"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #метрология" }));
  await user.type(screen.getByRole("textbox"), "-1");
  await user.type(screen.getByRole("searchbox"), "зим");
  expect(screen.getByRole("textbox")).toHaveValue("метрология-1");
  expect(screen.getByRole("searchbox")).toHaveFocus();
  await user.clear(screen.getByRole("searchbox"));
  await user.click(screen.getByRole("textbox"));
  await user.keyboard("{End}{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent("Изменено записей: 1");
  await user.click(screen.getByRole("button", { name: "Переименовать #зима" }));
  expect(screen.queryByRole("status")).toBeNull();
});

test("a new case of a tag with a slash is checked as a new name, as the service does", async () => {
  asLocalPerson();
  tagged(["проект/кампус"]);
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #проект/кампус" }));
  const field = screen.getByRole("textbox");
  await user.clear(field);
  await user.type(field, "Проект/Кампус");
  expect(screen.getByRole("alert")).toHaveTextContent("Только буквы, цифры, _ и -");
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.clear(field);
  await user.type(field, "проект/кампус");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeEnabled();
});

test("a target that changed meanwhile is asked again in the same window", async () => {
  asLocalPerson();
  tagged(["yfxer"], ["Научка"]);
  const bodies: unknown[] = [];
  server.use(
    http.post("*/api/v1/tags/rename", async ({ request }) => {
      const body = (await request.json()) as { merge: boolean };
      bodies.push(body);
      return problem(409, "tag_exists", {
        target: body.merge ? { tag: "НАУЧКА", count: 5 } : { tag: "Научка", count: 1 },
      });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<TagsSection />);
  await user.click(await screen.findByRole("button", { name: "Переименовать #yfxer" }));
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: /Объединить/ }));
  await waitFor(() =>
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Объединить #yfxer с #НАУЧКА?"),
  );
  expect(bodies).toEqual([
    { from: "yfxer", to: "научка", merge: false },
    { from: "yfxer", to: "Научка", merge: true },
  ]);
});

test("the tag filter in the address and on the map follows the rename", async () => {
  asLocalPerson();
  tagged(["yfxer"]);
  localStorage.setItem("amemo.map.scope", JSON.stringify({ tag: ["yfxer", "a"], kind: "note" }));
  const user = userEvent.setup();
  const { router } = await renderWithApp(
    <TagsSection />,
    `/records?tag=${encodeURIComponent(JSON.stringify(["yfxer"]))}`,
  );
  await user.click(await screen.findByRole("button", { name: "Переименовать #yfxer" }));
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "научка{Enter}");
  await screen.findByRole("status");
  expect(JSON.parse(localStorage.getItem("amemo.map.scope") ?? "{}")).toEqual({
    tag: ["научка", "a"],
    kind: "note",
  });
  await waitFor(() => expect((router.state.location.search as { tag?: string[] }).tag).toEqual(["научка"]));
  localStorage.removeItem("amemo.map.scope");
});
