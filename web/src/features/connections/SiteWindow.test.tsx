// «Claude Cloud», step by step: the sign-in and the permission of Tailscale, the page of the site, the rights and the
// code.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { i18n } from "../../app/i18n";
import { cloudMock } from "../../mocks/access";
import { server } from "../../mocks/node";
import { appsPage, button, menu, press, resetApps, row, says, sentFromHere } from "../../test/apps";
import { choose } from "../../test/select";
import { CHATGPT_PAGE, CHECKING, claudeLink } from "../cloud/api";
import { visit } from "./visit";

const SIGN = "https://login.tailscale.com/a/x";
const ALLOW = "https://login.tailscale.com/f/funnel";
const AMEMO = "https://amemo.tail0.ts.net/mcp";
const NEW_TAB = ["_blank", "noopener,noreferrer"];

const opened = vi.spyOn(window, "open").mockImplementation(() => null);
afterEach(async () => {
  opened.mockClear();
  resetApps();
  await i18n.changeLanguage("ru");
});
const dialog = (name = "Claude Cloud") => screen.findByRole("dialog", { name });
/** The words of the step one is at. */
const now = (steps: HTMLElement) => steps.querySelector('[aria-current="step"]')?.textContent ?? "";

test("the whole way: each page opens by its own press, the rest goes on by itself", async () => {
  const user = userEvent.setup();
  cloudMock.starts({ state: "needs_sign_in", action_url: SIGN });
  const { reread } = await appsPage();
  await press(user, "Подключить, Claude Cloud");
  const steps = await dialog();
  expect(now(steps)).toContain("Войдите в Tailscale");
  await user.click(within(steps).getByRole("button", { name: "Войти" }));
  await waitFor(() => expect(opened).toHaveBeenLastCalledWith(SIGN, ...NEW_TAB));
  expect(within(steps).getByRole("button", { name: "Скопировать ссылку" })).toBeInTheDocument();

  cloudMock.set({ state: "needs_approval", action_url: ALLOW });
  await reread();
  await waitFor(() => expect(now(steps)).toContain("Разрешите публичный адрес"));
  expect(opened).toHaveBeenCalledTimes(1);
  await user.click(within(steps).getByRole("button", { name: "Разрешить" }));
  expect(opened).toHaveBeenLastCalledWith(ALLOW, ...NEW_TAB);
  cloudMock.set({ state: "starting", action_url: null, detail: CHECKING });
  await reread();
  await waitFor(() => expect(now(steps)).toContain("Получаем адрес. Это займёт несколько минут"));

  cloudMock.open();
  await reread();
  await waitFor(() => expect(now(steps)).toContain("Добавьте amemo в Claude"));
  await user.click(within(steps).getByRole("button", { name: "Добавить в Claude" }));
  await waitFor(() => expect(now(steps)).toContain("Нажмите Add, затем Connect. Ждём\u00a0до\u00a0"));
  // the link has the name and the address and nothing else of this computer
  expect(opened).toHaveBeenLastCalledWith(claudeLink(AMEMO), ...NEW_TAB);
  expect(row("claude-web")).toHaveTextContent(/Ждём Claude до/);

  const { id } = cloudMock.ask();
  await reread();
  const ask = await dialog("Доступ для Claude");
  await choose(user, "Свои", /^Читать$/, ask);
  await user.click(within(ask).getByRole("button", { name: "Закрыть" }));
  expect(within(ask).getByText("Выбор пропадёт.")).toBeInTheDocument();
  await user.click(within(ask).getByRole("button", { name: "Назад" }));
  await user.click(within(ask).getByRole("button", { name: "Разрешить" }));
  const code = await screen.findByText("K7M-2QX");
  expect(await dialog()).toContainElement(code);
  cloudMock.typed(id);
  await reread();
  expect(await screen.findByText("Подключено: Claude Cloud")).toBeInTheDocument();
  await user.click(await within(await dialog()).findByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await says("claude-web", "Ждём, когда подключится");
});

test("× only closes the window; «Отмена» gives up and leaves no address open", async () => {
  const user = userEvent.setup();
  cloudMock.starts({ state: "needs_sign_in", action_url: SIGN });
  await appsPage();
  await press(user, "Подключить, Claude Cloud");
  await user.click(within(await dialog()).getByRole("button", { name: "Войти" }));
  await waitFor(() => expect(opened).toHaveBeenCalled());
  await user.click(within(await dialog()).getByRole("button", { name: "Закрыть" }));
  await says("claude-web", "Получаем адрес…");
  // the other site needs the same address, but nobody has pressed it
  expect(button("Подключить, ChatGPT Cloud")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press(user, "Показать, Claude Cloud");
  await user.click(within(await dialog()).getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(cloudMock.now()).toMatchObject({ enabled: false }));
  expect(await screen.findByRole("button", { name: "Подключить, Claude Cloud" })).toBeInTheDocument();
});

/** The page of the site is opened from its steps, and the window closed: the row waits. */
async function goTo(user: UserEvent, site: "Claude" | "ChatGPT", word: string) {
  await press(user, `Подключить, ${site} Cloud`);
  const steps = await dialog(`${site} Cloud`);
  await user.click(within(steps).getByRole("button", { name: word }));
  await says(site === "Claude" ? "claude-web" : "chatgpt", `Ждём ${site} до`);
  await user.click(within(steps).getByRole("button", { name: "Закрыть" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

test("the first site that is let in ends the waiting for the other: its row says so", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  const { reread } = await appsPage();
  await goTo(user, "Claude", "Добавить в Claude");
  await goTo(user, "ChatGPT", "Открыть ChatGPT");
  const { id } = cloudMock.ask();
  cloudMock.decide(id, { decision: "approve" });
  await reread();
  await says("chatgpt", "ChatGPT не подключился");
  expect(button("Повторить, ChatGPT Cloud")).toBeInTheDocument();
  expect(row("claude-web")).toHaveTextContent("Просит доступ");
});

test("the address is closed: nobody is waited for", async () => {
  const user = userEvent.setup();
  cloudMock.open();
  await appsPage();
  await goTo(user, "Claude", "Добавить в Claude");
  await menu(user, "Адрес MCP", "Отключить адрес");
  await says("claude-web", "Claude не подключился");
});

test("who has an address needs no Tailscale", async () => {
  const user = userEvent.setup();
  const sent = sentFromHere();
  await appsPage();
  await press(user, "Подключить, Claude Cloud");
  await user.click(within(await dialog()).getByRole("button", { name: "Свой адрес" }));
  const own = await dialog("Свой адрес");
  await user.type(within(own).getByRole("textbox", { name: "Адрес" }), "amemo.example.org");
  await user.click(within(own).getByRole("button", { name: "Сохранить" }));
  const steps = await dialog();
  expect(now(steps)).toContain("Добавьте amemo в Claude");
  expect(within(steps).queryByText("Войдите в Tailscale")).toBeNull();
  expect(sent).toEqual([
    ["cloud-access/address", { address: "https://amemo.example.org" }],
    ["cloud-access/start", null],
  ]);
});

const gptWords = [
  {
    lang: "ru",
    connect: "Подключить",
    title: "Вставьте адрес в ChatGPT",
    before: "Адрес скопируем. На странице плагинов выберите OAuth",
    open: "Открыть ChatGPT",
    copy: "Скопировать адрес",
    again: "Повторить",
    cancel: "Отмена",
    failed: "Адрес не скопирован. Разрешите копирование в браузере и повторите попытку.",
    toast: "Не скопировалось",
    waiting: "На странице плагинов вставьте адрес и выберите OAuth.",
    deadline: /Ждём\u00a0до\u00a0\d\d:\d\d$/,
  },
  {
    lang: "en",
    connect: "Connect",
    title: "Paste the address into ChatGPT",
    before: "We copy the address. On the plugins page choose OAuth",
    open: "Open ChatGPT",
    copy: "Copy the address",
    again: "Try again",
    cancel: "Cancel",
    failed: "Address not copied. Allow copying in your browser and try again.",
    toast: "Not copied",
    waiting: "On the plugins page paste the address and choose OAuth.",
    deadline: /Waiting\u00a0until\u00a0\d\d:\d\d\u00a0[AP]M$/,
  },
];

test.each(gptWords)("ChatGPT explains the copy and keeps the deadline together in $lang", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText");
  onTestFinished(() => write.mockRestore());
  cloudMock.open();
  await appsPage();
  await press(user, `${words.connect}, ChatGPT Cloud`);
  const steps = await dialog("ChatGPT Cloud");
  expect(now(steps)).toContain(words.title);
  expect(now(steps)).toContain(words.before);
  expect(within(steps).queryByRole("button", { name: words.copy })).toBeNull();
  await user.click(within(steps).getByRole("button", { name: words.open }));
  await waitFor(() => expect(opened).toHaveBeenCalledWith(CHATGPT_PAGE, ...NEW_TAB));
  expect(write).toHaveBeenCalledWith(AMEMO);
  await within(steps).findByRole("button", { name: words.copy });
  expect(now(steps)).toContain(words.waiting);
  expect(now(steps)).toMatch(words.deadline);
  expect(now(steps)).not.toContain(words.before);
});

const attempts = gptWords.flatMap((words) => [false, true].map((late) => ({ ...words, late })));
test.each(attempts)("ChatGPT waits for a successful copy in $lang, expired=$late", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  let clipboard = "previous text";
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const read = vi.spyOn(navigator.clipboard, "readText");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
  write.mockImplementation(async (text) => {
    await held;
    clipboard = text;
    order.push("copied");
  });
  onTestFinished(() => {
    read.mockRestore();
    write.mockRestore();
  });
  const sent = sentFromHere();
  cloudMock.open();
  if (words.late) visit.wait("chatgpt", Date.now() - 1);
  await appsPage();
  await press(user, `${words.late ? words.again : words.connect}, ChatGPT Cloud`);
  const steps = await dialog("ChatGPT Cloud");
  const inside = within(steps);
  await user.click(inside.getByRole("button", { name: words.late ? words.again : words.open }));
  expect(await inside.findByRole("alert")).toHaveTextContent(words.failed);
  expect(inside.queryByRole("status")).toBeNull();
  expect(inside.getByRole("button", { name: words.cancel })).toBeEnabled();
  expect(inside.queryByRole("button", { name: words.copy })).toBeNull();
  expect(now(steps)).not.toContain(words.title);
  expect(now(steps)).not.toMatch(words.deadline);
  expect(document.body).not.toHaveTextContent(words.toast);
  expect(clipboard).toBe("previous text");
  expect(cloudMock.now().window_until).toBeNull();
  expect(visit.now().waits.get("chatgpt") ?? 0).toBeLessThanOrEqual(Date.now());

  opened.mockImplementationOnce(() => {
    order.push("page");
    return null;
  });
  server.use(
    http.post("/api/v1/cloud-access/window", () => {
      order.push("window");
    }),
  );
  try {
    await user.click(inside.getByRole("button", { name: words.again }));
    expect(write.mock.calls).toEqual([[AMEMO], [AMEMO]]);
    expect(opened).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(now(steps)).not.toMatch(words.deadline);
  } finally {
    release();
  }
  await waitFor(() => expect(now(steps)).toMatch(words.deadline));
  expect(order).toEqual(["copied", "page", "window"]);
  expect(opened).toHaveBeenCalledWith(CHATGPT_PAGE, ...NEW_TAB);
  expect(sent).toEqual([["cloud-access/window", null]]);
  expect(inside.queryByRole("alert")).toBeNull();
  expect(inside.getByRole("status")).toHaveTextContent(words.waiting);
  expect(clipboard).toBe(AMEMO);
  expect(read).not.toHaveBeenCalled();
});

test("ChatGPT can be cancelled if the browser keeps refusing to copy", async () => {
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
  onTestFinished(() => write.mockRestore());
  cloudMock.open();
  await appsPage();
  await press(user, "Подключить, ChatGPT Cloud");
  const steps = within(await dialog("ChatGPT Cloud"));
  for (const name of ["Открыть ChatGPT", "Повторить"]) {
    await user.click(steps.getByRole("button", { name }));
    expect(await steps.findByRole("alert")).toHaveTextContent("Разрешите копирование");
  }
  await user.click(steps.getByRole("button", { name: "Отмена" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(write).toHaveBeenCalledTimes(2);
  expect(opened).not.toHaveBeenCalled();
  expect(cloudMock.now().window_until).toBeNull();
  expect(button("Подключить, ChatGPT Cloud")).toBeInTheDocument();
});

test("an earlier refusal stays hidden while a new sign-in starts", async () => {
  const user = userEvent.setup();
  const detail = "this tailnet does not allow public addresses: ask its admin";
  cloudMock.set({ enabled: false, state: "off", detail });
  cloudMock.starts({ state: "needs_sign_in", action_url: SIGN });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(http.post("/api/v1/cloud-access/start", () => held));
  await appsPage();
  await press(user, "Подключить, Claude Cloud");
  const steps = await dialog();
  try {
    await user.click(within(steps).getByRole("button", { name: "Войти" }));
    expect(now(steps)).toContain("Войдите в Tailscale");
    expect(within(steps).queryByRole("alert")).toBeNull();
    expect(within(steps).queryByRole("button", { name: "Открыть Tailscale" })).toBeNull();
  } finally {
    release();
  }
  await waitFor(() => expect(opened).toHaveBeenLastCalledWith(SIGN, ...NEW_TAB));
});

test.each([
  ["the cloud port 8768 is busy: free it and restart amemo", "Адрес не получен", "Порт 8768 занят"],
  [
    "this tailnet does not allow public addresses: ask its admin",
    "Сеть Tailscale запрещает",
    "В правилах сети разрешите Funnel этому компьютеру. Потом нажмите «Повторить».",
  ],
])("no address, «%s»: the reason and the way out, in plain words", async (detail, said, why) => {
  const user = userEvent.setup();
  cloudMock.starts({ enabled: false, state: "off", detail });
  await appsPage();
  await press(user, "Подключить, Claude Cloud");
  const steps = await dialog();
  await user.click(within(steps).getByRole("button", { name: "Войти" }));
  expect(await within(steps).findByRole("alert")).toHaveTextContent(said);
  expect(now(steps)).toContain(why);
  expect(steps).not.toHaveTextContent(detail);
  const again = within(steps).getByRole("button", { name: "Повторить" });
  const policy = within(steps).queryByRole("button", { name: "Открыть Tailscale" });
  if (detail.includes("port")) {
    expect(policy).toBeNull();
    return;
  }
  expect(now(steps)).toContain("Разрешите публичный адрес");
  expect(again).toHaveClass("button--outline");
  expect(policy).toHaveClass("button--primary");
  expect(steps.querySelector(".apps__link")).toBeNull();
  if (policy) await user.click(policy);
  expect(opened).toHaveBeenLastCalledWith("https://login.tailscale.com/admin/acls", ...NEW_TAB);
  cloudMock.starts({ state: "on", detail: null });
  await user.click(again);
  await waitFor(() => expect(now(steps)).toContain("Добавьте amemo в Claude"));
});
