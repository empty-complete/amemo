// «Люди» on the sample (net-4): two Annas (the second gets «(2)»), Boris of the kitchen, one removed person. The state
// changes as the service changes it; tests steer it through peopleMock.
import { HttpResponse, http } from "msw";
import { db } from "./db";

type Row = {
  who: string;
  name: string;
  num: number | null;
  label: string | null;
  met: { crystal: string; host: string | null }[];
  removed: boolean;
  one?: string | null;
};

const LAB = { crystal: "Лаборатория", host: null };
const KITCHEN = { crystal: "Кухня", host: null };

function sample(): Row[] {
  return [
    {
      who: "0193b000-0000-7000-8000-0000000000b1",
      name: "Анна Петрова",
      num: null,
      label: null,
      met: [LAB],
      removed: false,
    },
    {
      who: "0193b000-0000-7000-8000-0000000000b2",
      name: "Анна Петрова",
      num: 2,
      label: null,
      met: [KITCHEN],
      removed: false,
    },
    {
      who: "0193b000-0000-7000-8000-0000000000b0",
      name: "Борис",
      num: null,
      label: null,
      met: [KITCHEN, LAB],
      removed: false,
    },
    {
      who: "0193b000-0000-7000-8000-0000000000b3",
      name: "Вера",
      num: null,
      label: null,
      met: [LAB],
      removed: true,
    },
  ];
}

export const peopleMock = { rows: sample(), reset: () => (peopleMock.rows = sample()) };

const view = (r: Row) => ({
  who: r.who,
  name: r.name,
  num: r.num,
  label: r.label,
  met: r.met,
  removed: r.removed,
  also: peopleMock.rows
    .filter((x) => x.one && x.one === r.one && x.who !== r.who)
    .map((x) => ({ who: x.who, name: x.name, num: x.num, label: x.label })),
});

const me = () => ({
  who: db.person.uid,
  name: db.person.name,
  num: null,
  label: null,
  met: [],
  removed: false,
  also: [],
});
const find = (who: string) => peopleMock.rows.find((r) => r.who === who);
const notFound = () =>
  HttpResponse.json(
    { type: "about:blank", title: "Not here", status: 404, code: "not_found" },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );

function page(who: string) {
  if (who === db.person.uid) return { ...me(), me: true, ids: [], like: null, same_id: null, card: null };
  const r = find(who);
  if (!r) return null;
  const twin = peopleMock.rows.find((x) => x !== r && x.name === r.name && (x.num ?? 1) < (r.num ?? 1));
  return {
    ...view(r),
    me: false,
    ids: [],
    same_id: null,
    card: null,
    like:
      twin && !(r.one && twin.one === r.one)
        ? {
            who: twin.who,
            name: twin.name,
            num: twin.num,
            crystal: twin.met[0]?.crystal ?? null,
            why: "name",
            since: "2026-03-03",
          }
        : null,
  };
}

export const peopleHandlers = [
  http.get("/api/v1/people", () => {
    const rows = peopleMock.rows;
    const shown = rows.filter(
      (r) =>
        !r.removed &&
        !rows.some((x) => x.one && x.one === r.one && x !== r && rows.indexOf(x) > rows.indexOf(r)),
    );
    return HttpResponse.json({
      me: me(),
      met: shown.map(view),
      met_count: shown.length,
      removed: rows.filter((r) => r.removed).length,
      removed_rows: rows.filter((r) => r.removed).map(view),
    });
  }),
  http.get("/api/v1/people/:who", ({ params }) => {
    const p = page(String(params.who));
    return p ? HttpResponse.json(p) : notFound();
  }),
  http.patch("/api/v1/people/:who", async ({ params, request }) => {
    const r = find(String(params.who));
    if (!r) return notFound();
    const { label } = (await request.json()) as { label: string | null };
    r.label = label?.trim() || null;
    return HttpResponse.json(page(r.who));
  }),
  http.delete("/api/v1/people/:who", ({ params }) => {
    const r = find(String(params.who));
    if (!r) return notFound();
    r.removed = true;
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/people/:who/return", ({ params }) => {
    const r = find(String(params.who));
    if (!r) return notFound();
    r.removed = false;
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/people/:who/one", async ({ params, request }) => {
    const r = find(String(params.who));
    const { with: other } = (await request.json()) as { with: string };
    const o = find(other);
    if (!r || !o) return notFound();
    r.one = o.one = o.one ?? r.one ?? `one-${o.who}`;
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("/api/v1/people/:who/one", ({ params }) => {
    const r = find(String(params.who));
    if (!r) return notFound();
    r.one = null;
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/people/:who/apart", ({ params }) =>
    find(String(params.who)) ? new HttpResponse(null, { status: 204 }) : notFound(),
  ),
];
