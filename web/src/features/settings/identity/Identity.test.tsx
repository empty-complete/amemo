// «Личный ключ» in Settings, Profile (net-5): every state of the row and every window; the number stands on the Pass
// Card above it. No «Проверить» in «Ввести ключ»; the page of a server has no field for a secret.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { ApiError } from "../../../api/errors";
import { db } from "../../../mocks/db";
import session from "../../../mocks/fixtures/session.json";
import { keyMock, SAMPLE_IDS, SAMPLE_PASSWORD, SAMPLE_WORDS, sampleKeyFile } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { noKey } from "../../../mocks/people";
import { renderWithApp } from "../../../test/render";
import { resetQueue } from "../../write/submitQueue";
import { UndoToasts } from "../../write/UndoToast";
import { SettingsView } from "../SettingsView";
import { shownId } from "./api";
import { outcomeOf } from "./EnterKey";

const asLocal = () =>
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true, person: db.person })),
  );

/** The save window of the system: written, or cancelled by the person. */
function picker(answer: "write" | "cancel") {
  const written: string[] = [];
  Object.assign(window, {
    showSaveFilePicker: async ({ suggestedName }: { suggestedName?: string }) => {
      if (answer === "cancel") throw new DOMException("cancelled", "AbortError");
      written.push(suggestedName ?? "");
      return { createWritable: async () => new WritableStream() };
    },
  });
  return written;
}

// every test names the key it begins with; without a word — there is none yet
beforeEach(noKey);
afterEach(() => {
  act(() => resetQueue());
  localStorage.clear();
  delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
});

async function profile() {
  asLocal();
  await renderWithApp(
    <>
      <SettingsView />
      <UndoToasts />
    </>,
  );
  return screen.getByRole("region", { name: "Профиль" });
}

const keyRow = async (region: HTMLElement) => {
  const name = /^(Личный ключ|Нет Pass Card)$/;
  const label = await within(region).findByText(name, { selector: ".settings__label" });
  return label.closest(".settings__row") as HTMLElement;
};

test("without a key there is one warning and one way to make the Pass Card", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const row = await keyRow(region);
  expect(row).toHaveTextContent("Нет Pass Card");
  expect(row.querySelector('[data-tone="warning"]')).toBeInTheDocument();
  expect(within(region).queryByRole("button", { name: "Подписать" })).toBeNull();
  expect(within(row).queryByRole("button", { name: "Ввести" })).toBeNull();
  await user.click(within(row).getByRole("button", { name: "Сделать" }));
  const dialog = await screen.findByRole("dialog", { name: "Pass Card" });
  expect(db.key.state).toBe("none");
  await user.click(within(dialog).getByRole("button", { name: "Подписать" }));
  await user.click(await within(dialog).findByRole("button", { name: "Готово" }));
  expect(await within(region).findByText("Не сохранён")).toBeInTheDocument();
  expect(within(region).getByRole("button", { name: "Сохранить" })).toBeInTheDocument();
  expect(db.key.state).toBe("open");
});

test("a server names an id of this person: «Ключ на другом компьютере» · «Ввести» first, «Сделать новый» quiet", async () => {
  const user = userEvent.setup();
  keyMock.asks = [{ kind: "made_on", crystal: "0193b000-0000-7000-8000-00000000c001", name: "Лаборатория" }];
  const region = await profile();
  const row = await keyRow(region);
  expect(within(row).getByText("Ключ на другом компьютере")).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Сделать" })).toBeNull();
  expect(within(row).getByRole("button", { name: "Ввести" })).toBeInTheDocument();
  await user.click(within(row).getByRole("button", { name: "Сделать новый" }));
  expect(await within(region).findByText("Не сохранён")).toBeInTheDocument();
});

test("a key found elsewhere during signing can be entered without making another", async () => {
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сделать" }));
  const dialog = await screen.findByRole("dialog", { name: "Pass Card" });
  Object.assign(db.key, { state: "absent", id: SAMPLE_IDS.made });
  await user.click(within(dialog).getByRole("button", { name: "Подписать" }));
  await user.click(await within(dialog).findByRole("button", { name: "Ввести" }));
  expect(await screen.findByRole("dialog", { name: "Ввести ключ" })).toBeInTheDocument();
});

test("«Это вы?» — the name, the id and one «Да»: the id is of this computer now, its key stays there", async () => {
  const user = userEvent.setup();
  const crystal = "0193b000-0000-7000-8000-00000000c001";
  const shown = shownId(SAMPLE_IDS.file);
  keyMock.asks = [{ kind: "made_on", crystal, name: "Рабочий", id: SAMPLE_IDS.file, shown }];
  const region = await profile();
  const row = await keyRow(region);
  expect(await within(row).findByText("Ваш номер сделан на «Рабочий». Это вы?")).toBeInTheDocument();
  expect(within(row).getByText(shown)).toBeInTheDocument();
  expect(within(row).getByRole("button", { name: "Ввести" })).toBeInTheDocument();
  expect(db.key.state).toBe("none"); // nothing is taken before the press
  await user.click(within(row).getByRole("button", { name: "Да" }));
  expect(await within(region).findByText("На другом компьютере")).toBeInTheDocument();
  expect(await within(region).findByText(shown)).toBeInTheDocument();
  expect(keyMock.sent).toEqual([{ path: "id", body: { crystal, id: SAMPLE_IDS.file, yes: true } }]);
});

test("crystals that name different ids: each with its crystal, no «Да», «Ввести» first", async () => {
  const other = shownId(SAMPLE_IDS.made);
  const asks = [
    { crystal: "c1", crystal_name: "Лаборатория", id: SAMPLE_IDS.file, shown: shownId(SAMPLE_IDS.file) },
    { crystal: "c2", crystal_name: "Кухня", id: SAMPLE_IDS.made, shown: other },
  ];
  keyMock.asks = asks.map((a) => ({ kind: "made_on" as const, name: "Рабочий", ...a }));
  const row = await keyRow(await profile());
  expect(await within(row).findByText("Кристаллы называют разные номера")).toBeInTheDocument();
  for (const a of asks) {
    expect(within(row).getByText(a.shown)).toBeInTheDocument();
    expect(within(row).getByText(a.crystal_name)).toBeInTheDocument();
  }
  expect(within(row).queryByRole("button", { name: "Да" })).toBeNull();
  expect(within(row).getByRole("button", { name: "Ввести" })).toBeInTheDocument();
});

// absent: a new key was made on the first computer; open: the key made here is known to nobody yet (loose)
test.each(["absent", "open"] as const)("the id here is %s: «Да» takes the one asked about", async (state) => {
  const user = userEvent.setup();
  Object.assign(db.key, { state, id: SAMPLE_IDS.made });
  const shown = shownId(SAMPLE_IDS.file);
  keyMock.asks = [{ kind: "made_on", crystal: "c1", name: "Рабочий", id: SAMPLE_IDS.file, shown }];
  const region = await profile();
  const row = await keyRow(region);
  expect(await within(row).findByText("Ваш номер сделан на «Рабочий». Это вы?")).toBeInTheDocument();
  await user.click(within(row).getByRole("button", { name: "Да" }));
  await waitFor(() => expect(within(row).queryByRole("button", { name: "Да" })).toBeNull());
  expect(await within(region).findByText(shown)).toBeInTheDocument();
});

test("a key save checks both passwords and shows one «Сохранено» after writing the file", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const written = picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Сохранить ключ" })).toBeInTheDocument();
  expect(within(dialog).getByText(/^amemo-key-.+\.json$/)).toBeInTheDocument();
  const password = within(dialog).getByLabelText("Пароль");
  const again = within(dialog).getByLabelText("Ещё раз");
  expect(password).toHaveAccessibleName("Пароль");
  expect(dialog.querySelector("label button")).toBeNull();
  await user.type(password, "липа-Кедр");
  const error = within(dialog).getByRole("alert");
  expect(error).toHaveTextContent("Ещё 3 знака");
  expect(password.closest(".keydlg__field")).toContainElement(error);
  await user.type(password, "-47-ольха");
  await user.type(again, "другой-пароль-1");
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Пароли разные");
  expect(within(dialog).getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.clear(again);
  await user.type(again, SAMPLE_PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  const file = `amemo-key-${shownId(SAMPLE_IDS.made).slice(0, 4)}.json`;
  expect(await screen.findByText("Сохранено")).toBeInTheDocument();
  expect(within(region).queryByText(/^Сохранено/)).toBeNull();
  expect(written).toEqual([file]);
  expect(db.key.state).toBe("locked");
  expect(within(region).getByText(/^Сохранён 24 декабря/)).toBeInTheDocument();
});

test("a cancelled save window changes nothing: the key stays «Не сохранён»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  picker("cancel");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
  const dialog = await screen.findByRole("dialog");
  const [password, again] = within(dialog).getAllByDisplayValue("") as [HTMLElement, HTMLElement];
  await user.type(password, SAMPLE_PASSWORD);
  await user.type(again, SAMPLE_PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() => expect(within(dialog).getByRole("button", { name: "Сохранить" })).toBeEnabled());
  expect(db.key.state).toBe("open");
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(within(dialog).getByText("Набранное пропадёт.")).toBeInTheDocument();
  expect(password).toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Назад" }));
  expect(password).toHaveValue(SAMPLE_PASSWORD);
});

test("a saved key gives the same file again without fields", async () => {
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  const written = picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Сохранить ещё раз" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByLabelText(/Пароль/)).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() => expect(written).toHaveLength(1));
  expect(db.key.state).toBe("locked");
});

test("«12 слов»: only for a saved key; the password, the words and the id, then three of them back", async () => {
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Записать 12 слов" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Пароль"), "не-тот-пароль-1{Enter}");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Пароль не подходит");
  await user.clear(within(dialog).getByLabelText("Пароль"));
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  expect(await within(dialog).findByText(shownId(SAMPLE_IDS.made))).toBeInTheDocument();
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(12);
  await user.click(within(dialog).getByRole("button", { name: "Записано" }));
  expect(within(dialog).getByRole("button", { name: "Проверить" })).toBeDisabled();
  await user.type(await within(dialog).findByLabelText("Слово 3"), SAMPLE_WORDS[2]);
  await user.type(within(dialog).getByLabelText("Слово 7"), "zoo");
  await user.type(within(dialog).getByLabelText("Слово 12"), SAMPLE_WORDS[11]);
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Слово 7 не то");
  await user.clear(within(dialog).getByLabelText("Слово 7"));
  await user.type(within(dialog).getByLabelText("Слово 7"), SAMPLE_WORDS[6]);
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(db.key.state).toBe("locked");
});

test("the menu of an open key has no «12 слов» and copies the whole number", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  expect(await screen.findByRole("menuitem", { name: "Ввести другой ключ" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Новый ключ" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Записать 12 слов" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("menuitem", { name: "Скопировать номер" }));
  expect(await within(region).findByText("Номер скопирован")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe(shownId(SAMPLE_IDS.made));
});

test("«Ввести ключ» by words: the own-key line, no «Проверить», «Ваш?», then «Подключить» writes", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  expect(within(dialog).getByText(/^Только свой ключ · личных записей здесь: \d+$/)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Файл" })).toBeInTheDocument();
  // the file mode is open from the start: its own button opens the picker, the tab only switches
  expect(within(dialog).getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: /Проверить|Готово/ })).not.toBeInTheDocument();
  const mark = dialog.querySelector(".keydlg__tabs .chosen-mark");
  expect(mark).not.toHaveAttribute("hidden");
  await user.click(within(dialog).getByRole("button", { name: "12 слов" }));
  expect(dialog.querySelector(".chosen-mark")).toBe(mark);
  expect(dialog.querySelector('[aria-pressed="true"]')).toHaveAttribute("data-pill-key", "words");
  expect(within(dialog).getAllByText("12 слов")).toHaveLength(1);
  expect(within(dialog).getByRole("button", { name: "12 слов" })).not.toHaveClass("button--primary");
  const field = within(dialog).getByRole("textbox", { name: "12 слов" });
  await user.type(field, "abandon кот");
  await user.tab();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Слово 2 не то");
  await user.clear(field);
  await user.type(field, SAMPLE_WORDS.join(" "));
  await user.tab();
  expect(await within(dialog).findByText(`Номер ${shownId(SAMPLE_IDS.entered)}. Ваш?`)).toBeInTheDocument();
  expect(db.key.state).toBe("none"); // nothing is written before «Подключить»
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(region).findByText("Не сохранён")).toBeInTheDocument();
  expect(db.key.id).toBe(SAMPLE_IDS.entered);
});

test("«Ввести ключ» by a file: the id of the file, the password, «Без пароля» puts it into «Раньше»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Ввести другой ключ" }));
  const dialog = await screen.findByRole("dialog");
  const file = new File([JSON.stringify(sampleKeyFile(SAMPLE_IDS.renewed))], "amemo-key.json", {
    type: "application/json",
  });
  await user.upload(within(dialog).getByLabelText("Файл ключа"), file);
  expect(await within(dialog).findByText(shownId(SAMPLE_IDS.renewed))).toBeInTheDocument();
  await user.type(within(dialog).getByLabelText("Пароль"), "не-тот-пароль-1{Enter}");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Пароль не подходит");
  await user.click(within(dialog).getByRole("button", { name: "Без пароля" }));
  const before = shownId(SAMPLE_IDS.renewed).slice(0, 4);
  expect(await within(region).findByText(`Раньше: ${before}`)).toBeInTheDocument();
  expect(within(region).getByText(`раньше: ${before}`)).toBeInTheDocument();
  expect(db.key.id).toBe(SAMPLE_IDS.made);
});

test("another file may be chosen after the first: its own id, no old password, no «Без пароля»", async () => {
  // read-13 people-1: the button went with the first file, and a wrong file could not be changed
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Ввести другой ключ" }));
  const dialog = await screen.findByRole("dialog");
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile(SAMPLE_IDS.renewed));
  await user.type(await within(dialog).findByLabelText("Пароль"), "не-тот-пароль-1{Enter}");
  expect(await within(dialog).findByRole("button", { name: "Без пароля" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  expect(await within(dialog).findByText(shownId(SAMPLE_IDS.file))).toBeInTheDocument();
  expect(within(dialog).queryByText(shownId(SAMPLE_IDS.renewed))).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText("Пароль")).toHaveValue("");
  expect(within(dialog).queryByRole("button", { name: "Без пароля" })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
});

test("not a key file is refused before any password", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(
    within(dialog).getByLabelText("Файл ключа"),
    new File(["hello"], "notes.json", { type: "application/json" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Это не файл ключа");
  expect(within(dialog).queryByLabelText("Пароль")).not.toBeInTheDocument();
});

test("«Новый ключ»: the two lines, then a new id and the former one under «раньше»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Новый ключ" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Новые записи получат новый номер.")).toBeInTheDocument();
  expect(within(dialog).getByText(/Прежний ключ не сохранён/)).toBeInTheDocument();
  expect(within(dialog).getByRole("checkbox", { name: "Прежний ключ украден" })).not.toBeChecked(); // net-6
  await user.click(within(dialog).getByRole("button", { name: "Новый ключ" }));
  expect(await within(region).findByText(shownId(SAMPLE_IDS.renewed))).toBeInTheDocument();
  expect(within(region).getByText(`раньше: ${shownId(SAMPLE_IDS.made).slice(0, 4)}`)).toBeInTheDocument();
});

test.each([
  ["missing", "Ключа здесь нет", ["Ввести", "Ещё"]],
  ["absent", "На другом компьютере", ["Ввести", "Ещё"]],
  ["no_work", "Здесь не работает", []],
] as const)("state %s: «%s»", async (state, text, buttons) => {
  Object.assign(db.key, { state, id: state === "no_work" ? null : SAMPLE_IDS.made });
  const region = await profile();
  const row = await keyRow(region);
  expect(await within(row).findByText(text)).toBeInTheDocument();
  for (const name of buttons) expect(within(row).getByRole("button", { name })).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Сделать" })).not.toBeInTheDocument();
});

test("the page of a server: one line in Profile, no key row, no field for a secret", async () => {
  // a session with a role and not local is a server page; Identity drawn there would fail this test
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, role: "member" })));
  await renderWithApp(<SettingsView />);
  const region = screen.getByRole("region", { name: "Профиль" });
  expect(await within(region).findByText("Вы вошли как")).toBeInTheDocument();
  expect(within(region).queryByText("Личный ключ")).toBeNull();
  expect(within(region).queryByRole("button", { name: "Сделать" })).not.toBeInTheDocument();
  expect(within(region).queryByLabelText(/Пароль|12 слов|Файл ключа/)).not.toBeInTheDocument();
  expect(keyMock.opened).toBe(0);
});

// --- review of net-5b: each repair has a test that fails without it ---

async function enterWindow(user: ReturnType<typeof userEvent.setup>, region: HTMLElement) {
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Ввести ключ" }));
  return screen.findByRole("dialog");
}

const keyFile = (id = SAMPLE_IDS.file) =>
  new File([JSON.stringify(sampleKeyFile(id))], "amemo-key.json", { type: "application/json" });

test("the main path «ключ из файла»: the file, the password, Enter, the line, «Подключить»", async () => {
  keyMock.crystals = ["Лаборатория"];
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  const line = `Номер ${shownId(SAMPLE_IDS.file)} · Анна · 412 записей`;
  expect(await within(dialog).findByRole("status")).toHaveTextContent(line);
  expect(within(dialog).queryByText("Лаборатория")).not.toBeInTheDocument(); // rows come after the key is written
  expect(db.key.state).toBe("none");
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(region).findByText(shownId(SAMPLE_IDS.file))).toBeInTheDocument();
  expect(db.key).toMatchObject({ state: "locked", id: SAMPLE_IDS.file });
});

test("the crystals of the key file: «Подключить» each at the address of the file, a short line for each", async () => {
  keyMock.join = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Лаборатория",
      url: "https://lab.example",
      connected: false,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Кухня",
      url: "https://kitchen.example",
      connected: false,
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      name: "Сад",
      url: "https://garden.example",
      connected: true,
    },
  ];
  const asked: unknown[] = [];
  server.use(
    http.post("/api/v1/remotes/key", async ({ request }) => {
      const sent = (await request.json()) as { url: string; crystal: string };
      asked.push(sent);
      if (sent.url === "https://kitchen.example")
        return HttpResponse.json(
          { type: "about:blank", title: "restored", status: 409, code: "restored" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json(
        { name: "lab", crystal: { id: sent.crystal, name: "Лаборатория" }, role: "member" },
        { status: 201 },
      );
    }),
  );
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  await within(dialog).findByRole("status");
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(dialog).findByText("Подключён: Сад")).toBeInTheDocument();
  expect(asked).toEqual([]); // nothing goes out before the press of a row
  const rows = within(dialog).getAllByRole("button", { name: "Подключить" });
  expect(rows).toHaveLength(2);
  await user.click(rows[0] as HTMLElement);
  expect(await within(dialog).findByText("Подключён: Лаборатория")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(dialog).findByText("Ждёт администратора: Кухня")).toBeInTheDocument();
  expect(asked).toEqual([
    { url: "https://lab.example", crystal: "11111111-1111-4111-8111-111111111111" },
    { url: "https://kitchen.example", crystal: "22222222-2222-4222-8222-222222222222" },
  ]);
  await user.click(within(dialog).getByRole("button", { name: "Готово" }));
  expect(await within(region).findByText(shownId(SAMPLE_IDS.file))).toBeInTheDocument();
});

test("«Подключить» of the key file: a wrong clock is not a closed access", () => {
  const e = (extra: Record<string, unknown>) =>
    new ApiError(400, "x", undefined, "proof_invalid", undefined, extra);
  expect(outcomeOf(e({ reason: "clock" }))).toBe("clock");
  expect(outcomeOf(e({}))).toBe("closed");
});

test("a key file without a name: the line leaves the name out", async () => {
  keyMock.name = null;
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  expect(await within(dialog).findByRole("status")).toHaveTextContent(
    new RegExp(`^Номер ${shownId(SAMPLE_IDS.file)}$`),
  );
});

test("«Это вы?» and «Да» take the key", async () => {
  keyMock.isYou = true;
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  expect(await within(dialog).findByText("Анна · 12 записей. Это вы?")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Нет" })).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Да" }));
  await vi.waitFor(() => expect(db.key.id).toBe(SAMPLE_IDS.file));
});

test("the password checks itself a second after the last character, with the whole text", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const region = await profile();
    const dialog = await enterWindow(user, region);
    await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
    await user.type(within(dialog).getByLabelText("Пароль"), SAMPLE_PASSWORD); // no Enter, no leaving the field
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(await within(dialog).findByRole("status")).toHaveTextContent(`Номер ${shownId(SAMPLE_IDS.file)}`);
    expect(within(dialog).getByRole("button", { name: "Подключить" })).toBeEnabled();
  } finally {
    vi.useRealTimers();
  }
});

test("a pasted password checks itself with the pasted text", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
  await user.click(within(dialog).getByLabelText("Пароль"));
  await user.paste(SAMPLE_PASSWORD);
  expect(await within(dialog).findByRole("status")).toHaveTextContent(`Номер ${shownId(SAMPLE_IDS.file)}`);
  expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
});

test("a quiet check refused because another one runs is tried again", async () => {
  keyMock.refuse.enter = { status: 429, code: "busy" };
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const region = await profile();
    const dialog = await enterWindow(user, region);
    await user.upload(within(dialog).getByLabelText("Файл ключа"), keyFile());
    await user.type(within(dialog).getByLabelText("Пароль"), SAMPLE_PASSWORD);
    await act(() => vi.advanceTimersByTimeAsync(1100)); // busy
    await act(() => vi.advanceTimersByTimeAsync(1100)); // the timer armed again
    expect(await within(dialog).findByRole("status")).toHaveTextContent(`Номер ${shownId(SAMPLE_IDS.file)}`);
  } finally {
    vi.useRealTimers();
  }
});

test("the one-time value is taken at the press, and a value that ran out is renewed without a line", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
  const dialog = await screen.findByRole("dialog");
  expect(keyMock.opened).toBe(0); // nothing is asked while the window only opens
  const [password, again] = within(dialog).getAllByDisplayValue("") as [HTMLElement, HTMLElement];
  await user.type(password, SAMPLE_PASSWORD);
  await user.type(again, SAMPLE_PASSWORD);
  keyMock.refuse.saved = { status: 403, code: "window" }; // ten minutes in the system save window
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() => expect(db.key.state).toBe("locked"));
  expect(screen.queryByText(/Только чтение|open the window/)).not.toBeInTheDocument();
});

test("five wrong passwords: «Подождите минуту», no English on the Russian screen", async () => {
  keyMock.refuse.enter = { status: 429, code: "paused", extra: { seconds: 60 } };
  const user = userEvent.setup();
  const region = await profile();
  const dialog = await enterWindow(user, region);
  await user.click(within(dialog).getByRole("button", { name: "12 слов" }));
  await user.type(within(dialog).getByRole("textbox", { name: "12 слов" }), SAMPLE_WORDS.join(" "));
  await user.tab();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/^Подождите минуту$/);
});

test("a key made in another tab: «Сделать» reads the Profile again and says nothing", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const row = await keyRow(region);
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made }); // the other tab
  await user.click(within(row).getByRole("button", { name: "Сделать" }));
  const dialog = await screen.findByRole("dialog", { name: "Pass Card" });
  await user.click(within(dialog).getByRole("button", { name: "Подписать" }));
  await user.click(await within(dialog).findByRole("button", { name: "Готово" }));
  expect(await within(region).findByText("Не сохранён")).toBeInTheDocument();
  expect(within(region).queryByText(/Уже решено|already/)).not.toBeInTheDocument();
});

test("the ten minutes ran out while the words were written: back to the password, no line", async () => {
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Записать 12 слов" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  await user.click(await within(dialog).findByRole("button", { name: "Записано" }));
  for (const n of [3, 7, 12])
    await user.type(within(dialog).getByLabelText(`Слово ${n}`), SAMPLE_WORDS[n - 1] ?? "");
  keyMock.refuse["words/check"] = { status: 403, code: "window" };
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  expect(await within(dialog).findByLabelText("Пароль")).toBeInTheDocument();
  expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
});

test("a password the service finds simple opens no save window: no empty file is left", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const written = picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
  const dialog = await screen.findByRole("dialog");
  const [password, again] = within(dialog).getAllByDisplayValue("") as [HTMLElement, HTMLElement];
  await user.type(password, "qwerty123456");
  await user.type(again, "qwerty123456");
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Слишком простой");
  expect(written).toEqual([]);
});

test("GET /identity fails: the error line with «Повторить» brings the rows back", async () => {
  server.use(
    http.get(
      "*/api/v1/identity",
      () =>
        HttpResponse.json(
          { type: "about:blank", title: "x", status: 503, code: "db_unavailable" },
          { status: 503, headers: { "content-type": "application/problem+json" } },
        ),
      { once: true },
    ),
  );
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Повторить" }));
  expect(await keyRow(region)).toBeInTheDocument();
});

test("the key is still marked saved when its date cannot be read", async () => {
  // a leap second is a date-time to the contract and an Invalid Date to the browser
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-31T23:59:60Z" });
  const region = await profile();
  const row = await keyRow(region);
  expect(row.querySelector(".setvalue")).toHaveTextContent(/^Сохранён$/);
});
