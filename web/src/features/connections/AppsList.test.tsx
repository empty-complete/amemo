// «Приложения»: families of places, one word and one button in a row, «…», the small windows, the address.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { cloudMock } from "../../mocks/access";
import { resetConnections, SAMPLES } from "../../mocks/connections";
import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { connectTeam } from "../../mocks/team";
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
  signedIn,
} from "../../test/apps";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import { choose } from "../../test/select";
import SettingsWindow from "../settings/SettingsWindow";
import { settingsWindow } from "../settings/store";
import { UndoToasts } from "../write/UndoToast";

afterEach(() => {
  act(() => settingsWindow.close());
  resetApps();
});
const gone = (role: string) => waitFor(() => expect(screen.queryByRole(role)).toBeNull());
/** The next opening of the access ends in a fault of the service. */
function startFails() {
  const down = { type: "about:blank", title: "internal", status: 500, code: "internal" };
  const headers = { "content-type": "application/problem+json" };
  const answer = () => HttpResponse.json(down, { status: 500, headers });
  server.use(http.post("/api/v1/cloud-access/start", answer, { once: true }));
}

test("[Подключить всё] of a family: programs, a sleeping distribution, last the site", async () => {
  const user = userEvent.setup();
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const sent = sentFromHere();
  await appsPage();
  const head = button("Claude");
  expect(head).toHaveAttribute("aria-expanded", "true");
  expect(head).toHaveAccessibleDescription("Подключено 1 из 3");
  await press(user, "Подключить всё, Claude");
  const steps = await screen.findByRole("dialog", { name: "Claude Cloud" });
  expect(sent).toEqual([["connections/connect", { program: "all", family: "claude" }]]);
  // an address on the internet waits for a press of its own
  expect(opened).not.toHaveBeenCalled();
  expect(within(steps).getByRole("button", { name: "Войти" })).toBeInTheDocument();
  await user.click(within(steps).getByRole("button", { name: "Закрыть" }));
  await gone("dialog");
  expect(row("claude-desktop")).toHaveTextContent("Перезапустите Claude");
  expect(row("claude-code@wsl:Debian")).toHaveTextContent("Перезапустите Claude Code");
  expect(button("Подключить, Claude Cloud")).toBeInTheDocument();
  expect(document.querySelector('[data-place="wsl:Debian"]')).toBeNull();
  // one place is left: it has its own button
  expect(screen.queryByRole("button", { name: "Подключить всё, Claude" })).toBeNull();
  opened.mockRestore();
});

test("all is connected: the family stands folded, and only a press turns it", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  db.access.grants = [signedIn(1), signedIn(2, { redirect_host: "chatgpt.com" })];
  const lab = { name: "lab", inside: [], seen: { codex: "2026-12-15" } };
  resetConnections({ programs: [] }, { distros: [lab] });
  const { reread } = await appsPage();
  // one place is a row of its own name, without «›»
  expect(row("claude-web")).toHaveTextContent("Claude Cloud");
  expect(screen.queryByRole("button", { name: "Claude" })).toBeNull();
  const head = button("ChatGPT");
  expect(head).toHaveAttribute("aria-expanded", "false");
  expect(head).toHaveAccessibleDescription("Подключено 2 из 2");
  cloudMock.set({ state: "error", detail: "the public address helper stopped" });
  await reread();
  await waitFor(() => expect(head).toHaveAccessibleDescription("Подключено 1 из 2"));
  expect(head).toHaveAttribute("aria-expanded", "false");
  await user.click(head);
  expect(head).toHaveAttribute("aria-expanded", "true");
  expect(row("chatgpt")).toHaveTextContent("Адрес не отвечает");
});

test("«Отключить» of a program is done at once and can be taken back; a site asks first", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  const claude = signedIn(1);
  db.access.grants = [claude];
  const sent = sentFromHere();
  await appsPage();
  await menu(user, "Claude Code", "Отключить");
  expect(await screen.findByText("Отключено: Claude Code")).toBeInTheDocument();
  await press(user, "Вернуть");
  await says("claude-code", "Перезапустите Claude Code");
  expect(sent.map(([to]) => to)).toEqual(["connections/disconnect", "connections/connect"]);

  await menu(user, "Claude Cloud", "Отключить");
  const ask = await screen.findByRole("alertdialog", { name: "Отключить Claude Cloud?" });
  // nobody else comes through the address: it goes with the last one
  expect(ask).toHaveTextContent(
    "На сайте и в телефоне он сразу перестанет видеть записи. Адрес MCP тоже закроется.",
  );
  await user.click(within(ask).getByRole("button", { name: "Отключить" }));
  expect(await screen.findByText("Отключено: Claude Cloud")).toBeInTheDocument();
  expect(sent.slice(2).map(([to]) => to)).toEqual([`cloud-access/grants/${claude.id}`, "cloud-access/stop"]);
  expect(await screen.findByRole("button", { name: "Подключить, Claude Cloud" })).toBeInTheDocument();
  expect(screen.queryByText("Адрес MCP")).toBeNull();
});

test("a press that came to nothing says why in its row; the page opened anew offers it again", async () => {
  const user = userEvent.setup();
  resetConnections({}, { fail: ["claude-desktop"] });
  const { unmount } = await appsPage();
  await press(user, "Подключить, Claude на компьютере");
  await says("claude-desktop", "Не подключилось");
  expect(row("claude-desktop")).toHaveTextContent("Закройте Claude и повторите.");
  expect(button("Повторить, Claude на компьютере")).toBeInTheDocument();
  unmount();
  await appsPage();
  expect(button("Подключить, Claude на компьютере")).toBeInTheDocument();
  expect(row("claude-desktop")).not.toHaveTextContent("Не подключилось");
});

test("WSL: the command comes only when the press did not reach it; green after the first call", async () => {
  const user = userEvent.setup();
  const codex = { name: "work", inside: ["codex"], known: ["codex"] };
  resetConnections({}, { distros: [codex], fail: ["codex@wsl:work"] });
  const { reread } = await appsPage();
  await press(user, "Подключить, Codex · work");
  await says("codex@wsl:work", "Нужен один шаг");
  expect(row("codex@wsl:work")).toHaveTextContent("Codex ответил отказом. Поможет одна команда");
  await press(user, "Показать, Codex · work");
  const step = await screen.findByRole("dialog", { name: "Codex · work" });
  expect(step).toHaveTextContent("Вставьте в терминал «work» и нажмите Enter");
  await user.click(within(step).getByRole("button", { name: "Скопировать команду" }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toMatch(/^codex mcp add amemo -- /));
  expect(within(step).getByText("Ждём, когда приложение подключится…")).toBeInTheDocument();
  resetConnections({}, { distros: [{ ...codex, seen: { codex: "2026-12-29T09:00:00+00:00" } }] });
  await reread();
  expect(await within(step).findByText("Подключено")).toBeInTheDocument();
});

test("a distribution nobody has looked into: what was found, or why it did not open", async () => {
  const user = userEvent.setup();
  resetConnections({}, { look: "timeout" });
  await appsPage();
  expect(row("wsl:Debian")).toHaveTextContent("Сейчас спит. Проверка разбудит и поищет в нём приложения.");
  await press(user, "Проверить, Debian");
  await says("wsl:Debian", "Не ответил вовремя.");
  resetConnections();
  await press(user, "Проверить, Debian");
  expect(await screen.findByText("Нашли: Claude Code · Debian, Codex · Debian")).toBeInTheDocument();
  expect(button("Подключить, Codex · Debian")).toBeInTheDocument();
});

test("an entry the person wrote is changed only after both texts were shown", async () => {
  const user = userEvent.setup();
  const sent = sentFromHere();
  await appsPage();
  await press(user, "Подключить, ChatGPT и Codex");
  const ask = await screen.findByRole("dialog", { name: "Заменить настройку amemo?" });
  expect(ask).toHaveTextContent("amemo.exe");
  await user.click(within(ask).getByRole("button", { name: "Не менять" }));
  expect(await screen.findByText("Осталось как было")).toBeInTheDocument();
  await gone("dialog");
  expect(sent).toEqual([]);
  await press(user, "Подключить, ChatGPT и Codex");
  await press(user, "Заменить");
  expect(await screen.findByText("Поставили новую, прежний файл сохранён")).toBeInTheDocument();
  expect(sent).toEqual([["connections/connect", { program: "codex", replace: true, shown: "sha256:shown" }]]);
  await says("codex", "Перезапустите ChatGPT");
});

test("a right is named only where it is not the usual one, and «Кристаллы» changes it", async () => {
  const user = userEvent.setup();
  rightsMock.state.chosen.set("claude-code own", "read");
  await appsPage();
  await says("claude-code", /Подключено · только читает · /);
  await menu(user, "Claude Code", "Кристаллы");
  const rights = await screen.findByRole("dialog", { name: "Кристаллы · Claude Code" });
  await choose(user, "Свои", "Читать и писать", rights);
  await waitFor(() => expect(row("claude-code")).not.toHaveTextContent("только читает"));
});

test("the app row says what a partial right counts", async () => {
  connectTeam();
  rightsMock.state.chosen.set("claude-code cloud", "deny");
  await appsPage();
  await says("claude-code", /Подключено · 1 из 2 кристаллов · /);
});

test("two accesses of one site are told apart by the day they were given", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  db.access.grants = [signedIn(1), signedIn(2, { created_at: "2026-11-04T10:00:00+00:00" })];
  await appsPage();
  await press(user, "Ещё: Claude Cloud");
  await screen.findByRole("menuitem", { name: /^Кристаллы · 4 ноября/ });
  await user.click(screen.getByRole("menuitem", { name: /^Кристаллы · 3 ноября/ }));
  expect(await screen.findByRole("dialog", { name: /Claude Cloud, 3 ноября/ })).toBeInTheDocument();
});

test("«Адрес MCP» stands whole with its copy; closed, the places that need it open it", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  db.access.grants = [signedIn(1)];
  await appsPage();
  expect(await screen.findByText("https://amemo.tail0.ts.net/mcp")).toBeInTheDocument();
  await press(user, "Скопировать адрес MCP");
  expect(await screen.findByText("Адрес скопирован")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe("https://amemo.tail0.ts.net/mcp");
  await menu(user, "Адрес MCP", "Отключить адрес");
  await says("claude-web", "Адрес закрыт");
  expect(screen.queryByText("https://amemo.tail0.ts.net/mcp")).toBeNull();
  await press(user, "Открыть, Claude Cloud");
  await says("claude-web", "Подключено");
});

test("a silent address can still be copied without opening a sign-in window", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  cloudMock.set({ state: "error", detail: "the address does not answer as this amemo" });
  const sent = sentFromHere();
  await appsPage();
  const address = await screen.findByText("https://amemo.tail0.ts.net/mcp");
  expect(address.closest("li")).toHaveTextContent("Не отвечает");
  await press(user, "Скопировать адрес MCP");
  expect(await screen.findByText("Адрес скопирован")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe("https://amemo.tail0.ts.net/mcp");
  expect(sent).toEqual([]);
});

test("another site is let in after the copy of the address, and the row says until when", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  const sent = sentFromHere();
  const { reread } = await appsPage();
  const notes = { redirect_host: "notes.example.net", client_name: "Notes", known: false };
  expect(() => cloudMock.ask(notes)).toThrow("window_closed");
  await press(user, "Скопировать адрес MCP");
  expect(await screen.findByText(/^Ждём вход до \d/)).toBeInTheDocument();
  expect(sent).toEqual([["cloud-access/window", null]]);
  cloudMock.ask(notes);
  await reread();
  expect(await screen.findByRole("button", { name: "Посмотреть, notes.example.net" })).toBeInTheDocument();
  // the request says it now
  expect(screen.queryByText(/^Ждём вход до/)).toBeNull();
});

test("a new key rises in the list of apps", async () => {
  cloudMock.open();
  const { reread } = await appsPage();
  const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
  measure.mockReturnValue(new DOMRect(0, 0, 80, 40));
  const played = watchPlays();
  const key = accessKey(1, "Zed");
  db.access.grants = [key];
  await reread();
  await says(`key:${key.id}`, "Подключено");
  const place = row(`key:${key.id}`);
  expect(played.some(({ el, from }) => el.contains(place) && from.translate === "0 6px")).toBe(true);
  measure.mockRestore();
});

test("«Свой адрес»: who came by the earlier one says so, and the change can be taken back", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  const zed = accessKey(1, "Zed", { outside: true, last_used_at: "2024-01-10T10:00:00+00:00" });
  db.access.grants = [zed];
  const sent = sentFromHere();
  await appsPage();
  await says(`key:${zed.id}`, "Подключено");
  await menu(user, "Адрес MCP", "Свой адрес");
  const own = await screen.findByRole("dialog", { name: "Свой адрес" });
  const field = within(own).getByRole("textbox", { name: "Адрес" });
  const save = within(own).getByRole("button", { name: "Сохранить" });
  await user.type(field, "http://amemo.example.org");
  await user.click(save);
  expect(within(own).getByRole("alert")).toHaveTextContent("Нужен адрес https без пути.");
  expect(sent).toEqual([]);
  await user.clear(field);
  await user.type(field, "https://amemo.example.org/mcp");
  await user.click(save);
  expect(await screen.findByText("https://amemo.example.org/mcp")).toBeInTheDocument();
  expect(sent).toEqual([["cloud-access/address", { address: "https://amemo.example.org" }]]);
  await says(`key:${zed.id}`, "Адрес сменился");
  await gone("dialog");
  await press(user, "Подключить, Zed");
  expect(await navigator.clipboard.readText()).toBe("https://amemo.example.org/mcp");
  expect(sent).toHaveLength(1);
  await press(user, "Вернуть");
  await says(`key:${zed.id}`, "Подключено");
  expect(screen.getByText("https://amemo.tail0.ts.net/mcp")).toBeInTheDocument();
});

test("Tailscale gave no address: the own one is open again after [Вернуть]", async () => {
  const user = userEvent.setup();
  const own = { address: "https://amemo.example.org", connector_url: "https://amemo.example.org/mcp" };
  cloudMock.open();
  cloudMock.set({ ...own, own_address: true });
  startFails();
  await appsPage();
  await menu(user, "Адрес MCP", "Адрес Tailscale");
  expect(await screen.findByText("Адрес сменился")).toBeInTheDocument();
  expect(screen.queryByText(own.connector_url)).toBeNull();
  await press(user, "Вернуть");
  expect(await screen.findByText(own.connector_url)).toBeInTheDocument();
  expect(cloudMock.now()).toMatchObject({ enabled: true, ...own });
});

test.each([
  [
    "По этому адресу amemo не отвечает.",
    () => cloudMock.starts({ state: "error", detail: "the address does not answer as this amemo" }),
  ],
  ["Не получилось.", startFails],
])("«%s»: the address is not kept, the earlier one is back when the window closes", async (said, trouble) => {
  const user = userEvent.setup();
  trouble();
  cloudMock.set({ one_button: false });
  await appsPage();
  await press(user, "Подключить, Claude Cloud");
  // without the helper of Tailscale an address is one's own
  const own = await screen.findByRole("dialog", { name: "Свой адрес" });
  await user.type(within(own).getByRole("textbox", { name: "Адрес" }), "amemo.example.org");
  await user.click(within(own).getByRole("button", { name: "Сохранить" }));
  expect(await within(own).findByRole("alert")).toHaveTextContent(said);
  expect(cloudMock.now().address).toBe("https://amemo.example.org");
  await user.click(within(own).getByRole("button", { name: "Отмена" }));
  expect(within(own).getByText("Набранное пропадёт.")).toBeInTheDocument();
  // a second «no» is [Назад]
  await user.keyboard("{Escape}");
  expect(within(own).queryByText("Набранное пропадёт.")).toBeNull();
  await user.click(within(own).getByRole("button", { name: "Отмена" }));
  await user.click(within(own).getAllByRole("button", { name: "Закрыть" }).at(-1) as HTMLElement);
  await gone("dialog");
  await waitFor(() => expect(cloudMock.now()).toMatchObject({ enabled: false, address: null }));
});

test("nothing is found on the computer: one short list and [Искать снова]", async () => {
  const user = userEvent.setup();
  resetConnections(...SAMPLES.empty());
  await renderWithApp(
    <>
      <SettingsWindow />
      <UndoToasts />
    </>,
  );
  act(() => settingsWindow.open("apps"));
  expect(await screen.findByText("На этом компьютере приложений не нашлось")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Подключить, ChatGPT Cloud" })).toBeInTheDocument();
  expect(screen.queryByText("Другие")).toBeNull();
  resetConnections({}, { distros: [] });
  await press(user, "Искать снова");
  expect(await screen.findByText(/^Нашли: Claude Code, Claude на компьютере, /)).toBeInTheDocument();
  expect(await screen.findByText("Кому открыты ваши записи")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Искать снова" })).toBeNull();
});
