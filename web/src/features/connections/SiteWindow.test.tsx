// «Claude Cloud», step by step: the sign-in and the permission of Tailscale, the page of the site, the rights and the
// code.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api } from "../../api/client";
import { i18n } from "../../app/i18n";
import { cloudMock } from "../../mocks/access";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { appsPage, button, menu, press, resetApps, row, says, sentFromHere } from "../../test/apps";
import { choose } from "../../test/select";
import { CHATGPT_PAGE, CHECKING, claudeLink, cloudAccess, openCloudWindow, startCloud } from "../cloud/api";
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

function hold() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  return { promise, release };
}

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
    close: "Закрыть",
    sign: "Войти",
    rowWait: "Ждём ChatGPT до",
    guestWait: "Ждём вход до",
    failed: "Адрес не скопирован. Разрешите копирование в браузере и повторите попытку.",
    toast: "Не скопировалось",
    copied: "Адрес скопирован",
    connecting: "Подключаем…",
    expired: "ChatGPT не подключился",
    offline: "amemo не отвечает",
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
    close: "Close",
    sign: "Sign in",
    rowWait: "Waiting for ChatGPT until",
    guestWait: "Waiting for a sign-in until",
    failed: "Address not copied. Allow copying in your browser and try again.",
    toast: "Not copied",
    copied: "Address copied",
    connecting: "Connecting…",
    expired: "ChatGPT did not connect",
    offline: "amemo is not answering",
    waiting: "On the plugins page paste the address and choose OAuth.",
    deadline: /Waiting\u00a0until\u00a0\d\d:\d\d\u00a0[AP]M$/,
  },
];

test.each(gptWords)("ChatGPT explains the copy and keeps the deadline together in $lang", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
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
  const held = hold();
  const reply = hold();
  const order: string[] = [];
  const read = vi.spyOn(navigator.clipboard, "readText");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
  write.mockImplementation(async (text) => {
    await held.promise;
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
    http.post("/api/v1/cloud-access/window", async () => {
      order.push("window");
      await reply.promise;
    }),
  );
  await user.click(inside.getByRole("button", { name: words.again }));
  expect(write.mock.calls).toEqual([[AMEMO], [AMEMO]]);
  expect(opened).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
  expect(now(steps)).not.toMatch(words.deadline);
  await act(async () => {
    held.release();
    await held.promise;
  });
  await waitFor(() => expect(order).toEqual(["copied", "page", "window"]));
  expect(inside.queryByRole("alert")).toBeNull();
  expect(inside.getByText(words.connecting)).toHaveAttribute("role", "status");
  expect(inside.queryByRole("button", { name: words.copy })).toBeNull();
  expect(inside.getByRole("button", { name: words.cancel })).toBeEnabled();
  expect(now(steps)).not.toMatch(words.deadline);
  expect(row("chatgpt")).not.toHaveTextContent(words.expired);
  expect(visit.now().waits.has("chatgpt")).toBe(false);
  reply.release();
  await waitFor(() => expect(now(steps)).toMatch(words.deadline));
  expect(order).toEqual(["copied", "page", "window"]);
  expect(opened).toHaveBeenCalledWith(CHATGPT_PAGE, ...NEW_TAB);
  expect(sent).toEqual([["cloud-access/window", null]]);
  expect(inside.queryByRole("alert")).toBeNull();
  expect(inside.getByRole("status")).toHaveTextContent(words.waiting);
  expect(clipboard).toBe(AMEMO);
  expect(read).not.toHaveBeenCalled();
});

test.each(gptWords)("ChatGPT shows the current request error after expiry in $lang", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  onTestFinished(() => write.mockRestore());
  const sent = sentFromHere();
  cloudMock.open();
  visit.wait("chatgpt", Date.now() - 1);
  server.use(http.post("/api/v1/cloud-access/window", () => HttpResponse.error(), { once: true }));
  await appsPage();
  await press(user, `${words.again}, ChatGPT Cloud`);
  const steps = await dialog("ChatGPT Cloud");
  const inside = within(steps);
  expect(inside.getByRole("alert")).toHaveTextContent(words.expired);
  await user.click(inside.getByRole("button", { name: words.again }));
  await waitFor(() => expect(inside.getByRole("alert")).toHaveTextContent(words.offline));
  expect(inside.queryByRole("button", { name: words.copy })).toBeNull();
  expect(inside.getByRole("button", { name: words.cancel })).toBeEnabled();
  expect(visit.now().waits.has("chatgpt")).toBe(false);
  await user.click(inside.getByRole("button", { name: words.again }));
  await waitFor(() => expect(now(steps)).toMatch(words.deadline));
  expect(inside.queryByRole("alert")).toBeNull();
  expect(sent).toEqual([
    ["cloud-access/window", null],
    ["cloud-access/window", null],
  ]);
});

const cancelled = gptWords.flatMap((words) => [false, true].map((fails) => ({ ...words, fails })));
test.each(cancelled)("cancelled ChatGPT copy after reopening: $lang, fails=$fails", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const held = hold();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  write.mockRejectedValueOnce(new Error("denied")).mockImplementationOnce(async () => {
    await held.promise;
    if (words.fails) throw new Error("denied again");
  });
  onTestFinished(() => write.mockRestore());
  const sent = sentFromHere();
  cloudMock.open();
  visit.wait("chatgpt", Date.now() - 1);
  await appsPage();
  await press(user, `${words.again}, ChatGPT Cloud`);
  const first = within(await dialog("ChatGPT Cloud"));
  await user.click(first.getByRole("button", { name: words.again }));
  expect(await first.findByRole("alert")).toHaveTextContent(words.failed);
  await user.click(first.getByRole("button", { name: words.again }));
  expect(write).toHaveBeenCalledTimes(2);
  await user.click(first.getByRole("button", { name: words.cancel }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await press(user, `${words.connect}, ChatGPT Cloud`);
  const next = await dialog("ChatGPT Cloud");
  await act(async () => {
    held.release();
    await held.promise;
  });
  expect(opened).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
  expect(cloudMock.now().window_until).toBeNull();
  expect(visit.now().waits.has("chatgpt")).toBe(false);
  expect(document.body).not.toHaveTextContent(words.copied);
  expect(document.body).not.toHaveTextContent(words.toast);
  expect(within(next).queryByRole("alert")).toBeNull();
  expect(now(next)).toContain(words.before);
  await user.click(within(next).getByRole("button", { name: words.open }));
  await waitFor(() => expect(now(next)).toMatch(words.deadline));
  expect(opened).toHaveBeenCalledTimes(1);
  expect(sent).toEqual([["cloud-access/window", null]]);
});

/** Resolve the first POST and let the caller handle its response before checking for stale changes. */
function heldPost() {
  const held = hold();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const post = vi.spyOn(api, "POST");
  // Deliver even a late reply. A retry sent with an already aborted signal must count too.
  const signals: AbortSignal[] = [];
  const send = globalThis.fetch;
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (input instanceof Request && input.method === "POST") {
      signals.push(input.signal);
      return send(new Request(input, { signal: new AbortController().signal }), init);
    }
    return send(input, init);
  });
  onTestFinished(() => {
    transport.mockRestore();
    write.mockRestore();
    post.mockRestore();
  });
  const finish = (aborted = false) =>
    act(async () => {
      held.release();
      const first = post.mock.results[0]?.value;
      if (aborted) await expect(first).rejects.toBeDefined();
      else await first;
    });
  return { write, signals, sent: sentFromHere(), pending: held.promise, finish };
}

test("cancelling while the address starts prevents the ChatGPT copy", async () => {
  const user = userEvent.setup();
  const { sent, write, pending, finish } = heldPost();
  cloudMock.open();
  cloudMock.set({ own_address: true, enabled: false, state: "off" });
  server.use(http.post("/api/v1/cloud-access/start", () => pending));
  await appsPage();
  await press(user, "Подключить, ChatGPT Cloud");
  const first = within(await dialog("ChatGPT Cloud"));
  await user.click(first.getByRole("button", { name: "Открыть ChatGPT" }));
  await waitFor(() => expect(sent).toEqual([["cloud-access/start", null]]));
  await user.click(first.getByRole("button", { name: "Отмена" }));
  await finish();
  expect(write).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
  expect(sent).toEqual([["cloud-access/start", null]]);
  expect(visit.now().waits.has("chatgpt")).toBe(false);
});

test.each([
  ["Отмена", false],
  ["Закрыть", false],
  ["Отмена", true],
  ["Закрыть", true],
] as const)("ChatGPT window response after %s, new attempt=%s", async (end, retry) => {
  const user = userEvent.setup();
  const { sent, pending, finish } = heldPost();
  cloudMock.open();
  const old = new Date(Date.now() + 120_000).toISOString();
  server.use(
    http.post(
      "/api/v1/cloud-access/window",
      async () => {
        await pending;
        return HttpResponse.json({ ...cloudMock.now(), window_until: old });
      },
      { once: true },
    ),
  );
  const { client } = await appsPage();
  await press(user, "Подключить, ChatGPT Cloud");
  const first = within(await dialog("ChatGPT Cloud"));
  await user.click(first.getByRole("button", { name: "Открыть ChatGPT" }));
  await waitFor(() => expect(sent).toEqual([["cloud-access/window", null]]));
  expect(opened).toHaveBeenCalledTimes(1);
  await user.click(first.getByRole("button", { name: end }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(visit.now().waits.has("chatgpt")).toBe(false);
  if (retry) {
    await press(user, "Подключить, ChatGPT Cloud");
    const next = within(await dialog("ChatGPT Cloud"));
    await user.click(next.getByRole("button", { name: "Открыть ChatGPT" }));
    await says("chatgpt", "Ждём ChatGPT до");
  }
  const expected = retry ? cloudMock.now().window_until : end === "Закрыть" ? old : null;
  await finish();
  expect(opened).toHaveBeenCalledTimes(retry ? 2 : 1);
  expect(sent).toHaveLength(retry ? 2 : 1);
  expect(client.getQueryData(cloudAccess.queryKey)?.window_until).toBe(expected);
  expect(visit.now().waits.get("chatgpt")).toBe(expected ? Date.parse(expected) : undefined);
  if (expected) await says("chatgpt", "Ждём ChatGPT до");
  else expect(button("Подключить, ChatGPT Cloud")).toBeInTheDocument();
});

/** The service restarts under the same person and base. Hold the renewal after session_old. */
async function restarting(step: string, refusals = 1) {
  const { client, reread } = await appsPage();
  await waitFor(() => expect(client.getQueryData(cloudAccess.queryKey)).toEqual(cloudMock.now()));
  const own = { ...session, local: true };
  server.use(http.get("/api/v1/session", () => HttpResponse.json(own), { once: true }));
  await api.GET("/session");
  const held = heldPost();
  const sessions: AbortSignal[] = [];
  let refused = 0;
  server.use(
    http.post(`/api/v1/cloud-access/${step}`, () => {
      if (refused >= refusals) return;
      refused++;
      return problem(403, "session_old");
    }),
    http.get("/api/v1/session", async ({ request }) => {
      sessions.push(request.signal);
      await held.pending;
      return HttpResponse.json(own);
    }),
  );
  return { ...held, sessions, client, reread };
}

const targets = gptWords.flatMap((words) => ["window", "start"].map((step) => ({ ...words, step })));
const renewals = targets.flatMap((item) => ["cancel", "replace", "close"].map((end) => ({ ...item, end })));
test.each(renewals)("ChatGPT $end during session renewal for /$step in $lang", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const start = words.step === "start";
  cloudMock.open();
  if (start) cloudMock.set({ own_address: true, enabled: false, state: "off" });
  const { client, reread, write, signals, sent, sessions, finish } = await restarting(words.step);
  const attempt = async () => {
    await press(user, `${words.connect}, ChatGPT Cloud`);
    const steps = within(await dialog("ChatGPT Cloud"));
    await user.click(steps.getByRole("button", { name: words.open }));
    return steps;
  };
  const firstPost = [`cloud-access/${words.step}`, null];
  const first = await attempt();
  await waitFor(() => expect(sessions).toHaveLength(1));
  expect(sent).toEqual([firstPost]);
  expect(cloudMock.now().window_until).toBeNull();
  expect(write).toHaveBeenCalledTimes(start ? 0 : 1);
  expect(opened).toHaveBeenCalledTimes(start ? 0 : 1);
  const cancel = words.end === "cancel";
  await user.click(first.getByRole("button", { name: cancel ? words.cancel : words.close }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(signals[0]?.aborted).toBe(cancel);
  expect(visit.now().waits.has("chatgpt")).toBe(false);

  // The new attempt has already succeeded when the old caller finally hears about the cookie.
  if (words.end === "replace") {
    await attempt();
    await says("chatgpt", words.rowWait);
  }
  const newer = cloudMock.now().window_until;
  expect(signals[0]?.aborted).toBe(words.end !== "close");
  await finish(words.end !== "close");
  expect(sessions.map((s) => s.aborted)).toEqual([false]);
  if (cancel) {
    expect(sent).toEqual([firstPost]);
    expect(signals).toHaveLength(1);
    expect(cloudMock.now()).toMatchObject({ enabled: !start, window_until: null });
    expect(() => cloudMock.ask()).toThrow("window_closed");
    expect(client.getQueryData(cloudAccess.queryKey)).toMatchObject({ enabled: !start, window_until: null });
    await reread();
    expect(visit.now().waits.has("chatgpt")).toBe(false);
    expect(row("chatgpt")).not.toHaveTextContent(words.rowWait);
    expect(document.body).not.toHaveTextContent(words.guestWait);
    expect(button(`${words.connect}, ChatGPT Cloud`)).toBeEnabled();
    await attempt();
  }

  await says("chatgpt", words.rowWait);
  const until = cloudMock.now().window_until;
  expect(until).toBeTruthy();
  if (words.end === "replace") expect(until).toBe(newer);
  expect(client.getQueryData(cloudAccess.queryKey)?.window_until).toBe(until);
  expect(visit.now().waits.get("chatgpt")).toBe(Date.parse(until ?? ""));
  const windowPost = ["cloud-access/window", null];
  expect(sent).toEqual(start ? [firstPost, firstPost, windowPost] : [firstPost, windowPost]);
  expect(signals).toHaveLength(sent.length);
  expect(write).toHaveBeenCalledTimes(start || words.end === "close" ? 1 : 2);
  expect(opened).toHaveBeenCalledTimes(write.mock.calls.length);
  expect(opened).toHaveBeenLastCalledWith(CHATGPT_PAGE, ...NEW_TAB);
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(targets)("another caller can retry /$step after ChatGPT cancels in $lang", async (words) => {
  await i18n.changeLanguage(words.lang);
  const user = userEvent.setup();
  const start = words.step === "start";
  if (!start) cloudMock.open();
  const { client, reread, write, signals, sent, sessions, finish } = await restarting(words.step, 2);
  const post = [`cloud-access/${words.step}`, null];
  await press(user, `${words.connect}, ChatGPT Cloud`);
  const steps = within(await dialog("ChatGPT Cloud"));
  await user.click(steps.getByRole("button", { name: start ? words.sign : words.open }));
  await waitFor(() => expect(sessions).toHaveLength(1));
  const other = start ? startCloud() : openCloudWindow();
  await waitFor(() => expect(sent).toEqual([post, post]));
  await user.click(steps.getByRole("button", { name: words.cancel }));
  await finish(true);
  await expect(other).resolves.toMatchObject({ enabled: true, state: "on" });
  expect(sessions.map((s) => s.aborted)).toEqual([false]);
  expect(signals.map((s) => s.aborted)).toEqual([true, false, false]);
  expect(sent).toEqual([post, post, post]);
  await reread();
  if (start) expect(cloudMock.now().window_until).toBeNull();
  else {
    expect(cloudMock.now().window_until).toBeTruthy();
    expect(client.getQueryData(cloudAccess.queryKey)?.window_until).toBe(cloudMock.now().window_until);
    await waitFor(() => expect(document.body).toHaveTextContent(words.guestWait));
  }
  expect(visit.now().waits.has("chatgpt")).toBe(false);
  expect(row("chatgpt")).not.toHaveTextContent(words.rowWait);
  expect(write).toHaveBeenCalledTimes(start ? 0 : 1);
  expect(opened).toHaveBeenCalledTimes(start ? 0 : 1);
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
