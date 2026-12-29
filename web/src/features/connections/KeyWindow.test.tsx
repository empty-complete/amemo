// «Другое приложение» and what becomes of its key: seen once, taken away, made anew after a restore.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { cloudMock } from "../../mocks/access";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { server } from "../../mocks/node";
import { type Given, rightsMock } from "../../mocks/rights";
import {
  accessKey,
  appsPage,
  button,
  menu,
  press,
  resetApps,
  row,
  says,
  sentFromHere,
} from "../../test/apps";
import { holdLeaving } from "../../test/leaving";
import { choose, selectTrigger } from "../../test/select";
import { flushAll } from "../write/submitQueue";

afterEach(resetApps);
const dialog = (name = "Другое приложение") => screen.findByRole("dialog", { name });
/** «Другое приложение» with its rights, and the name typed. */
async function form(user: UserEvent, name: string) {
  await press(user, "Добавить другое приложение");
  const opened = await dialog();
  await within(opened).findByRole("button", { name: /Свои$/ });
  await user.type(within(opened).getByRole("textbox", { name: "Название" }), name);
  return opened;
}
/** Esc, once the window has the focus. */
async function esc(user: UserEvent, of: HTMLElement) {
  await waitFor(() => expect(of).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard("{Escape}");
}
const RIGHTS = { own: "service", cloud: "read", crystals: { [MAIN_CRYSTAL]: "service" } };

test("a key is seen once: closing before a copy asks, and green comes with the first call", async () => {
  const user = userEvent.setup();
  const sent = sentFromHere();
  const { reread, client } = await appsPage();
  const typed = await form(user, "Zed");
  await user.click(within(typed).getByRole("button", { name: "Создать ключ" }));
  const made = await dialog("Zed");
  expect(sent[0]).toEqual(["cloud-access/keys", { name: "Zed", outside: false, ...RIGHTS }]);
  const address = within(made).getByRole("region", { name: "адрес" });
  expect(address).toHaveTextContent("http://127.0.0.1:8767/mcp");
  expect(address.tabIndex).toBe(0);
  const [grant] = db.access.grants;
  if (!grant) throw new Error("No key was made");
  await user.click(within(made).getByRole("button", { name: "Готово" }));
  expect(within(made).getByText("Ключ пропадёт.")).toBeInTheDocument();
  await user.click(within(made).getByRole("button", { name: "Назад" }));

  const copy = within(made).getByRole("button", { name: "Скопировать ключ" });
  expect(copy.closest(".apps__copy")).toHaveClass("apps__copy--block");
  await user.click(copy);
  await waitFor(async () => expect(await navigator.clipboard.readText()).toMatch(/^amk_/));
  await choose(user, "Вставьте в настройки приложения", "VS Code", made);
  await user.click(within(made).getByRole("button", { name: "Скопировать настройку" }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toContain('"servers"'));
  await choose(user, "Вставьте в настройки приложения", "Claude Code", made);
  expect(selectTrigger("Вставьте в терминал", made)).toHaveTextContent("Claude Code");
  expect(within(made).getByText(/^claude mcp add /)).toBeVisible();

  expect(within(made).getByText("Ждём, когда приложение подключится…")).toBeInTheDocument();
  await says(`key:${grant.id}`, "Ждём, когда подключится");
  db.access.grants = [{ ...grant, last_used_at: new Date().toISOString() }];
  await reread();
  expect(await within(made).findByText("Подключено")).toBeInTheDocument();
  const leave = holdLeaving();
  await user.click(within(made).getByRole("button", { name: "Готово" }));
  expect(made.closest(".modal-overlay")).toHaveAttribute("inert");
  expect(made).toBeInTheDocument();
  expect(made).toHaveTextContent("amk_");
  await leave.done();
  expect(made).not.toBeInTheDocument();
  await waitFor(() => {
    const held = client.getMutationCache().getAll();
    expect(held.some((m) => JSON.stringify(m.state.data)?.includes("amk_"))).toBe(false);
  });
  // the page never shows it again
  expect(document.body).not.toHaveTextContent("amk_");
});

test("Esc pressed twice does not drop a key: only [Закрыть] of the question does", async () => {
  const user = userEvent.setup();
  await appsPage();
  await form(user, "Zed{Enter}");
  const made = await dialog("Zed");
  await esc(user, made);
  expect(within(made).getByText("Ключ пропадёт.")).toBeInTheDocument();
  await esc(user, made);
  expect(within(made).queryByText("Ключ пропадёт.")).toBeNull();
  expect(within(made).getByRole("button", { name: "Скопировать ключ" })).toBeInTheDocument();
  await esc(user, made);
  await user.click(within(made).getAllByRole("button", { name: "Закрыть" }).at(-1) as HTMLElement);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a name that is there already is refused; what was typed is not lost by ×", async () => {
  const user = userEvent.setup();
  db.access.grants = [accessKey(1, "Zed")];
  const sent = sentFromHere();
  await appsPage();
  const typed = await form(user, "zed");
  const name = within(typed).getByRole("textbox", { name: "Название" });
  await user.click(within(typed).getByRole("button", { name: "Создать ключ" }));
  expect(within(typed).getByRole("alert")).toHaveTextContent("Такое имя уже есть.");
  expect(name).toHaveFocus();
  expect(sent).toEqual([]);
  await esc(user, typed);
  expect(within(typed).getByText("Набранное пропадёт.")).toBeInTheDocument();
  await esc(user, typed);
  expect(within(typed).queryByText("Набранное пропадёт.")).toBeNull();
  expect(name).toHaveValue("zed");
});

test("on the internet without an address: first the steps of Tailscale, then the key by itself", async () => {
  const user = userEvent.setup();
  cloudMock.starts({ state: "needs_sign_in", action_url: "https://login.tailscale.com/a/x" });
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const sent = sentFromHere();
  const { reread } = await appsPage();
  const typed = await form(user, "Заметки");
  await choose(user, "Где", "В интернете", typed);
  await user.click(within(typed).getByRole("button", { name: "Дальше" }));
  const steps = await dialog("Заметки");
  expect(sent).toEqual([]);
  await user.click(within(steps).getByRole("button", { name: "Войти" }));
  await waitFor(() => expect(opened).toHaveBeenCalled());
  cloudMock.open();
  await reread();
  expect(await screen.findByRole("button", { name: "Скопировать ключ" })).toBeInTheDocument();
  expect(sent.filter(([to]) => to === "cloud-access/keys")).toEqual([
    ["cloud-access/keys", { name: "Заметки", outside: true, ...RIGHTS }],
  ]);
  opened.mockRestore();
});

test("a choice alone is asked about too; the steps and «Свой адрес» lead back to the form", async () => {
  const user = userEvent.setup();
  await appsPage();
  await press(user, "Добавить другое приложение");
  const opened = await dialog();
  await within(opened).findByRole("button", { name: /Свои$/ });
  await choose(user, "Где", "В интернете", opened);
  await esc(user, opened);
  expect(within(opened).getByText("Выбор пропадёт.")).toBeInTheDocument();
  await user.click(within(opened).getByRole("button", { name: "Назад" }));
  const name = async () => within(await dialog()).getByRole("textbox", { name: "Название" });
  await user.type(await name(), "Заметки");
  await press(user, "Дальше");
  await user.click(within(await dialog("Заметки")).getByRole("button", { name: "Закрыть" }));
  expect(await name()).toHaveValue("Заметки");
  await press(user, "Дальше");
  await press(user, "Свой адрес");
  await user.click(within(await dialog("Свой адрес")).getByRole("button", { name: "Закрыть" }));
  expect(await name()).toHaveValue("Заметки");
  await user.click(within(await dialog()).getByRole("button", { name: "Отмена" }));
  expect(screen.getByText("Набранное пропадёт.")).toBeInTheDocument();
});

test("«Свой адрес» on the way to a key: an app with the earlier address says that it changed", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  cloudMock.set({ enabled: false, state: "off" });
  const zed = accessKey(1, "Zed", { outside: true, last_used_at: "2024-01-10T10:00:00+00:00" });
  db.access.grants = [zed];
  await appsPage();
  const typed = await form(user, "Заметки");
  await choose(user, "Где", "В интернете", typed);
  await press(user, "Дальше");
  await press(user, "Свой адрес");
  const own = await dialog("Свой адрес");
  await user.type(within(own).getByRole("textbox", { name: "Адрес" }), "amemo.example.org{Enter}");
  expect(await screen.findByRole("button", { name: "Скопировать ключ" })).toBeInTheDocument();
  await says(`key:${zed.id}`, "Адрес сменился");
});

test("an address that is silent is said, and nothing is waited for", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/cloud-access/keys/check", () =>
      HttpResponse.json({ ok: false, reason: "service_down", detail: null }),
    ),
  );
  await appsPage();
  await form(user, "Zed{Enter}");
  const made = await dialog("Zed");
  expect(await within(made).findByRole("alert")).toHaveTextContent("Адрес не отвечает");
  expect(within(made).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
  expect(within(made).queryByText("Ждём, когда приложение подключится…")).toBeNull();
});

test("an address only this computer cannot see is no fault: the app is waited for", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  server.use(
    http.post("/api/v1/cloud-access/keys/check", () =>
      HttpResponse.json({ ok: false, reason: "not_from_here", detail: null }),
    ),
  );
  const { client } = await appsPage();
  const typed = await form(user, "Заметки");
  await choose(user, "Где", "В интернете", typed);
  await user.click(within(typed).getByRole("button", { name: "Создать ключ" }));
  const made = await dialog("Заметки");
  const checked = () => client.getQueriesData({ queryKey: ["key-check"] })[0]?.[1];
  await waitFor(() => expect(checked()).toMatchObject({ reason: "not_from_here" }));
  // the answer is on the screen too
  await act(() => new Promise<void>((done) => setTimeout(done, 0)));
  expect(within(made).getByText("Ждём, когда приложение подключится…")).toBeInTheDocument();
  expect(within(made).queryByText("Адрес не отвечает")).toBeNull();
});

test("a key that a restored copy switched off is made anew with the rights it had", async () => {
  const user = userEvent.setup();
  const old = accessKey(1, "Zed", { write: false });
  db.access.restored = [old];
  const sent = sentFromHere();
  await appsPage();
  expect(row(`key:${old.id}`)).toHaveTextContent("Отключено после восстановления");
  await press(user, "Создать заново, Zed");
  const again = await dialog();
  expect(within(again).getByRole("textbox", { name: "Название" })).toHaveValue("Zed");
  await within(again).findByRole("button", { name: /Свои$/ });
  await user.click(within(again).getByRole("button", { name: "Создать ключ" }));
  await dialog("Zed");
  // rights nobody touched are not sent: the service keeps those of the old key
  expect(sent[0]).toEqual(["cloud-access/keys", { name: "Zed", outside: false, replaces: old.id }]);
  expect(db.access.restored).toEqual([]);
  expect(db.access.grants[0]).toMatchObject({ client_name: "Zed", write: false });
});

test("made anew, a key gets no more than it had: a cloud crystal it only read stays so", async () => {
  const user = userEvent.setup();
  const team = { id: "01900000-0000-7000-8000-0000000000cc", name: "Метеостанция", main: false };
  db.crystals.push({ ...team, created_at: "2026-01-10T09:00:00Z", remote: { sync: true } });
  const old = accessKey(1, "Zed", { crystals: [MAIN_CRYSTAL, team.id] });
  db.access.restored = [old];
  const opened: Given["crystals"] = { [MAIN_CRYSTAL]: "service", [team.id]: "read" };
  rightsMock.state.given.set(`grant:${old.id}`, { own: "service", cloud: "read", crystals: opened });
  const sent = sentFromHere();
  await appsPage();
  await press(user, "Создать заново, Zed");
  const again = await dialog();
  await within(again).findByRole("button", { name: /Облачные$/ });
  await waitFor(() => expect(selectTrigger("Облачные", again)).toHaveTextContent(/^Читать$/));
  await choose(user, "Свои", /^Читать$/, again);
  await user.click(within(again).getByRole("button", { name: "Создать ключ" }));
  await dialog("Zed");
  const crystals = { [MAIN_CRYSTAL]: "read", [team.id]: "read" };
  const key = { name: "Zed", outside: false, replaces: old.id, own: "read", cloud: "read", crystals };
  expect(sent[0]).toEqual(["cloud-access/keys", key]);
});

test("twenty keys are the limit: the window leads to the list", async () => {
  const user = userEvent.setup();
  db.access.grants = Array.from({ length: 20 }, (_, i) => ({
    ...accessKey(1, `Ключ ${i}`),
    id: `01900000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
  }));
  await appsPage();
  await press(user, "Добавить другое приложение");
  expect(await dialog()).toHaveTextContent("Уже 20 ключей. Отключите лишние.");
  await press(user, "К списку");
  await waitFor(() => expect(button("Ещё: Ключ 0")).toHaveFocus());
});

test("a key nobody has come with goes without a question, for good only with its line", async () => {
  const user = userEvent.setup();
  const key = accessKey(1, "Zed", { last_used_at: null });
  db.access.grants = [key];
  const sent = sentFromHere();
  await appsPage();
  await menu(user, "Zed", "Убрать");
  expect(await screen.findByText("Убрано: Zed")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ещё: Zed" })).toBeNull();
  await press(user, "Вернуть");
  await says(`key:${key.id}`, "Ждём, когда подключится");
  expect(sent).toEqual([]);
  await menu(user, "Zed", "Убрать");
  await screen.findByText("Убрано: Zed");
  act(() => flushAll());
  await waitFor(() => expect(sent).toEqual([[`cloud-access/grants/${key.id}`, null]]));
  await waitFor(() => expect(screen.queryByText("Zed")).toBeNull());
});
