import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import { useHotkeys } from "../../app/keys";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { peopleMock } from "../../mocks/people";
import { renderWithApp } from "../../test/render";
import { ownerKey, pendingLaunch, takeLaunch } from "../chat/context";
import { personPage, usePersonPage } from "../people/store";
import { settingsWindow } from "../settings/store";
import { dropDraft, loadDraft, ownDraftKey } from "../write/drafts";
import { useAuthors } from "./authors";
import { FindLazy } from "./FindLazy";
import { recent } from "./recent";
import { Seeing } from "./Seeing";
import { findWindow } from "./store";
// the piece is here already: the tests look at the window, not at how long its files take
import "./FindWindow";

const OWNER = JSON.stringify([session.base, session.agent]);
const SENSOR = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
const seen = (id: string, name: string) => ({ of: "record", id, name, kind: "artifact" }) as const;

function Page() {
  useHotkeys({ focusSearch: findWindow.open });
  return (
    <>
      <button type="button" onClick={findWindow.open}>
        Найти
      </button>
      <FindLazy />
    </>
  );
}

async function open() {
  const app = await renderWithApp(<Page />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Найти" }));
  const field = await screen.findByRole("combobox", { name: "Найти в памяти" });
  return { ...app, user, field };
}
const row = (name: RegExp | string) => screen.findByRole("option", { name });
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const names = (group: HTMLElement) =>
  within(group)
    .getAllByRole("option")
    .map((x) => x.querySelector(".sr-only")?.textContent);

afterEach(() => {
  vi.restoreAllMocks();
  const { result } = renderHook(() => useAuthors());
  act(() => {
    findWindow.close();
    result.current[1]([]);
    recent.forget();
    personPage.enable(false);
  });
});

test("Ctrl+K opens and closes; what is typed before the window has come stands in its field", async () => {
  await renderWithApp(<Page />);
  const mod = { key: "k", code: "KeyK", ctrlKey: true };
  fireEvent.keyDown(document.body, mod);
  for (const key of ["в", "л", "ф", "Backspace", "а"]) fireEvent.keyDown(document.body, { key });
  const field = await screen.findByRole("combobox", { name: "Найти в памяти" });
  expect(field).toHaveValue("вла");
  expect(field).toHaveFocus();
  fireEvent.keyDown(field, mod);
  await gone();
});

test("the rows stay till the next answer; Enter waits for it, and a late one changes nothing", async () => {
  const asked: string[] = [];
  let late = () => {};
  let answered = false;
  server.use(
    http.get("/api/v1/find", async ({ request }) => {
      const text = new URL(request.url).searchParams.get("q") ?? "";
      asked.push(text);
      if (text === "ве") {
        await new Promise<void>((go) => {
          late = go;
        });
        answered = true;
      }
      const crystal = { id: session.base, name: "Основной" };
      const ref = `atm:0193b7c2-5e1a-7d40-9f2e-00000000010${text.length}`;
      const label = `Запись «${text}»`;
      const items = [{ ref, label, kind: "fact", crystal, place: { text: label, marks: [] } }];
      return HttpResponse.json({ records: { items, more: false } });
    }),
  );
  const { user, field, router } = await open();
  await user.type(field, "в");
  expect((await row(/^Запись «в»/)).querySelectorAll(".frow__name > span")).toHaveLength(1);
  await user.type(field, "е");
  await waitFor(() => expect(asked).toContain("ве"));
  expect(screen.getByRole("option", { name: /^Запись «в»/ })).toBeInTheDocument();
  await user.type(field, "т");
  await row(/^Запись «вет»/);
  late();
  await waitFor(() => expect(answered).toBe(true));
  expect(screen.getByRole("option", { name: /^Запись «вет»/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("option", { name: /^Запись «ве»/ })).toBeNull();
  await user.type(field, "ер{Enter}");
  await waitFor(() => expect(router.state.location.pathname).toContain("0105"));
  await gone();
});

test.each([
  ["Подборки", "Выгрузить в файл", "storage/export"],
  ["About this crystal", "Служебные сведения", "storage/service"],
])("the old name %s opens one settings action over the current page", async (old, name, place) => {
  const show = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  const { user, field, router } = await open();
  await user.type(field, old);
  await user.click(await row(name));
  await waitFor(() => expect(show).toHaveBeenCalledWith(place));
  expect(router.state.location.pathname).toBe("/");
});

test("a kind that is the record name does not repeat on the right", async () => {
  recent.add(OWNER, { ...seen(SENSOR, "Человек"), kind: "person" });
  recent.add(OWNER, { ...seen("atm:0193b7c2-5e1a-7d40-9f2e-000000000004", "Лада"), kind: "person" });
  await open();
  const mine = await screen.findByRole("group", { name: "Недавние" });
  await waitFor(() => expect(names(mine)).toEqual(["Лада, Человек", "Человек"]));
});

test("before typing, show this person's recent items or last changes, then actions", async () => {
  recent.add(JSON.stringify([session.base, "person:boris"]), seen(SENSOR, "Открыто другим"));
  recent.add(OWNER, seen(SENSOR, "Датчик влажности В-2"));
  await open();
  const mine = await screen.findByRole("group", { name: "Недавние" });
  expect(names(mine)).toEqual([expect.stringMatching(/^Датчик влажности В-2/)]);
  expect(names(screen.getByRole("group", { name: "Действия" }))).toEqual(["Новая запись", "Настройки"]);
  act(() => recent.forget());
  const changed = await screen.findByRole("group", { name: "Последние изменения" });
  // each says what kind of record it is, as the recent ones do
  await waitFor(() => expect(names(changed)).toEqual(Array(6).fill(expect.stringMatching(/, \S/))));
  expect(screen.queryByText("Открыто другим")).toBeNull();
});

test("arrows move the choice or switch sections in an empty field, Esc goes back", async () => {
  const { user, field } = await open();
  await user.type(field, "влаж");
  const first = await row(/^Погрешность влажности/);
  expect(first).toHaveAttribute("aria-selected", "true");
  // The title ends in ±2 % already, so the narrow row gives the kind instead.
  await waitFor(() => expect(first.querySelector(".frow__slim")).toHaveTextContent("Параметр"));
  await user.keyboard("{ArrowUp}");
  const last = await row(/^Датчик влажности/);
  expect(last).toHaveAttribute("aria-selected", "true");
  expect(field).toHaveAttribute("aria-activedescendant", last.id);
  await user.keyboard("{Escape}");
  expect(field).toHaveValue("");
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("tab", { name: "Записи" })).toHaveAttribute("aria-selected", "true");
  // a chosen section without words: its newest rows
  expect(await row(/^Диапазон температуры/)).toHaveAttribute("aria-selected", "true");
  await user.keyboard("{Escape}");
  await gone();
  expect(screen.getByRole("button", { name: "Найти" })).toHaveFocus();
});

test("a sign puts a filter and Backspace takes it away; Shift+Enter opens all the results", async () => {
  const { user, field, router } = await open();
  await user.type(field, "влаж");
  await row(/^Погрешность влажности/);
  await user.type(field, " @аг{Enter}");
  expect(field).toHaveValue("влаж ");
  expect(screen.getByRole("button", { name: "Убрать фильтр «Агенты»" })).toBeInTheDocument();
  // the sensor was written by the person, not by an agent
  await waitFor(() => expect(screen.queryByRole("option", { name: /^Датчик влажности/ })).toBeNull());
  await user.clear(field);
  await user.keyboard("{Backspace}");
  expect(screen.queryByRole("button", { name: /^Убрать фильтр/ })).toBeNull();
  await user.type(field, "!МС-1");
  expect(field).toHaveValue("МС-1");
  expect(screen.getByRole("button", { name: "Убрать фильтр «Я»" })).toBeInTheDocument();
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  await waitFor(() => expect(router.state.location.pathname).toBe("/search"));
  expect(router.state.location.search).toEqual({ q: "МС-1" });
});

test("«Ещё записи» stands under the first five and leads to the page of results", async () => {
  const { user, field, router } = await open();
  await user.type(field, "МС-1");
  await user.click(await row(/^Ещё записи/));
  await waitFor(() => expect(router.state.location.pathname).toBe("/search"));
  expect(router.state.location.search).toEqual({ q: "МС-1" });
});

test("nothing found: the words stay, and go to Catalyst's field or into a new record", async () => {
  const linker = { slot: "linker", client: "claude-code", model: "claude-opus-5-5", connected: true };
  server.use(
    http.get("/api/v1/chat/agents", () =>
      HttpResponse.json({
        activity: { state: "idle", reason: null },
        enabled: false,
        paused: false,
        independent_review: false,
        agents: [{ ...linker, available: true, source: "settings", reason: null }],
      }),
    ),
  );
  const { user, field, router } = await open();
  await user.type(field, "нет такого");
  const ask = await row("Спросить Каталиста: «нет такого»");
  expect(screen.getAllByText("Ничего не нашлось")[0]).toBeVisible();
  expect(field).toHaveValue("нет такого");
  await user.click(ask);
  const owner = ownerKey(session.base, session.agent);
  await waitFor(() => expect(pendingLaunch(owner)?.words).toBe("нет такого"));
  takeLaunch(owner, "test");
  await gone();
  act(() => findWindow.open());
  await user.type(await screen.findByRole("combobox"), "нет такого");
  await user.click(await row("Новая запись: «нет такого»"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
  const key = ownDraftKey(String((router.state.location.search as { draft?: string }).draft));
  expect(loadDraft(key)?.label).toBe("нет такого");
  dropDraft(key);
});

test("a failure is said, Enter asks again; without a connection the deeds are still there", async () => {
  const { user, field } = await open();
  await user.type(field, "ошибка");
  expect(await screen.findByRole("alert")).toHaveTextContent("Не получилось найти");
  // a list holds nothing but what can be chosen
  expect(within(screen.getByRole("listbox")).queryByRole("alert")).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Снова не получилось"));
  server.use(http.get("/api/v1/find", () => HttpResponse.error()));
  await user.clear(field);
  await user.type(field, "настройки");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("amemo не отвечает"));
  expect(await row("Настройки")).toBeInTheDocument();
});

test("«Открыть в новой вкладке»: the pages alone, and the chosen one opens beside", async () => {
  const beside = vi.spyOn(window, "open").mockReturnValue(null);
  recent.add(OWNER, seen(SENSOR, "Датчик влажности В-2"));
  await renderWithApp(<Page />);
  act(() => findWindow.openBeside());
  await screen.findByRole("combobox", { name: "Открыть в новой вкладке" });
  const pages = await screen.findByRole("group", { name: "Страницы" });
  await waitFor(() => expect(names(pages)).toEqual(["Запись", "Карта памяти", "Новое", "Документы"]));
  await userEvent.click(await row(/^Датчик влажности/));
  await waitFor(() => expect(beside).toHaveBeenCalledOnce());
  expect(decodeURIComponent(String(beside.mock.calls[0]?.[0]))).toMatch(new RegExp(`/atom/${SENSOR}$`));
});

test("only a populated directory adds People to the search window", async () => {
  act(() => personPage.enable(true));
  const met = peopleMock.rows;
  peopleMock.rows = [];
  const { user, client } = await open();
  const tab = () => screen.queryByRole("tab", { name: "Люди" });
  await waitFor(() => expect(client.isFetching({ queryKey: ["people"] })).toBe(0));
  expect(tab()).toBeNull();
  peopleMock.rows = met;
  await client.invalidateQueries({ queryKey: ["people"] });
  await user.click(await screen.findByRole("tab", { name: "Люди" }));
  await row(/^Борис/);
  peopleMock.rows = [];
  await client.invalidateQueries({ queryKey: ["people"] });
  await waitFor(() => expect(tab()).toBeNull());
  expect(screen.getByRole("tab", { name: "Всё" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("option", { name: /^Борис/ })).toBeNull();
});

test("recent people keep their place until the directory confirms they are gone", async () => {
  act(() => personPage.enable(true));
  recent.add(OWNER, { of: "person", id: "gone", name: "Лев" });
  server.use(http.get("/api/v1/people", () => HttpResponse.error(), { once: true }));
  const { client } = await open();
  await row(/^Лев/);
  await waitFor(() => expect(client.isFetching({ queryKey: ["people"] })).toBe(0));
  expect(screen.getByRole("option", { name: /^Лев/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "Люди" })).toBeNull();
  await client.invalidateQueries({ queryKey: ["people"] });
  await screen.findByRole("tab", { name: "Люди" });
  expect(screen.queryByRole("option", { name: /^Лев/ })).toBeNull();
});

test("a person and the program they use are separate author choices", async () => {
  act(() => personPage.enable(true));
  const { user, field } = await open();
  const { result } = renderHook(() => useAuthors());
  await user.type(field, "@");
  await user.click(await row(/^Борис/));
  expect(result.current[0]).toEqual(["person:boris"]);
  await user.type(field, "@");
  await user.click(await row(/^Codex/));
  expect(result.current[0]).toEqual(["person:boris", "model:codex"]);
});

test("the author filter distinguishes site writers without local sign-ins", async () => {
  act(() => personPage.enable(true));
  const first = peopleMock.rows[0];
  if (!first) throw new Error("no people");
  first.writers = ["model:cloud-site.example-12ab.anna", "model:cloud-site.example-34cd.anna"];
  const { user, field } = await open();
  await user.type(field, "@");
  const one = await row("site.example · 12ab");
  expect(one.querySelector(".muted")).toHaveTextContent("12ab");
  expect(await row("site.example · 34cd")).toBeVisible();
  await user.click(one);
  expect(document.querySelector(".fwin__chips .muted")).toHaveTextContent("12ab");
});

test("a person is found by their name and opens in a window of their own", async () => {
  const { result } = renderHook(() => usePersonPage());
  act(() => personPage.enable(true));
  const { user, field } = await open();
  await user.type(field, "бор");
  await user.click(await row(/^Борис/));
  await waitFor(() => expect(result.current).toBe("0193b000-0000-7000-8000-0000000000b0"));
});

test("an opened record is remembered by its name, and forgotten when it is put away", async () => {
  const { client } = await renderWithApp(<Seeing />, `/atom/${SENSOR}`);
  const record = q.record(SENSOR);
  await act(() => client.fetchQuery(record));
  await waitFor(() => expect(recent.of(OWNER)).toMatchObject([seen(SENSOR, "Датчик влажности В-2")]));
  act(() => {
    client.setQueryData(record.queryKey, (view) => view && { ...view, status: "deprecated" as const });
  });
  await waitFor(() => expect(recent.of(OWNER)).toEqual([]));
});
