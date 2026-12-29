// What Catalyst's work cost in seven days (GET /catalyst/usage): everything is counted from one table, so the days,
// the purposes and the kinds of tokens agree. The limits are the ones of the mock of /chat/usage.
import type { components } from "../api/schema";

type Usage = components["schemas"]["CatalystUsage"];
type Purpose = components["schemas"]["CatalystUsagePurpose"];
type Result = Usage["results"][number];
/** Purpose, thousands of tokens by day (the oldest first), runs by day. */
type Row = [Purpose["purpose"], number[], number[]];

const WEEK: Row[] = [
  ["links", [84, 0, 61, 92, 0, 47, 38], [3, 0, 2, 3, 0, 2, 1]],
  ["answer", [41, 12, 0, 66, 23, 35, 54], [4, 1, 0, 6, 2, 3, 5]],
  ["records_check", [0, 96, 0, 0, 118, 0, 0], [0, 2, 0, 0, 2, 0, 0]],
  ["links_review", [22, 0, 17, 25, 0, 12, 9], [1, 0, 1, 1, 0, 1, 1]],
  ["card", [0, 0, 14, 0, 0, 7, 0], [0, 0, 2, 0, 0, 1, 0]],
  ["route", [3, 1, 0, 5, 2, 2, 4], [4, 1, 0, 6, 2, 3, 5]],
];

/** What came of his finds in an ordinary week. */
const ORDINARY: Result[] = [
  { work: "links", accepted: 41, rejected: 9, waiting: 6 },
  { work: "tidying", accepted: 5, rejected: 2, waiting: 1 },
  { work: "records_check", accepted: 63, rejected: 4, waiting: 12 },
  { work: "texts", accepted: 2, rejected: 0, waiting: 1 },
];

const add = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
const total = (parts: Purpose[]) => ({
  tokens: add(parts.map((p) => p.tokens)),
  runs: add(parts.map((p) => p.runs)),
  partial: false,
});

/** The purposes of these days, the dearest first. */
function purposes(week: Row[], from: number, to: number): Purpose[] {
  const parts = week.map(([purpose, tokens, runs]) => ({
    purpose,
    tokens: add(tokens.slice(from, to)) * 1000,
    runs: add(runs.slice(from, to)),
    partial: false,
  }));
  return parts.filter((p) => p.runs > 0).sort((a, b) => b.tokens - a.tokens);
}

/** The date of this computer's clock so many days ago, YYYY-MM-DD. */
function dayBefore(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() - days);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

function counted(week: Row[]) {
  const all = total(purposes(week, 0, 7));
  const read = Math.round(all.tokens * 0.62);
  const written = Math.round(all.tokens * 0.14);
  const output = Math.round(all.tokens * 0.09);
  return {
    ...all,
    kinds: { input: all.tokens - read - written - output, cache_write: written, cache_read: read, output },
    days: Array.from({ length: 7 }, (_, i) => {
      const parts = purposes(week, i, i + 1);
      return { day: dayBefore(6 - i), ...total(parts), purposes: parts };
    }),
    purposes: purposes(week, 0, 7),
  };
}

/** A week that gives a reason for one of his offers: dear — how many times more a purpose took than in the ordinary
 * week, results — what came of a work instead of the ordinary numbers. */
export type Week = { dear?: Partial<Record<Purpose["purpose"], number>>; results?: Result[] };

/** The weeks behind the offers of catalystNotices.ts: the table under an offer says the numbers of its sentence. */
export const OFFER_WEEKS: Record<string, Week> = {
  links: {
    dear: { links: 0.79, links_review: 0.79 },
    results: [{ work: "links", accepted: 2, rejected: 58, waiting: 0 }],
  },
  clean: { results: [{ work: "records_check", accepted: 60, rejected: 0, waiting: 0 }] },
  cards: { dear: { card: 12 } },
};

export function catalystUsage({ dear = {}, results = [] }: Week = {}): Usage {
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const week = WEEK.map(([purpose, tokens, runs]): Row => {
    return [purpose, tokens.map((n) => Math.round(n * (dear[purpose] ?? 1))), runs];
  });
  const read_at = at(-2);
  return {
    ...counted(week),
    since: at(-24 * 1440),
    results: ORDINARY.map((r) => results.find((x) => x.work === r.work) ?? r),
    money: null,
    limits: [
      {
        provider: "claude",
        read_at,
        windows: [
          {
            kind: "session",
            scope: null,
            percent: 2,
            minutes: 300,
            resets_at: at(210),
            read_at,
            tokens: 58_000,
            partial: false,
            share: { level: "bound", points: 2 },
          },
          {
            kind: "week",
            scope: null,
            percent: 33,
            minutes: 10080,
            resets_at: at(6 * 1440),
            read_at,
            tokens: 164_000,
            partial: false,
            share: { level: "estimate", points: 4 },
          },
          {
            kind: "model",
            scope: "Fable",
            percent: 33,
            minutes: null,
            resets_at: at(6 * 1440),
            read_at,
            tokens: 0,
            partial: false,
            share: { level: "tokens", points: null },
          },
        ],
      },
      {
        provider: "openai",
        read_at,
        windows: [
          {
            kind: "week",
            scope: null,
            percent: 44,
            minutes: 10080,
            resets_at: at(4 * 1440 + 13 * 60),
            read_at,
            tokens: 0,
            partial: false,
            share: { level: "tokens", points: null },
          },
        ],
      },
    ],
  };
}

/** After «erase the statistics». */
export const emptyUsage = (): Usage => ({
  ...counted([]),
  since: null,
  results: [],
  money: null,
  limits: [],
});
