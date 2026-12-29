// The window «Своя модель»: nothing is asked of an address before [Проверить], only a model that answered is saved, and
// the key goes with the window.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { db } from "../../mocks/db";
import type { CatalystScene } from "../../mocks/handlers-chat";
import { server } from "../../mocks/node";
import { catalyst, catalystPage, rowOf } from "../../test/catalyst";
import { choose, selectTrigger } from "../../test/select";

const CHECK = "POST /chat/own-model/check";
const SAVE = "PUT /chat/own-model";
const HOME = "http://localhost:11434/v1";
const ROUTER = "https://openrouter.ai/api/v1";
const KEY = "sk-or-test-key-1234";

async function opened(scene?: CatalystScene) {
  const user = userEvent.setup();
  db.session.local = true;
  const sent = catalyst(scene);
  const { client } = await catalystPage();
  if (scene?.model) await user.click(await screen.findByRole("button", { name: "Изменить" }));
  else {
    await waitFor(() => expect(selectTrigger("Модель")).toHaveTextContent("Opus 5.5"));
    await choose(user, "Отвечает", "Своя модель…");
  }
  const box = await screen.findByRole("dialog", { name: "Своя модель" });
  const inside = within(box);
  const press = async (name: string) => user.click(await inside.findByRole("button", { name }));
  return { user, sent, client, box, inside, press };
}

test("the first model of this computer answers: it is saved, stands on the page and is taken back", async () => {
  const models = ["qwen3:14b", "llama3.2:3b", "gemma4:cloud"];
  const sizes = { "qwen3:14b": 9_276_198_565, "llama3.2:3b": 2_019_393_189 };
  const { user, sent, box, inside, press } = await opened({ models, sizes });
  expect(await inside.findByText("Только для ответов в панели. В фоне остаётся Claude.")).toBeInTheDocument();
  expect(rowOf(inside.getByText("Где"))).toHaveTextContent("Записи никуда не уходят.");
  expect(inside.getByLabelText("Адрес модели")).toHaveValue(HOME);
  expect(selectTrigger("Имя модели", box)).toHaveTextContent("Не выбрана");
  expect(sent).toEqual([]);
  await press("Проверить");
  expect(await inside.findByText("за 0,8 с")).toBeInTheDocument();
  expect(selectTrigger("Имя модели", box)).toHaveTextContent("qwen3:14b");
  await user.click(selectTrigger("Имя модели", box));
  expect(await screen.findByRole("option", { name: /^llama3\.2:3b\s*2,0\sГБ$/ })).toBeInTheDocument();
  // it stands in the list of this computer, but works elsewhere; another model is checked anew
  await user.click(screen.getByRole("option", { name: "gemma4:cloud" }));
  expect(rowOf(inside.getByText("Где"))).toHaveTextContent("Модель работает в облаке Ollama.");
  expect(inside.queryByText("за 0,8 с")).toBeNull();
  await press("Проверить");
  await press("Сохранить");
  expect(await screen.findByText("Отвечает gemma4:cloud")).toBeInTheDocument();
  expect(sent).toEqual([
    [CHECK, { address: HOME, name: "" }],
    [CHECK, { address: HOME, name: "gemma4:cloud" }],
    [SAVE, { address: HOME, name: "gemma4:cloud" }],
  ]);
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("gemma4:cloud"));
  expect(rowOf(await screen.findByText("Адрес модели"))).toHaveTextContent("localhost:11434");
  await user.click(screen.getByRole("button", { name: "Вернуть" }));
  await waitFor(() => expect(selectTrigger("Отвечает")).toHaveTextContent("Claude"));
  expect(sent.at(-1)).toEqual([
    "PUT /chat/agents",
    { slot: "linker", profile: "claude-code:claude-opus-5-5", effort: null },
  ]);
});

test.each([
  ["silent", "Адрес модели", "Адрес не отвечает."],
  ["key_refused", "Ключ модели", "Ключ не подошёл."],
  ["no_model", "Имя модели", "Такой модели нет."],
] as const)("%s is said at its field, and nothing can be saved", async (result, field, words) => {
  const { inside, press } = await opened({ result });
  expect(inside.queryByText("Ключ модели")).toBeNull();
  await press("Проверить");
  const row = rowOf(await inside.findByText(field));
  expect(await within(row).findByRole("alert")).toHaveTextContent(words);
  expect(row).toContainElement(document.activeElement as HTMLElement);
  expect(inside.getByRole("button", { name: "Проверить" })).toBeEnabled();
  expect(inside.queryByRole("button", { name: "Сохранить" })).toBeNull();
});

test("a model that cannot search may be saved, and an address without https is refused", async () => {
  const { user, inside, press } = await opened({ result: "no_search", models: ["llama3.2:3b"] });
  await press("Проверить");
  const said = await inside.findByText("Отвечает, но не умеет искать");
  expect(said.parentElement).toHaveTextContent("Сама в записи не заглянет.");
  expect(inside.getByRole("button", { name: "Сохранить" })).toBeEnabled();
  const problem = { type: "about:blank", title: "no", status: 400, code: "not_https", detail: "no" };
  const headers = { "Content-Type": "application/problem+json" };
  server.use(
    http.post("/api/v1/chat/own-model/check", () => HttpResponse.json(problem, { status: 400, headers })),
  );
  const address = inside.getByLabelText("Адрес модели");
  await user.clear(address);
  await user.type(address, "http://model.example/v1");
  expect(rowOf(inside.getByText("Где"))).toHaveTextContent("уйдут на этот адрес.");
  expect(inside.queryByText("Отвечает, но не умеет искать")).toBeNull();
  await press("Проверить");
  expect(await inside.findByText("Без https можно только на этом компьютере.")).toBeInTheDocument();
  expect(address).toHaveFocus();
});

test("outside: where the question goes is said at once, and no key is left when the window is gone", async () => {
  const { user, sent, client, box, inside, press } = await opened();
  await choose(user, "Где", "OpenRouter", box);
  expect(rowOf(inside.getByText("Где"))).toHaveTextContent(
    "Вопрос и найденные записи уйдут на этот адрес. Счёт пришлёт его владелец.",
  );
  expect(inside.getByLabelText("Адрес модели")).toHaveValue(ROUTER);
  await user.type(inside.getByLabelText("Имя модели"), "qwen/qwen3-32b");
  // the key is still missing: nothing is asked
  expect(inside.getByRole("button", { name: "Проверить" })).toBeDisabled();
  await user.type(inside.getByLabelText("Ключ модели"), KEY);
  await press("Проверить");
  await press("Сохранить");
  await screen.findByText("Отвечает qwen/qwen3-32b");
  const body = { address: ROUTER, name: "qwen/qwen3-32b", key: KEY };
  expect(sent).toEqual([
    [CHECK, body],
    [SAVE, body],
  ]);
  await waitFor(() => expect(box).not.toBeInTheDocument());
  const kept = [...client.getQueryCache().getAll(), ...client.getMutationCache().getAll()];
  expect(JSON.stringify(kept.map((x) => x.state))).not.toContain(KEY);
  // opened again it only knows the end of the key
  await user.click(screen.getByRole("button", { name: "Изменить" }));
  const again = await screen.findByRole("dialog", { name: "Своя модель" });
  expect(within(again).getByLabelText("Ключ модели")).toHaveValue("");
  expect(within(again).getByLabelText("Ключ модели")).toHaveAttribute("placeholder", "ключ …1234");
});

test("the saved model is changed: an empty key is the one that is kept, a change drops what was found", async () => {
  const checked_at = new Date().toISOString();
  const model = { address: ROUTER, name: "qwen/qwen3-32b", hint: "…1234", checked_at };
  const { user, sent, inside, press } = await opened({
    model: { ...model, result: "answers", active: true },
  });
  const name = inside.getByLabelText("Имя модели");
  expect(name).toHaveValue("qwen/qwen3-32b");
  await press("Проверить");
  await inside.findByRole("button", { name: "Сохранить" });
  await user.type(name, "-new");
  await press("Проверить");
  await press("Сохранить");
  await screen.findByText("Отвечает qwen/qwen3-32b-new");
  expect(sent).toEqual([
    [CHECK, { address: ROUTER, name: "qwen/qwen3-32b" }],
    [CHECK, { address: ROUTER, name: "qwen/qwen3-32b-new" }],
    [SAVE, { address: ROUTER, name: "qwen/qwen3-32b-new" }],
  ]);
  // an own model has answered before too: there is nobody to give back
  expect(screen.queryByRole("button", { name: "Вернуть" })).toBeNull();
});
