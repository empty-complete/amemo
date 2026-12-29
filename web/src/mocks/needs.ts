// «Новое» (GET /needs) and what Catalyst did (GET /catalyst/done) on the invented story of a cable car.
// needsMock.show: the name of a question — that one alone; usual — nothing to answer; crowded — groups and
// more than fits; offline — a cloud crystal without its server; crystal — a cloud crystal that did not come;
// failed — the base does not answer. A new question is one entry of CASES: the type asks for it.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { autobackupMock } from "./autobackup";
import { problem } from "./documents";
import {
  ANNA,
  ago,
  BUILD,
  IRINA,
  id,
  type NeedKind,
  type NeedsState,
  record,
  samples,
  TIMUR,
} from "./needSamples";
import { teamWorkMock } from "./teamWork";

export { NEED_KINDS, type NeedKind, type NeedsState } from "./needSamples";

type S = components["schemas"];
type Need = S["Need"];
type DoneRow = S["CatalystDoneRow"];
export type DoneGroup = S["CatalystDone"]["days"][number]["groups"][number]["group"];

/** Questions that are answered by the calls of their own places. */
const ELSEWHERE: NeedKind[] = [
  "signin",
  "login",
  "paid",
  "backup",
  "accepted",
  "mine",
  "made_on",
  "key",
  "refused",
  "answered",
  "declined",
  "tidy",
];

// --- what Catalyst did ---

const DONE: Record<DoneGroup, (Partial<DoneRow> & { refs: DoneRow["refs"] })[]> = {
  compared: [
    { refs: [record("Опор на трассе девять", 301)], quote: "девять опор, из них четыре на склоне" },
    { refs: [record("Подъём занимает шесть минут", 302)], quote: "время подъёма 6 минут" },
    { refs: [record("Запасной привод дизельный", 303)], quote: "резервный дизельный привод" },
    { refs: [record("Ролики меняют парами", 304)], quote: "замена роликов производится попарно" },
  ],
  no_proof: [
    { refs: [record("Канат растягивается за лето", 305)] },
    { refs: [record("Ролики шумят на морозе", 306)] },
  ],
  linked: [
    {
      refs: [record("Опора 4", 307), record("Канатная дорога на Чайную гору", 204)],
      rel: { code: "part_of", label: "Часть" },
    },
    {
      refs: [record("Ветер для остановки", 202), record("Как снимать людей с кабины", 207)],
      rel: { code: "refines", label: "Уточняет" },
    },
  ],
  merged: [{ refs: [record("Опора 4", 307), record("Опора № 4", 308)] }],
  typos: [{ refs: [record("Канатная дорога на Чайную гору", 204)], before: "дрога", after: "дорога" }],
  tidied: [{ refs: [record("Порядок осмотра дороги весной", 309)] }],
};
/** Days back → how many things of each group. */
const WORKED: [number, Partial<Record<DoneGroup, number>>][] = [
  [0, { compared: 41, no_proof: 12, linked: 8, merged: 3, typos: 2, tidied: 1 }],
  [1, { compared: 2, linked: 1 }],
  [3, { compared: 9, no_proof: 4 }],
];

const day = (back: number) => ago(24 * back).slice(0, 10);
type Thing = { day: string; group: DoneGroup; row: DoneRow };
const worked = (): Thing[] =>
  WORKED.flatMap(([back, groups]) =>
    (Object.keys(DONE) as DoneGroup[]).flatMap((name) =>
      Array.from({ length: groups[name] ?? 0 }, (_, n) => {
        const samples = DONE[name];
        const row = samples[n % samples.length];
        return {
          day: day(back),
          group: name,
          row: {
            key: `${name}:${id(back * 1_000 + n)}`,
            at: ago(24 * back),
            quote: null,
            rel: null,
            before: null,
            after: null,
            refs: [],
            ...row,
          },
        };
      }),
    ),
  );

const fresh = () => ({
  cloud: BUILD,
  state: "usual" as NeedsState,
  rows: [] as Need[],
  /** questions answered, put off or read, and things taken back from Catalyst */
  gone: new Set<string>(),
  /** answers that can be taken back, and the rows each of them still holds */
  answers: new Map<string, Set<string>>(),
  /** an answer comes too late: somebody was faster (already), or the question is another one by now */
  refuse: null as "already" | "changed" | null,
  /** so many things changed since: «Вернуть» leaves them as they are */
  moved: 0,
  done: worked(),
  doneSeen: false,
  made: 1,
});

export const needsMock = {
  ...fresh(),
  reset() {
    Object.assign(needsMock, fresh());
  },
  show(state: NeedsState) {
    needsMock.reset();
    needsMock.state = state;
    if (state === "backup") autobackupMock.show("away");
    needsMock.rows = samples(state);
    // what the line «Стройка 2 новых» opens
    teamWorkMock.state.news.set(BUILD.id, {
      offline: state === "offline",
      events: [
        { ...record("Снег задержит монтаж на неделю", 215), kind: "decision", by: TIMUR },
        { ...record("Кто везёт бетон?", 216), kind: "question", by: ANNA },
      ].map(({ title, ref, kind, by: { uid, name, agent } }, n) => ({
        event: "created",
        kind,
        ref,
        label: title,
        by: { uid, name, agent },
        at: ago(5 + n),
      })),
    });
  },
};

const APART = ["refuted", "two_values"];
const ABOUT = [...APART, "edit", "deviation", "versions", "import", "rule"];

function shown(): Need[] {
  let apart = 0;
  let cloud = 0;
  const left = (row: Need) =>
    !needsMock.gone.has(row.key) &&
    (row.kind !== "backup" || (autobackupMock.view.on && autobackupMock.view.state !== "idle"));
  return needsMock.rows
    .filter(left)
    .flatMap((row) => {
      if (row.items.length === 0) return [row];
      const items = row.items.filter(left);
      const least = row.kind === "import" ? 1 : 4;
      return items.length < least ? items : [{ ...row, items, n: items.length }];
    })
    .map((row) => {
      const two = APART.includes(row.kind);
      const there = row.key.startsWith("cloud.") && ABOUT.includes(row.kind);
      const late = (two && apart >= 3) || (there && cloud >= 3);
      if (!late) {
        apart += Number(two);
        cloud += Number(there);
      }
      return { ...row, late };
    });
}

/** What Catalyst only compared changed nothing and is not in the number of his line. */
const QUIET: DoneGroup[] = ["compared", "no_proof"];
const told = () => needsMock.done.filter((t) => !needsMock.gone.has(t.row.key));

function view(): S["Needs"] {
  const items = shown();
  const things = told().filter((t) => !QUIET.includes(t.group)).length;
  const { state } = needsMock;
  const { cloud } = needsMock;
  const unread = teamWorkMock.state.news.get(cloud.id)?.events.length ?? 0;
  return {
    count: items.filter((row) => !row.late).length,
    items,
    crystals: state === "crystal" ? [] : [{ ...cloud, unread, offline: state === "offline" }],
    failed: state === "crystal" ? [BUILD] : [],
    done: { fresh: needsMock.doneSeen ? 0 : things, any: things > 0 },
  };
}

function doneView(url: URL): S["CatalystDone"] {
  const [when, name] = [url.searchParams.get("day"), url.searchParams.get("group")];
  const things = told().filter((t) => !name || (t.day === when && t.group === name));
  return {
    days: [...new Set(things.map((t) => t.day))].map((d) => {
      const found = things.filter((t) => t.day === d);
      const groups = [...new Set(found.map((t) => t.group))].map((g) => {
        const rows = found.filter((t) => t.group === g).map((t) => t.row);
        return { group: g, n: rows.length, rows: name || found.length <= 5 ? rows : null };
      });
      return { day: d, groups: groups.sort((a, b) => b.n - a.n) };
    }),
  };
}

const down = () => (needsMock.state === "failed" ? problem(503, "db_unavailable") : undefined);
const none = () => new HttpResponse(null, { status: 204 });
const asked = (key: unknown) =>
  shown()
    .flatMap((row) => [row, ...row.items])
    .find((row) => row.key === key);
const singly = (rows: Need[]) => rows.flatMap((row) => (row.items.length ? row.items : [row]));
const settled = () => problem(409, "already", { who: null, answer: null });

/** What «Вернуть» leaves as it is. */
const changed = (things: { key: string; refs: { ref: string }[] }[]): S["NeedUndone"]["skipped"] =>
  things
    .slice(0, needsMock.moved)
    .map(({ key, refs }) => ({ key, ref: refs[0]?.ref ?? null, code: "changed_since" }));

export const handlersNeeds = [
  ...[700, 701].flatMap((n) => [
    http.get("*/api/v1/objects/:id", ({ params }) => {
      if (params.id !== id(n)) return;
      return HttpResponse.json({
        id: id(n),
        kind: "file",
        pages: 36,
        media_type: "text/plain",
        versions: [{ n: 1, digest: null, size: null, recorded_at: ago(5) }],
      } satisfies S["ObjectView"]);
    }),
    http.get("*/api/v1/objects/:id/versions/:n/text", ({ params }) => {
      if (params.id !== id(n)) return;
      return HttpResponse.json({ pages: [n === 700 ? "до 12 м/с" : "остановка при 15 м/с"] });
    }),
  ]),
  http.get("*/api/v1/needs", () => down() ?? HttpResponse.json(view())),
  http.post("*/api/v1/needs/answers/:id/undo", async ({ params, request }) => {
    const { key } = JSON.parse((await request.text()) || "{}") as { key?: string };
    const held = needsMock.answers.get(String(params.id));
    const rows = [...singly(needsMock.rows), ...needsMock.done.map((t) => t.row)];
    const things = rows.filter((row) => held?.has(row.key) && (!key || row.key === key));
    if (!held || things.length === 0) return problem(409, "already_undone");
    const skipped = changed(things);
    if (skipped.length === things.length) return problem(409, "changed_since", { skipped });
    for (const row of things.slice(skipped.length)) {
      held.delete(row.key);
      needsMock.gone.delete(row.key);
    }
    return HttpResponse.json({ undone: things.length - skipped.length, skipped });
  }),
  http.post("*/api/v1/needs/:key", async ({ params, request }) => {
    const row = asked(params.key);
    const { answer } = (await request.json()) as { answer: string };
    if (needsMock.refuse === "changed") return problem(409, "changed");
    if (needsMock.refuse === "already") return problem(409, "already", { who: IRINA, answer: "right" });
    if (!row) return settled();
    // «not me» is answered here, «confirm» in the profile
    const refusing = row.kind === "made_on" && answer === "left";
    if (ELSEWHERE.includes(row.kind as NeedKind) && !refusing) return problem(400, "bad_request");
    if (needsMock.state === "offline" && row.key.startsWith("cloud."))
      return problem(409, "needs_connection");
    const keys = singly([row]).map((one) => one.key);
    for (const key of keys) needsMock.gone.add(key);
    if (row.kind === "new_id") return HttpResponse.json({ undo: null });
    const undo = id(5_000 + needsMock.made++);
    needsMock.answers.set(undo, new Set(keys));
    return HttpResponse.json({ undo });
  }),
  http.post("*/api/v1/needs/:key/later", ({ params }) => {
    const row = asked(params.key);
    if (!row) return settled();
    if (["signin", "backup", "tidy"].includes(row.kind)) return problem(400, "bad_request");
    needsMock.gone.add(row.key);
    return HttpResponse.json({ until: ago(-24 * (row.kind === "key" ? 30 : 7)) });
  }),
  http.delete("*/api/v1/needs/:key/later", ({ params }) => {
    needsMock.gone.delete(String(params.key));
    return none();
  }),
  http.post("*/api/v1/needs/:key/seen", ({ params }) => {
    needsMock.gone.add(String(params.key));
    return none();
  }),
  http.get("*/api/v1/catalyst/done", ({ request }) => {
    return down() ?? HttpResponse.json(doneView(new URL(request.url)));
  }),
  http.post("*/api/v1/catalyst/done/seen", () => {
    needsMock.doneSeen = true;
    return none();
  }),
  http.post("*/api/v1/catalyst/done/undo", async ({ request }) => {
    const body = (await request.json()) as {
      key?: string;
      day?: string;
      group?: string;
      keys?: string[];
      expected?: number;
    };
    const chosen = told().filter((t) =>
      body.key ? t.row.key === body.key : t.day === body.day && t.group === body.group,
    );
    if (!body.key) {
      const expected = body.keys ?? [];
      const matches = chosen.length === expected.length && chosen.every((t) => expected.includes(t.row.key));
      if (body.expected !== undefined ? chosen.length !== body.expected : !matches)
        return problem(409, "group_changed");
    }
    if (chosen.length === 0) return problem(409, "already_undone");
    const skipped = changed(chosen.map((t) => t.row));
    const back = chosen.slice(skipped.length);
    for (const { row } of back) needsMock.gone.add(row.key);
    // a verdict has no way back: its question is on the page anew
    const keys = back.filter((t) => !QUIET.includes(t.group)).map((t) => t.row.key);
    const undo = keys.length > 0 ? id(5_000 + needsMock.made++) : null;
    if (undo) needsMock.answers.set(undo, new Set(keys));
    return HttpResponse.json({ undone: back.length, skipped, undo });
  }),
];
