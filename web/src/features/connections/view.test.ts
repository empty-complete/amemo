// One state, one word, one button: what a row says of its place.
import { i18n } from "../../app/i18n";
import type { Place } from "./connections";
import { type Around, dayWord, viewOf } from "./view";
import { visit } from "./visit";
import { wholeAddress } from "./windows";
import "./i18n/load";

afterEach(() => visit.reset());

const place = (over: Partial<Place>): Place => ({
  id: "claude-code",
  program: "claude-code",
  kind: "local",
  name: "Claude Code",
  state: "not_connected",
  where: null,
  outside: false,
  does: "settings",
  action: null,
  menu: [],
  reason: null,
  detail: null,
  last_seen: null,
  write: null,
  grants: [],
  conflict: null,
  step: null,
  note: null,
  ...over,
});
const NOW = Date.parse("2026-12-29T14:00:00");
const nobody = { asking: new Set<string>(), moved: new Set<string>(), now: NOW, lang: "ru" };
const view = (over: Partial<Place>, around: Partial<Around> = {}) =>
  viewOf(i18n.t, place(over), { ...nobody, visit: visit.now(), ...around });
const word = (over: Partial<Place>, around?: Partial<Around>) => view(over, around).button?.word;

test("a second Claude is spoken of before the press, not after it", () => {
  const claude = { id: "claude-desktop", program: "claude-desktop", note: "account_copy" } as const;
  const before = view({ ...claude, action: "connect" });
  expect(before.info).toContain("Подключений станет два.");
  expect(before).toMatchObject({ tone: "warning", button: { word: "Подключить", deed: "connect" } });
  const after = view({ ...claude, state: "connected", menu: ["crystals"] });
  expect(after.info).toContain("Claude подключён дважды.");
  expect(after).toMatchObject({ ok: true, tone: "warning", menu: ["crystals"] });
});

test("an old plugin: a button only where a press brings the new one", () => {
  const account = view({ state: "failed", reason: "old_plugin", menu: ["crystals"] });
  expect(account).toMatchObject({ state: "Нужно обновить", menu: ["crystals"] });
  expect(account.button).toBeUndefined();
  expect(account.info).toContain("Customize → Plugins.");
  expect(word({ state: "connected", reason: "old_plugin", action: "repair" })).toBe("Обновить");
});

test("what did not come to a connection is said in this visit only, unless its command was taken", () => {
  const failure = { state: "failed", action: "retry", reason: "no_write" } as const;
  expect(view(failure)).toMatchObject({ button: { word: "Подключить" }, loose: true });
  expect(view(failure).fault).toBeUndefined();
  visit.press(["claude-code"]);
  expect(view(failure)).toMatchObject({ fault: "Не подключилось", button: { word: "Повторить" } });
  expect(view(failure).why).toContain("Закройте Claude Code и повторите.");
  visit.leave();
  expect(word(failure)).toBe("Подключить");

  const step = { kind: "command", text: "claude mcp add amemo", file: null } as const;
  const inside = { kind: "wsl", where: "work", state: "step", reason: "timeout", step } as const;
  visit.press(["claude-code"]);
  expect(view(inside)).toMatchObject({ state: "Нужен один шаг", button: { word: "Показать", deed: "step" } });
  expect(view(inside).info).toBe("Не ответил вовремя.\nПоможет одна команда\nв его терминале.");
  visit.leave();
  expect(word(inside)).toBe("Подключить");
  visit.take("claude-code");
  visit.leave();
  expect(word(inside)).toBe("Показать");
});

const SITE = { id: "claude-web", program: "claude-web", kind: "site", outside: true } as const;

test("a site: waited for until a time, then in vain; who asks already has no button here", () => {
  visit.wait("claude-web", NOW + 60_000);
  expect(view(SITE)).toMatchObject({ state: "Ждём Claude до 14:01", button: { word: "Показать" } });
  expect(view(SITE, { now: NOW + 60_000 })).toMatchObject({
    fault: "Claude не подключился",
    button: { word: "Повторить" },
    menu: ["remove"],
  });
  const asks = view(SITE, { asking: new Set(["claude-web"]) });
  expect(asks).toEqual({ state: "Просит доступ", menu: [] });
});

test.each([
  ["address_closed", "not_connected", { state: "Адрес закрыт", button: { word: "Открыть" } }],
  ["address_down", "failed", { fault: "Адрес не отвечает" }],
  [
    "address_changed",
    "failed",
    {
      state: "Адрес сменился",
      info: "Вставьте новый адрес MCP\nв Claude Cloud.",
      tone: "warning",
      button: { word: "Подключить", deed: "site" },
    },
  ],
  [null, "waiting", { state: "Ждём, когда подключится" }],
] as const)("a site that was let in, the address is %s", (reason, state, said) => {
  const seen = view({ ...SITE, grants: ["a"], reason, state });
  expect(seen).toMatchObject(said);
  // nothing is lost with an access nobody has used: it goes without a question
  expect(seen.menu).toEqual(state === "waiting" ? ["crystals", "remove"] : ["crystals", "off"]);
});

test("a key whose app has the earlier address says so until it has come by the new one", () => {
  const own = { id: "key:a", program: null, kind: "key", name: "Zed", state: "connected" } as const;
  const key = { ...own, grants: ["a"] };
  expect(view(key)).toMatchObject({ state: "Подключено", ok: true });
  const moved = view(key, { moved: new Set(["key:a"]) });
  expect(moved).toMatchObject({ state: "Адрес сменился", info: "Вставьте новый адрес MCP\nв Zed." });
  expect(moved.ok).toBeUndefined();
  expect(moved.button).toMatchObject({ word: "Подключить", deed: "address" });
  expect(view({ ...key, reason: "address_changed" }).button).toEqual(moved.button);
});

test("the day of the last call: today and yesterday by a word", () => {
  const day = (at: string) => dayWord(at, "ru", NOW);
  expect(["2026-12-29T00:10:00", "2026-12-28T23:50:00"].map(day)).toEqual(["сегодня", "вчера"]);
  expect(day("2026-12-12T10:00:00")).toMatch(/^12 декабря/);
});

test.each([
  ["amemo.example.org", "https://amemo.example.org"],
  [" https://Amemo.example.org:8443/ ", "https://amemo.example.org:8443"],
  ["http://amemo.example.org", null],
  ["https://amemo.example.org/mcp", "https://amemo.example.org"],
  ["amemo.example.org:8443/mcp", "https://amemo.example.org:8443"],
  ["https://amemo.example.org/other/mcp", null],
  ["https://amemo.example.org/mcp?token=yes", null],
  ["https://anna@amemo.example.org", null],
  ["amemo", null],
  ["", null],
] as const)("an address of one's own, «%s»", (typed, whole) => expect(wholeAddress(typed)).toBe(whole));
