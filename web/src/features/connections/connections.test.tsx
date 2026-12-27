import { useQuery } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { useState } from "react";
import { q } from "../../api/queries";
import { changeLocale } from "../../app/i18n";
import en from "../../i18n/en.json";
import { resetConnections } from "../../mocks/connections";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { choose } from "../../test/select";
import { claudeLink } from "../cloud/api";
import { CLOUD_CHATS, settingsWindow, useSettingsWindow } from "../settings/store";
import { ConnectionsSection } from "./ConnectionsSection";
import { ConnectionWizard } from "./ConnectionWizard";
import { type ConnectionResult, type ConnectionRow, mainAction, markOf, toConnect } from "./connections";
import { Refusal } from "./Outcome";
import { ConnectionWizardGate } from "./WizardGate";

afterEach(() => resetConnections());

/** The first «Пропустить» waits for the cloud check (it is disabled until then). Under CI load a press can be lost
 * while the dialog settles, so it is pressed again only while the programs step is still on screen. */
async function skipPrograms(user: ReturnType<typeof userEvent.setup>) {
  const programs = await screen.findByText(/amemo нашёл эти программы/);
  for (let tries = 0; tries < 5 && programs.isConnected; tries++) {
    const skip = screen.getByRole("button", { name: "Пропустить" });
    await waitFor(() => expect(skip).toBeEnabled());
    await user.click(skip);
    await waitFor(() => expect(programs.isConnected).toBe(false), { timeout: 1000 }).catch(() => {});
  }
  expect(programs.isConnected).toBe(false);
}

/** Which settings section is asked to open. */
function SettingsTarget() {
  return <output data-testid="settings">{useSettingsWindow() ?? ""}</output>;
}

/** The wizard until it closes, then the section it leads to: as the shell and the settings window show them. */
function WizardThenSection() {
  const [open, setOpen] = useState(true);
  const section = useSettingsWindow();
  return (
    <>
      {open && <ConnectionWizard onClose={() => setOpen(false)} />}
      {section === CLOUD_CHATS && <ConnectionsSection />}
    </>
  );
}

/** The shell loads the session elsewhere; the gate only reads it. */
function WithSession() {
  useQuery(q.session());
  return <ConnectionWizardGate />;
}

test("строка на программу: состояние одной фразой, особые случаи словами, одно действие", async () => {
  await renderWithApp(<ConnectionsSection />);
  const list = await screen.findByRole("list", { name: "Программы на этом компьютере" });
  const rows = within(list).getAllByRole("listitem");
  const [code, app, codex] = rows as [HTMLElement, HTMLElement, HTMLElement];
  expect(rows.map((r) => within(r).getByText(/^(Claude|Codex|Cursor)/).textContent)).toEqual([
    "Claude Code",
    "Claude Desktop",
    "Codex",
    "Cursor",
  ]);
  expect(within(code).getByText("Подключена.")).toBeInTheDocument();
  expect(within(code).getByRole("button", { name: "Проверить" })).toBeInTheDocument();
  expect(within(app).getByRole("button", { name: "Подключить" })).toBeInTheDocument();
  expect(within(codex).getByText(/два описания amemo/)).toBeInTheDocument();
  expect(within(codex).getByRole("button", { name: "Исправить" })).toBeInTheDocument();
  // the English reason of the service stands behind «Подробнее»
  expect(within(codex).getByRole("button", { name: "Подробнее" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Не найдены (2)" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("Нужен доступ из облака.")).toBeInTheDocument();
});

test("«Отключить» в меню строки спрашивает и убирает подключение", async () => {
  const user = userEvent.setup();
  let posted: unknown = null;
  const seen = async ({ request }: { request: Request }) => {
    if (request.url.endsWith("/connections/disconnect")) posted = await request.clone().json();
  };
  server.events.on("request:start", seen);
  await renderWithApp(<ConnectionsSection />);
  const list = await screen.findByRole("list", { name: "Программы на этом компьютере" });
  const code = within(list).getAllByRole("listitem")[0] as HTMLElement;
  expect(within(list).getAllByRole("button", { name: /^Ещё: / })).toHaveLength(1);
  await user.click(within(code).getByRole("button", { name: "Ещё: Claude Code" }));
  await user.click(await screen.findByRole("menuitem", { name: "Отключить" }));
  const dialog = await screen.findByRole("dialog", { name: "Отключить Claude Code?" });
  expect(dialog).toHaveTextContent("amemo уберёт из её настроек только своё. Копия файла останется.");
  expect(posted).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Отключить" }));
  expect(await within(code).findByText("Отключено")).toBeInTheDocument();
  expect(posted).toEqual({ program: "claude-code" });
  expect(within(code).getByText("Не подключена.")).toBeInTheDocument();
  expect(within(code).queryByRole("button", { name: "Ещё: Claude Code" })).toBeNull();
  server.events.removeListener("request:start", seen);
});

test("«Подключить всё» подключает найденные и называет оставшийся шаг", async () => {
  const user = userEvent.setup();
  await renderWithApp(<ConnectionsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить всё" }));
  await waitFor(() => expect(screen.getAllByText("Подключена.").length).toBeGreaterThan(1));
  // the line stands once
  expect(screen.getByText("Перезапустите программу.")).toBeInTheDocument();
});

test("старый плагин в аккаунте Claude: сказано, где его удалить, кнопки без пользы нет", async () => {
  const app = agentRow({ id: "claude-desktop", name: "Claude", way: "upload", problems: ["old_account"] });
  resetConnections({ programs: [app] });
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Плагин старый.")).toBeInTheDocument();
  expect(screen.getByText("Удалите его в Claude: Customize → Plugins.")).toBeInTheDocument();
  const row = screen.getByText("Claude").closest("li") as HTMLElement;
  // the menu leads to its rights, nothing in the row offers an update
  const menu = await within(row).findByRole("button", { name: "Ещё: Claude" });
  expect(within(row).getAllByRole("button")).toEqual([menu]);
  expect(screen.queryByRole("button", { name: "Подключить всё" })).toBeNull();
});

test("«Кристаллы» в меню программы: её права; в строке стоит только отличие", async () => {
  rightsMock.state.chosen.set("claude-code own", "read");
  const user = userEvent.setup();
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Подключена · только читает")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Ещё: Claude Code" }));
  await user.click(await screen.findByRole("menuitem", { name: "Кристаллы" }));
  const dialog = await screen.findByRole("dialog", { name: "Кристаллы · Claude Code" });
  expect(
    await within(dialog).findByText("Приложение само держится этого права. Замка здесь нет."),
  ).toBeInTheDocument();
  await choose(user, "Свои", "Читать и писать", dialog);
  expect(await screen.findByText("Подключена.")).toBeInTheDocument();
});

test("программа работает только в WSL: «Кристаллы» есть и в её строке, состояние прежнее", async () => {
  const distros = [{ name: "Debian", inside: ["codex"], seen: { codex: "2026-12-15T09:00:00+03:00" } }];
  const codex = agentRow({ id: "codex", name: "Codex", state: "not_connected", actions: ["connect"] });
  resetConnections({ programs: [codex] }, { distros });
  rightsMock.state.chosen.set("codex own", "read");
  const user = userEvent.setup();
  await renderWithApp(<ConnectionsSection />);
  await user.click(await screen.findByRole("button", { name: "Ещё: Codex" }));
  const rights = await screen.findByRole("menuitem", { name: "Кристаллы" });
  expect(screen.getAllByRole("menuitem")).toEqual([rights]); // nothing of Windows to disconnect
  await user.click(rights);
  expect(await screen.findByRole("dialog", { name: "Кристаллы · Codex" })).toBeInTheDocument();
  expect(screen.getByText("Не подключена.")).toBeInTheDocument();
});

test("«Обновить плагин» говорит, что вышло: обновлён, уже новый или не обновился", async () => {
  const code = agentRow({ way: "plugin", actions: ["update_plugin", "check"] });
  resetConnections({ programs: [code] });
  let result: Partial<ConnectionResult> = { ok: false, error: "Claude Code keeps the old one" };
  server.use(
    http.post("/api/v1/connections/connect", async () => {
      const now = await (await fetch(`${location.origin}/api/v1/connections`)).json();
      const nothing = { program: code.id, ok: true, changed: false, left: null, error: null, notes: [] };
      const done = { ...nothing, code: null, command: null, ...result };
      return HttpResponse.json({ ...now, results: [done] });
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionsSection />);
  const press = async () => user.click(await screen.findByRole("button", { name: "Обновить плагин" }));
  await press();
  // the English reason stands behind «Подробнее»
  expect(await screen.findByText("Плагин не обновился.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подробнее" })).toBeInTheDocument();
  result = {};
  await press();
  expect(await screen.findByText("Плагин уже новый.")).toBeInTheDocument();
  result = { changed: true };
  await press();
  expect(await screen.findByText("Плагин обновлён.")).toBeInTheDocument();
  // a press the service refused is not silent either
  server.use(http.post("/api/v1/connections/connect", () => HttpResponse.error()));
  await press();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});

test("части amemo пропали или старые: причина словами, «Подключить всё» ставит их заново", async () => {
  resetConnections({ programs: [halfCodex()] });
  const user = userEvent.setup();
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Настройки amemo здесь неполные или старые.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Подробнее" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Исправить" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Подключить всё" }));
  await waitFor(() => expect(screen.queryByText(/неполные или старые/)).toBeNull());
  expect(screen.queryByRole("button", { name: "Исправить" })).toBeNull();
});

test("мастер: неполные настройки будут исправлены, а не «уже подключена»", async () => {
  resetConnections({ programs: [halfCodex()] });
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  expect(await screen.findByText("настройки будут исправлены")).toBeInTheDocument();
});

test("по-английски причина стоит в самой фразе, без «Подробнее»", async () => {
  await changeLocale("en");
  try {
    await renderWithApp(<Refusal said="not_updated" reason="Claude Code keeps the old one." />);
    const said = "The plugin did not update: Claude Code keeps the old one.";
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  } finally {
    await changeLocale("ru");
  }
});

test("мастер: один «Принять» на все программы, затем итог; без доступа из облака шага нет", async () => {
  server.use(http.get("/api/v1/cloud-access", () => new HttpResponse(null, { status: 404 })));
  const user = userEvent.setup();
  const closed = vi.fn();
  await renderWithApp(<ConnectionWizard onClose={closed} />);
  expect(await screen.findByText("amemo нашёл эти программы. Подключить их к amemo?")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Принять" }));
  expect(await screen.findByText("Готово. Эти программы теперь работают с amemo.")).toBeInTheDocument();
  expect(screen.getByText("Перезапустите программу.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Готово" }));
  expect(closed).toHaveBeenCalled();
});

const cloudOff = {
  enabled: false,
  state: "off",
  address: null,
  connector_url: null,
  action_url: null,
  detail: null,
  grants: 0,
  window_until: null,
  one_button: true,
  own_address: false,
};

test("мастер: одна кнопка доступа облачным чатам — вход, затем готовый адрес и «Подключить чат»", async () => {
  let state: Record<string, unknown> = cloudOff;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = {
        ...cloudOff,
        enabled: true,
        state: "needs_sign_in",
        action_url: "https://login.tailscale.com/a/x",
      };
      return HttpResponse.json(state);
    }),
  );
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(await screen.findByText(/сторонний сервис Tailscale/, {}, { timeout: 4000 })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Принять" }));
  expect(
    await screen.findByText("Войдите в Tailscale в браузере. Потом вернитесь сюда."),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Войти" }));
  expect(opened).toHaveBeenCalledWith("https://login.tailscale.com/a/x", "_blank", "noopener,noreferrer");
  expect(await screen.findByRole("button", { name: "Скопировать ссылку" })).toBeInTheDocument();
  state = {
    ...cloudOff,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  expect(
    await screen.findByText("https://amemo.tail0.ts.net/mcp", {}, { timeout: 4000 }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Подключить чат/ })).toBeInTheDocument();
  // the summary says what changed: access for cloud chats is open, not «nothing was changed»
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(await screen.findByText(/Облачные чаты видят amemo. Закрыть/)).toBeInTheDocument();
  expect(screen.queryByText(/Ничего не изменено/)).toBeNull();
  opened.mockRestore();
}, 10_000);

test("мастер: Escape во время входа в Tailscale закрывает доступ — без адреса он не остаётся включённым", async () => {
  let state: Record<string, unknown> = cloudOff;
  let stopped = false;
  let closed = false;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = {
        ...cloudOff,
        enabled: true,
        state: "needs_sign_in",
        action_url: "https://login.tailscale.com/a/x",
      };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      state = cloudOff;
      return HttpResponse.json(state);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => (closed = true)} />);
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: "Принять" }));
  await screen.findByText("Войдите в Tailscale в браузере. Потом вернитесь сюда.");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(stopped).toBe(true));
  expect(closed).toBe(true);
});

test("мастер: адрес уже есть и проверяется из интернета — «Дальше» оставляет доступ открытым", async () => {
  let stopped = false;
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        ...cloudOff,
        enabled: true,
        state: "starting",
        address: "https://amemo.tail0.ts.net",
        connector_url: "https://amemo.tail0.ts.net/mcp",
        detail: "checking the address from the internet",
      }),
    ),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      return HttpResponse.json(cloudOff);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(await screen.findByText(/Проверяем адрес из интернета/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Дальше" }));
  expect(await screen.findByText(/Облачные чаты видят amemo. Закрыть/)).toBeInTheDocument();
  expect(stopped).toBe(false);
});

test("мастер с запомненным адресом: пока помощник стартует или просит войти, это не готовый адрес", async () => {
  const remembered = {
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  let state: Record<string, unknown> = { ...cloudOff, ...remembered };
  let stopped = false;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = { ...cloudOff, ...remembered, enabled: true, state: "starting" };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      state = { ...cloudOff, ...remembered };
      return HttpResponse.json(state);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: "Принять" }));
  // the helper starts on the old address: no «Дальше», the person can still skip
  expect(await screen.findByText("Получаем адрес…")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Дальше" })).toBeNull();
  state = {
    ...cloudOff,
    ...remembered,
    enabled: true,
    state: "needs_sign_in",
    action_url: "https://login.tailscale.com/a/x",
  };
  await screen.findByText("Войдите в Tailscale в браузере. Потом вернитесь сюда.", {}, { timeout: 4000 });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(stopped).toBe(true));
}, 10_000);

test("мастер: отказ помощника — доступ выключен, причина одной фразой, можно повторить", async () => {
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        ...cloudOff,
        detail: "this tailnet does not allow public addresses: its admin must turn on Funnel",
      }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(await screen.findByText(/запрещает публичные адреса/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Принять" })).toBeEnabled();
});

test("мастер: без помощника и без своего адреса шага облачных чатов нет", async () => {
  server.use(http.get("/api/v1/cloud-access", () => HttpResponse.json({ ...cloudOff, one_button: false })));
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(await screen.findByRole("button", { name: "Готово" })).toBeInTheDocument();
  expect(screen.queryByText(/Tailscale/)).toBeNull();
});

test("мастер со своим адресом не называет Tailscale", async () => {
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({ ...cloudOff, address: "https://amemo.example.org", own_address: true }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(await screen.findByText("Открыть доступ облачным чатам по вашему адресу?")).toBeInTheDocument();
  expect(screen.queryByText(/Tailscale/)).toBeNull();
});

test("мастер: текст шага облачных чатов объявляется, когда меняется", async () => {
  server.use(http.get("/api/v1/cloud-access", () => HttpResponse.json(cloudOff)));
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  const text = await screen.findByText(/^Открыть доступ облачным чатам через сторонний сервис Tailscale/);
  expect(text).toHaveAttribute("aria-live", "polite");
});

test("мастер сам открывается только человеку локального приложения и только когда служба просит", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  resetConnections({ wizard_due: true });
  await renderWithApp(<WithSession />);
  expect(await screen.findByRole("dialog", { name: "Подключение amemo" })).toBeInTheDocument();
});

test("без local мастер не открывается", async () => {
  resetConnections({ wizard_due: true });
  await renderWithApp(<WithSession />);
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("знаки, главное действие и список для мастера", () => {
  expect(markOf("claude-desktop")).toBe("claude");
  expect(markOf("codex")).toBe("openai");
  const row: ConnectionRow = {
    id: "x",
    name: "X",
    kind: "agent",
    installed: true,
    state: "not_connected",
    way: null,
    problems: [],
    detail: null,
    plugin_version: null,
    plugin_api: null,
    amemo_version: "1",
    last_seen: null,
    actions: ["connect", "check"],
    reason: null,
    conflict: null,
    paste: null,
    write: null,
  };
  expect(mainAction({ ...row, actions: ["connect", "check"] })).toBe("connect");
  expect(mainAction({ ...row, actions: ["check", "fix"] })).toBe("fix");
  expect(toConnect([row, { ...row, id: "y", installed: false }]).map((r) => r.id)).toEqual(["x"]);
});

test("нечего подключать — кнопки «Подключить всё» нет", async () => {
  resetConnections({ programs: [] });
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Программ нет")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Подключить всё" })).toBeNull();
});

test("первое знакомство предлагает профиль отдельно и сохраняет только явное согласие", async () => {
  const user = userEvent.setup();
  resetConnections({ wizard_due: true, programs: [] });
  const calls: unknown[] = [];
  let consent = { profile: false, epoch: 0 };
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/catalyst/consent", () => HttpResponse.json(consent)),
    http.put("/api/v1/catalyst/memory", async ({ request }) => {
      calls.push(await request.json());
      consent = { profile: true, epoch: 1 };
      return HttpResponse.json(consent);
    }),
  );
  await renderWithApp(<WithSession />);
  const button = await screen.findByRole("switch", { name: "Цифровой портрет" });
  expect(button).not.toBeChecked();
  expect(calls).toEqual([]);
  await user.click(button);
  await waitFor(() => expect(calls).toEqual([{ profile: true, epoch: 0 }]));
});

test("мастер не открывается, когда шагов нет, и отмечается как увиденный", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  resetConnections({ wizard_due: true, programs: [] });
  let marked = false;
  server.use(
    http.post("/api/v1/connections/wizard", () => {
      marked = true;
      return HttpResponse.json({ wizard_due: false });
    }),
  );
  await renderWithApp(<WithSession />);
  await waitFor(() => expect(marked).toBe(true));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("без помощника и без своего адреса мастер сам не открывается и отмечается как увиденный", async () => {
  server.use(http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })));
  resetConnections({ wizard_due: true, programs: [] });
  let marked = false;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json({ ...cloudOff, one_button: false })),
    http.post("/api/v1/connections/wizard", () => {
      marked = true;
      return HttpResponse.json({ wizard_due: false });
    }),
  );
  await renderWithApp(<WithSession />);
  await waitFor(() => expect(marked).toBe(true));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("своё описание amemo заменяется только по «Исправить» строки после показа обоих текстов", async () => {
  const user = userEvent.setup();
  const bodies: unknown[] = [];
  const seen = async ({ request }: { request: Request }) => {
    if (request.url.endsWith("/connections/connect")) bodies.push(await request.clone().json());
  };
  server.events.on("request:start", seen);
  await renderWithApp(<ConnectionsSection />);
  await user.click(await screen.findByRole("button", { name: "Подключить всё" }));
  await waitFor(() => expect(bodies).toEqual([{ program: "all" }]));
  const list = screen.getByRole("list", { name: "Программы на этом компьютере" });
  const codex = within(list).getByText("Codex").closest("li") as HTMLElement;
  expect(within(codex).getByText(/два описания amemo/)).toBeInTheDocument();
  await user.click(within(codex).getByRole("button", { name: "Исправить" }));
  const dialog = await screen.findByRole("dialog", { name: "Заменить описание amemo в Codex?" });
  expect(within(dialog).getByText(/old/)).toBeInTheDocument();
  expect(bodies).toHaveLength(1);
  await user.click(within(dialog).getByRole("button", { name: "Заменить" }));
  await waitFor(() =>
    expect(bodies).toContainEqual({ program: "codex", replace: true, shown: "sha256:shown" }),
  );
  server.events.removeListener("request:start", seen);
});

test("amemo не запускается вместе с системой — одна фраза; не знаем — молчим", async () => {
  resetConnections({ autostart: false });
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Автозапуск выключен")).toBeInTheDocument();
});

test("мастер, открытый вручную, ждёт проверку доступа из облака: быстрое нажатие не пропускает шаг", async () => {
  let answer: (r: Response) => void = () => {};
  server.use(
    http.get(
      "/api/v1/cloud-access",
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    ),
  );
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  expect(await screen.findByRole("button", { name: "Пропустить" })).toBeDisabled();
  answer(
    new HttpResponse(
      JSON.stringify({
        enabled: false,
        state: "off",
        address: null,
        connector_url: null,
        action_url: null,
        detail: null,
        grants: 0,
        window_until: null,
        one_button: true,
        own_address: false,
      }),
      { headers: { "content-type": "text/plain" } },
    ) as unknown as Response,
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "Пропустить" })).toBeEnabled());
  await userEvent.setup().click(screen.getByRole("button", { name: "Пропустить" }));
  expect(
    await screen.findByText(/Открыть доступ облачным чатам через сторонний сервис Tailscale\?/),
  ).toBeInTheDocument();
});

test("сбой проверки доступа из облака не отмечает мастер увиденным", async () => {
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, local: true })),
    http.get("/api/v1/cloud-access", () => new HttpResponse("boom", { status: 500 })),
  );
  resetConnections({ wizard_due: true, programs: [] });
  let marked = false;
  server.use(
    http.post("/api/v1/connections/wizard", () => {
      marked = true;
      return HttpResponse.json({ wizard_due: false });
    }),
  );
  await renderWithApp(<WithSession />);
  await new Promise((r) => setTimeout(r, 300));
  expect(marked).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("мастер не называет подключённой программу, которой нужна запись вручную", async () => {
  server.use(http.get("/api/v1/cloud-access", () => new HttpResponse(null, { status: 404 })));
  const row: ConnectionRow = {
    id: "cursor",
    name: "Cursor",
    kind: "agent",
    installed: true,
    state: "not_connected",
    way: null,
    problems: [],
    detail: null,
    plugin_version: null,
    plugin_api: null,
    amemo_version: "1",
    last_seen: null,
    actions: ["connect"],
    reason: null,
    conflict: null,
    paste: null,
    write: null,
  };
  resetConnections({
    programs: [
      row,
      { ...row, id: "kimi", name: "Kimi Code", state: "manual_entry", actions: [], paste: "{}" },
    ],
  });
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  const kimi = (await screen.findByText("Kimi Code")).closest("li") as HTMLElement;
  expect(within(kimi).getByText("добавьте запись сами")).toBeInTheDocument();
  expect(within(kimi).queryByText("уже подключена")).toBeNull();
});

test("мастер: то, что подключит «Принять», идёт первым с пометкой; ничего не приглушено", async () => {
  server.use(http.get("/api/v1/cloud-access", () => new HttpResponse(null, { status: 404 })));
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  const list = await screen.findByRole("list", { name: "Программы на этом компьютере" });
  const items = within(list).getAllByRole("listitem");
  const first = items[0] as HTMLElement;
  expect(within(first).getByText("будет подключена")).toBeInTheDocument();
  expect(first).toHaveAttribute("data-will", "true");
  const code = items.find((li) => li.textContent?.includes("Claude Code")) as HTMLElement;
  expect(code).toHaveAttribute("data-will", "false");
  const order = items.map((li) => li.getAttribute("data-will"));
  expect(order).toEqual([...order].sort().reverse());
});

test("«Облачные чаты» — один блок в «Приложениях»: доступ и «Подключить чат» здесь", async () => {
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        enabled: true,
        state: "on",
        address: "https://amemo.example.ts.net",
        connector_url: "https://amemo.example.ts.net/mcp",
        action_url: null,
        detail: null,
        grants: 0,
        window_until: null,
        one_button: true,
        own_address: false,
      }),
    ),
  );
  await renderWithApp(<ConnectionsSection />);
  expect((await screen.findAllByText("Облачные чаты")).length).toBeGreaterThan(0);
  expect(await screen.findByRole("button", { name: /Подключить чат/ })).toBeInTheDocument();
});

test("строки облачных чатов следуют за доступом на открытом экране: открыли доступ — строки перечитаны", async () => {
  let state: Record<string, unknown> = {
    ...cloudOff,
    own_address: true,
    address: "https://amemo.example.net",
  };
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = { ...state, enabled: true, state: "on", connector_url: "https://amemo.example.net/mcp" };
      return HttpResponse.json(state);
    }),
  );
  let reads = 0;
  const count = ({ request }: { request: Request }) => {
    if (request.method === "GET" && new URL(request.url).pathname === "/api/v1/connections") reads += 1;
  };
  server.events.on("request:start", count);
  try {
    await renderWithApp(<ConnectionsSection />);
    const open = await screen.findByRole("switch", { name: "Открыть доступ" });
    await waitFor(() => expect(open).toBeEnabled());
    const before = reads;
    await userEvent.setup().click(open);
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  } finally {
    server.events.removeListener("request:start", count);
  }
});

test("мастер, адрес готов: «Подключить чат» объяснён до нажатия, после — до какого времени и куда придёт вход", async () => {
  let state: Record<string, unknown> = {
    ...cloudOff,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/window", () => {
      state = { ...state, window_until: new Date(Date.now() + 600_000).toISOString() };
      return HttpResponse.json(state);
    }),
  );
  let closed = false;
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <ConnectionWizard onClose={() => (closed = true)} />
      <SettingsTarget />
    </>,
  );
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: /Подключить чат/ }));
  expect(await screen.findByText(/Теперь начните вход в чате/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Открыть «Облачные чаты»" }));
  expect(closed).toBe(true);
  expect(screen.getByTestId("settings")).toHaveTextContent("connections/cloud");
  settingsWindow.close();
});

test("мастер, последний шаг: «Добавить в Claude» — страница, окно входа и «Облачные чаты»", async () => {
  const ready = {
    ...cloudOff,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  let waits = 0;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(ready)),
    http.post("/api/v1/cloud-access/window", () => {
      waits += 1;
      return HttpResponse.json({ ...ready, window_until: new Date(Date.now() + 600_000).toISOString() });
    }),
  );
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  let closed = false;
  const user = userEvent.setup();
  await renderWithApp(
    <>
      <ConnectionWizard onClose={() => (closed = true)} />
      <SettingsTarget />
    </>,
  );
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: "Дальше" }));
  await user.click(await screen.findByRole("button", { name: "Добавить в Claude" }));
  expect(opened).toHaveBeenCalledWith(
    claudeLink("https://amemo.tail0.ts.net/mcp"),
    "_blank",
    "noopener,noreferrer",
  );
  await waitFor(() => expect(closed).toBe(true));
  expect(waits).toBe(1);
  expect(screen.getByTestId("settings")).toHaveTextContent("connections/cloud");
  settingsWindow.close();
  opened.mockRestore();
});

test("мастер, последний шаг: браузер не открыл Claude — ссылка ждёт в «Облачных чатах»", async () => {
  let state: Record<string, unknown> = {
    ...cloudOff,
    enabled: true,
    state: "on",
    address: "https://amemo.tail0.ts.net",
    connector_url: "https://amemo.tail0.ts.net/mcp",
  };
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/window", () => {
      state = { ...state, window_until: new Date(Date.now() + 600_000).toISOString() };
      return HttpResponse.json(state);
    }),
  );
  const link = claudeLink("https://amemo.tail0.ts.net/mcp");
  const invoke = vi.fn().mockRejectedValue(new Error("no browser"));
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const user = userEvent.setup();
    await renderWithApp(<WizardThenSection />);
    await skipPrograms(user);
    await user.click(await screen.findByRole("button", { name: "Дальше" }));
    await user.click(await screen.findByRole("button", { name: "Добавить в Claude" }));
    expect(await screen.findByText(link)).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("open_link", { url: link });
    expect(await screen.findByRole("button", { name: "Скопировать ссылку" })).toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
    settingsWindow.close();
  }
});

test("мастер: «Пропустить» во время входа, начатого «Принять» в этом мастере, закрывает доступ", async () => {
  let state: Record<string, unknown> = cloudOff;
  let stopped = false;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = {
        ...cloudOff,
        enabled: true,
        state: "needs_sign_in",
        action_url: "https://login.tailscale.com/a/x",
      };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      state = cloudOff;
      return HttpResponse.json(state);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: "Принять" }));
  await screen.findByText("Войдите в Tailscale в браузере. Потом вернитесь сюда.");
  await user.click(screen.getByRole("button", { name: "Пропустить" }));
  await waitFor(() => expect(stopped).toBe(true));
});

for (const [name, over] of [
  ["адрес помощника ещё поднимается", { state: "starting", address: "https://amemo.tail0.ts.net" }],
  ["помощник просит войти снова", { state: "needs_sign_in", action_url: "https://login.tailscale.com/a/x" }],
  ["нужно разрешение", { state: "needs_approval", action_url: "https://login.tailscale.com/f/x" }],
] as const) {
  test(`мастер, доступ был открыт до него (${name}): Escape и «Дальше» его не закрывают`, async () => {
    let stopped = false;
    server.use(
      http.get("/api/v1/cloud-access", () => HttpResponse.json({ ...cloudOff, enabled: true, ...over })),
      http.post("/api/v1/cloud-access/stop", () => {
        stopped = true;
        return HttpResponse.json(cloudOff);
      }),
    );
    const user = userEvent.setup();
    const first = await renderWithApp(<ConnectionWizard onClose={() => {}} />);
    await skipPrograms(user);
    const onward = await screen.findByRole("button", { name: "Дальше" });
    expect(screen.queryByRole("button", { name: "Пропустить" })).toBeNull();
    await user.keyboard("{Escape}");
    await new Promise((r) => setTimeout(r, 100));
    expect(stopped).toBe(false);
    first.unmount();
    // «Дальше» keeps it too, and the summary does not say nothing changed while access is on
    await renderWithApp(<ConnectionWizard onClose={() => {}} />);
    await skipPrograms(user);
    await user.click(await screen.findByRole("button", { name: "Дальше" }));
    expect(await screen.findByText(/Облачные чаты видят amemo. Закрыть/)).toBeInTheDocument();
    expect(screen.queryByText(/Ничего не изменено/)).toBeNull();
    expect(stopped).toBe(false);
    expect(onward).toBeTruthy();
  });
}

test("мастер: человек разрешил в браузере — шаг идёт дальше сам, без нажатия в мастере", async () => {
  let state: Record<string, unknown> = {
    ...cloudOff,
    enabled: true,
    state: "needs_approval",
    action_url: "https://login.tailscale.com/f/x",
  };
  server.use(http.get("/api/v1/cloud-access", () => HttpResponse.json(state)));
  const user = userEvent.setup();
  // the browser covers the window: a hidden page asks nothing by default
  const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await renderWithApp(<ConnectionWizard onClose={() => {}} />);
    await skipPrograms(user);
    await screen.findByText("Подтвердите адрес в браузере. Потом вернитесь сюда.");
    state = { ...cloudOff, enabled: true, state: "starting" };
    expect(await screen.findByText("Получаем адрес…", {}, { timeout: 4000 })).toBeInTheDocument();
    // the person is back: asked at once, the next question of the timer is 2 seconds away
    seen.mockReturnValue("visible");
    state = {
      ...cloudOff,
      enabled: true,
      state: "on",
      address: "https://amemo.tail0.ts.net",
      connector_url: "https://amemo.tail0.ts.net/mcp",
    };
    fireEvent.focus(window);
    expect(await screen.findByText("https://amemo.tail0.ts.net/mcp")).toBeInTheDocument();
  } finally {
    seen.mockRestore();
  }
}, 10_000);

test("мастер: и ожидание, и ошибка названы словами, вместо вопроса об открытом доступе", async () => {
  const shown = (over: Record<string, unknown>) =>
    server.use(
      http.get("/api/v1/cloud-access", () => HttpResponse.json({ ...cloudOff, enabled: true, ...over })),
    );
  const policy = "https://login.tailscale.com/admin/acls";
  shown({
    state: "needs_approval",
    action_url: "https://login.tailscale.com/f/x",
    detail: "the permission has not reached this computer: the Tailscale policy may not cover it",
  });
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const user = userEvent.setup();
  const first = await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(
    await screen.findByText("Уже разрешили? Добавьте этот компьютер в правила Tailscale."),
  ).toBeInTheDocument();
  // the consent page may have nothing more to do: the policy page is there too
  expect(screen.getByRole("button", { name: "Подтвердить" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Правила" }));
  expect(opened).toHaveBeenCalledWith(policy, "_blank", "noopener,noreferrer");
  opened.mockRestore();
  first.unmount();
  shown({ state: "error", detail: "the public address stopped working: amemo is trying again" });
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  expect(
    await screen.findByText("Адрес перестал работать. amemo пробует вернуть его сам."),
  ).toBeInTheDocument();
  expect(screen.queryByText(/через сторонний сервис Tailscale/)).toBeNull();
});

test("мастер, доступ был включён, но не работал: «Принять» не делает его открытым этим мастером", async () => {
  let state: Record<string, unknown> = {
    ...cloudOff,
    enabled: true,
    state: "error",
    detail: "the cloud port 8768 is busy: free it and restart amemo",
  };
  let stopped = false;
  server.use(
    http.get("/api/v1/cloud-access", () => HttpResponse.json(state)),
    http.post("/api/v1/cloud-access/start", () => {
      state = {
        ...cloudOff,
        enabled: true,
        state: "needs_sign_in",
        action_url: "https://login.tailscale.com/a/x",
      };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      state = cloudOff;
      return HttpResponse.json(state);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  await user.click(await screen.findByRole("button", { name: "Принять" }));
  await screen.findByText("Войдите в Tailscale в браузере. Потом вернитесь сюда.");
  expect(screen.getByRole("button", { name: "Дальше" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await new Promise((r) => setTimeout(r, 100));
  expect(stopped).toBe(false);
});

test("мастер, доступ открыт и адрес готов: Escape его не закрывает", async () => {
  let stopped = false;
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        ...cloudOff,
        enabled: true,
        state: "on",
        address: "https://amemo.tail0.ts.net",
        connector_url: "https://amemo.tail0.ts.net/mcp",
      }),
    ),
    http.post("/api/v1/cloud-access/stop", () => {
      stopped = true;
      return HttpResponse.json(cloudOff);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<ConnectionWizard onClose={() => {}} />);
  await skipPrograms(user);
  await screen.findByRole("button", { name: "Дальше" });
  await user.keyboard("{Escape}");
  await new Promise((r) => setTimeout(r, 100));
  expect(stopped).toBe(false);
});

const chatRow = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: "chatgpt",
  name: "ChatGPT",
  kind: "cloud",
  installed: true,
  state: "not_connected",
  way: "address",
  problems: [],
  detail: null,
  plugin_version: null,
  plugin_api: null,
  amemo_version: "0.1.0.dev0",
  last_seen: null,
  actions: [],
  reason: null,
  conflict: null,
  paste: null,
  write: null,
  ...over,
});

/** A program of this computer whose plugin is older than amemo. */
const agentRow = (over: Partial<ConnectionRow>) =>
  chatRow({
    id: "claude-code",
    name: "Claude Code",
    kind: "agent",
    state: "old_version",
    plugin_version: "0.1.0a11",
    plugin_api: 1,
    ...over,
  });

/** Codex that calls amemo, but a part of amemo is missing in its settings. */
const halfCodex = () =>
  agentRow({
    id: "codex",
    name: "Codex",
    state: "never_called",
    way: "command",
    detail: "MCP, hooks (2); missing: AGENTS.md block — rerun amemo install codex",
    plugin_version: null,
    plugin_api: null,
    actions: ["fix", "check", "disconnect"],
  });

test("строка облачного чата при открытом доступе: «Доступ открыт»", async () => {
  resetConnections({ programs: [chatRow()] });
  server.use(http.get("/api/v1/cloud-access", () => new HttpResponse(null, { status: 404 })));
  await renderWithApp(<ConnectionsSection />);
  expect(await screen.findByText("Доступ открыт")).toBeInTheDocument();
  // the way «Адрес» is not printed: the address stands right above
  expect(screen.queryByText("Адрес")).toBeNull();
});

test("строки облачных чатов: что чат может; без доступа «Подключить чат» ведёт к кнопке блока", async () => {
  resetConnections({
    programs: [
      chatRow(),
      chatRow({ id: "claude-web", name: "Claude (claude.ai)", state: "connected", write: true }),
      chatRow({ id: "other", name: "Чат", state: "connected", write: false }),
    ],
  });
  server.use(
    http.get("/api/v1/cloud-access", () =>
      HttpResponse.json({
        ...cloudOff,
        enabled: true,
        state: "on",
        address: "https://amemo.tail0.ts.net",
        connector_url: "https://amemo.tail0.ts.net/mcp",
        grants: 2,
      }),
    ),
  );
  await renderWithApp(<ConnectionsSection />);
  const list = await screen.findByRole("list", { name: "Облачные чаты" });
  const row = (name: string) => within(list).getByText(name).closest("li") as HTMLElement;
  expect(within(row("Claude (claude.ai)")).getByText("Подключено: читает и пишет.")).toBeInTheDocument();
  expect(within(row("Чат")).getByText("Подключено: только читает.")).toBeInTheDocument();
  // only the chat without an access offers to connect it
  const go = within(list).getByRole("button", { name: "Подключить чат" });
  expect(row("ChatGPT")).toContainElement(go);
  await waitFor(() => expect(document.querySelector("[data-chat]")).toBeEnabled());
  await userEvent.setup().click(go);
  expect(document.activeElement).toHaveAttribute("data-chat", "chatgpt");
});

const kept = { state: "unavailable", way: null } as const;
for (const [name, was, cloud, now, before, after] of [
  [
    "доступ открыли, адреса ещё нет",
    chatRow({ ...kept, reason: "needs_cloud" }),
    { state: "starting" },
    chatRow({ ...kept, reason: "address_wait" }),
    "Нужен доступ из облака.",
    "Адрес ещё не готов.",
  ],
  [
    "адрес стал готов",
    chatRow({ ...kept, reason: "address_wait" }),
    { state: "on" },
    chatRow(),
    "Адрес ещё не готов.",
    "Доступ открыт",
  ],
  [
    "чат подключили",
    chatRow(),
    { state: "on", grants: 1 },
    chatRow({ state: "connected", write: true }),
    "Доступ открыт",
    "Подключено: читает и пишет.",
  ],
] as const) {
  test(`строки, прочитанные до перемены доступа, перечитываются: ${name}`, async () => {
    let row: ConnectionRow = was;
    server.use(
      http.get("/api/v1/connections", () => {
        const programs = [row];
        row = now;
        return HttpResponse.json({
          amemo_version: "0.1.0.dev0",
          plugin_api: 2,
          min_plugin_api: 2,
          wizard_due: false,
          autostart: null,
          checked_at: "2026-12-15T10:00:00+03:00",
          programs,
          families: [],
          connect_all: [],
        });
      }),
      http.get("/api/v1/cloud-access", async () => {
        await delay(150); // the rows are here first
        return HttpResponse.json({ ...cloudOff, enabled: true, ...cloud });
      }),
    );
    await renderWithApp(<ConnectionsSection />);
    expect(await screen.findByText(before)).toBeInTheDocument();
    expect(await screen.findByText(after)).toBeInTheDocument();
  });
}

test("итог мастера по-английски не обещает, что чаты уже подключаются: адрес может ещё проверяться", () => {
  expect(en.connections.wizard.done_cloud).toBe("Cloud chats reach amemo. Close the access in Apps.");
});
