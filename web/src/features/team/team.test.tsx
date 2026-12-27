import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { onTestFinished } from "vitest";
import main from "../../i18n/ru.json";
import dialogs from "./i18n/ru.json";

// the dictionary as the app has it once the dialogs are loaded: the main one with the dialogs' words merged in
const ru = {
  ...main,
  team: {
    ...main.team,
    ...dialogs.team,
    publish: { ...main.team.publish, ...dialogs.team.publish, out: dialogs.team.publish.out },
    section: { ...main.team.section, ...dialogs.team.section },
    error: { ...main.team.error, ...dialogs.team.error },
  },
};

import { db } from "../../mocks/db";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, remote, TEAM, team } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { RecordPage } from "../record/RecordPage";
import { CrystalsSection } from "../settings/CrystalsSection";
import { settingsWindow } from "../settings/store";
import { flushAll, resetQueue } from "../write/submitQueue";
import { splitLink } from "./ConnectDialog";
import { PublishDialog } from "./PublishDialog";
import { type LinkState, linkState } from "./state";
import { TeamSection } from "./TeamSection";

const S = ru.team.state;
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const OTHER = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";

const teamRow = () =>
  waitFor(() => {
    const row = document.querySelector(`[data-team-crystal="${TEAM}"]`);
    if (!row) throw new Error("no team row");
    return row as HTMLElement;
  });

// --- the state of the exchange: words and icons ---

test("an invitation link splits into the address and the code", () => {
  expect(splitLink("https://team.example.org/join#abc123")).toEqual({
    url: "https://team.example.org",
    code: "abc123",
  });
  expect(splitLink("https://team.example.org")).toBeNull();
  expect(splitLink("abc123")).toBeNull();
});

test("«in sync» only for in_sync with nothing waiting", () => {
  const r = (over: Record<string, unknown>) => remote(over) as Parameters<typeof linkState>[0];
  expect(linkState(r({}))).toBe("in_sync");
  expect(linkState(r({ unsent: 2 }))).toBe("pending");
  expect(linkState(r({ lost: 1 }))).toBe("partial");
  expect(linkState(r({ busy: true }))).toBe("exchanging");
  expect(linkState(r({ state: null }))).toBe("waiting");
  expect(linkState(r({ sync: false }))).toBe("off");
  expect(linkState(r({ sync: false, state: "revoked" }))).toBe("revoked");
  expect(linkState(r({ state: "detached", sync: false }))).toBe("detached");
  for (const s of [
    "offline",
    "revoked",
    "other_server",
    "history_changed",
    "format_newer",
    "conflict",
    "partial",
  ])
    expect(linkState(r({ state: s }))).toBe(s);
});

const CASES: [LinkState, Record<string, unknown>, RegExp | null][] = [
  ["in_sync", {}, null],
  ["pending", { unsent: 3 }, null],
  ["exchanging", { busy: true }, null],
  ["waiting", { state: null }, null],
  [
    "partial",
    {
      state: "partial",
      parked: 2,
      parked_reasons: [{ reason: "a reference outside the crystal", count: 2 }],
      lost: 1,
    },
    /2 документа сервера отложено: a reference outside the crystal.*1 версии нет на сервере/,
  ],
  ["offline", { state: "offline", unsent: 1 }, /Записи уйдут, когда связь будет/],
  ["revoked", { state: "revoked" }, /Доступ отозван\. Попросите новое приглашение/],
  ["other_server", { state: "other_server" }, /Подключитесь по новому приглашению/],
  ["history_changed", { state: "history_changed" }, /Подключитесь по новому приглашению/],
  ["format_newer", { state: "format_newer" }, /Обновите amemo/],
  [
    "conflict",
    { state: "conflict", error: "the base differs" },
    /ошибкой\. Не проходит — напишите администратору/,
  ],
  // the log-in by key (net-10): two words and the button «Подключить»
  ["detached", { state: "detached", sync: false }, /Не подключён.*Подключить/],
  ["ontology_changed", { state: "ontology_changed", unsent: 1 }, /Примите схему сервера/],
  ["off", { sync: false, state: null }, /Кратко\./],
];

test.each(CASES)("state %s: its own icon, words and next step", async (state, over, next) => {
  connectTeam(over);
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  const icon = within(row).getByRole("img", { name: S[state] });
  expect(icon).toHaveAttribute("data-state", state);
  if (state !== "in_sync")
    expect(within(row).queryByRole("img", { name: S.in_sync })).not.toBeInTheDocument();
  if (next) expect(row).toHaveTextContent(next);
  expect(
    within(row).getByRole("img", { name: /Облачный кристалл на https:\/\/team\.example\.org/ }),
  ).toBeInTheDocument();
  expect(row).toHaveTextContent("участник");
});

test("a crystal in brief says one word, and a disconnected one is not in brief", async () => {
  connectTeam({ sync: false, state: null });
  const { unmount } = await renderWithApp(<CrystalsSection />);
  let line = (await teamRow()).querySelector(".teamrow__do p");
  expect(line?.textContent).toBe("Кратко.");
  unmount();
  connectTeam({ sync: false, state: "detached" });
  await renderWithApp(<CrystalsSection />);
  line = (await teamRow()).querySelector(".teamrow__do p");
  expect(line?.textContent).not.toMatch(/Кратко/);
  expect(screen.queryByRole("button", { name: "Хранить целиком" })).toBeNull();
});

test("a crystal in brief takes a new address too, and a refused key opens the code window on it", async () => {
  const user = userEvent.setup();
  connectTeam({ sync: false, state: null });
  server.use(
    http.post(`/api/v1/crystals/${TEAM}/moved`, () =>
      HttpResponse.json({
        moved: { url: "https://new.example.org", host: "new.example.org", n: 1, from: "pasted" },
      }),
    ),
    http.post(`/api/v1/crystals/${TEAM}/remote/key`, () =>
      HttpResponse.json(
        { type: "about:blank", title: "key_refused", status: 403, code: "key_refused" },
        { status: 403, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<CrystalsSection />);
  await user.click(await within(await teamRow()).findByRole("button", { name: "Новый адрес" }));
  await user.type(
    await within(await teamRow()).findByLabelText("Адрес или заявление"),
    "https://new.example.org",
  );
  await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByDisplayValue("https://new.example.org")).toBeInTheDocument();
});

test("records not sent are counted on the row; partial offers to send lost revisions again", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "partial", lost: 2, unsent: 4 });
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  expect(row).toHaveTextContent("4 записи не отправлены");
  await user.click(within(row).getByRole("button", { name: "Отправить снова" }));
  expect(await screen.findByText("Версии отправлены снова.")).toBeInTheDocument();
});

test("a stop on a changed server schema offers to take it", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "ontology_changed", unsent: 2 });
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  expect(row).toHaveTextContent("Схема сервера изменилась");
  await user.click(within(row).getByRole("button", { name: "Принять схему сервера" }));
  expect(await screen.findByText("Схема сервера принята.")).toBeInTheDocument();
});

test("exchange now from the menu; offline says why", async () => {
  const user = userEvent.setup();
  connectTeam({ unsent: 1 });
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Обменяться сейчас" }));
  expect(await screen.findByText("Обмен завершён.")).toBeInTheDocument();
});

test("«О кристалле» in the menu of the row opens the page and closes the settings", async () => {
  const user = userEvent.setup();
  connectTeam({ sync: false, state: null });
  const close = vi.spyOn(settingsWindow, "close");
  const { router } = await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "О кристалле" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/crystal/${TEAM}`));
  expect(close).toHaveBeenCalled();
  close.mockRestore();
});

test("the kinds button stays in the personal and the connected crystal rows", async () => {
  connectTeam({});
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  expect(within(row).getByRole("button", { name: "Виды записей" })).toBeInTheDocument();
  const own = [...document.querySelectorAll<HTMLElement>("li.cryrow__item")].filter(
    (li) => !li.querySelector("[data-team-crystal]") && !li.matches("[data-team-crystal]"),
  );
  expect(own.length).toBeGreaterThan(0);
  for (const li of own) expect(within(li).getByRole("button", { name: "Виды записей" })).toBeInTheDocument();
});

test("a connected crystal opens on its server, with synchronisation on or off", async () => {
  for (const sync of [true, false]) {
    connectTeam(sync ? {} : { sync: false, state: null });
    const { unmount } = await renderWithApp(<CrystalsSection />);
    const row = await teamRow();
    expect(within(row).getByRole("link", { name: "Открыть на сервере" })).toHaveAttribute(
      "href",
      "https://team.example.org/ui/",
    );
    unmount();
  }
});

test("in the desktop app the server page opens in the browser through the app", async () => {
  const invoke = vi.fn(async () => undefined);
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  try {
    connectTeam({});
    const user = userEvent.setup();
    await renderWithApp(<CrystalsSection />);
    const row = await teamRow();
    await user.click(within(row).getByRole("button", { name: "Открыть на сервере" }));
    expect(invoke).toHaveBeenCalledWith("open_link", { url: "https://team.example.org/ui/" });
    // a failed open is not silent: the row says so and shows the address
    invoke.mockRejectedValueOnce("browser unavailable");
    await user.click(within(row).getByRole("button", { name: "Открыть на сервере" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Браузер не открылся. Адрес страницы: https://team.example.org/ui/",
    );
  } finally {
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  }
});

// --- connect ---

test("connect: a pasted link is checked at once, the server names the crystal and role, then the first exchange", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog", { name: ru.team.connect_title });
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  expect(await within(dialog).findByText(/Метеостанция/)).toBeInTheDocument();
  expect(within(dialog).getByText(/участник/)).toBeInTheDocument();
  expect(within(dialog).queryByLabelText(ru.team.code)).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: ru.team.connect_do }));
  await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent(/Получено|Получаю/), {
    timeout: 6000,
  });
  // the code is not kept anywhere outside the dialog
  expect(JSON.stringify(localStorage)).not.toContain("m3f9a1c0e5b7d2a4c");
  expect(JSON.stringify(sessionStorage)).not.toContain("m3f9a1c0e5b7d2a4c");
  expect(location.href).not.toContain("m3f9a1c0e5b7d2a4c");
});

test("a bare address asks for «Код»", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText(ru.team.link), "https://team.example.org");
  const code = within(dialog).getByLabelText(ru.team.code);
  await user.click(code);
  await user.paste("m3f9a1c0e5b7d2a4c");
  expect(await within(dialog).findByText(/Метеостанция/)).toBeInTheDocument();
});

test.each([
  ["http://team.example.org/join#m3f9a1c0e5b7d2a4c", ru.team.error.not_https],
  ["https://down.example.org/join#m3f9a1c0e5b7d2a4c", ru.team.error.unreachable],
  ["https://not-amemo.example.org/join#m3f9a1c0e5b7d2a4c", ru.team.error.bad_answer],
  ["https://team.example.org/join#bad", ru.team.error.invitation_invalid],
  ["https://team.example.org/join#old", ru.team.error.server_old],
])("connect errors in plain words: %s", async (link, text) => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste(link);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
});

test("a device link of another person is refused in plain words", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("/api/v1/remotes", () =>
      HttpResponse.json(
        {
          type: "about:blank",
          title: "Conflict",
          status: 409,
          code: "identity_mismatch",
          detail: "the server answered 409: this invitation is for another device of a different person",
        },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  await user.click(await within(dialog).findByRole("button", { name: ru.team.connect_do }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent(ru.team.error.identity_mismatch);
  expect(alert).not.toHaveTextContent("different person");
  expect(ru.team.error.identity_mismatch.length).toBeLessThanOrEqual(60);
  // the text names what exists after net-5: the key file in Settings, not the removed «Это я на другой машине»
  expect(alert).toHaveTextContent("Сначала введите файл ключа в Настройках.");
});

test("a crystal connected already is said before joining", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  expect(await within(dialog).findByText(ru.team.already)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: ru.team.open })).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: ru.team.connect_do })).toBeNull();
});

// --- turning synchronisation off and disconnecting ---

test("turning off lists records not sent and asks for a personal crystal", async () => {
  const user = userEvent.setup();
  connectTeam({ unsent: 2 });
  team.records = [
    { ref: A3, label: "Замер ветра", state: "unsent", reason: null, item: null },
    { ref: OTHER, label: "Отчёт за ноябрь", state: "rejected", reason: "kind unknown", item: null },
  ];
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Хранить кратко" }));
  const dialog = await screen.findByRole("dialog", { name: "Хранить кристалл «Метеостанция» кратко?" });
  expect(await within(dialog).findByText(/Копия удалится: 12 записей/)).toBeInTheDocument();
  expect(within(dialog).getByText("Не отправлены: 2")).toBeInTheDocument();
  // the names are in sight, not in the bubble of «i», which lay over «Отмена» (r8, 42-team-leave)
  const names = within(dialog).getByRole("list", { name: "Не отправлены: 2" });
  expect(names).toHaveTextContent("Замер ветра");
  expect(dialog.querySelector(".infotip__text")).not.toHaveTextContent("Замер ветра");
  expect(selectTrigger("Перенести в", dialog)).toHaveTextContent(db.crystals[0]?.name ?? "");
  await user.click(within(dialog).getByRole("button", { name: "Хранить кратко" }));
  expect(await screen.findByText("«Метеостанция» хранится кратко.")).toBeInTheDocument();
});

test("turning off is blocked while sent records wait for the answer", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.plan = { blocked: "in_flight" };
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Хранить кратко" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(ru.team.off_blocked_in_flight);
  expect(within(dialog).getByRole("button", { name: "Хранить кратко" })).toBeDisabled();
});

test("disconnect keeps the copy and says so", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: "Отключить кристалл «Метеостанция»?" });
  expect(await within(dialog).findByText(ru.team.disconnect_text)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Отключить" }));
  expect(await screen.findByText("Кристалл «Метеостанция» отключён.")).toBeInTheDocument();
  expect(within(await teamRow()).getByRole("img", { name: S.detached })).toBeInTheDocument();
});

test("disconnecting offers to bring the person's own records home first, then asks again", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.home = 3;
  const calls: string[] = [];
  const seen = ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path.endsWith("/sync")) calls.push("sync");
    if (request.method === "DELETE" && path.endsWith("/remote")) calls.push("remote");
  };
  server.events.on("request:start", seen);
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Отключить" }));
  const ask = await screen.findByRole("dialog", { name: "Отключить кристалл «Метеостанция»?" });
  expect(await within(ask).findByText("Ваши записи останутся в копии: 3")).toBeInTheDocument();
  await user.click(within(ask).getByRole("button", { name: "Вернуть домой" }));
  // the step says how many go home and that the copy goes; nothing has happened yet
  const home = await screen.findByRole("dialog", { name: "Вернуть мои записи домой?" });
  expect(await within(home).findByText("Вернутся домой: 3")).toBeInTheDocument();
  expect(within(home).getByText(/Копия удалится: 12 записей/)).toBeInTheDocument();
  expect(calls).toEqual([]);
  await user.click(within(home).getByRole("button", { name: "Вернуть домой" }));
  // back at the question, with nothing of the person's own left behind
  const again = await screen.findByRole("dialog", { name: "Отключить кристалл «Метеостанция»?" });
  const off = await within(again).findByRole("button", { name: "Отключить" });
  expect(within(again).queryByText(/Ваши записи останутся/)).toBeNull();
  expect(calls).toEqual(["sync"]);
  await user.click(off);
  expect(await screen.findByText("Кристалл «Метеостанция» отключён.")).toBeInTheDocument();
  expect(calls).toEqual(["sync", "remote"]);
  server.events.removeListener("request:start", seen);
});

// --- records ---

test("a record not accepted: the server's reason and the three actions", async () => {
  connectTeam();
  db.placement[A3] = TEAM;
  team.records = [{ ref: A3, label: "x", state: "rejected", reason: "the kind is unknown", item: null }];
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  // the English reason is not inside the sentence: it waits behind «Подробнее»
  expect(await screen.findByText("Сервер не принял запись.")).toBeInTheDocument();
  expect(screen.getByText("the kind is unknown").closest(".teamraw")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Исправить" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отправить снова" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Перенести в личный кристалл" })).toBeInTheDocument();
});

test.each([
  ["unsent", ru.team.record.unsent_tip],
  ["sent", ru.team.record.sent_tip],
  ["lost", ru.team.record.lost_tip],
  ["diverged", ru.team.record.diverged_tip],
] as const)("a record %s says so on its page", async (state, text) => {
  connectTeam();
  db.placement[A3] = TEAM;
  team.records = [
    {
      ref: A3,
      label: "x",
      state,
      reason: null,
      item: state === "diverged" ? "0193b7c2-0000-7000-8000-00000000f001" : null,
    },
  ];
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByText(text)).toBeInTheDocument();
  if (state === "diverged")
    expect(screen.getByRole("button", { name: "Сравнить тексты" })).toBeInTheDocument();
  if (state === "lost") expect(screen.getByRole("button", { name: "Отправить снова" })).toBeInTheDocument();
});

test.each([
  ["known before the save", "offline"],
  ["the save finds it out", "in_sync"],
])("without a connection (%s) what is typed over a record of the server waits here", async (_name, state) => {
  onTestFinished(() => {
    resetQueue();
    window.localStorage.clear();
  });
  const user = userEvent.setup();
  connectTeam({ state });
  db.placement[A3] = TEAM;
  server.use(
    http.get("*/api/v1/live/drafts/:ref", () => problem(404, "нет")),
    http.post("*/api/v1/live", () => new HttpResponse(null, { status: 204 })),
    http.post("*/api/v1/submit", () => problem(409, "x", "no connection", "needs_connection")),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  const pencil = () => screen.getByRole("button", { name: /^Править/ });
  await waitFor(() => expect(pencil()).toBeEnabled());
  const told = () => screen.queryByText(ru.team.record.needs_server) !== null;
  await waitFor(() => expect(told()).toBe(state === "offline"));
  await user.click(pencil());
  await user.type(await screen.findByRole("textbox", { name: "Заголовок" }), " (замер)");
  await user.click(pencil());
  flushAll();
  expect(await screen.findByText(ru.session.offline)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: ru.session.again })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("(замер)");
});

test("a reader sees no write actions on a team record", async () => {
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Править/ })).not.toBeInTheDocument());
});

test("«Своя версия» of a team record: one menu item, even for a reader, and the own version opens", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  const asked: string[] = [];
  let crystalReads = 0;
  server.use(
    http.get("*/api/v1/crystals", () => {
      crystalReads += 1;
      return undefined;
    }),
    http.post("*/api/v1/records/:ref/versions/own", ({ params }) => {
      asked.push(String(params.ref));
      return HttpResponse.json({
        ref: OTHER,
        created: true,
        revision: 1,
        revision_id: "0193b7c2-0000-7000-8000-0000000f0031",
        changeset_id: null,
        answer: null,
        status: "draft",
      });
    }),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: main.record.more }));
  await waitFor(() => expect(crystalReads).toBeGreaterThan(0));
  const before = crystalReads;
  await user.click(await screen.findByRole("menuitem", { name: main.version.menu_own }));
  await waitFor(() => expect(asked).toEqual([A3]));
  // the new record is in the lists at once
  await waitFor(() => expect(crystalReads).toBeGreaterThan(before));
});

test("a personal record offers no «Своя версия»", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: main.record.more }));
  await screen.findAllByRole("menuitem");
  expect(screen.queryByRole("menuitem", { name: main.version.menu_own })).toBeNull();
});

// --- publish ---

test("publish: the chain, by hand with what is still missing, then a confirmation that cannot be taken back", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.start = [OTHER];
  team.chain = [
    { ref: OTHER, label: "Метеостанция МС-1", kind: "object", person: false, refers: ["atm:p3"] },
    { ref: "atm:p3", label: "Площадка", kind: "object", person: false, refers: [] },
  ];
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: "Опубликовать в облачный кристалл" });
  expect(await within(dialog).findByText(/ссылается на 1 личную запись/)).toBeInTheDocument();
  // nothing personal is chosen without a press
  expect(within(dialog).getByRole("radio", { name: /Всю цепочку/ })).not.toBeChecked();
  expect(within(dialog).getByRole("radio", { name: "Выбрать вручную" })).not.toBeChecked();
  await user.click(within(dialog).getByRole("radio", { name: "Выбрать вручную" }));
  await user.click(within(dialog).getByRole("checkbox", { name: "Метеостанция МС-1" }));
  expect(await within(dialog).findByText(/Ссылки ведут ещё на 1 личную запись/)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("checkbox", { name: "Площадка" }));
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Опубликовать…" })).toBeEnabled());
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать…" }));
  expect(within(dialog).getByText(/увидят 3 записи/)).toBeInTheDocument();
  expect(within(dialog).getByText(ru.team.publish.final)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать (3)" }));
  await waitFor(() => expect(db.placement["atm:p3"]).toBe(TEAM));
});

test("publish of a record without personal references goes straight to the confirmation", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(ru.team.publish.none)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать…" }));
  expect(within(dialog).getByText(/увидят 1 запись/)).toBeInTheDocument();
});

test("publish: a link whose other end stays where it is is named in the confirmation", async () => {
  const user = userEvent.setup();
  connectTeam();
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", () =>
      HttpResponse.json({
        name: "meteo",
        records: [{ ref: A3, label: "Погрешность", kind: "document", person: false }],
        missing: [],
        chain: [],
        outgoing: [],
        digest: "sha256:a3",
        digest_with_links: "sha256:links:a3",
        home_links: [{ ref: A3, target: "atm:c1", label: "Насос из кристалла «Склад»", chain: false }],
      }),
    ),
  );
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(ru.team.publish.none);
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать…" }));
  const kept = within(dialog).getByRole("list", { name: "Связи останутся у вас: 1" });
  expect(within(kept).getByText("Насос из кристалла «Склад»")).toBeInTheDocument();
});

test("publish: the confirmation lists exactly what leaves, then the digest of it goes", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(ru.team.publish.none);
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать…" }));
  const out = within(dialog).getByRole("list", { name: ru.team.publish.out.title });
  expect(
    within(out).getByText("Останутся у вас: откуда запись пришла при переносе, папка"),
  ).toBeInTheDocument();
  expect(within(out).getByText("Новые для кристалла теги: #мачта")).toBeInTheDocument();
  expect(within(out).getByText(/паспорт\.pdf/)).toHaveTextContent("https://example.org/passport");
  expect(within(out).getByText(/Площадка/)).toHaveTextContent("после бури");
  // the confidence of a link is under the digest too
  expect(within(out).getByText(/Площадка/)).toHaveTextContent(`${main.review.part.confidence}: 0.8`);
  expect(within(out).getByText(/Мой черновик/)).toHaveTextContent("И ещё 2.");
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать (1)" }));
  await waitFor(() => expect(db.placement[A3]).toBe(TEAM));
});

test("a person record in the chain blocks the whole chain", async () => {
  connectTeam();
  team.start = ["atm:person"];
  team.chain = [{ ref: "atm:person", label: "Иван", kind: "person", person: true, refers: [] }];
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(ru.team.publish.person_block)).toBeInTheDocument();
  expect(within(dialog).getByRole("radio", { name: /Всю цепочку/ })).toBeDisabled();
});

// --- the team section ---

test("an administrator: members with role, devices, an invitation shown once, the access log", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="admin"
      me={team.members[0]?.uid as string}
    />,
  );
  const members = await screen.findByRole("region", { name: "Участники" });
  expect(await within(members).findByText("Анна")).toBeInTheDocument();
  expect(within(members).getByText("Борис")).toBeInTheDocument();
  expect(within(members).getByText("вы")).toBeInTheDocument();
  expect(await within(members).findByText("ноутбук")).toBeInTheDocument();
  // the last administrator cannot be removed
  expect(within(members).getByRole("button", { name: ru.team.section.last_admin })).toBeDisabled();
  const invitations = screen.getByRole("region", { name: "Приглашения" });
  await user.click(within(invitations).getByRole("button", { name: "Пригласить" }));
  expect(await within(invitations).findByText(/https:\/\/team\.example\.org\/join#/)).toBeInTheDocument();
  expect(within(invitations).getByText(ru.team.section.once)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Журнал" }));
  const log = await screen.findByRole("region", { name: "Журнал" });
  expect(await within(log).findByText(/создано приглашение/)).toBeInTheDocument();
});

test("removing a member asks once and says what happens", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "admin" });
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="admin"
      me={team.members[0]?.uid as string}
    />,
  );
  const members = await screen.findByRole("region", { name: "Участники" });
  const buttons = await within(members).findAllByRole("button", { name: "Исключить" });
  await user.click(buttons[0] as HTMLElement);
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить участника?" });
  expect(dialog).toHaveTextContent(/сразу потеряет доступ на всех устройствах/);
  await user.click(within(dialog).getByRole("button", { name: "Исключить" }));
  await waitFor(() => expect(team.members[1]?.removed_at).toBeTruthy());
});

test("a member who is not an administrator sees only their own devices and can add one", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="member"
      me={team.members[0]?.uid as string}
    />,
  );
  expect(await screen.findByText(ru.team.section.members_admin_only)).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Участники" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Журнал" })).not.toBeInTheDocument();
  const mine = await screen.findByRole("region", { name: "Мои устройства" });
  expect(await within(mine).findByText("ноутбук")).toBeInTheDocument();
  expect(within(mine).queryByText("рабочий")).not.toBeInTheDocument();
  await user.click(within(mine).getByRole("button", { name: "Добавить устройство" }));
  expect(
    await within(mine).findByText("На втором устройстве введите файл ключа, затем код."),
  ).toBeInTheDocument();
});

test("on the team server itself the section talks to /team/*", async () => {
  let asked = "";
  server.use(
    http.get("/api/v1/team/tokens", ({ request }) => {
      asked = new URL(request.url).pathname;
      return HttpResponse.json({ tokens: [], device_invitations: [] });
    }),
  );
  await renderWithApp(<TeamSection place={{ kind: "server" }} teamRole="reader" me={null} />);
  await waitFor(() => expect(asked).toBe("/api/v1/team/tokens"));
});

test("an unfinished connection is listed with its reason and can be finished", async () => {
  const user = userEvent.setup();
  let finished = "";
  server.use(
    http.get("/api/v1/crystals", () =>
      HttpResponse.json({
        crystals: [
          {
            id: db.crystals[0]?.id,
            name: "Основной",
            main: true,
            atoms: 3,
            created_at: "2026-01-10T09:00:00Z",
            remote: null,
          },
        ],
        unfinished: finished
          ? []
          : [
              {
                name: "meteo",
                url: "https://team.example.org",
                crystal_name: "Метеостанция",
                error: "the connection is not finished: busy",
              },
            ],
      }),
    ),
    http.post("/api/v1/remotes/finish", async ({ request }) => {
      finished = ((await request.json()) as { name: string }).name;
      return HttpResponse.json({ name: finished, crystal: { id: TEAM, name: "Метеостанция" } });
    }),
  );
  await renderWithApp(<CrystalsSection />);
  const row = await waitFor(() => {
    const el = document.querySelector('[data-unfinished="meteo"]');
    if (!el) throw new Error("no unfinished row");
    return el as HTMLElement;
  });
  expect(row).toHaveTextContent("Метеостанция");
  expect(row).toHaveTextContent(main.team.unfinished);
  await user.click(within(row).getByRole("button", { name: main.team.finish }));
  await waitFor(() => expect(finished).toBe("meteo"));
});

test("a member's icon, name and mark stay together, so the icon never sits alone on a narrow screen", async () => {
  connectTeam({ role: "admin" });
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="admin"
      me={team.members[0]?.uid as string}
    />,
  );
  const name = await screen.findByText("Анна");
  const who = name.closest(".teamrow__who") as HTMLElement;
  expect(who).not.toBeNull();
  expect(who.querySelector("svg")).not.toBeNull();
  expect(within(who).getByText("вы")).toBeInTheDocument();
});

test("«Перейти» by key: one press, no code, the service takes the checked address; refused — the code window", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  let refuse = false;
  server.use(
    http.post(`/api/v1/crystals/${TEAM}/remote/key`, async ({ request }) => {
      sent.push(await request.json());
      if (refuse)
        return HttpResponse.json(
          { type: "about:blank", title: "key_refused", status: 403, code: "key_refused" },
          { status: 403, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json(
        { name: "team", crystal: { id: TEAM, name: "Команда" }, role: "member" },
        { status: 201 },
      );
    }),
  );
  connectTeam({ moved: { url: "https://new.example.org", host: "new.example.org", n: 1, from: "server" } });
  const { unmount } = await renderWithApp(<CrystalsSection />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
  await waitFor(() => expect(sent).toEqual([{ moved: true }])); // no address from the page
  expect(screen.queryByRole("dialog")).toBeNull();
  unmount();
  refuse = true;
  await renderWithApp(<CrystalsSection />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(screen.getByDisplayValue("https://new.example.org")).toBeInTheDocument();
});

/** The login by key is refused with this answer. */
const refuseKey = (answer: { status: number; code: string; reason?: string }) =>
  server.use(
    http.post(`/api/v1/crystals/${TEAM}/remote/key`, () =>
      HttpResponse.json(
        { type: "about:blank", title: answer.code, ...answer },
        { status: answer.status, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );

test("«Перейти»: a refusal of the new server opens the connect window, no connection — a line", async () => {
  const user = userEvent.setup();
  connectTeam({ moved: { url: "https://new.example.org", host: "new.example.org", n: 1, from: "server" } });
  for (const [refused, line] of [
    // a server made again from a bundle has another crystal id: the window says what to do, nothing else is said
    [{ status: 400, code: "proof_invalid" }, null],
    [{ status: 400, code: "proof_invalid", reason: "clock" }, "Проверьте часы компьютера."],
    [{ status: 409, code: "restored" }, "Сервер восстановлен, ждёт администратора."],
    [{ status: 503, code: "unreachable" }, "Нет связи с сервером."],
  ] as const) {
    refuseKey(refused);
    const { unmount } = await renderWithApp(<CrystalsSection />);
    await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
    if (line)
      expect(await within(await teamRow()).findByRole("alert", { hidden: true })).toHaveTextContent(line);
    if (refused.status < 500) {
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(screen.getByDisplayValue("https://new.example.org")).toBeInTheDocument();
    } else expect(screen.queryByRole("dialog")).toBeNull();
    if (!line) expect(within(await teamRow()).queryByRole("alert", { hidden: true })).toBeNull();
    unmount();
  }
});

test("«Подключить» at a server made again asks for a new link, a wrong clock is only a line", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "revoked" });
  refuseKey({ status: 400, code: "proof_invalid" });
  const { unmount } = await renderWithApp(<CrystalsSection />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Подключить" }));
  expect(await within(await screen.findByRole("dialog")).findByText(ru.team.ask_invite)).toBeInTheDocument();
  expect(within(await teamRow()).queryByRole("alert", { hidden: true })).toBeNull();
  unmount();
  refuseKey({ status: 400, code: "proof_invalid", reason: "clock" });
  await renderWithApp(<CrystalsSection />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Подключить" }));
  expect(await within(await teamRow()).findByRole("alert")).toHaveTextContent("Проверьте часы компьютера.");
  expect(screen.queryByRole("dialog")).toBeNull();
});
