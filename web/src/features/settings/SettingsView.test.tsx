import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import { changeLocale } from "../../app/i18n";
import { db } from "../../mocks/db";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { connectTeam, TEAM } from "../../mocks/team";
import { watchPlays } from "../../test/played";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { crystalSignals } from "../../ui/crystal/signals";
import { keyChords } from "./pages/GeneralPage";
import { SettingsView } from "./SettingsView";
import SettingsWindow from "./SettingsWindow";
import { kindPlace, settingsWindow, teamOf } from "./store";

const shell = vi.hoisted(() => ({ desktop: false }));
vi.mock("../../app/shell/WindowControls", async (original) => ({
  ...(await original<object>()),
  get inApp() {
    return shell.desktop;
  },
}));

afterEach(() => {
  shell.desktop = false;
  vi.restoreAllMocks();
  act(() => {
    settingsWindow.close();
    crystalSignals.reset();
  });
});

const menu = () => within(screen.getByRole("navigation", { name: "Разделы настроек" }));
const asLocalPerson = () =>
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true, person: db.person })),
  );

/** What a phone answers to the media query of the settings (turn.ts); undone by restoreAllMocks. */
const phone = () => {
  const real = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.assign(real(query), { matches: query === "(max-width: 40rem)" }),
  );
};

test("the menu: seven places in their order, the open one is marked", async () => {
  await renderWithApp(<SettingsView />);
  await waitFor(() =>
    expect(
      menu()
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Профиль", "Кристаллы", "Атомы", "Документы", "Приложения", "Каталист", "Общие"]),
  );
  expect(menu().getByRole("button", { name: "Профиль" })).toHaveAttribute("aria-current", "page");
  await userEvent.setup().click(menu().getByRole("button", { name: "Общие" }));
  expect(screen.getByRole("region", { name: "Общие" })).toBeInTheDocument();
  expect(menu().getByRole("button", { name: "Общие" })).toHaveAttribute("aria-current", "page");
  expect(menu().getByRole("button", { name: "Профиль" })).not.toHaveAttribute("aria-current");
});

test("the mark finds a place that was still gray until the session answered", async () => {
  let release = () => {};
  const wait = new Promise<void>((done) => {
    release = done;
  });
  server.use(
    http.get("*/api/v1/session", async () => {
      await wait;
      return HttpResponse.json({ ...session, local: true, person: db.person });
    }),
  );
  const { container } = await renderWithApp(<SettingsView initial="keeper" />);
  // Reserve lines for Documents, Apps and Catalyst. A server gets its section once known.
  expect(container.querySelectorAll(".setview__sec .setgray")).toHaveLength(3);
  expect(container.querySelector(".setview__mark")).toHaveAttribute("hidden");
  release();
  expect(await menu().findByRole("button", { name: "Каталист" })).toHaveAttribute("aria-current", "page");
  expect(container.querySelector(".setview__mark")).not.toHaveAttribute("hidden");
  expect(container.querySelector(".setview__sec .setgray")).toBeNull();
});

test("«Каталист» is his figure: with its circle in the menu, alive before his name", async () => {
  await renderWithApp(<SettingsView initial="keeper" />);
  const place = await menu().findByRole("button", { name: "Каталист" });
  const sign = place.querySelector(".cr");
  expect(sign).toHaveAttribute("data-motion", "off");
  expect(sign).not.toHaveAttribute("data-dot");
  const title = await screen.findByRole("heading", { name: "Каталист", level: 2 });
  expect(title.querySelector(".cr")).toHaveAttribute("data-motion", "all");
  act(() => crystalSignals.set({ dot: "new" }));
  expect(menu().getByRole("button", { name: "Каталист, есть сообщение" })).toBe(place);
  expect(sign).toHaveAttribute("data-dot", "new");
});

test("«Профиль» is the person: the name and who is signed in; no language and no version", async () => {
  await renderWithApp(<SettingsView />);
  const profile = within(screen.getByRole("region", { name: "Профиль" }));
  expect(profile.getByRole("textbox", { name: "Имя" })).toBeInTheDocument();
  expect(await profile.findByText("Вы вошли как")).toBeInTheDocument();
  expect(profile.queryByRole("button", { name: /Язык$/ })).toBeNull();
  expect(profile.queryByText("Версия")).toBeNull();
});

test("when the first session gets no answer only the offline strip offers Retry", async () => {
  server.use(http.get("*/api/v1/session", () => HttpResponse.error()));
  await renderWithApp(<SettingsView initial="general" />);
  const page = within(screen.getByRole("region", { name: "Общие" }));
  await page.findByText("Нет связи с amemo");
  expect(page.queryByText("Не удалось прочитать")).toBeNull();
  const retry = page.getByRole("button", { name: "Повторить" });
  expect(retry.closest("[inert]")).toBeNull();
  asLocalPerson();
  await userEvent.click(retry);
  expect(await page.findByRole("switch", { name: "Автобэкап" })).toBeVisible();
});

test("General waits for the session and lets the person try again after a refusal", async () => {
  const user = userEvent.setup();
  server.use(http.get("*/api/v1/session", () => new HttpResponse(null, { status: 500 })));
  await renderWithApp(<SettingsView initial="general" />);
  const page = within(screen.getByRole("region", { name: "Общие" }));
  expect(await page.findByRole("alert")).toHaveTextContent("Не удалось прочитать");
  asLocalPerson();
  await user.click(page.getByRole("button", { name: "Повторить" }));
  expect(await page.findByRole("switch", { name: "Автобэкап" })).toBeVisible();
});

test("«Общие»: three groups — the look, the search and the voice, the program", async () => {
  await renderWithApp(<SettingsView initial="general" />);
  const page = screen.getByRole("region", { name: "Общие" });
  const group = (name: string) => within(page).getByRole("group", { name });
  await within(page).findByRole("button", { name: /Язык$/ });
  for (const name of ["Язык", "Тема", "Анимация"])
    expect(selectTrigger(name, group("Вид"))).toBeInTheDocument();
  expect(
    within(group("Вид"))
      .getAllByRole("switch")
      .map((x) => x.closest("label")?.textContent),
  ).toEqual(["Карта на главной", "Связи рядом с записью"]);
  expect(
    await within(group("Поиск и голос")).findByRole("switch", { name: "Поиск по смыслу" }),
  ).toBeInTheDocument();
  expect(
    await within(group("Поиск и голос")).findByRole("button", { name: /^Диктовка\s*Русский, Обычная$/ }),
  ).toBeInTheDocument();
  expect(within(group("Программа")).getByRole("button", { name: "Сочетания клавиш" })).toBeInTheDocument();
  expect(await within(group("Программа")).findByText("Есть 0.1.0a2")).toBeInTheDocument();
});

test("«Атомы»: the tags and the kinds behind «›» with their numbers, the folder and «@» in place", async () => {
  const { container } = await renderWithApp(<SettingsView initial="files" />);
  const place = within(screen.getByRole("region", { name: "Атомы" }));
  expect(await place.findByRole("button", { name: /^Теги\s*\d+$/ })).toBeInTheDocument();
  expect(await place.findByRole("button", { name: /^Виды записей\s*\d+$/ })).toBeInTheDocument();
  expect(place.getByRole("combobox", { name: "Папка для новых записей" })).toHaveAttribute(
    "placeholder",
    "Без папки",
  );
  expect(selectTrigger("Знак @ в записи")).toBeInTheDocument();
  // the rows say it all: no line under them
  expect(container.querySelector(".settings__row small")).toBeNull();
});

test("a row with «›» opens its page, «‹» leads back to the same row", async () => {
  const user = userEvent.setup();
  const played = watchPlays();
  await renderWithApp(<SettingsView initial="atoms" />);
  await user.click(await screen.findByRole("button", { name: /^Теги/ }));
  expect(screen.getByRole("region", { name: "Теги" })).toBeInTheDocument();
  // the place stays marked in the menu, and the focus is on the way back
  expect(menu().getByRole("button", { name: "Атомы" })).toHaveAttribute("aria-current", "page");
  const back = within(screen.getByRole("region", { name: "Теги" })).getByRole("button", { name: "Атомы" });
  expect(back).toHaveFocus();
  await user.click(back);
  expect(screen.getByRole("region", { name: "Атомы" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Теги/ })).toHaveFocus();
  const pages = played.filter(({ el }) => el.matches(".setview__page, .setview__nav"));
  expect(pages.map(({ el, from }) => [el.className, from.translate])).toEqual([
    ["setview__page", "8px 0"],
    ["setview__page", "-8px 0"],
  ]);
});

test("the search ranks names before hidden words and omits the page from its path", async () => {
  asLocalPerson();
  await renderWithApp(<SettingsView />);
  await menu().findByRole("button", { name: "Каталист" });
  await userEvent.type(menu().getByRole("searchbox"), "ДИ");
  const list = screen.getByRole("list", { name: "Поиск" });
  await within(list).findByRole("button", { name: "Люди" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("Диктовка");
  expect(rows[1]).toHaveTextContent("Люди");
  const details = within(list).getByRole("button", { name: "Служебные сведения" });
  expect(details).toHaveAccessibleDescription("Кристаллы");
});

test("the search finds a setting by its old name and says where it is now", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  await menu().findByRole("button", { name: "Приложения" });
  const field = menu().getByRole("searchbox", { name: "Найти настройку" });
  const found = () => within(screen.getByRole("region", { name: "Поиск" }));
  for (const [old, name, way] of [
    ["стили", "Библиография", "Документы"],
    ["zotero", "Библиография", "Документы"],
    ["подключения", "Приложения", ""],
    ["хэштег", "Теги", "Атомы"],
    ["объединить", "Теги", "Атомы"],
    ["виды записей", "Виды записей", "Атомы"],
    ["мои виды", "Виды записей", "Атомы"],
    ["base url", "Другое приложение", "Приложения"],
    ["github", "Другая модель", "Общие › Диктовка"],
    ["версия и", "Версия", "Общие"],
  ] as const) {
    await user.clear(field);
    await user.type(field, old);
    const hit = found().getByRole("button", { name });
    expect(hit, old).toHaveAccessibleDescription(way);
  }
  // Both languages work, including names outside the lazy settings bundle.
  await user.clear(field);
  await user.type(field, "speech language");
  await waitFor(() => expect(selectTrigger("Язык речи")).toBeVisible());
  await user.clear(field);
  await user.type(field, "смысловой");
  expect(await found().findByRole("switch", { name: "Поиск по смыслу" })).toBeChecked();
  await user.clear(field);
  await user.type(field, "эффекты");
  expect(selectTrigger("Анимация")).toBeInTheDocument();
  // a short setting is changed in place
  await user.clear(field);
  await user.type(field, "оформление тема");
  expect(selectTrigger("Тема")).toBeInTheDocument();
  await user.clear(field);
  await user.type(field, "нет такой");
  expect(found().getByRole("status")).toHaveTextContent("Ничего не нашлось");
  // the cross of the field empties it, and the place is back
  await user.click(menu().getByRole("button", { name: "Очистить" }));
  expect(field).toHaveFocus();
  expect(screen.getByRole("region", { name: "Профиль" })).toBeInTheDocument();
  // the way there opens the page and empties the search
  await user.type(field, "хэштег");
  await user.click(found().getByRole("button", { name: "Теги" }));
  expect(screen.getByRole("region", { name: "Теги" })).toBeInTheDocument();
  expect(field).toHaveValue("");
});

test("an own model is found by the names of its programs, and its row opens", async () => {
  const user = userEvent.setup();
  asLocalPerson();
  await renderWithApp(<SettingsView />);
  await menu().findByRole("button", { name: "Каталист" });
  const field = menu().getByRole("searchbox", { name: "Найти настройку" });
  const found = () => within(screen.getByRole("region", { name: "Поиск" }));
  for (const words of ["ollama", "lm studio", "openrouter", "baseurl", "токен", "base url"]) {
    await user.clear(field);
    await user.type(field, words);
    const hit = found().getByRole("button", { name: "Своя модель" });
    expect(hit, words).toHaveAccessibleDescription("Каталист");
  }
  await user.click(found().getByRole("button", { name: "Своя модель" }));
  const page = within(await screen.findByRole("region", { name: "Каталист" }));
  expect(await page.findByText("Отвечает")).toBeInTheDocument();
});

test("Esc and Alt+← lead from a page to its row, the next Esc closes the window", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("atoms"));
  for (const keys of ["{Escape}", "{Alt>}{ArrowLeft}{/Alt}"]) {
    await user.click(await screen.findByRole("button", { name: /^Теги/ }));
    expect(screen.getByRole("region", { name: "Теги" })).toBeInTheDocument();
    await user.keyboard(keys);
    expect(screen.getByRole("region", { name: "Атомы" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Теги/ })).toHaveFocus();
  }
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("Esc out of a field closes the window and keeps what was typed", async () => {
  const sent: unknown[] = [];
  server.use(
    http.put("*/api/v1/settings/documents", async ({ request }) => {
      sent.push(await request.json());
      return new HttpResponse(null, { status: 500 });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("documents"));
  await user.type(await screen.findByRole("textbox", { name: "Папка документов" }), "D:/docs{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(sent).toEqual([{ docs: "D:/docs" }]));
});

test("nobody answers: one line says so, the page is read and not changed, «‹» and × are alive", async () => {
  const user = userEvent.setup();
  const { client } = await renderWithApp(<SettingsView initial="general/keys" close={() => {}} />);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByText("Нет связи с amemo")).toBeNull();
  server.use(http.get("*/api/v1/session", () => HttpResponse.error()));
  await act(() => client.refetchQueries({ queryKey: ["session"] }));
  const line = (await screen.findByText("Нет связи с amemo")) as HTMLElement;
  const rows = screen.getByRole("group", { name: "Везде" });
  expect(rows.closest("[inert]")).not.toBeNull();
  for (const name of ["Общие", "Закрыть"])
    for (const button of screen.getAllByRole("button", { name }))
      expect(button.closest("[inert]")).toBeNull();
  // it answers again: the line goes by itself
  server.use(http.get("*/api/v1/session", () => HttpResponse.json(session)));
  await user.click(within(line).getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(line).not.toBeInTheDocument());
  expect(rows.closest("[inert]")).toBeNull();
  // Search also has live controls, with the same guard as the page itself.
  await user.type(menu().getByRole("searchbox", { name: "Найти настройку" }), "тема");
  const theme = selectTrigger("Тема");
  await waitFor(() => expect(client.isFetching()).toBe(0));
  server.use(http.get("*/api/v1/session", () => HttpResponse.error()));
  await act(() => client.refetchQueries({ queryKey: ["session"] }));
  await screen.findByText("Нет связи с amemo");
  expect(theme.closest("[inert]")).not.toBeNull();
});

test("no network on the computer: the page is off only when amemo itself is silent", async () => {
  const user = userEvent.setup();
  const { client } = await renderWithApp(<SettingsWindow />);
  await act(() => client.prefetchQuery(q.session()));
  let there = false;
  let answered = 0;
  server.use(
    http.get("*/api/v1/session", () => {
      if (!there) return HttpResponse.error();
      answered += 1;
      return HttpResponse.json(session);
    }),
  );
  // what the program asks by itself is held back by the browser
  const poll = (n: number) =>
    act(() => void client.prefetchQuery({ queryKey: ["poll", n], queryFn: () => null }));
  act(() => onlineManager.setOnline(false));
  try {
    poll(1);
    act(() => settingsWindow.open("hotkeys"));
    const line = await screen.findByText("Нет связи с amemo");
    const rows = screen.getByRole("group", { name: "Везде" });
    expect(rows.closest("[inert]")).not.toBeNull();
    // amemo is back, the network is not
    there = true;
    await user.click(within(line).getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(line).not.toBeInTheDocument());
    const before = answered;
    poll(2);
    expect(rows.closest("[inert]")).toBeNull();
    await waitFor(() => expect(answered).toBeGreaterThan(before));
    expect(screen.queryByText("Нет связи с amemo")).toBeNull();
    expect(rows.closest("[inert]")).toBeNull();
  } finally {
    act(() => onlineManager.setOnline(true));
  }
});

test("«Люди» is a page of «Профиль», for the person of their own amemo", async () => {
  asLocalPerson();
  const user = userEvent.setup();
  await renderWithApp(<SettingsView />);
  await user.click(await screen.findByRole("button", { name: /^Люди/ }));
  expect(await screen.findByRole("region", { name: "Люди" })).toBeInTheDocument();
});

test("the window: the search has the focus, Esc empties it first and closes the window next", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open());
  const field = await screen.findByRole("searchbox", { name: "Найти настройку" });
  await waitFor(() => expect(field).toHaveFocus());
  await user.keyboard("теги{Escape}");
  expect(field).toHaveValue("");
  expect(screen.getByRole("dialog", { name: "Настройки" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the window opened on a place: its heading has the focus", async () => {
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("connections"));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Приложения", level: 2 })).toHaveFocus());
});

test("the open window: a place asked for again is shown again, Ctrl+, changes nothing", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open("styles"));
  await user.click(await screen.findByRole("button", { name: "Общие" }));
  act(() => settingsWindow.open());
  expect(screen.getByRole("region", { name: "Общие" })).toBeInTheDocument();
  act(() => settingsWindow.open("styles"));
  expect(screen.getByRole("region", { name: "Библиография" })).toBeInTheDocument();
});

test("a phone: the list first, then the place alone, «‹ Настройки» brings the list back", async () => {
  phone();
  const user = userEvent.setup();
  await renderWithApp(<SettingsWindow />);
  act(() => settingsWindow.open());
  await screen.findByRole("dialog", { name: "Настройки" });
  const view = () => document.querySelector(".setview") as HTMLElement;
  expect(view()).toHaveAttribute("data-menu");
  // the keyboard of a phone does not jump out by itself
  expect(menu().getByRole("searchbox")).not.toHaveFocus();
  expect(screen.queryByRole("button", { name: "Настройки" })).toBeNull();
  await user.click(menu().getByRole("button", { name: "Общие" }));
  expect(view()).not.toHaveAttribute("data-menu");
  expect(screen.getByRole("heading", { name: "Общие", level: 2 })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Настройки" }));
  expect(view()).toHaveAttribute("data-menu");
  expect(menu().getByRole("button", { name: "Общие" })).toHaveFocus();
});

test("a phone slides between the list and the same place in both directions", async () => {
  phone();
  const user = userEvent.setup();
  const played = watchPlays();
  await renderWithApp(<SettingsView />);
  const profile = await menu().findByRole("button", { name: "Профиль" });
  await user.click(profile);
  await user.click(screen.getByRole("button", { name: "Настройки" }));
  expect(profile).toHaveFocus();
  await user.click(profile);
  const pages = played.filter(({ el }) => el.matches(".setview__page, .setview__nav"));
  expect(pages.map(({ el, from }) => [el.className, from.translate])).toEqual([
    ["setview__page", "8px 0"],
    ["setview__nav", "-8px 0"],
    ["setview__page", "8px 0"],
  ]);
});

test("a phone: an address of a place opens the place, not the list", async () => {
  phone();
  await renderWithApp(<SettingsView initial="hotkeys" />);
  expect(document.querySelector(".setview")).not.toHaveAttribute("data-menu");
  expect(screen.getByRole("region", { name: "Сочетания клавиш" })).toBeInTheDocument();
});

test("«Виды записей»: the kinds open by name, with counts, in alphabetical order", async () => {
  await renderWithApp(<SettingsView initial="kinds" />);
  const page = within(screen.getByRole("region", { name: "Виды записей" }));
  const list = within(await page.findByRole("list", { name: "Виды записей" }));
  const names = list.getAllByRole("button").map((x) => x.textContent ?? "");
  expect(names).toEqual(names.toSorted(new Intl.Collator("ru").compare));
  expect(list.getAllByText(/^(Записей пока нет|\d+ запис)/).length).toBeGreaterThan(0);
  // nothing is hidden or set apart: a kind without records, a kind of things, a kind of another pack
  for (const name of ["Решение", "Проект", "Объект", "Формула", "Показание датчика"])
    expect(names.filter((x) => x === name)).toEqual([name]);
});

test("a kind opens as a page, «‹» leads back to its row", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="kinds" />);
  await user.click(await screen.findByRole("button", { name: "Решение" }));
  const page = within(await screen.findByRole("region", { name: "Решение" }));
  expect(await page.findByText("Действует с")).toBeInTheDocument();
  await user.click(page.getByRole("button", { name: "Виды записей" }));
  expect(await screen.findByRole("button", { name: "Решение" })).toHaveFocus();
});

test("a kind nobody has any more leads to the list", async () => {
  await renderWithApp(<SettingsView initial={kindPlace("no_such_kind")} />);
  expect(await screen.findByRole("region", { name: "Виды записей" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Заметка" })).toBeInTheDocument();
});

test("«Новый вид» stands beside the title for who may change kinds, a reader has only a list", async () => {
  const first = await renderWithApp(<SettingsView initial="kinds" />);
  expect(await screen.findByRole("button", { name: "Новый вид" })).toBeInTheDocument();
  first.unmount();
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, can_write: false })));
  await renderWithApp(<SettingsView initial="kinds" />);
  await screen.findByRole("button", { name: "Заметка" });
  expect(screen.queryByRole("button", { name: "Новый вид" })).toBeNull();
});

test("Settings can open straight on «Команда» of a cloud crystal, as «Тот же id» of a person does", async () => {
  connectTeam({ role: "admin" });
  act(() => settingsWindow.open(teamOf(TEAM)));
  await renderWithApp(<SettingsView initial={teamOf(TEAM)} />);
  const members = await screen.findByRole("region", { name: "Участники" });
  expect(await within(members).findByText("Борис")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Участники" }).tagName).toBe("H2");
});

test("key chords split into keys, without a doubled plus", () => {
  expect(keyChords("Ctrl+E")).toEqual([["Ctrl", "E"]]);
  expect(keyChords("Ctrl+Enter")).toEqual([["Ctrl", "Enter"]]);
  expect(keyChords("Ctrl+,")).toEqual([["Ctrl", ","]]);
  expect(keyChords("⌘K")).toEqual([["⌘", "K"]]);
  expect(keyChords("G R")).toEqual([["G"], ["R"]]);
  expect(keyChords("Shift+C")).toEqual([["Shift", "C"]]);
});

test("the English capture shortcut uses the same verb as the command", async () => {
  await changeLocale("en");
  try {
    await renderWithApp(<SettingsView initial="hotkeys" />);
    const group = await screen.findByRole("group", { name: "Everywhere" });
    expect(within(group).getByText("Write").closest("tr")).toHaveTextContent("WriteCtrlN");
  } finally {
    await act(() => changeLocale("ru"));
  }
});

test("a browser leaves the tabs, F10 and zoom to the browser", async () => {
  await renderWithApp(<SettingsView initial="hotkeys" />);
  const region = screen.getByRole("region", { name: "Сочетания клавиш" });
  expect(within(region).queryByRole("group", { name: "Вкладки" })).toBeNull();
  expect(within(region).queryByText("F10")).toBeNull();
  expect(within(region).queryByText("Крупнее, мельче")).toBeNull();
  expect(within(region).getByText("Свернуть панель")).toBeVisible();
});

test("desktop shortcuts use five groups including tabs, F10 and zoom", async () => {
  shell.desktop = true;
  await renderWithApp(<SettingsView initial="hotkeys" />);
  const region = screen.getByRole("region", { name: "Сочетания клавиш" });
  expect(region.textContent).not.toContain("++");
  expect(within(region).getAllByRole("group")).toHaveLength(5);
  expect(within(region).getByText("F10")).toBeVisible();
  expect(within(region).getByText("Крупнее, мельче")).toBeVisible();
  expect(within(region).getByRole("group", { name: "Карта" })).toHaveTextContent("Глубина123");
  expect(within(region).getByRole("group", { name: "Каталист" })).toHaveTextContent("Новая строкаShiftEnter");
  expect(within(region).getByRole("group", { name: "Вкладки" })).toHaveTextContent("Вернуть вкладку");
  expect(within(region).getByRole("group", { name: "Запись" })).toHaveTextContent("СсылкаCtrlK");
  expect(within(region).getByRole("group", { name: "Везде" })).toHaveTextContent("Свернуть панель");
  const save = within(region).getByText("Сохранить").closest("tr");
  expect(save?.querySelectorAll("kbd")).toHaveLength(2);
  const voice = (await within(region).findByText("Править голосом")).closest("tr");
  expect(voice?.querySelector("kbd:last-child")).toHaveTextContent("R");
  // said here and nowhere on the page of a record
  const source = within(region).getByText("Исходный текст").closest("tr");
  expect(source?.querySelector("[role=img]")).toHaveAttribute("aria-label", "Ctrl+\\");
});
