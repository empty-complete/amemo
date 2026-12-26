// «Мой id» and «Личный ключ» in Settings, Profile (net-5): every state of the two rows and every window. No «Проверить»
// in «Ввести ключ»; the page of a server has no field for a secret.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../../mocks/db";
import session from "../../../mocks/fixtures/session.json";
import { SAMPLE_IDS, SAMPLE_PASSWORD, SAMPLE_WORDS } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { renderWithApp } from "../../../test/render";
import { SettingsView } from "../SettingsView";
import { shownId } from "./api";
import { ServerKeyLine } from "./Identity";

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

afterEach(() => {
  localStorage.clear();
  delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
});

async function profile() {
  asLocal();
  await renderWithApp(<SettingsView />);
  return screen.getByRole("region", { name: "Профиль" });
}

const keyRow = async (region: HTMLElement) =>
  (await within(region).findByText("Личный ключ", { selector: ".settings__label" })).closest(
    ".settings__row",
  ) as HTMLElement;

test("no key: «нет» · «Сделать» · «Ввести», no «Мой id»; «Сделать» shows the id and «не сохранён»", async () => {
  const user = userEvent.setup();
  const region = await profile();
  const row = await keyRow(region);
  expect(within(row).getByText("нет")).toBeInTheDocument();
  expect(within(region).queryByText("Мой id")).not.toBeInTheDocument();
  await user.click(within(row).getByRole("button", { name: "Сделать" }));
  expect(await within(region).findByText("не сохранён")).toBeInTheDocument();
  expect(within(region).getByText("Мой id")).toBeInTheDocument();
  expect(within(region).getByText(shownId(SAMPLE_IDS.made))).toBeInTheDocument();
  expect(within(region).getByRole("button", { name: "Сохранить" })).toBeInTheDocument();
  expect(db.key.state).toBe("open");
});

test("«Сохранить»: short and different passwords are refused here, the file is written, then «сохранён»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const written = picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText("Личный ключ только у вас: потеряете — сделаете новый."),
  ).toBeInTheDocument();
  const [password, again] = within(dialog).getAllByDisplayValue("") as [HTMLElement, HTMLElement];
  await user.type(password, "липа-Кедр");
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Ещё 3 знака");
  await user.type(password, "-47-ольха");
  await user.type(again, "другой-пароль-1");
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Пароли разные");
  expect(within(dialog).getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.clear(again);
  await user.type(again, SAMPLE_PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
  const file = `amemo-key-${shownId(SAMPLE_IDS.made).slice(0, 4)}.json`;
  expect(await within(region).findByText(`Сохранено: ${file}`)).toBeInTheDocument();
  expect(written).toEqual([file]);
  expect(db.key.state).toBe("locked");
  expect(within(region).getByText(/^сохранён 24 декабря/)).toBeInTheDocument();
});

test("a cancelled save window changes nothing: the key stays «не сохранён»", async () => {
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
});

test("a saved key gives the same file again without fields", async () => {
  Object.assign(db.key, { state: "locked", id: SAMPLE_IDS.made, saved: "2026-12-24T05:02:11Z" });
  const written = picker("write");
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Сохранить" }));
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
  await user.click(await screen.findByRole("menuitem", { name: "12 слов" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Пароль"), "не-тот-пароль-1{Enter}");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Пароль не подходит");
  await user.clear(within(dialog).getByLabelText("Пароль"));
  await user.type(within(dialog).getByLabelText("Пароль"), `${SAMPLE_PASSWORD}{Enter}`);
  expect(await within(dialog).findByText("Запишите слова и id.")).toBeInTheDocument();
  expect(within(dialog).getByText(`Id: ${shownId(SAMPLE_IDS.made)}`)).toBeInTheDocument();
  expect(within(dialog).getAllByRole("listitem")).toHaveLength(12);
  await user.click(within(dialog).getByRole("button", { name: "Дальше" }));
  expect(within(dialog).getByText("Слова 3, 7 и 12")).toBeInTheDocument();
  await user.type(within(dialog).getByLabelText("Слово 3"), SAMPLE_WORDS[2]);
  await user.type(within(dialog).getByLabelText("Слово 7"), "zoo");
  await user.type(within(dialog).getByLabelText("Слово 12"), SAMPLE_WORDS[11]);
  await user.click(within(dialog).getByRole("button", { name: "Готово" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Слово 7 не то");
  await user.clear(within(dialog).getByLabelText("Слово 7"));
  await user.type(within(dialog).getByLabelText("Слово 7"), SAMPLE_WORDS[6]);
  await user.click(within(dialog).getByRole("button", { name: "Готово" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(db.key.state).toBe("locked");
});

test("the menu of an open key has no «12 слов»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  expect(await screen.findByRole("menuitem", { name: "Ввести ключ" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Новый ключ" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "12 слов" })).not.toBeInTheDocument();
});

test("«Ввести ключ» by words: the own-key line, no «Проверить», «Ваш?», then «Подключить» writes", async () => {
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ввести" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/^Только свой ключ · личных записей здесь: \d+$/)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Файл" })).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: /Проверить|Готово/ })).not.toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "12 слов" }));
  const field = within(dialog).getByRole("textbox", { name: "12 слов" });
  await user.type(field, "abandon кот");
  await user.tab();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Слово 2 не то");
  await user.clear(field);
  await user.type(field, SAMPLE_WORDS.join(" "));
  await user.tab();
  expect(await within(dialog).findByText(`Id ${shownId(SAMPLE_IDS.entered)}. Ваш?`)).toBeInTheDocument();
  expect(db.key.state).toBe("none"); // nothing is written before «Подключить»
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(region).findByText("не сохранён")).toBeInTheDocument();
  expect(db.key.id).toBe(SAMPLE_IDS.entered);
});

test("«Ввести ключ» by a file: the id of the file, the password, «Без пароля» puts it into «Раньше»", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ещё" }));
  await user.click(await screen.findByRole("menuitem", { name: "Ввести ключ" }));
  const dialog = await screen.findByRole("dialog");
  const file = new File(
    [JSON.stringify({ format: "amem.secret/1", id: SAMPLE_IDS.renewed })],
    "amemo-key.json",
    {
      type: "application/json",
    },
  );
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

test("not a key file is refused before any password", async () => {
  const user = userEvent.setup();
  const region = await profile();
  await user.click(await within(region).findByRole("button", { name: "Ввести" }));
  const dialog = await screen.findByRole("dialog");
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
  expect(within(dialog).getByText("Новые записи получат новый id.")).toBeInTheDocument();
  expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument(); // «Прежний украден» comes with net-6
  await user.click(within(dialog).getByRole("button", { name: "Новый ключ" }));
  expect(await within(region).findByText(shownId(SAMPLE_IDS.renewed))).toBeInTheDocument();
  expect(within(region).getByText(`раньше: ${shownId(SAMPLE_IDS.made).slice(0, 4)}`)).toBeInTheDocument();
});

test.each([
  ["missing", "Ключа здесь нет", ["Ввести ключ", "Новый ключ"]],
  ["absent", "не на этом компьютере", []],
  ["no_work", "На этом компьютере не работает", []],
] as const)("state %s: «%s»", async (state, text, buttons) => {
  Object.assign(db.key, { state, id: state === "no_work" ? null : SAMPLE_IDS.made });
  const region = await profile();
  const row = await keyRow(region);
  expect(await within(row).findByText(text)).toBeInTheDocument();
  for (const name of buttons) expect(within(row).getByRole("button", { name })).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Сделать" })).not.toBeInTheDocument();
});

test("the page of a server says the key is entered in your own amemo and has no field for it", async () => {
  await renderWithApp(<ServerKeyLine />);
  expect(screen.getByText("Ключ вводят в своём amemo")).toBeInTheDocument();
  expect(document.querySelector("input, textarea")).toBeNull();
});
