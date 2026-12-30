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

import type { components } from "../../api/schema";
import { db } from "../../mocks/db";
import { problem as problemWithExtra } from "../../mocks/documents";
import { problem } from "../../mocks/handlers-b";
import { server } from "../../mocks/node";
import { connectTeam, remote, TEAM, team } from "../../mocks/team";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { selectTrigger } from "../../test/select";
import { rememberTarget } from "../crystals/choice";
import { RecordPage } from "../record/RecordPage";
import { SettingsView } from "../settings/SettingsView";
import { refusedOf, settingsWindow } from "../settings/store";
import { enqueue, flushAll, resetQueue } from "../write/submitQueue";
import { splitLink } from "./ConnectDialog";
import { PublishDialog } from "./PublishDialog";
import { type LinkState, LOOK, linkState, writeGate } from "./state";
import { TeamSection } from "./TeamSection";

const S = ru.team.state;
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const OTHER = "atm:0193b7c2-5e1a-7d40-9f2e-000000000016";
const THIRD = "atm:0193b7c2-5e1a-7d40-9f2e-000000000017";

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
  const refused = r({ rejected: 2 });
  expect(linkState(refused)).toBe("rejected");
  expect(LOOK[linkState(refused)]).toEqual(["warn", "wait"]);
  expect(writeGate(refused)).toEqual(writeGate(r({})));
  expect(linkState(r({ rejected: 2, unsent: 3 }))).toBe("rejected");
  expect(linkState(r({ rejected: 2, lost: 1 }))).toBe("partial");
  expect(linkState(r({ rejected: 2, state: "revoked" }))).toBe("revoked");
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
    /2 документа сервера отложено\. .*1 версии нет на сервере.*Подробнее.*a reference outside the crystal/,
  ],
  ["offline", { state: "offline", unsent: 1 }, /Нет связи/],
  ["revoked", { state: "revoked" }, /Вход закончился/],
  ["other_server", { state: "other_server" }, /Подключитесь по новому приглашению/],
  ["history_changed", { state: "history_changed" }, /Подключитесь по новому приглашению/],
  ["format_newer", { state: "format_newer" }, /Обновите amemo/],
  [
    "conflict",
    { state: "conflict", error: "the base differs" },
    /ошибкой\. Не проходит — напишите администратору\..*Подробнее.*the base differs/,
  ],
  ["detached", { state: "detached", sync: false }, /Не подключён.*Войти/],
  ["ontology_changed", { state: "ontology_changed", unsent: 1 }, /Примите виды сервера/],
  ["off", { sync: false, state: null }, null],
];

test.each(CASES)("state %s: its own icon, words and next step", async (state, over, next) => {
  connectTeam(over);
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  const icon = within(row).getByRole("img", { name: S[state] });
  expect(icon).toHaveAttribute("data-state", state);
  if (state !== "in_sync")
    expect(within(row).queryByRole("img", { name: S.in_sync })).not.toBeInTheDocument();
  if (next) expect(row).toHaveTextContent(next);
  expect(within(row).getByText("team.example.org")).toBeInTheDocument();
  expect(screen.getByText("Облачный кристалл · вы читаете и пишете")).toBeInTheDocument();
});

test.each([
  ["in_sync", false],
  ["history_changed", true],
] as const)("the menu at %s: «Подключить снова» — %s", async (state, there) => {
  connectTeam({ state });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  // the menu stands at the title of the page, outside the rows
  await userEvent.click(await screen.findByRole("button", { name: /^Действия с кристаллом/ }));
  expect(await screen.findByRole("menuitem", { name: main.crystals.rename })).toBeInTheDocument();
  const again = screen.queryByRole("menuitem", { name: main.team.reconnect });
  if (there) expect(again).toBeInTheDocument();
  else expect(again).toBeNull();
  await userEvent.keyboard("{Escape}");
  // red words on a plain button, not a red button
  const off = await within(row).findByRole("button", { name: main.team.disconnect });
  expect(off).toHaveClass("button--outline", "teambad");
});

test("brief mode needs only the switch, and a detached crystal is quiet on both pages", async () => {
  connectTeam({ sync: false, state: null });
  const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  expect((await teamRow()).querySelector(".teamrow__do p")).toBeNull();
  unmount();
  connectTeam({ sync: false, state: "detached" });
  await renderWithApp(<SettingsView initial="storage" />);
  expect(await screen.findByText("Не подключён")).toBeVisible();
  expect(screen.queryByText("Вход закончился")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Метеостанция" }));
  expect(await teamRow()).toHaveTextContent("Не подключён");
  expect(screen.queryByRole("switch", { name: ru.team.local_copy })).toBeNull();
});

test("signing back in from the list tries the key, then names this crystal", async () => {
  connectTeam({ state: "revoked" });
  refuseKey({ status: 400, code: "proof_invalid" });
  await renderWithApp(<SettingsView initial="storage" />);
  await userEvent.click(await screen.findByRole("button", { name: "Войти" }));
  const dialog = await screen.findByRole("dialog", { name: "Войти в кристалл «Метеостанция»" });
  expect(within(dialog).getByRole("button", { name: ru.team.go_on })).toBeVisible();
  expect(within(dialog).getByText(ru.team.ask_invite)).toBeVisible();
});

test("closed access asks for a new link without trying the refused key again", async () => {
  connectTeam({ state: "revoked", key: "closed" });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await userEvent.click(await screen.findByRole("button", { name: "Войти" }));
  expect(await screen.findByText(ru.team.ask_invite)).toBeVisible();
});

test("the restored server is explained under the exchange warning in both places", async () => {
  connectTeam({ state: "revoked", key: "restored" });
  await renderWithApp(<SettingsView initial="storage" />);
  const mark = { description: ru.team.restored };
  expect(await screen.findByRole("button", mark)).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(screen.getByRole("button", { name: "Метеостанция" }));
  expect(within(await teamRow()).getByRole("button", mark)).toHaveAttribute("aria-expanded", "false");
  expect(screen.getAllByRole("button", { name: "Войти" })).toHaveLength(1);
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
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(await within(await teamRow()).findByRole("button", { name: "Новый адрес" }));
  await user.type(await within(await teamRow()).findByLabelText("Новый адрес"), "https://new.example.org");
  await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByDisplayValue("https://new.example.org")).toBeInTheDocument();
});

test("records not sent are counted on the row; partial offers to send lost revisions again", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "partial", lost: 2, unsent: 4 });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  expect(row).toHaveTextContent("4 записи не отправлены");
  await user.click(within(row).getByRole("button", { name: "Отправить снова" }));
  expect(await screen.findByText("Версии отправлены снова.")).toBeInTheDocument();
});

test("«Отправить снова» says that some versions stay here, on the row and on the record", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "partial", lost: 2 });
  db.placement[A3] = TEAM;
  team.records = [{ ref: A3, label: "x", state: "lost", reason: null, item: null }];
  server.use(
    http.post("/api/v1/crystals/:id/sync", () =>
      HttpResponse.json({ name: "meteo", resent: [OTHER], skipped: [A3], failed: [] }),
    ),
  );
  const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отправить снова" }));
  expect(await screen.findByText(ru.team.do.stayed)).toBeInTheDocument();
  expect(screen.queryByText(ru.team.do.resent)).toBeNull();
  unmount();
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Отправить снова" }));
  expect(await screen.findByText(ru.team.do.stayed)).toBeInTheDocument();
});

test("a stop on changed kinds of the server offers to take it", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "ontology_changed", unsent: 2 });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  expect(row).toHaveTextContent("Виды на сервере изменились");
  await user.click(within(row).getByRole("button", { name: "Принять виды сервера" }));
  expect(await screen.findByText("Виды сервера приняты.")).toBeInTheDocument();
});

test("exchange now from the crystal page; offline says why", async () => {
  const user = userEvent.setup();
  connectTeam({ unsent: 1 });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: "Обменяться" }));
  expect(await screen.findByText("Обмен завершён.")).toBeInTheDocument();
});

test("«О кристалле» in the crystal settings opens the page and closes the settings", async () => {
  const user = userEvent.setup();
  connectTeam({ sync: false, state: null });
  const close = vi.spyOn(settingsWindow, "close");
  const { router } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: "О кристалле" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/crystal/${TEAM}`));
  expect(close).toHaveBeenCalled();
  close.mockRestore();
});

test("only the administrator edits a cloud crystal’s excluded kinds", async () => {
  connectTeam({ role: "admin" });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  expect(await within(await teamRow()).findByRole("combobox", { name: "Не принимать виды" })).toBeVisible();
});

test("a connected crystal opens on its server, with synchronisation on or off", async () => {
  for (const sync of [true, false]) {
    connectTeam(sync ? {} : { sync: false, state: null });
    const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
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
    await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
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

test("connect: a pasted link is checked at once, the server names the crystal, then the exchange", async () => {
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Подключить облачный" }));
  const dialog = await screen.findByRole("dialog", { name: ru.team.connect_title });
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  expect(await within(dialog).findByText(/Метеостанция/)).toBeInTheDocument();
  expect(within(dialog).getByText(ru.team.read_write)).toBeInTheDocument();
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
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Подключить облачный" }));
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
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Подключить облачный" }));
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
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Подключить облачный" }));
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
  await renderWithApp(<SettingsView initial="storage" />);
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.click(await screen.findByRole("menuitem", { name: "Подключить облачный" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByLabelText(ru.team.link));
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  expect(await within(dialog).findByText(ru.team.already)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: ru.team.open })).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: ru.team.connect_do })).toBeNull();
});

test.each(["New", "exchange"])("opening a refusal from %s shows just the refused records", async (from) => {
  connectTeam({ rejected: 2 });
  team.records = [
    { ref: A3, label: "Замер ветра", state: "unsent", reason: null, item: null },
    { ref: OTHER, label: "Отчёт за ноябрь", state: "rejected", reason: "kind unknown", item: null },
    {
      ref: THIRD,
      label: "Иней на мачте",
      state: "rejected",
      reason: "refers to a personal record",
      issues: [{ code: "personal_reference", message: "refers to a personal record" }],
      item: null,
    },
  ];
  if (from === "New") settingsWindow.open(refusedOf(TEAM));
  onTestFinished(() => settingsWindow.close());
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  expect(within(row).queryByRole("img", { name: S.in_sync })).toBeNull();
  expect(within(row).getByRole("img", { name: S.rejected })).toHaveAttribute("data-state", "rejected");
  if (from === "exchange") {
    expect(row).not.toHaveTextContent("Отчёт за ноябрь");
    await userEvent.click(within(row).getByRole("link", { name: "Не принято: 2" }));
  }
  expect(await within(row).findByRole("button", { name: "Отчёт за ноябрь" })).toBeVisible();
  expect(row).toHaveTextContent("Отчёт за ноябрьСервер не принял запись.");
  expect(row).toHaveTextContent("Иней на мачтеОна ссылается на личную запись.");
  expect(row).not.toHaveTextContent(/kind unknown|personal record|Замер ветра/);
});

test("the refused list takes focus on each press and leaves it on Members on the way back", async () => {
  const user = userEvent.setup();
  connectTeam({ rejected: 1 });
  team.records = [{ ref: OTHER, label: "Отчёт за ноябрь", state: "rejected", reason: null, item: null }];
  onTestFinished(() => settingsWindow.close());
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const refused = () => screen.findByRole("link", { name: "Не принято: 1" });
  const list = () => document.querySelector(`[data-need="${TEAM}"]`);
  await user.click(await refused());
  await waitFor(() => expect(list()).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Участники" }));
  await user.click(await screen.findByRole("button", { name: "Метеостанция" }));
  const members = await screen.findByRole("button", { name: "Участники" });
  await new Promise((done) => requestAnimationFrame(done));
  expect(members).toHaveFocus();
  await user.click(await refused());
  await waitFor(() => expect(list()).toHaveFocus());
});

// --- turning synchronisation off and disconnecting ---

const OFF = `${ru.team.off_title} Метеостанция`;
const OUT = "Отключить «Метеостанция»?";
const FIRST = "Сначала отправить 2 записи? Метеостанция";
const TWO: (typeof team)["records"] = [
  { ref: A3, label: "Замер ветра", state: "unsent", reason: null, item: null },
  { ref: OTHER, label: "Отчёт за ноябрь", state: "rejected", reason: "kind unknown", item: null },
];

/** What the window asks of the service, in order. */
function askedOf() {
  const calls: unknown[] = [];
  server.use(
    http.post("/api/v1/crystals/:id/sync", async ({ request }) => {
      calls.push(await request.clone().json());
      return undefined;
    }),
    http.delete("/api/v1/crystals/:id/remote", () => {
      calls.push("disconnect");
      return undefined;
    }),
  );
  return calls;
}

test("removing the copy: first «Отправить»; what the server did not take moves, and it is said", async () => {
  const user = userEvent.setup();
  const calls = askedOf();
  connectTeam({ unsent: 2 });
  team.records = [...TWO];
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("switch", { name: "Копия на этом компьютере" }));
  const first = await screen.findByRole("dialog", { name: FIRST });
  expect(within(first).getByText("На сервере их ещё нет.")).toBeInTheDocument();
  expect(within(first).queryByRole("alert")).toBeNull();
  expect(within(first).queryByRole("button", { name: ru.team.off_do })).toBeNull();
  // the server took none of them
  await user.click(within(first).getByRole("button", { name: ru.team.off_send }));
  const dialog = await screen.findByRole("dialog", { name: OFF });
  expect(within(dialog).queryByText(ru.team.off_text)).toBeNull();
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "2 записи не отправлены и перейдут в «Основной».",
  );
  await user.click(within(dialog).getByRole("button", { name: ru.team.off_do }));
  expect(await screen.findByText("«Метеостанция» хранится кратко.")).toBeInTheDocument();
  expect(calls).toEqual([
    { action: "now" },
    { action: "disable", confirm: true, move_to: db.crystals[0]?.id },
  ]);
});

test("without a connection the red line says where the records not sent stay", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "offline", unsent: 2 });
  team.records = [...TWO];
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: OUT });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Нет связи: 2 записи не отправлены и останутся на этом компьютере.",
  );
  expect(within(dialog).getByText(ru.team.disconnect_copy)).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Отключить" })).toBeEnabled();
});

test("the copy stays while sent records wait for the answer", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.plan = { blocked: "in_flight" };
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("switch", { name: "Копия на этом компьютере" }));
  const dialog = await screen.findByRole("dialog", { name: OFF });
  expect(await within(dialog).findByText(ru.team.off_blocked)).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: ru.team.off_do })).toBeNull();
  team.plan = null;
  await user.click(within(dialog).getByRole("button", { name: "Обменяться сейчас" }));
  expect(await within(dialog).findByRole("button", { name: ru.team.off_do })).toBeEnabled();
  expect(within(dialog).getByText(ru.team.off_text)).toBeVisible();
});

test("disconnect keeps the copy and says so", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: OUT });
  expect(await within(dialog).findByText(ru.team.disconnect_copy)).toBeInTheDocument();
  // nothing of the person's own is there to keep
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
  const leave = holdLeaving();
  await user.click(within(dialog).getByRole("button", { name: "Отключить" }));
  expect(await screen.findByText("Кристалл «Метеостанция» отключён.")).toBeInTheDocument();
  expect(row).not.toBeInTheDocument();
  expect(dialog).toBeInTheDocument();
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  const crystal = await screen.findByRole("button", { name: "Метеостанция" });
  expect(crystal).toHaveFocus();
  await user.click(crystal);
  expect(within(await teamRow()).getByRole("img", { name: S.detached })).toBeInTheDocument();
});

test.each([true, false])("with exchange off, the plan says whether a copy stays: %s", async (kept) => {
  const user = userEvent.setup();
  connectTeam({ sync: false });
  team.plan = { copy_kept: kept, records: kept ? 1 : 0 };
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отключить" }));
  const dialog = within(await screen.findByRole("dialog", { name: OUT }));
  expect(await dialog.findByText(kept ? ru.team.disconnect_copy : ru.team.disconnect_text)).toBeVisible();
  expect(dialog.queryByRole("checkbox")).toBeNull();
});

test("disconnect sends future records back to the main crystal", async () => {
  const user = userEvent.setup();
  connectTeam();
  rememberTarget(TEAM);
  onTestFinished(() => rememberTarget(null));
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: OUT });
  await user.click(await within(dialog).findByRole("button", { name: "Отключить" }));
  await screen.findByText("«Метеостанция» отключён, новые записи идут в «Основной»");
  expect(selectTrigger("Новые записи")).toHaveTextContent("Основной");
});

test.each([
  ["off as it opens: only the disconnecting", false],
  ["on: they go home first, the others leave", true],
])("«Убрать копию и вернуть мои 3 записи», %s", async (_name, ticked) => {
  const user = userEvent.setup();
  const calls = askedOf();
  connectTeam();
  team.home = 3;
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: OUT });
  const keep = await within(dialog).findByRole("checkbox", { name: "Убрать копию и вернуть мои 3 записи" });
  expect(keep).not.toBeChecked();
  expect(within(dialog).getByText(ru.team.disconnect_copy)).toBeVisible();
  expect(within(dialog).queryByText(ru.team.disconnect_rest)).toBeNull();
  if (ticked) {
    await user.click(keep);
    expect(within(dialog).queryByText(ru.team.disconnect_copy)).toBeNull();
    expect(within(dialog).getByText(ru.team.disconnect_return)).toBeVisible();
    expect(within(dialog).getByText(ru.team.disconnect_rest)).toBeInTheDocument();
  }
  await user.click(within(dialog).getByRole("button", { name: "Отключить" }));
  expect(await screen.findByText("Кристалл «Метеостанция» отключён.")).toBeInTheDocument();
  const home = { action: "disable", confirm: true, move_to: null };
  expect(calls).toEqual(ticked ? [home, "disconnect"] : ["disconnect"]);
});

test("what «Отправить» sent is not counted again by the question of disconnecting", async () => {
  const user = userEvent.setup();
  connectTeam({ unsent: 2 });
  team.home = 3;
  team.records = [...TWO];
  server.use(
    http.post("/api/v1/crystals/:id/sync", () => {
      team.records = []; // the server took them
      return undefined;
    }),
  );
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Отключить" }));
  const first = await screen.findByRole("dialog", { name: FIRST });
  const go = await within(first).findByRole("button", { name: ru.team.off_send });
  expect(within(first).queryByRole("checkbox")).toBeNull();
  await user.click(go);
  const dialog = await screen.findByRole("dialog", { name: OUT });
  await user.click(within(dialog).getByRole("checkbox", { name: "Убрать копию и вернуть мои 3 записи" }));
  expect(within(dialog).queryByRole("alert")).toBeNull();
});

// --- records ---

// a code we know is told in our words alone; the text of the server stands behind «Подробнее» where we have none, or
// where it names the field
test.each([
  ["kind_not_allowed", "Вид не разрешён в этом кристалле. Выберите другой.", false],
  ["schema", "Не по правилам вида.", true],
  ["brand_new", "Сервер не принял запись.", true],
])("a refusal by the code %s: the sentence and the text of the server", async (code, sentence, more) => {
  connectTeam();
  db.placement[A3] = TEAM;
  const issues = [{ code, message: "the kind field is unknown" }];
  if (code === "kind_not_allowed") issues.unshift({ code: "schema", message: "" });
  const reason = "the kind field is unknown";
  team.records = [{ ref: A3, label: "x", state: "rejected", reason, issues, item: null }];
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  expect(await screen.findByText(sentence)).toBeVisible();
  if (!more) return expect(screen.queryByText(reason)).toBeNull();
  const fold = screen.getByRole("button", { name: "Подробнее" });
  expect(fold).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(fold);
  expect(screen.getByText(reason)).toBeVisible();
});

test("a rejected record has Fix, with resend and move under More", async () => {
  const user = userEvent.setup();
  connectTeam();
  db.placement[A3] = TEAM;
  team.records = [{ ref: A3, label: "x", state: "rejected", reason: "the kind is unknown", item: null }];
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const sentence = await screen.findByText("Сервер не принял запись.");
  expect(sentence).toBeVisible();
  const banner = sentence.closest<HTMLElement>(".recsync");
  if (!banner) throw new Error("no sync banner");
  expect(banner.querySelector('.roundsign[data-tone="error"]')).toBeInTheDocument();
  expect(within(banner).getByRole("button", { name: "Исправить" })).toHaveClass("button--primary");
  expect(within(banner).queryByRole("button", { name: "Отправить снова" })).toBeNull();
  await user.click(within(banner).getByRole("button", { name: "Ещё" }));
  expect(await screen.findByRole("menuitem", { name: "Перенести в личный кристалл" })).toBeVisible();
  await user.click(screen.getByRole("menuitem", { name: "Отправить снова" }));
  await waitFor(() => expect(banner).not.toBeInTheDocument());
});

test.each(["unsent", "sent", "diverged", "lost"] as const)("a record %s on its page", async (state) => {
  connectTeam();
  db.placement[A3] = TEAM;
  const item = state === "diverged" ? "0193b7c2-0000-7000-8000-00000000f001" : null;
  team.records = [{ ref: A3, label: "x", state, reason: null, item }];
  const { client } = await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  if (state === "lost") {
    expect(await screen.findByText("На сервере нет этой версии")).toBeVisible();
    expect(screen.getByRole("button", { name: "Отправить снова" })).toBeInTheDocument();
    return;
  }
  // it passes by itself: the lists tell it, the page does not
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByText(ru.team.record[`${state}_tip`])).toBeNull();
  expect(screen.queryByRole("button", { name: "Отправить снова" })).toBeNull();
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
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  const pencil = () => screen.getByRole("button", { name: /^(Править|Готово)$/ });
  await waitFor(() => expect(pencil()).toBeEnabled());
  const told = () => screen.queryByText(/^Нет сети, данные от/) !== null;
  await waitFor(() => expect(told()).toBe(state === "offline"));
  await user.click(pencil());
  await user.type(await screen.findByRole("textbox", { name: "Название" }), " (замер)");
  expect(pencil()).toHaveAccessibleName("Готово");
  await user.click(pencil());
  flushAll();
  expect(await screen.findByText(ru.session.offline)).toBeInTheDocument();
  // it goes by itself when the network is back: nothing is to be pressed
  expect(screen.queryByRole("button", { name: ru.session.again })).toBeNull();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("(замер)");
});

test("a reader sees «только чтение» and no write actions on a team record", async () => {
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  expect(await screen.findByText("только чтение")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Править" })).toBeNull();
});

test("«Скопировать в «Основной»» of a team record: even for a reader, and the own record opens", async () => {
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
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await waitFor(() => expect(crystalReads).toBeGreaterThan(0));
  const before = crystalReads;
  await user.click(await screen.findByRole("menuitem", { name: "Скопировать в «Основной»" }));
  await waitFor(() => expect(asked).toEqual([A3]));
  // the new record is in the lists at once
  await waitFor(() => expect(crystalReads).toBeGreaterThan(before));
});

test("a personal record offers no «Скопировать в «Основной»»", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<RecordPage recordRef={A3} />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: "Ещё" }));
  await screen.findAllByRole("menuitem");
  expect(screen.queryByRole("menuitem", { name: "Скопировать в «Основной»" })).toBeNull();
});

// --- publish ---

test("publish: the whole chain is named before the only press that sends it", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.start = [OTHER];
  team.chain = [
    { ref: OTHER, label: "Метеостанция МС-1", kind: "object", person: false, refers: ["atm:p3"] },
    { ref: "atm:p3", label: "Площадка", kind: "object", person: false, refers: [] },
  ];
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog", { name: /^Опубликовать в\sкристалл «Метеостанция»$/ });
  expect(within(dialog).getByRole("heading").textContent).toBe("Опубликовать в\u00a0кристалл «Метеостанция»");
  const list = await within(dialog).findByRole("list", { name: ru.team.publish.out.title });
  for (const title of ["Погрешность", "Метеостанция МС-1", "Площадка"])
    expect(within(list).getByText(title, { selector: ".teamout__name" })).toBeVisible();
  expect(within(dialog).queryByRole("radio")).toBeNull();
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
  expect(dialog.querySelector('.modal__lead .roundsign[data-tone="warning"]')).toBeInTheDocument();
  expect(within(dialog).getByText("Увидят все участники. Отозвать нельзя")).toBeVisible();
  expect(db.placement["atm:p3"]).not.toBe(TEAM);
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать 3" }));
  await waitFor(() => expect(db.placement["atm:p3"]).toBe(TEAM));
});

test("publish: a version already there has just one primary action and opens its history", async () => {
  const user = userEvent.setup();
  connectTeam();
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", () =>
      problemWithExtra(409, "version_there", { there: [{ ref: A3, label: "Погрешность" }] }),
    ),
  );
  const { router } = await renderWithApp(
    <PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />,
  );
  expect(await screen.findByText("Уже есть в кристалле")).toBeVisible();
  expect(screen.getAllByText("Погрешность")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Опубликовать" })).toBeNull();
  // one row at the bottom of the window: «Отмена» and the only thing to do here
  const version = screen.getByRole("button", { name: "Отправить версию" });
  expect(version).toHaveClass("button--primary");
  expect(version.parentElement).toHaveClass("modal__foot");
  expect(version.previousElementSibling).toHaveTextContent(/^Отмена$/);
  await user.click(version);
  await waitFor(() => expect(router.state.location.search).toMatchObject({ view: "versions" }));
});

test("publish: of two versions already there each has its button in its row", async () => {
  connectTeam();
  const there = [
    { ref: A3, label: "Погрешность" },
    { ref: OTHER, label: "Мачта" },
  ];
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", () =>
      problemWithExtra(409, "version_there", { there }),
    ),
  );
  await renderWithApp(<PublishDialog refs={[A3, OTHER]} label="Погрешность" onClose={() => {}} />);
  const list = await screen.findByRole("list", { name: ru.team.publish.there });
  expect(within(list).getAllByRole("button", { name: "Отправить версию" })).toHaveLength(2);
  expect(document.querySelectorAll(".modal__foot button")).toHaveLength(1);
});

test("publish: a matching card without a paired version only offers Close", async () => {
  connectTeam();
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", () =>
      HttpResponse.json({
        name: "meteo",
        records: [],
        missing: [],
        chain: [],
        outgoing: [],
        documents: [],
        already_there: [{ ref: A3, label: "Погрешность" }],
        digest_with_links: "sha256:empty",
      }),
    ),
  );
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const list = await screen.findByRole("list", { name: ru.team.publish.there });
  expect(within(list).getByText("Погрешность")).toBeVisible();
  expect(screen.getAllByText("Погрешность")).toHaveLength(1);
  expect(screen.queryByText(/Увидят все/)).toBeNull();
  expect(screen.queryByRole("button", { name: ru.team.publish.do })).toBeNull();
  expect(screen.queryByRole("button", { name: ru.team.publish.send_version })).toBeNull();
  expect(screen.queryByRole("button", { name: ru.team.cancel })).toBeNull();
  expect(screen.getByText(ru.window.close, { selector: ".modal__foot button" })).toBeVisible();
});

test("publish: a failed preview puts Cancel and Retry together below the fault", async () => {
  const user = userEvent.setup();
  connectTeam();
  let down = true;
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", () =>
      down ? problem(503, "x", undefined, "unreachable") : undefined,
    ),
  );
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  const refusal = await within(dialog).findByRole("alert");
  expect(refusal).toHaveTextContent("Нет связи с сервером.");
  expect(refusal).toHaveClass("setfault");
  expect(within(refusal).queryByRole("button")).toBeNull();
  const retry = within(dialog).getByRole("button", { name: ru.region.retry });
  expect(retry.parentElement).toHaveClass("modal__foot");
  expect(retry.previousElementSibling).toBe(within(dialog).getByRole("button", { name: ru.team.cancel }));
  expect(within(dialog).queryByRole("button", { name: "Опубликовать" })).toBeNull();
  down = false;
  await user.click(retry);
  expect(await within(dialog).findByRole("button", { name: "Опубликовать" })).toBeEnabled();
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: ru.region.retry })).toBeNull();
});

test("publish: a changed text needs a new press with the latest digest, files and mark", async () => {
  const user = userEvent.setup();
  connectTeam();
  const sent: unknown[] = [];
  const picture = `sha256:${"a".repeat(64)}`;
  const pdf = `sha256:${"b".repeat(64)}`;
  server.use(
    http.post("/api/v1/crystals/:id/publish/preview", async ({ request }) => {
      const { files } = (await request.json()) as { files?: Record<string, boolean> };
      const send = files?.[pdf] ?? false;
      const label = sent.length ? "Другой текст" : "Погрешность";
      return HttpResponse.json({
        name: "meteo",
        records: [{ ref: A3, label, kind: "note", person: false, same: ["Лаборатория"] }],
        already_there: [{ ref: OTHER, label: "Справочник" }],
        chain: [],
        missing: [],
        mark: true,
        server_files: true,
        outgoing: [
          {
            record: A3,
            revision: null,
            body: {},
            files: [
              {
                object: "obj:0193b7c2-0000-7000-8000-0000000f0f01",
                name: "вид.png",
                kind: "file",
                media_type: "image/png",
                url: null,
                retrieved_at: null,
                send: files?.[picture] ?? true,
                digests: [picture],
              },
              {
                object: "obj:0193b7c2-0000-7000-8000-0000000f0f02",
                name: "лист.pdf",
                kind: "file",
                media_type: "application/pdf",
                url: null,
                retrieved_at: null,
                send,
                digests: [pdf],
              },
              {
                object: "obj:0193b7c2-0000-7000-8000-0000000f0f03",
                name: null,
                kind: "web",
                media_type: "text/html",
                url: "https://example.org/source",
                retrieved_at: "2026-12-20T10:00:00Z",
              },
            ],
            refused: [],
            new_tags: [],
            removed: [],
            links: [],
            mentions: [],
            mentions_total: 0,
            references: [],
            digest: `${sent.length}-item-${send}`,
          },
        ],
        digest_with_links: `${sent.length}-${send}`,
      } satisfies components["schemas"]["PublishPreview"]);
    }),
    http.post("/api/v1/crystals/:id/publish", async ({ request }) => {
      sent.push(await request.json());
      if (sent.length === 1) return problem(409, "moved", undefined, "version_moved");
      return HttpResponse.json({ name: "meteo", published: [A3] });
    }),
  );
  await renderWithApp(<PublishDialog refs={[A3, OTHER]} label="Погрешность" onClose={() => {}} />);
  const photo = await screen.findByRole("checkbox", { name: "Отправить файл вид.png" });
  expect(photo).toBeChecked();
  const file = screen.getByRole("checkbox", { name: "Отправить файл лист.pdf" });
  expect(file).not.toBeChecked();
  // a file has one row, also while it goes
  expect(screen.getByText(/вид\.png/)).toBeVisible();
  const address = screen.getByText("https://example.org/source");
  expect(address).toHaveClass("teamout__url");
  expect(address.closest("li")?.textContent).toBe("https://example.org/source");
  expect(screen.getByText("Справочник")).toBeVisible();
  const mark = screen.getByRole("checkbox", { name: /Лаборатория/ });
  expect(mark).toBeChecked();
  await user.click(mark);
  await user.click(file);
  await waitFor(() => expect(file).toBeChecked());
  expect(photo).toBeChecked();
  const publish = screen.getByRole("button", { name: "Опубликовать" });
  expect(sent).toEqual([]);
  await waitFor(() => expect(publish).toBeEnabled());
  await user.click(publish);
  expect(await screen.findByText(ru.team.publish.out.moved)).toBeVisible();
  expect(await screen.findByText("Другой текст")).toBeVisible();
  const choice = { refs: [A3], with_links: true, files: { [pdf]: true }, mark: false };
  expect(sent).toEqual([{ ...choice, digest: "0-true" }]);
  await user.click(publish);
  await waitFor(() => expect(sent[1]).toEqual({ ...choice, digest: "1-true" }));
});

test("publish: a link whose other end stays where it is is named in the confirmation", async () => {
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
        home_links: [{ ref: A3, target: "atm:c1", label: "Насос из кристалла «Склад»", chain: true }],
      }),
    ),
  );
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  const kept = await within(dialog).findByRole("list", { name: "Связи останутся у вас: 1" });
  expect(within(kept).getByText("Насос из кристалла «Склад»")).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Опубликовать" })).toBeNull();
});

test("publish: the confirmation lists exactly what leaves, then the digest of it goes", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  const out = await within(dialog).findByRole("list", { name: ru.team.publish.out.title });
  // a plain row: the text itself is on the page of the record, nothing here folds out
  expect(within(out).queryByRole("button")).toBeNull();
  expect(within(out).queryByText(/Ветер 7/)).toBeNull();
  expect(within(out).getByText("Новые для кристалла теги: #мачта")).toBeInTheDocument();
  const pdf = within(out).getByText("паспорт.pdf");
  expect(pdf).not.toHaveTextContent(" · PDF");
  expect(within(pdf).getByText("https://example.org/passport", { selector: "div" })).toBeVisible();
  expect(within(out).getByText(/Площадка/)).toHaveTextContent("после бури");
  // the confidence of a link is under the digest too
  expect(within(out).getByText(/Площадка/)).toHaveTextContent(`${main.review.part.confidence}: 0.8`);
  const kept = within(out).getByText(/Мой черновик/);
  expect(kept).toHaveTextContent("И ещё 2.");
  expect(kept).toHaveClass("teamdlg__note");
  await user.click(within(dialog).getByRole("button", { name: "Опубликовать" }));
  await waitFor(() => expect(db.placement[A3]).toBe(TEAM));
});

test("publish: one's own text that waits goes into the record first, while nobody else sees it", async () => {
  const user = userEvent.setup();
  connectTeam();
  const went: string[] = [];
  const text = { target: "atom" as const, payload: { kind: "note" }, record_id: A3.slice(4) };
  enqueue({
    label: "Погрешность",
    what: "Погрешность",
    kind: "note",
    about: [],
    body: { proposals: [text], links: [] },
    run: async () => void went.push("text"),
  });
  server.use(
    http.post("/api/v1/crystals/:id/publish", () => {
      went.push("record");
      return undefined;
    }),
  );
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  const publish = await within(dialog).findByRole("button", { name: "Опубликовать" });
  expect(went).toEqual([]);
  await user.click(publish);
  await waitFor(() => expect(went).toEqual(["text", "record"]));
});

test("a person record among the linked ones: its name and why, no choice that cannot end", async () => {
  connectTeam();
  team.start = ["atm:person"];
  team.chain = [{ ref: "atm:person", label: "Иван", kind: "person", person: true, refers: [] }];
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(ru.team.publish.person_block)).toBeInTheDocument();
  expect(within(dialog).getByText("Иван", { selector: ".teamout__name" })).toBeInTheDocument();
  expect(within(dialog).queryByRole("radio")).toBeNull();
  expect(within(dialog).getByText(ru.team.publish.out.refused.person_record)).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Опубликовать 2" })).toBeDisabled();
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
  expect(within(members).getByText("· вы")).toBeInTheDocument();
  expect(within(members).queryByText("ноутбук")).toBeNull();
  expect(within(members).queryByRole("heading", { name: "Участники" })).toBeNull();
  const devices = await screen.findByRole("region", { name: "Устройства" });
  expect(await within(devices).findByText("ноутбук")).toBeInTheDocument();
  // the last administrator cannot be removed
  expect(within(members).queryByRole("button", { name: "Действия: Анна" })).toBeNull();
  const invitations = screen.getByRole("region", { name: "Приглашения" });
  await user.click(within(invitations).getByRole("button", { name: "Пригласить" }));
  const form = await screen.findByRole("dialog", { name: "Пригласить" });
  await user.click(within(form).getByRole("button", { name: ru.team.section.create_link }));
  const link = await screen.findByText(/https:\/\/team\.example\.org\/join#/);
  const invite = link.closest('[role="dialog"]') as HTMLElement;
  await user.click(within(invite).getByRole("button", { name: ru.team.section.finish }));
  expect(within(invite).getByText(ru.team.section.lost_link)).toBeInTheDocument();
  await user.click(within(invite).getAllByRole("button", { name: "Закрыть" }).at(-1) as HTMLElement);
  const log = await screen.findByRole("region", { name: "Журнал" });
  expect(await within(log).findByText(/^Создано приглашение/)).toBeInTheDocument();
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
  await user.click(await within(members).findByRole("button", { name: "Действия: Борис" }));
  await user.click(await screen.findByRole("menuitem", { name: "Исключить" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить «Борис»?" });
  expect(dialog).toHaveTextContent(/сразу потеряет доступ. Записи останутся/);
  await user.click(within(dialog).getByRole("button", { name: "Исключить" }));
  await waitFor(() => expect(team.members[1]?.removed_at).toBeTruthy());
});

test("a member who is not an administrator sees their own devices and can add one", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="member"
      me={team.members[0]?.uid as string}
    />,
  );
  expect(screen.queryByRole("region", { name: "Журнал" })).not.toBeInTheDocument();
  const mine = await screen.findByRole("region", { name: "Мои устройства" });
  expect(await within(mine).findByText("ноутбук")).toBeInTheDocument();
  expect(within(mine).queryByText("рабочий")).not.toBeInTheDocument();
  await user.click(within(mine).getByRole("button", { name: "Добавить" }));
  const link = await screen.findByRole("dialog", { name: "Добавить устройство" });
  const note = within(link).getByRole("button", { description: ru.team.section.add_device_note });
  expect(note).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Escape}");
  expect(await within(link).findByText(ru.team.section.lost_link)).toBeVisible();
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

test("an unfinished connection waits for the person: one row with its reason and «Завершить»", async () => {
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
  await renderWithApp(<SettingsView initial="storage" />);
  const words = await screen.findByText(main.team.unfinished);
  const row = words.closest("li") as HTMLElement;
  expect(within(row).getByText("Метеостанция")).toBeInTheDocument();
  expect(row.closest('[role="group"]')).toHaveAccessibleName("Не закончено");
  // the reason of the program stands behind the sign, not in the row
  const why = within(row).getByRole("tooltip", { hidden: true });
  expect(why).toHaveTextContent("https://team.example.org the connection is not finished: busy");
  await user.click(within(row).getByRole("button", { name: main.team.finish }));
  await waitFor(() => expect(finished).toBe("meteo"));
});

test("a member's portrait, name and mark stay together in the same list item", async () => {
  connectTeam({ role: "admin" });
  await renderWithApp(
    <TeamSection
      place={{ kind: "remote", crystal: TEAM }}
      teamRole="admin"
      me={team.members[0]?.uid as string}
    />,
  );
  const name = await screen.findByText("Анна");
  const who = name.closest(".setitem") as HTMLElement;
  expect(who).not.toBeNull();
  await waitFor(() => expect(who.querySelector("canvas.pface")).not.toBeNull());
  expect(within(who).getByText("· вы")).toBeInTheDocument();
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
  const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Перейти" }));
  await waitFor(() => expect(sent).toEqual([{ moved: true }])); // no address from the page
  expect(screen.queryByRole("dialog")).toBeNull();
  unmount();
  refuse = true;
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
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
    const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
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

test("«Войти» at a server made again asks for a new link, a wrong clock is only a line", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "revoked" });
  refuseKey({ status: 400, code: "proof_invalid" });
  const { unmount } = await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Войти" }));
  expect(await within(await screen.findByRole("dialog")).findByText(ru.team.ask_invite)).toBeInTheDocument();
  expect(within(await teamRow()).getAllByRole("alert", { hidden: true })).toHaveLength(1);
  unmount();
  refuseKey({ status: 400, code: "proof_invalid", reason: "clock" });
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  await user.click(within(await teamRow()).getByRole("button", { name: "Войти" }));
  const refusal = await within(await teamRow()).findByText("Проверьте часы компьютера.");
  expect(refusal.closest('[role="alert"]')).not.toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});
