// «Расходы» in numbers: what the report of the service (GET /catalyst/usage) and the last reading of the limits say,
// for the first page and for the page itself. What nobody read is not guessed here.
import type { TFunction } from "i18next";
import type { ProviderUsage } from "../statusbar/limits";
import type { Spent } from "./state";
import { tokensText, tokenTotal } from "./words";

type Kept = Spent["limits"][number]["windows"][number];
/** One window of the limit: percent — used by every program of the account, share — the part of it that was his. */
export type Bar = Omit<Kept, "read_at" | "share"> & { read_at: string | null; share: Kept["share"] | null };

const later = (a: string, b: string | null) => !b || Date.parse(a) > Date.parse(b);

/** The windows the provider really has. Both the journal and the last reading know them: of the two numbers the newer
 * one is said, it is also the one of the status bar. */
export function barsOf(spent: Spent | undefined, live: ProviderUsage | undefined, provider?: string): Bar[] {
  const kept: Bar[] = spent?.limits.find((l) => l.provider === provider)?.windows ?? [];
  if (!live?.windows.length) return kept;
  return live.windows.map((w) => {
    const his = kept.find((k) => k.kind === w.kind && k.scope === w.scope);
    if (his?.read_at && later(his.read_at, live.read_at)) return his;
    return {
      ...w,
      read_at: live.read_at,
      tokens: his?.tokens ?? null,
      partial: !!his?.partial,
      share: his?.share ?? null,
    };
  });
}

/** What is said of his part: «Каталист ≈ 6 % лимита»; the tokens only while the part is not known. */
export function partText(t: TFunction, lang: string, bar: Bar, spoken = false): string {
  const { share, tokens, partial } = bar;
  if (share && share.level !== "tokens" && share.points !== null)
    return t(share.level === "bound" ? "keeper.usage.bound" : "keeper.usage.share", { n: share.points });
  if (!tokens) return "";
  const amount = tokensText(t, lang, tokens, partial);
  if (!partial) return t("keeper.usage.tokens", { tokens: amount });
  return t(spoken ? "keeper.usage.partial_aria" : "keeper.usage.partial", { tokens: amount });
}

/** How sure the numbers of these bars are, for the mark at their title. */
export function sureText(t: TFunction, bars: readonly Bar[]): string | undefined {
  const levels = bars.map((b) => b.share?.level);
  if (levels.includes("estimate")) return t("keeper.usage.share_info");
  if (levels.includes("bound")) return t("keeper.usage.bound_info");
  const told = bars.filter((b) => b.tokens);
  if (!told.length) return undefined;
  return t(told.some((b) => b.partial) ? "keeper.usage.partial_info" : "keeper.usage.tokens_info");
}

/** The first page in a few words: «≈ 6 % лимита за неделю». provider — whose limit it is; none — he works by a key. */
export function weekText(t: TFunction, lang: string, spent: Spent | undefined, provider?: string) {
  if (!spent) return null;
  if (!spent.runs) return t("keeper.unused");
  const share = barsOf(spent, undefined, provider).find((b) => b.kind === "week")?.share;
  if (share && share.level !== "tokens" && share.points !== null)
    return t(share.level === "bound" ? "keeper.week_bound" : "keeper.week", { n: share.points });
  return t("keeper.week_tokens", { tokens: tokenTotal(t, lang, spent.tokens, spent.partial) });
}

type Purpose = Spent["purposes"][number]["purpose"];
/** What belongs to one work stands in one row: a look at the found links is a part of finding them, choosing whom to
 * ask is a part of the answer. */
const WORK: Partial<Record<Purpose, Purpose>> = { links_review: "links", route: "answer" };

/** «На что ушло»: name — the end of the key of its name, percent — of the tokens of the week, null when no program
 * said how many; useful — how many of its finds stayed. */
export type SpentRow = { name: Purpose; percent: number | null; useful?: { n: number; total: number } };

export function spentRows(spent: Spent): SpentRow[] {
  const sums = new Map<Purpose, number>();
  for (const { purpose, tokens } of spent.purposes) {
    const name = WORK[purpose] ?? purpose;
    sums.set(name, (sums.get(name) ?? 0) + tokens);
  }
  return [...sums]
    .sort((a, b) => b[1] - a[1])
    .map(([name, tokens]) => {
      const came = spent.results.find((r) => r.work === name);
      // what nobody looked at yet is not counted: so the offers count too
      const total = came ? came.accepted + came.rejected : 0;
      return {
        name,
        percent: spent.tokens ? (tokens / spent.tokens) * 100 : null,
        useful: came && total ? { n: came.accepted, total } : undefined,
      };
    });
}

/** «40 %», «< 1 %». */
export const partOf = (n: number) => (n > 0 && n < 1 ? "<\u00a01\u00a0%" : `${Math.round(n)}\u00a0%`);

/** «$2,40», «$5». */
export function moneyText(lang: string, micros: number, partial = false): string {
  // Round a lower bound down in microdollars. Below one cent keep the exact amount.
  const shown = partial && micros >= 10_000 ? micros - (micros % 10_000) : micros;
  const digits = micros % 1_000_000 ? 2 : 0;
  const sum = (shown / 1_000_000).toLocaleString(lang, {
    minimumFractionDigits: digits,
    maximumFractionDigits: partial && micros < 10_000 ? 6 : digits,
  });
  return `$${sum}`;
}
