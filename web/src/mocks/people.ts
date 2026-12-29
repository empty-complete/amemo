// «Люди» on the sample (net-4): two Annas (the second gets «(2)»), Boris of the kitchen, one removed person. The state
// changes as the service changes it; tests steer it through peopleMock.
import { HttpResponse, http } from "msw";
import { db, MADE_ID } from "./db";
import { cardStep, gate, keyMock, refused, SAMPLE_PASSWORD } from "./keys";

/** What a person writes on the card. */
type CardText = { about?: string | null; site?: string | null; link?: string | null };
type Row = {
  who: string;
  name: string;
  num: number | null;
  label: string | null;
  met: { crystal: string; host: string | null }[];
  removed: boolean;
  one?: string | null;
  /** «Чем занимаетесь» of the card: the search reads it */
  about?: string;
  /** the Pass Card of the person that lies here */
  card?: CardText & { id: string };
  /** the names under which the person wrote here */
  writers?: string[];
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
      card: {
        id: "jo59ymdzRZXDI3FVbCTvmKMjEz8SLV_5UjwF7TlmCts",
        about: "Метеоролог",
        site: "anna.example.org",
        link: "anna@example.org",
      },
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
      card: { id: "MIWk068p_wGd5qA0PBueQGrRQOAKsOmCIFXuZpIT9LY", about: "Печёт хлеб" },
      writers: ["model:codex", "person:boris"],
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

export type Own = {
  id: string | null;
  draft: { about?: string; site?: string; link?: string; where?: string[]; was?: string[] };
  card:
    | (CardText & {
        name: string | null;
        about: string | null;
        at: string | null;
        gone: boolean;
        sig?: string;
        verified?: boolean;
      })
    | null;
  /** former — only the card of a former id lies there: «Старая карточка» */
  crystals: { remote: string; crystal: string; want: boolean; result: string | null; former?: boolean }[];
  name_changed: boolean;
  /** the removal is signed already: «Убрать» needs no password */
  revocable?: boolean;
  /** «Убрать» came with the password: the revocation is signed and reaches the others */
  signed?: boolean;
};
const LAB_REMOTE = "0193b000-0000-7000-8000-00000000c001";
const KITCHEN_REMOTE = "0193b000-0000-7000-8000-00000000c002";
/** A signature of the size of the real one: the pattern on the card is drawn from it. */
const SAMPLE_SIG = MADE_ID.repeat(78).slice(0, 3312);
const seal = () => ({
  at: db.show ? new Date().toISOString().slice(0, 10) : "2026-12-24",
  gone: false,
  sig: SAMPLE_SIG,
  verified: true,
});

/** As after the first step: the key is here, the card is signed with the name alone and shown nowhere. */
function own(): Own {
  const ready = db.key.id !== null;
  return {
    id: db.key.id,
    draft: {},
    card: ready ? { name: db.person.name, about: null, site: null, link: null, ...seal() } : null,
    revocable: ready,
    crystals: [
      { remote: LAB_REMOTE, crystal: "Лаборатория", want: false, result: null },
      { remote: KITCHEN_REMOTE, crystal: "Кухня", want: false, result: null },
    ],
    name_changed: false,
  };
}

export const peopleMock = {
  rows: sample(),
  own: own(),
  /** «Не встречались»: cards whose id belongs to nobody here */
  strangers: [] as Row[],
  /** connected servers with cards, and «Получать» */
  servers: 0,
  get: true,
  reset: () => {
    peopleMock.rows = sample();
    peopleMock.own = own();
    peopleMock.strangers = [];
    peopleMock.servers = 0;
    peopleMock.get = true;
  },
};
/** A new amemo: no key and no card yet, the first step is due. */
export function noKey() {
  Object.assign(db.key, { state: "none", id: null, saved: null, was: [], skipped: undefined });
  peopleMock.own = own();
}
/** The number is that of the key here, as the service answers it. */
const ownView = () => {
  const { signed: _, ...rest } = peopleMock.own;
  return { ...rest, id: db.key.id };
};

/** The secret is locked: without a password the service answers 409 key_needed. */
function locked(opener?: { password?: string }) {
  if (db.key.state !== "locked") return null;
  if (!opener) return refused(409, "key_needed");
  return opener.password === SAMPLE_PASSWORD ? null : refused(400, "wrong_password");
}

/** What stands on the card now leaves the draft. */
function spend() {
  const { draft, card } = peopleMock.own;
  for (const k of ["about", "site", "link"] as const)
    if ((draft[k]?.trim() ?? "") === (card?.[k] ?? "")) delete draft[k];
}

/** «Готово» and «Показать» sign the draft: a field it does not carry stays as on the card. The same text is
 * not signed again and needs no key; null — the card is signed. */
function sign(opener?: { password?: string }) {
  const o = peopleMock.own;
  const now = o.card && !o.card.gone ? o.card : null;
  const text = (field: keyof CardText) => (o.draft[field] ?? now?.[field])?.trim() || null;
  const next = { name: db.person.name, about: text("about"), site: text("site"), link: text("link") };
  const same = (Object.keys(next) as (keyof typeof next)[]).every((k) => (now?.[k] ?? null) === next[k]);
  if (now && same) return null;
  if (db.key.state === "no_work") return refused(503, "no_work");
  if (db.key.state === "absent" || db.key.state === "missing") return refused(409, "key_elsewhere");
  const stop = locked(opener);
  if (stop) return stop;
  if (db.key.state === "none") Object.assign(db.key, { state: "open", id: MADE_ID, saved: null });
  Object.assign(o, { id: db.key.id, card: { ...next, ...seal() }, revocable: true });
  if (db.show) db.show.card = o;
  db.save();
  return null;
}

const view = (r: Row) => ({
  who: r.who,
  name: r.name,
  num: r.num,
  label: r.label,
  met: r.met,
  removed: r.removed,
  portrait: r.card?.id ?? null,
  about: r.about ?? r.card?.about ?? null,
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
  portrait: peopleMock.own.card && !peopleMock.own.card.gone ? db.key.id : null,
  also: [],
});
const find = (who: string) => peopleMock.rows.find((r) => r.who === who);
const notFound = () =>
  HttpResponse.json(
    { type: "about:blank", title: "Not here", status: 404, code: "not_found" },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );

function page(who: string) {
  if (who === db.person.uid) {
    const { id, card } = peopleMock.own;
    return {
      ...me(),
      me: true,
      ids: id ? [{ id, now: true, by: null }] : [],
      like: null,
      same_id: null,
      card: card && { id: db.key.id ?? undefined, ...card },
      claim: null,
      claims: 0,
    };
  }
  const r = find(who);
  if (!r) return null;
  const twin = peopleMock.rows.find((x) => x !== r && x.name === r.name && (x.num ?? 1) < (r.num ?? 1));
  return {
    ...view(r),
    me: false,
    ids: r.card ? [{ id: r.card.id, now: true, by: r.met[0]?.crystal ?? null }] : [],
    same_id: null,
    signed: { n: 40, all: 52 },
    card: r.card ? { name: r.name, about: null, ...r.card, by: null, ...seal() } : null,
    claim: null,
    claims: 0,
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
  http.get("/api/v1/people/me", () => HttpResponse.json(ownView())),
  http.put("/api/v1/people/me", async ({ request }) => {
    const body = (await request.json()) as Own["draft"];
    // a line and was stay when the body does not carry them
    const kept = { was: [], ...peopleMock.own.draft };
    peopleMock.own.draft = { ...kept, ...body, where: body.where ?? [] };
    return HttpResponse.json(peopleMock.own.draft);
  }),
  http.post("/api/v1/people/me/sign", async ({ request }) => {
    const body = (await request.json()) as { window?: string; opener?: { password?: string } };
    const o = peopleMock.own;
    const stop = gate("card", body);
    if (stop) return stop;
    if (o.card && !o.card.gone && o.crystals.some((c) => c.want)) return refused(409, "shown");
    const not = sign(body.opener);
    if (not) return not;
    spend();
    keyMock.windows.delete(body.window ?? "");
    return HttpResponse.json(ownView());
  }),
  // the person goes on from the first step without a key
  http.post("/api/v1/people/me/step", () => {
    if (cardStep() !== "passed") db.key.skipped = true;
    db.save();
    return HttpResponse.json({ card_step: cardStep() });
  }),
  http.post("/api/v1/people/me/show", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { opener?: { password?: string } };
    const o = peopleMock.own;
    const not = sign(body.opener);
    if (not) return not;
    for (const c of o.crystals) c.want = (o.draft.where ?? []).includes(c.remote);
    spend();
    return HttpResponse.json(ownView());
  }),
  http.post("/api/v1/people/me/deny", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { opener?: { password?: string } };
    const o = peopleMock.own as Own & { claims?: number };
    const stop = locked(body.opener);
    if (stop) return stop;
    o.claims = 0;
    return HttpResponse.json(ownView());
  }),
  http.post("/api/v1/people/me/remove", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { opener?: { password?: string } };
    const o = peopleMock.own;
    if (body.opener && body.opener.password !== SAMPLE_PASSWORD)
      return HttpResponse.json(
        { type: "about:blank", title: "Wrong password", status: 400, code: "wrong_password" },
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    o.signed = !!body.opener;
    // a removal that waited for connection goes again with the same press and arrives
    for (const c of o.crystals) if (c.result === "remove" || c.result === "unshow") c.result = null;
    for (const c of o.crystals) c.former = undefined;
    // a server kept the card: the revocation signed with the password goes to it again
    for (const c of o.crystals) if (c.result === "held" && body.opener?.password) c.result = "remove";
    if (o.card) o.card = { ...o.card, gone: true };
    for (const c of o.crystals) c.want = false;
    return HttpResponse.json(ownView());
  }),
  // the card of a former id leaves one crystal: the first press meets no connection, the same press again arrives
  http.delete("/api/v1/people/me/former", async ({ request }) => {
    const { remote } = (await request.json()) as { remote: string };
    for (const c of peopleMock.own.crystals) {
      if (c.remote !== remote || c.want) continue;
      const again = c.result === "remove" || c.result === "unshow";
      if (again) Object.assign(c, { result: null, former: undefined });
      else if (c.former) c.result = "unshow";
    }
    return HttpResponse.json(ownView());
  }),
  // like the service: q reads the name, «Имя у меня» and the card of everybody, limit cuts the rows, not the counts
  http.get("/api/v1/people", ({ request }) => {
    const asked = new URL(request.url).searchParams;
    const needle = (asked.get("q") ?? "").toLocaleLowerCase();
    const limit = Number(asked.get("limit") ?? 200);
    const hit = (r: Row) =>
      `${r.name} ${r.label ?? ""} ${r.about ?? r.card?.about ?? ""}`.toLocaleLowerCase().includes(needle);
    const rows = peopleMock.rows;
    const shown = rows.filter(
      (r) =>
        !r.removed &&
        hit(r) &&
        !rows.some((x) => x.one && x.one === r.one && x !== r && rows.indexOf(x) > rows.indexOf(r)),
    );
    const removed = rows.filter((r) => r.removed && hit(r));
    const strangers = peopleMock.strangers.filter(hit);
    return HttpResponse.json({
      me: me(),
      met: shown.slice(0, limit).map((r) => ({ ...view(r), writers: r.writers ?? [] })),
      met_count: shown.length,
      removed: removed.length,
      removed_rows: removed.slice(0, limit).map(view),
      not_met: strangers.slice(0, limit).map(view),
      not_met_count: strangers.length,
      pass: false,
      get: peopleMock.get,
      servers: peopleMock.servers,
    });
  }),
  http.put("/api/v1/people/settings", async ({ request }) => {
    const { get } = (await request.json()) as { get?: boolean };
    if (get !== undefined) peopleMock.get = get;
    return HttpResponse.json({ pass: false, get: peopleMock.get });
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
