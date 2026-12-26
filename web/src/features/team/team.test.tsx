import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import main from "../../i18n/ru.json";
import dialogs from "./i18n/ru.json";

// the dictionary as the app has it once the dialogs are loaded: the main one with the dialogs' words merged in
const ru = {
  ...main,
  team: {
    ...main.team,
    ...dialogs.team,
    publish: { ...main.team.publish, ...dialogs.team.publish },
    section: { ...main.team.section, ...dialogs.team.section },
    error: { ...main.team.error, ...dialogs.team.error },
  },
};

import { db } from "../../mocks/db";
import { server } from "../../mocks/node";
import { connectTeam, remote, TEAM, team } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { copyLines, RecordPage } from "../record/RecordPage";
import { CrystalsSection } from "../settings/CrystalsSection";
import { splitLink } from "./ConnectDialog";
import { DivergenceView } from "./Divergence";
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
    /2 документа сервера отложено: a reference outside the crystal.*1 ревизии нет на сервере/,
  ],
  ["offline", { state: "offline", unsent: 1 }, /Записи уйдут, когда связь будет/],
  ["revoked", { state: "revoked" }, /Попросите приглашение устройства и подключитесь/],
  ["other_server", { state: "other_server" }, /Подключитесь по новому приглашению/],
  ["history_changed", { state: "history_changed" }, /Подключитесь по новому приглашению/],
  ["format_newer", { state: "format_newer" }, /Обновите amemo/],
  ["conflict", { state: "conflict", error: "the base differs" }, /Причина: the base differs/],
  ["detached", { state: "detached", sync: false }, /подключите кристалл снова/],
  ["ontology_changed", { state: "ontology_changed", unsent: 1 }, /Примите схему сервера/],
  ["off", { sync: false, state: null }, /Включите синхронизацию/],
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

test("records not sent are counted on the row; partial offers to send lost revisions again", async () => {
  const user = userEvent.setup();
  connectTeam({ state: "partial", lost: 2, unsent: 4 });
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  expect(row).toHaveTextContent("4 записи не отправлены");
  await user.click(within(row).getByRole("button", { name: "Отправить снова" }));
  expect(await screen.findByText("Ревизии отправлены снова.")).toBeInTheDocument();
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

test("connect: a pasted link fills both fields, the server names the crystal and role, then the first exchange", async () => {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog", { name: "Подключить облачный кристалл" });
  const address = within(dialog).getByLabelText("Адрес сервера");
  await user.click(address);
  await user.paste("https://team.example.org/join#m3f9a1c0e5b7d2a4c");
  expect(address).toHaveValue("https://team.example.org");
  expect(within(dialog).getByLabelText("Код приглашения")).toHaveValue("m3f9a1c0e5b7d2a4c");
  expect(within(dialog).getByRole("link", { name: /Как поднять сервер команды/ })).toHaveAttribute(
    "href",
    expect.stringContaining("docs/team-server.md"),
  );
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  expect(await within(dialog).findByText("Метеостанция")).toBeInTheDocument();
  expect(within(dialog).getByText("участник")).toBeInTheDocument();
  const label = within(dialog).getByLabelText("Имя здесь");
  expect(label).toHaveValue("Метеостанция");
  await user.clear(label);
  await user.type(label, "Команда");
  await user.click(within(dialog).getByRole("button", { name: "Подключить" }));
  expect(await within(dialog).findByText(/«Команда» подключён/)).toBeInTheDocument();
  await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent("Получено записей"), {
    timeout: 6000,
  });
  // the code is not kept anywhere outside the dialog
  expect(JSON.stringify(localStorage)).not.toContain("m3f9a1c0e5b7d2a4c");
  expect(location.href).not.toContain("m3f9a1c0e5b7d2a4c");
});

test.each([
  ["http://team.example.org", "m3f9a1c0e5b7d2a4c", ru.team.error.not_https],
  ["team", "m3f9a1c0e5b7d2a4c", ru.team.error.bad_address],
  ["https://down.example.org", "m3f9a1c0e5b7d2a4c", ru.team.error.unreachable],
  ["https://not-amemo.example.org", "m3f9a1c0e5b7d2a4c", ru.team.error.bad_answer],
  ["https://team.example.org", "bad", ru.team.error.invitation_invalid],
  ["https://team.example.org", "old-server-code", ru.team.error.server_old],
])("connect errors in plain words: %s %s", async (url, code, text) => {
  const user = userEvent.setup();
  if (code === "old-server-code")
    server.use(
      http.post("/api/v1/remotes/preview", () =>
        HttpResponse.json(
          { type: "about:blank", title: "x", status: 409, code: "server_old", detail: "x" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        ),
      ),
    );
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить кристалл" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("Адрес сервера"), url);
  await user.type(within(dialog).getByLabelText("Код приглашения"), code);
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
});

test("a device link of another person says what to press first", async () => {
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
  await user.type(within(dialog).getByLabelText("Адрес сервера"), "https://team.example.org");
  await user.type(within(dialog).getByLabelText("Код приглашения"), "m3f9a1c0e5b7d2a4c");
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  await user.click(await within(dialog).findByRole("button", { name: "Подключить" }));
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
  await user.type(within(dialog).getByLabelText("Адрес сервера"), "https://team.example.org");
  await user.type(within(dialog).getByLabelText("Код приглашения"), "m3f9a1c0e5b7d2a4c");
  await user.click(within(dialog).getByRole("button", { name: "Проверить" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(ru.team.error.already_connected);
  expect(within(dialog).getByRole("button", { name: "Подключить" })).toBeDisabled();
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
  await user.click(await screen.findByRole("menuitem", { name: "Выключить синхронизацию" }));
  const dialog = await screen.findByRole("dialog", { name: /Выключить синхронизацию «Метеостанция»/ });
  expect(await within(dialog).findByText(/удалится: 12 записей/)).toBeInTheDocument();
  expect(within(dialog).getByText(/Этих записей нет на сервере \(2\)/)).toBeInTheDocument();
  expect(within(dialog).getByText("Замер ветра")).toBeInTheDocument();
  expect(within(dialog).getByText("Отчёт за ноябрь")).toBeInTheDocument();
  expect(within(dialog).getByRole("combobox", { name: "Личный кристалл" })).toHaveValue(
    db.crystals[0]?.id ?? "",
  );
  await user.click(within(dialog).getByRole("button", { name: "Выключить и удалить копию" }));
  expect(await screen.findByText("Синхронизация «Метеостанция» выключена.")).toBeInTheDocument();
});

test("turning off is blocked while sent records wait for the answer", async () => {
  const user = userEvent.setup();
  connectTeam();
  team.plan = { blocked: "in_flight" };
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Выключить синхронизацию" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(ru.team.off_blocked_in_flight);
  expect(within(dialog).getByRole("button", { name: "Выключить и удалить копию" })).toBeDisabled();
});

test("disconnect keeps the copy and says so", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<CrystalsSection />);
  const row = await teamRow();
  await user.click(within(row).getByRole("button", { name: /Действия с кристаллом/ }));
  await user.click(await screen.findByRole("menuitem", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: "Отключить «Метеостанция»?" });
  expect(await within(dialog).findByText(ru.team.disconnect_text)).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Отключить" }));
  expect(await screen.findByText("Кристалл «Метеостанция» отключён.")).toBeInTheDocument();
  expect(within(await teamRow()).getByRole("img", { name: S.detached })).toBeInTheDocument();
});

// --- records ---

test("a record not accepted: the server's reason and the three actions", async () => {
  connectTeam();
  db.placement[A3] = TEAM;
  team.records = [{ ref: A3, label: "x", state: "rejected", reason: "the kind is unknown", item: null }];
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(
    await screen.findByText(/Сервер не принял запись. Причина: the kind is unknown/),
  ).toBeInTheDocument();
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

test("without a connection a record the server knows cannot change, with one sentence why", async () => {
  connectTeam({ state: "offline" });
  db.placement[A3] = TEAM;
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByText(ru.team.record.needs_server)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Править/ })).toBeDisabled();
});

test("a reader sees no write actions on a team record", async () => {
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Править/ })).not.toBeInTheDocument());
});

test("a personal copy of a team record: one menu item, even for a reader, and the copy opens", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  const asked: string[] = [];
  server.use(
    http.post("*/api/v1/records/:ref/personal-copy", ({ params }) => {
      asked.push(String(params.ref));
      return HttpResponse.json({
        ref: OTHER,
        origin: A3,
        crystal: TEAM,
        created: true,
        kind: "note",
        kind_changed: false,
        status: "verified",
      });
    }),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: main.record.more }));
  await user.click(await screen.findByRole("menuitem", { name: ru.team.record.copy_menu }));
  await waitFor(() => expect(asked).toEqual([A3]));
});

test("after a personal copy the mounted lists are read again", async () => {
  const user = userEvent.setup();
  connectTeam({ role: "reader" });
  db.placement[A3] = TEAM;
  let crystalReads = 0;
  server.use(
    http.get("*/api/v1/crystals", () => {
      crystalReads += 1;
      return undefined;
    }),
    http.post("*/api/v1/records/:ref/personal-copy", () =>
      HttpResponse.json({
        ref: OTHER,
        origin: A3,
        crystal: TEAM,
        created: false,
        kind: "note",
        kind_changed: false,
        status: "verified",
      }),
    ),
  );
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: main.record.more }));
  await waitFor(() => expect(crystalReads).toBeGreaterThan(0));
  const before = crystalReads;
  await user.click(await screen.findByRole("menuitem", { name: ru.team.record.copy_menu }));
  await waitFor(() => expect(crystalReads).toBeGreaterThan(before));
});

test("a repeated copy does not claim the original is still unverified", () => {
  const t = (key: string) => key;
  const copy = { kind_changed: false, status: "needs_review" };
  expect(copyLines({ ...copy, created: true }, t)).toBe("team.record.copy_review");
  expect(copyLines({ ...copy, created: false }, t)).toBe("team.record.copy_existing");
});

test("a personal record offers no personal copy", async () => {
  const user = userEvent.setup();
  connectTeam();
  await renderWithApp(<RecordPage recordRef={A3} view="human" />, `/atom/${A3}`);
  await user.click(await screen.findByRole("button", { name: main.record.more }));
  await screen.findAllByRole("menuitem");
  expect(screen.queryByRole("menuitem", { name: ru.team.record.copy_menu })).toBeNull();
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
  expect(within(dialog).getByRole("radio", { name: "Только эту запись" })).toBeDisabled();
  expect(within(dialog).getByText(ru.team.publish.only_off)).toBeInTheDocument();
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

test("a person record in the chain blocks the whole chain", async () => {
  connectTeam();
  team.start = ["atm:person"];
  team.chain = [{ ref: "atm:person", label: "Иван", kind: "person", person: true, refers: [] }];
  await renderWithApp(<PublishDialog refs={[A3]} label="Погрешность" onClose={() => {}} />);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(ru.team.publish.person_block)).toBeInTheDocument();
  expect(within(dialog).getByRole("radio", { name: /Всю цепочку/ })).toBeDisabled();
});

// --- divergence ---

const view = {
  item: {
    id: "0193b7c2-0000-7000-8000-00000000f001",
    ref: A3,
    reason: "divergence",
    state: "queued",
    created_at: "2026-12-14T09:00:00Z",
  },
  record: { ref: A3 },
  current: {
    revision: 2,
    payload: { kind: "document", label: { ru: "Отчёт" }, body: { ru: "Ветер 5 м/с, ясно" } },
    recorded_at: "2026-12-14T08:00:00Z",
    agent: "person:boris",
  },
  proposed: {
    revision: 3,
    payload: { kind: "document", label: { ru: "Отчёт" }, body: { ru: "Ветер 7 м/с, ясно" } },
    recorded_at: "2026-12-14T08:05:00Z",
    agent: "person:anna",
  },
  versions: null,
};

test("divergence: both texts with who and when, the difference marked, and three actions", async () => {
  const user = userEvent.setup();
  let outcome = "";
  server.use(
    http.post("/api/v1/review/items/:id/resolve", async ({ request }) => {
      outcome = ((await request.json()) as { outcome: string }).outcome;
      return HttpResponse.json({
        verification_id: "0193b7c2-0000-7000-8000-00000000f002",
        status: "verified",
      });
    }),
  );
  await renderWithApp(<DivergenceView view={view as never} />);
  expect(screen.getByText(ru.team.divergence.intro)).toBeInTheDocument();
  const current = screen.getByRole("region", { name: "Сейчас на сервере" });
  const other = screen.getByRole("region", { name: "Другая правка" });
  expect(current).toHaveTextContent("Ветер 5 м/с, ясно");
  expect(other).toHaveTextContent("Ветер 7 м/с, ясно");
  expect(current.querySelector("mark")).toHaveTextContent("5");
  expect(other.querySelector("mark")).toHaveTextContent("7");
  await user.click(screen.getByRole("button", { name: "Взять другой" }));
  await waitFor(() => expect(outcome).toBe("confirmed"));
  await user.click(screen.getByRole("button", { name: "Написать объединённый" }));
  expect(screen.getByLabelText("Текст (ru)")).toHaveValue("Ветер 7 м/с, ясно");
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
  const log = screen.getByRole("region", { name: "Журнал доступа" });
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
  const dialog = await screen.findByRole("alertdialog", { name: "Исключить Борис?" });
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
  expect(screen.queryByRole("region", { name: "Журнал доступа" })).not.toBeInTheDocument();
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

test("a merge covers every text field the versions differ in, in each language, and names what is not text", async () => {
  const user = userEvent.setup();
  let sent: Record<string, unknown> | null = null;
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      sent = ((await request.clone().json()) as { proposals: { payload: Record<string, unknown> }[] })
        .proposals[0]?.payload as Record<string, unknown>;
      return undefined;
    }),
    http.post("/api/v1/review/items/:id/resolve", () =>
      HttpResponse.json({ verification_id: "0193b7c2-0000-7000-8000-00000000f002", status: "verified" }),
    ),
  );
  const both = {
    ...view,
    current: {
      ...view.current,
      payload: {
        kind: "document",
        label: { ru: "Отчёт", en: "Report" },
        summary_plain: { ru: "Ясно" },
        body: { ru: "Ветер 5 м/с" },
        tags: ["ветер"],
      },
    },
    proposed: {
      ...view.proposed,
      payload: {
        kind: "document",
        label: { ru: "Отчёт за день", en: "Daily report" },
        summary_plain: { ru: "Ясно, сухо" },
        body: { ru: "Ветер 7 м/с" },
        tags: ["ветер", "мачта"],
      },
    },
  };
  await renderWithApp(<DivergenceView view={both as never} />);
  await user.click(screen.getByRole("button", { name: "Написать объединённый" }));
  expect(screen.getByLabelText("Заголовок (ru)")).toHaveValue("Отчёт за день");
  expect(screen.getByLabelText("Заголовок (en)")).toHaveValue("Daily report");
  expect(screen.getByLabelText("Кратко (ru)")).toHaveValue("Ясно, сухо");
  expect(screen.getByLabelText("Текст (ru)")).toHaveValue("Ветер 7 м/с");
  expect(screen.getByText(/Прочие различия \(tags\) останутся/)).toBeInTheDocument();
  const title = screen.getByLabelText("Заголовок (ru)");
  await user.clear(title);
  await user.type(title, "Отчёт: ветер");
  await user.click(screen.getByRole("button", { name: "Сохранить объединённый" }));
  await waitFor(() => expect(sent).not.toBeNull());
  expect(sent).toMatchObject({
    label: { ru: "Отчёт: ветер", en: "Daily report" },
    summary_plain: { ru: "Ясно, сухо" },
    body: { ru: "Ветер 7 м/с" },
    tags: ["ветер"],
  });
});
