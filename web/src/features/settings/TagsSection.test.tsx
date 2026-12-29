import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { rememberCrystal } from "../crystals/choice";
import { SettingsMessage } from "./Message";
import { settingsWindow } from "./store";
import { TagsSection } from "./TagsSection";

const Page = () => (
  <>
    <TagsSection />
    <SettingsMessage />
  </>
);

afterEach(() => {
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
});

async function choose(user: ReturnType<typeof userEvent.setup>, tag: string, name = "Переименовать") {
  const button = await screen.findByRole("button", { name: `Ещё, #${tag}` });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await user.click(await screen.findByRole("menuitem", { name }));
}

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
  await renderWithApp(<Page />);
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
  await user.click(screen.getByRole("button", { name: "Очистить" }));
  expect(search).toHaveFocus();
  expect(search).toHaveValue("");
  await user.type(search, "олог");
  expect(rows()).toHaveLength(1);
  await user.type(search, "x");
  expect(screen.getByText("Ничего не нашлось")).toBeInTheDocument();
});

test("no tags at all says how to make one", async () => {
  const { router } = await renderWithApp(<Page />);
  expect(await screen.findByText("Тегов пока нет. Напишите #тег в записи")).toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Записать" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
});

test("past 500 rows the list stops and says so", async () => {
  server.use(
    http.get("*/api/v1/tags", () =>
      HttpResponse.json(Array.from({ length: 600 }, (_, i) => ({ tag: `t${i}`, count: 1 }))),
    ),
  );
  await renderWithApp(<Page />);
  await waitFor(() => expect(rows()).toHaveLength(500));
  expect(screen.getByText("Показаны первые 500 из 600. Уточните поиск.")).toBeInTheDocument();
});

test("a failed load offers a retry", async () => {
  server.use(http.get("*/api/v1/tags", () => problem(500, "internal")));
  await renderWithApp(<Page />);
  expect(await screen.findByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("«Переименовать» is there only for the person of the app on this machine", async () => {
  tagged(["метрология"]);
  const { router } = await renderWithApp(<Page />);
  const user = userEvent.setup();
  const more = await screen.findByRole("button", { name: "Ещё, #метрология" });
  await waitFor(() => expect(more).toBeEnabled());
  await user.click(more);
  expect(await screen.findAllByRole("menuitem")).toHaveLength(1);
  await user.click(screen.getByRole("menuitem", { name: "Показать записи" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(router.state.location.search).toMatchObject({ tag: ["метрология"] });
});

test("tag rows split cards from records and open the matching list", async () => {
  tagged(["зима"], ["зима"]);
  const card = db.records.find((r) => r.kind_or_class === "document");
  if (!card) throw new Error("Missing sample document");
  card.tags = ["зима", "отчёт"];
  db.views[card.ref] = { payload: { kind: "document", bib: { type: "report" } } } as never;
  const user = userEvent.setup();
  const { router } = await renderWithApp(<Page />);
  expect(await screen.findByText("2 записи, 1 документ")).toBeVisible();
  expect(screen.getByText("1 документ")).toBeVisible();
  const mixed = screen.getByRole("button", { name: "Ещё, #зима" });
  await waitFor(() => expect(mixed).toBeEnabled());
  await user.click(mixed);
  expect(await screen.findByRole("menuitem", { name: "Показать записи" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Показать документы" })).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Ещё, #отчёт" }));
  expect(await screen.findAllByRole("menuitem")).toHaveLength(1);
  await user.click(screen.getByRole("menuitem", { name: "Показать документы" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/records"));
  expect(router.state.location.search).toMatchObject({ tag: ["отчёт"], kind: ["document"] });
});

test("rename window: Esc cancels and keeps Settings open, the same name sends nothing", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  const sent = vi.fn();
  server.events.on("request:start", ({ request }) => {
    if (request.method === "POST") sent(request.url);
  });
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "метрология");
  expect(screen.getByRole("dialog", { name: "Переименовать #метрология" })).toBeInTheDocument();
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  expect(field.closest(".settings__row")).toHaveTextContent("Имя");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("метрология");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox")).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Ещё, #метрология" })).toHaveFocus());
  await choose(user, "метрология");
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(sent).not.toHaveBeenCalled();
  server.events.removeAllListeners("request:start");
});

test("closing a changed tag asks first and Back keeps the typed name", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "метрология");
  const field = screen.getByRole("textbox");
  await user.clear(field);
  await user.type(field, "metrology");
  await user.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(screen.getByText("Набранное пропадёт.").closest(".modal__foot")).toBeTruthy();
  expect(field).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Назад" }));
  expect(field).toHaveValue("metrology");
  await waitFor(() => expect(field).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Отмена" }));
  await user.click(screen.getByText("Закрыть"));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(db.records[0]?.tags).toEqual(["метрология"]);
});

test("an invalid new name shows an error under the field, an existing tag passes", async () => {
  asLocalPerson();
  tagged(["метрология"], ["проект/кампус"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "метрология");
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  await user.clear(field);
  await user.type(field, "два слова");
  expect(screen.getByRole("alert")).toHaveTextContent("Только буквы, цифры, _ и -");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription("Только буквы, цифры, _ и -");
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  for (const name of ["#123", "2026-12", "12_5"]) {
    await user.clear(field);
    await user.type(field, name);
    expect(field).toHaveAccessibleDescription("Нужна хотя бы одна буква");
    expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  }
  await user.clear(field);
  await user.type(field, "проект/кампус");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeEnabled();
});

test("Enter renames: the line of what changed, the search cleared, the focus on the new tag", async () => {
  asLocalPerson();
  tagged(["метрология"], ["метрология", "зима"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await user.type(await screen.findByRole("searchbox", { name: "Найти тег" }), "метр");
  await choose(user, "метрология");
  const field = screen.getByRole("textbox", { name: "Новое имя тега #метрология" });
  await user.clear(field);
  await user.type(field, "#metrology{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent("#метрология теперь #metrology");
  expect(screen.getByRole("searchbox", { name: "Найти тег" })).toHaveValue("");
  await waitFor(() => expect(screen.getByRole("button", { name: "Ещё, #metrology" })).toHaveFocus());
  expect(db.records[1]?.tags).toEqual(["metrology", "зима"]);
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(db.records[1]?.tags).toEqual(["метрология", "зима"]));
  expect(await screen.findByRole("status")).toHaveTextContent("#metrology теперь #метрология");
});

test("retiring links prevents Undo without turning a successful rename into an error", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  server.use(
    http.post("*/api/v1/tags/rename", () =>
      answer({ from: "метрология", to: "metrology", links_retired: 2 }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "метрология");
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "metrology{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent("#метрология теперь #metrology");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
});

test("a partial rename links to New for decisions and to the old tag for a cloud crystal", async () => {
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
  const { router } = await renderWithApp(<Page />);
  await choose(user, "метрология");
  await user.type(screen.getByRole("textbox"), "x{Enter}");
  const status = await screen.findByRole("alert");
  expect(status.children).toHaveLength(2);
  const pending = within(status).getByRole("link", {
    name: "Ждут вашего решения в «Новом», тег остался: 3",
  });
  expect(pending).toHaveAttribute("href", "/news");
  const team = within(status).getByRole("link", { name: "«Команда» — облачный кристалл, тег остался: 2" });
  // the records of the cloud crystal open there, whatever the switcher says
  expect(team.getAttribute("href")).toContain("/records?tag=");
  expect(decodeURIComponent(team.getAttribute("href") ?? "")).toContain("метрология");
  expect(team.getAttribute("href")).toContain(`crystal=${TEAM}`);
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
  rememberCrystal(TEAM);
  await user.click(pending);
  expect(close).toHaveBeenCalled();
  await waitFor(() => expect(router.state.location.pathname).toBe("/news"));
  expect(localStorage.getItem("amemo.crystal")).toBe(TEAM);
  rememberCrystal(null);
});

test("nothing changed says so; a gone tag closes the edit; another error stays under the field", async () => {
  asLocalPerson();
  tagged(["метрология"]);
  let reply = () => answer({ from: "метрология", to: "metrology", changed: 0 });
  server.use(http.post("*/api/v1/tags/rename", () => reply()));
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  const rename = async () => {
    await choose(user, "метрология");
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
  await renderWithApp(<Page />);
  await choose(user, "yfxer");
  const field = screen.getByRole("textbox");
  await user.clear(field);
  await user.type(field, "научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Объединить #yfxer");
  expect(dialog).toHaveTextContent("1 запись получит #Научка.");
  expect(dialog).not.toHaveTextContent("останется");
  expect(dialog).toHaveTextContent("Разделить обратно будет нельзя.");
  expect(dialog.querySelector('#tagmerge-warn .roundsign[data-tone="warning"]')).toBeInTheDocument();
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
  expect(await screen.findByRole("status")).toHaveTextContent("#yfxer теперь #Научка");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(db.records[0]?.tags).toEqual(["Научка"]);
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
  // once the dialog is gone the focus is on the button of the merged tag
  await waitFor(() => expect(screen.getByRole("button", { name: "Ещё, #Научка" })).toHaveFocus());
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
  await renderWithApp(<Page />);
  await choose(user, "yfxer");
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "Научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("4 записи получат #Научка. У 3 останется #yfxer.");
});

test("a merge into a tag with a space asks to rename that tag first", async () => {
  asLocalPerson();
  tagged(["yfxer"], ["два слова"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "yfxer");
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "два слова{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Сначала переименуйте «два слова»: #тег пишут без пробелов и знаков.",
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(db.records[0]?.tags).toEqual(["yfxer"]);
});

test("Esc asks about the changed tag only and does nothing while the rename runs", async () => {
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
      <Page />
    </div>,
  );
  await choose(user, "метрология");
  await user.type(screen.getByRole("textbox"), "x");
  await user.tab();
  expect(screen.getByRole("button", { name: "Отмена" })).toHaveFocus();
  // the first Esc may only close the tooltip of the focused button
  await user.keyboard("{Escape}");
  if (!screen.queryByText("Набранное пропадёт.")) await user.keyboard("{Escape}");
  await user.click(screen.getByText("Закрыть"));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(escaped).not.toHaveBeenCalled();
  await choose(user, "метрология");
  await user.type(screen.getByRole("textbox"), "x{Enter}");
  // the field waits for the answer; Esc while it runs keeps the edit
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveAttribute("aria-busy", "true"));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("textbox")).toBeInTheDocument();
  expect(escaped).not.toHaveBeenCalled();
  release();
  expect(await screen.findByRole("status")).toHaveTextContent("#метрология теперь #metrology");
});

test("Merge with offers only other tags and waits for explicit confirmation", async () => {
  asLocalPerson();
  tagged(["лето"], ["сезон"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "лето", "Объединить с…");
  const dialog = await screen.findByRole("alertdialog", { name: "Объединить #лето" });
  expect(within(dialog).getByRole("button", { name: "Сохранить" })).toBeDisabled();
  expect(within(dialog).queryByRole("button", { name: "Объединить" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: /Объединить с/ }));
  await user.click(await screen.findByRole("option", { name: "#сезон" }));
  await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(within(dialog).getByText("Выбор пропадёт.")).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Назад" }));
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  expect(await within(dialog).findByText("1 запись получит #сезон.")).toBeVisible();
  expect(db.records[0]?.tags).toEqual(["лето"]);
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Отмена" })).toHaveFocus());
  await user.click(within(dialog).getByRole("button", { name: "Объединить" }));
  expect(await screen.findByRole("status")).toHaveTextContent("#лето теперь #сезон");
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
});

test("a new case of a tag with a slash is checked as a new name, as the service does", async () => {
  asLocalPerson();
  tagged(["проект/кампус"]);
  const user = userEvent.setup();
  await renderWithApp(<Page />);
  await choose(user, "проект/кампус");
  const field = screen.getByRole("textbox");
  await user.clear(field);
  await user.type(field, "Проект/Кампус");
  expect(screen.getByRole("alert")).toHaveTextContent("Только буквы, цифры, _ и -");
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.clear(field);
  await user.type(field, "проект/кампус");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeEnabled();
  await user.clear(field);
  await user.type(field, "кампус{Enter}");
  expect(await screen.findByRole("status")).toHaveTextContent("#проект/кампус теперь #кампус");
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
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
  await renderWithApp(<Page />);
  await choose(user, "yfxer");
  await user.clear(screen.getByRole("textbox"));
  await user.type(screen.getByRole("textbox"), "научка{Enter}");
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: /Объединить/ }));
  await waitFor(() => expect(screen.getByRole("alertdialog")).toHaveTextContent("#НАУЧКА"));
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
    <Page />,
    `/records?tag=${encodeURIComponent(JSON.stringify(["yfxer"]))}`,
  );
  await choose(user, "yfxer");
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
