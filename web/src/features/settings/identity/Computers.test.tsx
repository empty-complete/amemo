// «Компьютеры» (net-6): the rows, letting a computer in, closing access and replacing an exposed key.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { vi } from "vitest";
import { i18n } from "../../../app/i18n";
import { db } from "../../../mocks/db";
import session from "../../../mocks/fixtures/session.json";
import { keyMock, refused, SAMPLE_IDS } from "../../../mocks/keys";
import { server } from "../../../mocks/node";
import { holdLeaving } from "../../../test/leaving";
import { renderWithApp } from "../../../test/render";
import { SettingsView } from "../SettingsView";
import { IDENTITY } from "./api";

const KEY = (c: string) => c.repeat(42) + "A";
const CODE = "K7QF-2M9T-XW4H-8RPA-CD3N";
const waiting = "Кухня: сервер не подтвердил закрытие доступа. Нажмите «Повторить» в «Компьютерах».";
const code = (c: string) => Array.from({ length: 5 }, () => c.repeat(4)).join("-");
const rows = () => [
  {
    key: KEY("a"),
    shown: code("A"),
    label: "Рабочий",
    this: true,
    since: "2026-12-24T10:00:00Z",
    state: "this",
    waiting: [],
  },
  {
    key: KEY("b"),
    shown: code("B"),
    label: "Ноутбук",
    this: false,
    since: "2026-12-03T10:00:00Z",
    state: "other",
    waiting: [],
  },
  {
    key: KEY("c"),
    shown: CODE,
    label: "Планшет",
    this: false,
    since: "2026-12-05T10:00:00Z",
    state: "ask",
    waiting: [],
  },
  {
    key: KEY("d"),
    shown: code("D"),
    label: "Старый",
    this: false,
    since: "2026-11-01T10:00:00Z",
    state: "revoked",
    revoked: "2026-12-20T10:00:00Z",
    waiting: [],
  },
  {
    key: KEY("e"),
    shown: code("E"),
    label: "Дача",
    this: false,
    since: "2026-11-02T10:00:00Z",
    state: "closed",
    waiting: ["Кухня"],
  },
];

type Rows = typeof keyMock.computers;

async function profile(state: "open" | "locked" = "open", change: (all: Rows) => Rows = (all) => all) {
  Object.assign(db.key, {
    state,
    id: SAMPLE_IDS.made,
    saved: state === "locked" ? "2026-12-24T10:02:00Z" : null,
  });
  keyMock.computers = change(rows());
  server.use(
    http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true, person: db.person })),
  );
  const { client } = await renderWithApp(<SettingsView />);
  const region = screen.getByRole("region", { name: "Профиль" });
  const ul = await within(region).findByRole("list", { name: "Компьютеры" });
  const refresh = () => act(async () => client.invalidateQueries({ queryKey: IDENTITY }));
  return { ul, client, refresh };
}

async function list(...args: Parameters<typeof profile>) {
  return (await profile(...args)).ul;
}

afterEach(() => keyMock.reset());

test("the computer rows include the full code in a single question", async () => {
  const ul = await list();
  const items = within(ul).getAllByRole("listitem");
  expect(items[0]).toHaveTextContent(/Этот компьютер.*с 24 декабря.*Вы здесь/);
  expect(within(items[0] as HTMLElement).queryByRole("button")).not.toBeInTheDocument();
  expect(items[1]).toHaveTextContent(/Ноутбук.*с 3 декабря/);
  expect(within(items[1] as HTMLElement).getByRole("button", { name: "Отозвать" })).toBeInTheDocument();
  // the name is chosen on that computer: the code is what a person compares
  expect(items[2]).toHaveTextContent(`Впустить «Планшет» с кодом ${CODE}?`);
  expect(items[2]?.querySelector("code")).toHaveTextContent(CODE);
  const pair = items[2]?.querySelectorAll(".settings__ctl > button");
  expect(pair?.[0]).toHaveAccessibleName("Нет");
  expect(pair?.[1]).toHaveAccessibleName("Впустить");
  expect(items[3]).toHaveTextContent(/Старый.*отозван 20 декабря/);
  expect(items[4]).toHaveTextContent(/Дача.*Закрытие доступа не подтверждено: Кухня/);
  expect(items[4]).not.toHaveTextContent("Доступ закрыт");
  expect(items[4]?.querySelector(".setitem__more")).toBeNull();
});

test("a computer name cannot end the quote or supply the code in the row or password window", async () => {
  const user = userEvent.setup();
  const label = `Планшет»\nс кодом "K7Q-4MX" ${"Я".repeat(80)}`;
  const ul = await list("locked", (all) => all.map((c) => (c.state === "ask" ? { ...c, label } : c)));
  const allow = within(ul).getByRole("button", { name: "Впустить" });
  const row = allow.closest("li");
  await user.click(allow);
  const dialog = await screen.findByRole("dialog", { name: /Впустить «Планшет/ });
  for (const place of [row, within(dialog).getByRole("heading")]) {
    expect(place).toHaveTextContent(/Впустить «Планшет с кодом K7Q-4MX Я+…» с кодом/);
    expect(place?.textContent).not.toMatch(/[\n"]|Я{40}/);
    expect(place?.querySelectorAll("code")).toHaveLength(1);
    expect(place?.querySelector("code")?.textContent).toBe(CODE);
  }
});

test("a confirmed retry leaves only the instruction for a detached crystal", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/identity/computers/:key/revoke", async ({ request, params }) => {
      sent.push({ key: params.key, body: await request.json() });
      keyMock.computers = keyMock.computers.map((c) => (c.key === params.key ? { ...c, waiting: [] } : c));
      return HttpResponse.json({
        crystals: [
          { crystal: "c2", name: "Кухня", state: "closed" },
          { crystal: "c3", name: "Склад", state: "unknown" },
        ],
        signed: false,
        after: "key_was_open",
      });
    }),
  );
  const ul = await list("locked");
  const row = within(ul).getAllByRole("listitem")[4] as HTMLElement;
  expect(within(ul).getAllByRole("button", { name: "Повторить" })).toHaveLength(1);
  await user.click(within(row).getByRole("button", { name: "Повторить" }));
  await vi.waitFor(() => expect(row).not.toHaveTextContent("не подтверждено"));
  expect(within(ul).queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  expect(await screen.findByText("Склад: закройте доступ на его сервере")).toBeInTheDocument();
  // the password is not asked: nothing but the window goes
  expect(sent).toEqual([{ key: KEY("e"), body: { window: expect.any(String) } }]);
});

test("an unknown result keeps the server instruction and the retry until confirmation", async () => {
  const user = userEvent.setup();
  let attempts = 0;
  server.use(
    http.post("*/api/v1/identity/computers/:key/revoke", ({ params }) => {
      attempts += 1;
      const confirmed = attempts === 2;
      const pending = confirmed ? [] : ["Кухня", "Склад"];
      keyMock.computers = keyMock.computers.map((c) =>
        c.key === params.key ? { ...c, waiting: pending } : c,
      );
      return HttpResponse.json({
        crystals: [
          { crystal: "c2", name: "Кухня", state: confirmed ? "closed" : "unknown" },
          { crystal: "c3", name: "Склад", state: confirmed ? "closed" : "waiting" },
        ],
        signed: false,
        after: "simple_password",
      });
    }),
  );
  const ul = await list("locked");
  const row = within(ul).getByText("Дача").closest("li") as HTMLElement;
  const retry = () => within(row).getByRole("button", { name: "Повторить" });
  const instruction = "Кухня: закройте доступ на его сервере";
  await user.click(retry());
  await vi.waitFor(() => expect(row).toHaveTextContent("Закрытие доступа не подтверждено: Кухня, Склад"));
  expect(screen.getByText(instruction)).toBeVisible();
  expect(row).not.toHaveTextContent("Доступ закрыт");
  expect(retry()).toBeEnabled();
  await user.click(retry());
  await vi.waitFor(() => expect(row).toHaveTextContent("Доступ закрыт"));
  expect(within(row).queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  expect(screen.queryByText(instruction)).not.toBeInTheDocument();
  expect(attempts).toBe(2);
});

test("background confirmation keeps detached advice and errors from another computer", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/identity/computers/:key/revoke", ({ params }) => {
      sent.push(params.key);
      if (params.key === KEY("d")) return refused(503, "paused");
      // Склад was detached since the profile opened. Both instructions arrive in the same response.
      keyMock.computers = keyMock.computers.map((c) =>
        c.key === params.key ? { ...c, waiting: ["Кухня"] } : c,
      );
      return HttpResponse.json({
        crystals: [
          { crystal: "c2", name: "Кухня", state: "unknown" },
          { crystal: "c3", name: "Склад", state: "unknown" },
        ],
        signed: false,
        after: "simple_password",
      });
    }),
  );
  const { ul, refresh } = await profile("locked", (all) =>
    all.map((c) => {
      if (c.key === KEY("d")) return { ...c, waiting: ["Парк"] };
      return c.key === KEY("e") ? { ...c, waiting: ["Кухня", "Склад"] } : c;
    }),
  );
  const row = within(ul).getByText("Дача").closest("li") as HTMLElement;
  const other = within(ul).getByText("Старый").closest("li") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: "Повторить" }));
  await vi.waitFor(() => expect(row).not.toHaveTextContent("Склад"));
  expect(row).toHaveTextContent("Закрытие доступа не подтверждено: Кухня");
  expect(screen.getByText(/Кухня: закройте доступ/)).toHaveTextContent("Склад: закройте доступ");
  await user.click(within(other).getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Подождите минуту")).toBeVisible();
  expect(screen.getByText(/Кухня: закройте доступ/)).toBeVisible();

  keyMock.computers = keyMock.computers.map((c) => (c.key === KEY("e") ? { ...c, waiting: [] } : c));
  await refresh();
  await vi.waitFor(() => expect(row).toHaveTextContent("Доступ закрыт"));
  expect(row).toBeInTheDocument();
  expect(within(row).queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Кухня: закройте доступ/)).not.toBeInTheDocument();
  expect(screen.getByText("Склад: закройте доступ на его сервере")).toBeVisible();
  expect(screen.getByText("Подождите минуту")).toBeVisible();
  expect(other).toHaveTextContent("Закрытие доступа не подтверждено: Парк");
  expect(sent).toEqual([KEY("e"), KEY("d")]);
});

test("signed revocation tracks servers through a change of id and language", async () => {
  const user = userEvent.setup();
  let attempts = 0;
  server.use(
    http.post("*/api/v1/identity/computers/:key/revoke", () => {
      attempts += 1;
      return HttpResponse.json({
        crystals: [
          { crystal: "c2", name: "Кухня", state: "unknown" },
          { crystal: "c3", name: "Склад", state: "unknown" },
        ],
        signed: true,
        after: "key_was_open",
      });
    }),
  );
  const pending = (waiting: string[]) => rows().map((c) => (c.key === KEY("d") ? { ...c, waiting } : c));
  const { ul, client, refresh } = await profile("open", () => pending(["Кухня", "Склад"]));
  const row = within(ul).getByText("Старый").closest("li") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText(/Кухня: закройте доступ/)).toHaveTextContent("Склад: закройте доступ");
  // The first GET after the POST is identical to the one before. A different id has its own row.
  await vi.waitFor(() => expect(client.isFetching({ queryKey: IDENTITY })).toBe(0));
  db.key.id = SAMPLE_IDS.renewed;
  keyMock.computers = pending([]);
  await refresh();
  await vi.waitFor(() => expect(row).not.toHaveTextContent("не подтверждено"));
  expect(screen.queryByText(/закройте доступ на его сервере/)).not.toBeInTheDocument();

  db.key.id = SAMPLE_IDS.made;
  keyMock.computers = pending(["Склад"]);
  await refresh();
  await vi.waitFor(() => expect(row).toHaveTextContent("Закрытие доступа не подтверждено: Склад"));
  expect(row).toHaveTextContent("отозван 20 декабря");
  expect(screen.getByText("Склад: закройте доступ на его сервере")).toBeVisible();
  expect(screen.queryByText(/Кухня: закройте доступ/)).not.toBeInTheDocument();
  try {
    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByText("Склад: close access on its server")).toBeVisible();
    expect(row).toHaveTextContent("Access revocation unconfirmed: Склад");
    expect(within(row).getByRole("button", { name: "Try again" })).toBeEnabled();
    keyMock.computers = pending([]);
    await refresh();
    await vi.waitFor(() => expect(row).not.toHaveTextContent("unconfirmed"));
    expect(row).toBeInTheDocument();
    expect(row).toHaveTextContent("revoked December 20");
    expect(screen.queryByText(/close access on its server/)).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(attempts).toBe(1);
  } finally {
    await act(async () => {
      await i18n.changeLanguage("ru");
    });
  }
});

test("the second computer waits for the first one: «этот · ждёт: Ноутбук»", async () => {
  const ul = await list("open", (all) => all.map((c) => (c.this ? { ...c, waits_for: "Ноутбук" } : c)));
  expect(within(ul).getAllByRole("listitem")[0]).toHaveTextContent("Рабочий · этот · ждёт: Ноутбук");
});

test("«Впустить» signs the computer with the shown code", async () => {
  const user = userEvent.setup();
  const ul = await list();
  await user.click(within(ul).getByRole("button", { name: "Впустить" }));
  await screen.findByText(/с 5 декабря/);
  expect(keyMock.sent).toEqual([{ path: `mine/${KEY("c")}`, body: expect.objectContaining({ yes: true }) }]);
});

test("«Впустить» with a saved key asks for the password and sends it as the opener (keys-5)", async () => {
  const user = userEvent.setup();
  const ul = await list("locked");
  await user.click(within(ul).getByRole("button", { name: "Впустить" }));
  const dialog = await screen.findByRole("dialog", { name: /Впустить «Планшет» с кодом/ });
  expect(within(dialog).getByRole("heading")).toHaveTextContent(`Впустить «Планшет» с кодом ${CODE}?`);
  const password = within(dialog).getByLabelText("Пароль");
  expect(password).toHaveAccessibleName("Пароль");
  expect(dialog.querySelector("label button")).toBeNull();
  await user.type(password, "липа-Кедр-47-ольха");
  await user.click(within(dialog).getByRole("button", { name: "Впустить" }));
  await screen.findByText(/с 5 декабря/);
  expect(keyMock.sent[0]?.body.opener).toEqual({ password: "липа-Кедр-47-ольха" });
});

test("a plain browser meets 403 door: «Код» is asked once and the request is sent again with it (keys-4)", async () => {
  const user = userEvent.setup();
  const doors: (string | null)[] = [];
  server.use(
    http.post("*/api/v1/identity/window", ({ request }) => {
      const door = request.headers.get("X-Amemo-Door");
      doors.push(door);
      if (door !== "the-code")
        return HttpResponse.json(
          { type: "about:blank", title: "door", status: 403, code: "door" },
          { status: 403, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({ window: "w-door" });
    }),
    http.post("*/api/v1/identity/computers/:key/mine", () => HttpResponse.json({ vouched: true })),
  );
  const ul = await list();
  await user.click(within(ul).getByRole("button", { name: "Впустить" }));
  const dialog = await screen.findByRole("dialog", { name: "Код из терминала" });
  expect(within(dialog).getByText("Выполните в терминале")).toBeVisible();
  expect(within(dialog).queryByText("Код")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Скопировать" }));
  expect(await navigator.clipboard.readText()).toBe("amemo identity");
  await user.type(within(dialog).getByRole("textbox", { name: "Код" }), "the-code");
  await user.click(within(dialog).getByRole("button", { name: "Дальше" }));
  await vi.waitFor(() => expect(doors).toEqual([null, "the-code"]));
  sessionStorage.clear();
});

test("revoking with a password keeps only the places still open until Done", async () => {
  const user = userEvent.setup();
  const ul = await list("locked");
  await user.click(within(ul).getByRole("button", { name: "Отозвать" }));
  const dialog = await screen.findByRole("dialog", { name: "Отозвать «Ноутбук»?" });
  const request = "Попросим все подключённые серверы закрыть доступ этому компьютеру.";
  expect(within(dialog).getByText(request)).toBeVisible();
  const password = within(dialog).getByLabelText("Пароль");
  expect(password).toHaveAccessibleName("Пароль");
  expect(dialog.querySelector("label button")).toBeNull();
  await user.type(password, "липа-Кедр-47-ольха");
  const revoke = within(dialog).getByRole("button", { name: "Отозвать" });
  expect(revoke).toHaveClass("button--danger");
  await user.click(revoke);
  const result = await screen.findByRole("dialog", { name: "Ноутбук отозван" });
  expect(within(result).getByText(waiting)).toBeVisible();
  expect(result).not.toHaveTextContent("Лаборатория");
  await user.keyboard("{Escape}");
  expect(result).toBeVisible();
  await user.click(within(result).getByRole("button", { name: "Готово" }));
  expect(keyMock.sent[0]?.body.opener).toEqual({ password: "липа-Кедр-47-ольха" });
});

test("unknown needs manual closure and waiting has a retry in Computers", async () => {
  const user = userEvent.setup();
  server.use(
    http.post("*/api/v1/identity/computers/:key/revoke", ({ params }) => {
      const pending = { state: "revoked", revoked: "2026-12-20T10:00:00Z", waiting: ["Кухня", "Склад"] };
      keyMock.computers = keyMock.computers.map((c) => (c.key === params.key ? { ...c, ...pending } : c));
      return HttpResponse.json({
        crystals: [
          { crystal: "c2", name: "Кухня", state: "waiting" },
          { crystal: "c3", name: "Склад", state: "unknown" },
        ],
        signed: true,
        after: "key_was_open",
      });
    }),
  );
  const ul = await list();
  await user.click(within(ul).getByRole("button", { name: "Отозвать" }));
  const dialog = await screen.findByRole("dialog", { name: "Отозвать «Ноутбук»?" });
  await user.click(within(dialog).getByRole("button", { name: "Отозвать" }));
  const result = await screen.findByRole("dialog", { name: "Ноутбук отозван" });
  expect(within(result).getByText(waiting)).toBeVisible();
  expect(within(result).getByText("Склад: закройте доступ на его сервере")).toBeVisible();
  await user.click(within(result).getByRole("button", { name: "Готово" }));
  const pending = await within(ul).findByText(
    /отозван 20 декабря.*Закрытие доступа не подтверждено: Кухня, Склад/,
  );
  const row = pending.closest("li") as HTMLElement;
  expect(within(row).getByRole("button", { name: "Повторить" })).toBeVisible();
});

test("«Новый ключ» after revoking an exposed key opens with «Прежний ключ украден» ticked", async () => {
  keyMock.after = "key_was_open";
  const user = userEvent.setup();
  const ul = await list("open");
  await user.click(within(ul).getByRole("button", { name: "Отозвать" }));
  let dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector("input[type=password]")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Отозвать" }));
  dialog = await screen.findByRole("dialog", { name: "Ноутбук отозван" });
  expect(within(dialog).getByText("Ключ был открыт")).toBeInTheDocument();
  const leave = holdLeaving();
  await user.click(within(dialog).getByRole("button", { name: "Новый ключ" }));
  dialog = await screen.findByRole("dialog", { name: "Новый ключ" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(within(dialog).getByRole("checkbox", { name: "Прежний ключ украден" })).toBeChecked();
  await user.click(within(dialog).getByRole("button", { name: "Новый ключ" }));
  await screen.findByText(/раньше:/);
  expect(dialog.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  expect(dialog).not.toBeInTheDocument();
  const result = await screen.findByRole("dialog", { name: "Ноутбук отозван" });
  expect(within(result).getByText(waiting)).toBeVisible();
  expect(within(result).queryByRole("button", { name: "Новый ключ" })).toBeNull();
  await user.click(within(result).getByRole("button", { name: "Готово" }));
  expect(keyMock.sent.at(-1)).toEqual({ path: "new", body: expect.objectContaining({ stolen: true }) });
});
