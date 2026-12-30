import { i18n } from "../../app/i18n";
import { sampleHelper } from "../../mocks/catalystTeam";
import { catalystUsage } from "../../mocks/catalystUsage";
import { samplePasses } from "../../mocks/handlers-linking";
import { siteOf, siteText } from "./sites";
import { barsOf, moneyText, partOf, partText, spentRows, weekText } from "./spent";
import type { Pass } from "./state";
import { chosenOf, helpersOf, newHelper, works } from "./team";
import { brought, momentText, outcome, passLine, resetText, tokensText, untilDay } from "./words";
import "./i18n/load";

const t = i18n.getFixedT("ru");
/** The words as they are read: a space that does not break is a space. */
const plain = (words: string | null) => words?.replaceAll("\u00a0", " ");
/** A Tuesday at noon, days and hours later. */
const at = (days: number, hour = 12, minute = 0) => new Date(2026, 11, 29 + days, hour, minute).toISOString();

beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 29, 12), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

test("tokens, parts and money are short numbers", () => {
  const tokens = [1, 640, 84_200, 999_600, 1_840_000, 12_400_000].map((n) => plain(tokensText(t, "ru", n)));
  expect(tokens).toEqual([
    "1 токен",
    "640 токенов",
    "84 тыс. токенов",
    "1 млн токенов",
    "1,8 млн токенов",
    "12 млн токенов",
  ]);
  expect([0, 0.4, 39.6].map((n) => plain(partOf(n)))).toEqual(["0 %", "< 1 %", "40 %"]);
  expect([2_400_000, 5_000_000].map((n) => moneyText("ru", n))).toEqual(["$2,40", "$5"]);
});

test.each([
  [1, "1 token", "1 token"],
  [999, "999 tokens", "999 tokens"],
  [1_000, "1K tokens", "1K tokens"],
  [1_500, "1K tokens", "2K tokens"],
  [999_499, "999K tokens", "999K tokens"],
  [999_500, "999K tokens", "1M tokens"],
  [999_600, "999K tokens", "1M tokens"],
  [999_999, "999K tokens", "1M tokens"],
  [1_000_000, "1M tokens", "1M tokens"],
  [1_850_000, "1.8M tokens", "1.9M tokens"],
  [9_950_000, "9.9M tokens", "10M tokens"],
  [9_999_999, "9.9M tokens", "10M tokens"],
  [10_000_000, "10M tokens", "10M tokens"],
  [10_999_999, "10M tokens", "11M tokens"],
] as const)("partial and full token totals in the log and week: %i", (tokens, low, full) => {
  const en = i18n.getFixedT("en");
  const pass = samplePasses()[3] as Pass;
  const spent = catalystUsage();
  for (const partial of [true, false]) {
    const amount = partial ? `≥ ${low}` : full;
    expect(
      plain(passLine(en, "en", { ...pass, tokens, partial }))
        ?.split(" · ")
        .at(-1),
    ).toBe(amount);
    expect(plain(weekText(en, "en", { ...spent, tokens, partial }))).toBe(`${amount} this week`);
  }
});

test.each([
  [1, "$0.000001", "$0.00"],
  [6_000, "$0.006", "$0.01"],
  [9_999, "$0.009999", "$0.01"],
  [10_000, "$0.01", "$0.01"],
  [19_999, "$0.01", "$0.02"],
  [1_000_000, "$1", "$1"],
  [1_006_000, "$1.00", "$1.01"],
  [1_999_999, "$1.99", "$2.00"],
] as const)("a lower bound keeps a positive fraction of the first cent: %i", (micros, low, full) => {
  expect(moneyText("en", micros, true)).toBe(low);
  expect(moneyText("ru", micros, true)).toBe(low.replace(".", ","));
  expect(moneyText("en", micros)).toBe(full);
});

test("a moment is told by its day, the next start of a limit by how far it is", () => {
  const moments = [at(0, 11, 59), at(0, 9, 12), at(-1, 21, 40), at(-4, 9, 30)];
  expect(moments.map((when) => momentText(t, "ru", when))).toEqual([
    "Только что",
    "Сегодня, 09:12",
    "Вчера, 21:40",
    "25 декабря, 09:30",
  ]);
  const starts = [at(0, 12, 40), at(0, 15), at(2), at(10), at(-1), null];
  expect(starts.map((when) => plain(resetText(t, "ru", when)))).toEqual([
    "сброс через 40 м",
    "сброс через 3 ч",
    "сброс в четверг",
    "сброс 8 января",
    "",
    "",
  ]);
  expect([at(0, 18), at(2), at(10)].map((when) => untilDay(t, "ru", when))).toEqual([
    "18:00",
    "четверга",
    "8 января",
  ]);
});

test("a run is named by what came out of it, else by how it ended", () => {
  const passes = samplePasses();
  expect(passes.map((pass) => outcome(t, pass))).toEqual([
    "4 новые связи",
    "Исправлено 5 опечаток",
    "Нового не было",
    "Остановлено вами",
    "Работа не началась",
  ]);
  const [first, , empty, stopped, failed] = passes as [Pass, Pass, Pass, Pass, Pass];
  expect(plain(passLine(t, "ru", first))).toBe("Вчера, 09:15 · 3 мин · 84 тыс. токенов");
  expect(plain(passLine(t, "ru", empty))).toBe("26 декабря, 09:12 · ничего не потрачено");
  // a part of its runs said nothing: the number is the least of it, and it did begin
  const partial = { ...stopped, partial: true };
  expect(plain(passLine(t, "ru", partial))).toContain("1 мин · ≥ 12 тыс. токенов");
  expect(plain(passLine(i18n.getFixedT("en"), "en", partial))).toContain("≥ 12K tokens");
  expect(outcome(t, { ...failed, partial: true })).toBe("Работа прервалась");
  const groups: Pass["groups"] = [
    { group: "typos", n: 2 },
    { group: "linked", n: 1 },
  ];
  expect(brought(t, { ...first, groups })).toBe("1 новая связь, исправлено 2 опечатки");
});

test("his part of a limit is said as sure as it is known", () => {
  const spent = catalystUsage();
  expect(plain(weekText(t, "ru", spent, "claude"))).toBe("≈ 4 % лимита за неделю");
  // by a key there is no limit, of the other maker nothing is known yet: then the tokens
  expect(plain(weekText(t, "ru", spent))).toBe("890 тыс. токенов за неделю");
  expect(plain(weekText(t, "ru", { ...spent, partial: true }, "openai"))).toBe(
    "≥ 890 тыс. токенов за неделю",
  );
  expect(weekText(t, "ru", { ...spent, runs: 0 }, "claude")).toBe("Пока нет");
  const bars = barsOf(spent, undefined, "claude");
  const parts = ["Каталист не больше 2 % лимита", "Каталист ≈ 4 % лимита", ""];
  expect(bars.map((bar) => plain(partText(t, "ru", bar)))).toEqual(parts);
  expect(bars.map((bar) => plain(partText(t, "ru", { ...bar, partial: true }, true)))).toEqual(parts);
});

test("of two readings of a limit the newer one is shown, with his part of it", () => {
  const spent = catalystUsage();
  const [, week] = barsOf(spent, undefined, "claude");
  const live = {
    provider: "claude",
    name: "Claude",
    client: "claude-code",
    state: "ok" as const,
    read_at: at(0, 12, 5),
    windows: [{ kind: "week" as const, percent: 41, resets_at: at(6), minutes: 10_080, scope: null }],
  };
  expect(barsOf(spent, live, "claude")).toMatchObject([{ percent: 41, share: week?.share }]);
  expect(barsOf(spent, { ...live, read_at: at(-1) }, "claude")).toEqual([week]);
});

test("what belongs to one work stands in one row, with how much of it was useful", () => {
  const rows = spentRows(catalystUsage()).map((r) => [r.name, plain(partOf(r.percent ?? 0)), r.useful]);
  expect(rows).toEqual([
    ["links", "46 %", { n: 41, total: 50 }],
    ["answer", "28 %", undefined],
    ["records_check", "24 %", { n: 63, total: 67 }],
    ["card", "2 %", undefined],
  ]);
});

test("a site is kept by its name, one in other letters is read back", () => {
  const typed = ["https://www.site.org/page?x=1", " Пример.РФ ", "two words", "site"];
  expect(typed.map(siteOf)).toEqual(["www.site.org", "пример.рф", null, null]);
  expect(["xn--e1afmkfd.xn--p1ai", "www.site.org"].map(siteText)).toEqual(["пример.рф", "www.site.org"]);
});

test("the ten helpers in the order of the page, then the own ones; Catalyst is none of them", () => {
  const own = sampleHelper("translator", { name: "Переводчик", task: "Переводи дословно. Цифры не трогай." });
  const roles = ["catalyst", "ontologist", "linker"].map((id) => sampleHelper(id));
  const shown = helpersOf([own, { ...own, id: "once", temporary: true }, ...roles]);
  expect(shown.map((r) => r.id)).toEqual(["linker", "ontologist", "translator"]);
  expect(newHelper("Переводчик", own.instruction).purpose).toBe("Переводи дословно");
  // who compares follows its row on «Работа в фоне», who checks is always there
  const off = (id: string) => ({ ...sampleHelper(id), archived: true });
  expect(["verifier", "reviewer", "linker"].map((id) => works(off(id), false))).toEqual([false, true, false]);
});

test("the connection of a helper is found again when the model of the sign-in has changed", () => {
  const sign = { id: "claude", client: "claude-code", model: "claude-sonnet-5-5", effort: null };
  const key = { id: "k1", client: "claude-api", model: "claude-opus-5-5", effort: null };
  expect(chosenOf([sign, key], { ...sign, model: "claude-opus-5-5" })).toBe(sign);
  expect(chosenOf([sign, key], key)).toBe(key);
  expect(chosenOf([sign], key)).toBeUndefined();
  expect(chosenOf([sign])).toBeUndefined();
});
