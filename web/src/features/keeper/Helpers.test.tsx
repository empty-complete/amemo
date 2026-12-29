// «Помощники» of Catalyst: the ten that come with amemo and the person's own ones, and the sites they may read.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { sampleHelper } from "../../mocks/catalystTeam";
import { catalyst, catalystPage } from "../../test/catalyst";
import { choose, selectTrigger } from "../../test/select";

const TRANSLATOR = sampleHelper("translator", {
  name: "Переводчик",
  task: "Перевести запись. Имён не менять.",
});
const press = (name: string | RegExp) => screen.findByRole("button", { name });
const more = async (user: UserEvent, name: string) => {
  await user.click(await press("Ещё о помощниках"));
  await user.click(await screen.findByRole("menuitem", { name }));
};
/** The changes of the helpers without the state each began from. */
const changes = (sent: ReturnType<typeof catalyst>) =>
  sent.flatMap(([what, body]) => {
    if (what !== "POST /catalyst/team/preview") return [];
    const { generation: _, ...change } = body as { generation: number };
    return [change];
  });

test("the ten in their order and then the own ones; who does not work says so", async () => {
  const user = userEvent.setup();
  catalyst({ helpers: [TRANSLATOR] });
  const { go } = await catalystPage("team");
  const list = await screen.findByRole("list", { name: "Помощники" });
  await waitFor(() =>
    expect(within(list).getAllByRole("listitem")[1]).toHaveTextContent(/^Проверяющий\s*выключен/),
  );
  const names = within(list)
    .getAllByRole("button")
    .map((row) => row.textContent);
  expect(names).toEqual([
    "Связующий",
    "Проверяющий",
    "Рецензент",
    "Библиотекарь",
    "Архивариус",
    "Аналитик",
    "Оппонент",
    "Исследователь",
    "Секретарь",
    "Систематик",
    "Переводчик",
  ]);
  expect(within(list).getAllByText("выключен")).toHaveLength(1);
  const items = within(list).getAllByRole("listitem");
  expect(items[0]?.querySelector(".setgo")).toBeInTheDocument();
  expect(items[1]?.querySelector(".setgo")).toBeNull();
  expect(items[2]?.querySelector(".setgo")).toBeNull();
  await user.click(within(list).getByRole("button", { name: "Рецензент" }));
  expect(go).toHaveBeenCalledWith("team/reviewer");
  expect(within(list).getByText("Ищет связи между записями")).toBeInTheDocument();
  await user.click(within(list).getByRole("button", { name: "Переводчик" }));
  expect(go).toHaveBeenCalledWith("team/translator");
});

test("a new helper: a name and a task are enough", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("team");
  await more(user, "Новый помощник…");
  const dialog = within(await screen.findByRole("dialog", { name: "Новый помощник" }));
  await user.type(dialog.getByLabelText("Имя"), "Переводчик");
  expect(dialog.getByRole("button", { name: "Создать" })).toBeDisabled();
  await user.type(dialog.getByLabelText("Задача"), "Перевести запись. Имён не менять.");
  await user.click(dialog.getByRole("button", { name: "Создать" }));
  expect(await press("Переводчик")).toBeInTheDocument();
  expect(screen.getByText("Новый помощник: Переводчик")).toBeInTheDocument();
  expect(changes(sent)).toMatchObject([
    {
      action: "role",
      data: { role: { name: "Переводчик", purpose: "Перевести запись", model: "inherit", tools: [] } },
    },
  ]);
});

test("helpers from a file take the place of the ones that are there, after a question", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ helpers: [TRANSLATOR] });
  await catalystPage("team");
  await press("Переводчик");
  const roles = { lawyer: { name: "Юрист", task: "Найти сроки в договоре." } };
  const text = JSON.stringify({ format: "amemo.team/1", roles, tasks: {} });
  await user.upload(screen.getByLabelText("Взять из файла…"), new File([text], "helpers.json"));
  const ask = within(await screen.findByRole("alertdialog", { name: "Заменить помощников?" }));
  expect(changes(sent)).toEqual([]);
  await user.click(ask.getByRole("button", { name: "Заменить" }));
  await press("Юрист");
  expect(screen.queryByText("Переводчик")).toBeNull();
  expect(changes(sent)).toEqual([{ action: "file", data: { file: text } }]);
  await user.click(await press("Вернуть"));
  await press("Переводчик");
  expect(screen.queryByText("Юрист")).toBeNull();
});

test("the sites: an address pasted whole keeps its name, switched off they are not named", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("team");
  const field = await screen.findByRole("combobox", { name: "Только эти" });
  await user.type(field, "https://www.nature.com/articles/1{Enter}");
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual([
    "PUT /catalyst/research/browser",
    { enabled: true, allowed: ["www.nature.com"], denied: [], generation: 0 },
  ]);
  await user.keyboard("{Escape}");
  await user.click(await screen.findByRole("switch", { name: "Читать сайты" }));
  await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  expect(sent[1]?.[1]).toMatchObject({ enabled: false, allowed: ["www.nature.com"], generation: 1 });
});

test("the task of a helper is the person's: kept as typed, and as it was with one press", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("team/librarian");
  const task = await screen.findByLabelText<HTMLTextAreaElement>("Задача");
  expect(task).toHaveValue(
    "Дай каждому источнику точное название, автора и год. Не придумывай того, чего нет на первой странице.",
  );
  expect(screen.queryByRole("button", { name: "Вернуть как было" })).toBeNull();
  await user.clear(task);
  await user.type(task, "Называй источники по ГОСТ.");
  await user.tab();
  await user.click(await press("Вернуть как было"));
  await waitFor(() => expect(task.value).toMatch(/^Дай каждому источнику/));
  expect(screen.getByText("Снова как было")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(task).toHaveValue("Называй источники по ГОСТ."));
  const mine = { action: "task", data: { id: "librarian", task: "Называй источники по ГОСТ." } };
  expect(changes(sent)).toEqual([mine, { action: "task", data: { id: "librarian", task: null } }, mine]);
});

test("a helper is switched off and given a model of its own", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("team/analyst");
  await user.click(await screen.findByRole("switch", { name: "Работает" }));
  await waitFor(() => expect(screen.getByRole("switch", { name: "Работает" })).not.toBeChecked());
  expect(selectTrigger("Модель")).toHaveTextContent("Как у Каталиста");
  await choose(user, "Модель", /^Sonnet\s5\.5$/);
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Sonnet 5.5"));
  expect(changes(sent)).toEqual([{ action: "local", data: { id: "analyst", patch: { archived: true } } }]);
  const model = { id: "claude", client: "claude-code", model: "claude-sonnet-5-5", effort: null };
  await waitFor(() => expect(sent).toContainEqual(["PUT /catalyst/settings", { roles: { analyst: model } }]));
});

test("without the one who checks nothing is taken over: it has no switch", async () => {
  catalyst();
  await catalystPage("team/reviewer");
  await screen.findByLabelText("Задача");
  expect(screen.queryByRole("switch")).toBeNull();
});

test("the helpers of the background work have no model of their own: it would change nothing", async () => {
  catalyst();
  await catalystPage("team/linker");
  await screen.findByRole("switch", { name: "Работает" });
  expect(screen.queryByText("Модель")).toBeNull();
});

test("the task of an own helper is kept when the model it was given is gone", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ helpers: [{ ...TRANSLATOR, connection_id: "key|codex-api|gpt-5.4|" }] });
  await catalystPage("team/translator");
  expect(await screen.findByText("Этой модели больше нет")).toBeInTheDocument();
  const task = screen.getByLabelText("Задача");
  await user.clear(task);
  await user.type(task, "Перевести на английский.");
  await user.tab();
  // he works by the model of Catalyst from now on, and the row says so
  await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Как у Каталиста"));
  expect(changes(sent)).toMatchObject([
    {
      action: "role",
      data: { edit: true, role: { instruction: "Перевести на английский." }, local: { connection_id: null } },
    },
  ]);
});

test("an own helper is deleted after a question and comes back whole", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ helpers: [TRANSLATOR] });
  const { back } = await catalystPage("team/translator");
  await user.click(await press("Удалить"));
  const ask = within(await screen.findByRole("alertdialog", { name: "Удалить «Переводчик»?" }));
  await user.click(ask.getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(back).toHaveBeenCalledOnce());
  await user.click(await press("Вернуть"));
  await waitFor(() => expect(changes(sent)).toHaveLength(2));
  expect(changes(sent)).toMatchObject([
    { action: "remove", data: { id: "translator" } },
    { action: "role", data: { role: { id: "translator", instruction: TRANSLATOR.instruction } } },
  ]);
});

test("a helper that is not there leads back to all of them", async () => {
  const user = userEvent.setup();
  catalyst();
  const { go } = await catalystPage("team/nobody");
  expect(await screen.findByText("Такого помощника нет")).toBeInTheDocument();
  await user.click(await press("Все помощники"));
  expect(go).toHaveBeenCalledWith("team");
});
