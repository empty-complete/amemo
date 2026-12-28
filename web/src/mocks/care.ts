// Care of documents (settings of a20, section 5) on the sample. The lines are counted from the rows of
// documents.ts: a press changes the list and the number together. A job takes two questions of the page: the
// first finds it at its half, the second finds it ended. careMock.show: usual; empty — nothing to do;
// waiting — the first look goes on; failed — the base does not answer.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { documentRows, FILTERS, makeCards, problem, type Row } from "./documents";

type S = components["schemas"];
type Job = S["CareJob"];
type Kind = Job["kind"];
type Line = S["CareLine"];
type Offer = NonNullable<Job["result"]["offers"]>[number];
export type CareState = "usual" | "empty" | "waiting" | "failed";

const KINDS: Kind[] = ["care_look", "care_find", "care_keep", "care_cards", "care_scans", "care_extra"];
const MINUTE = 60_000;
/** Bytes of the text of one earlier version. */
const TEXT = 60_000;
const id = (n: number) => `0190f0e0-0000-7000-8000-${String(n).padStart(12, "0")}`;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();
const now = () => new Date().toISOString();

const fresh = () => ({
  state: "usual" as CareState,
  /** a press of this kind is refused with this code (ocr_unavailable); the job care_keep ends with it */
  refuse: {} as Partial<Record<Kind, string>>,
  requests: [
    {
      id: id(1),
      name: "protocol-ms1.pdf",
      path: "D:\\Загрузки\\protocol-ms1.pdf",
      client: "Claude Code",
      asked: "2026-12-26T09:30:00Z",
    },
  ] as NonNullable<Line["items"]>,
  trash: 1,
  changed: 1,
  duplicates: 1,
  scans: 2,
  texts: 4,
  /** when the last whole look ended; null — nobody has looked yet */
  checked: ago(180) as string | null,
  jobs: {} as Partial<Record<Kind, Job>>,
  /** jobs the page has asked about once */
  half: new Set<Kind>(),
  /** «Указать папку»: the search of this folder offers a file of the same work */
  folder: false,
  offers: [] as Offer[],
  made: 10,
});

export const careMock = {
  ...fresh(),
  reset() {
    Object.assign(careMock, fresh());
  },
  show(state: CareState) {
    careMock.reset();
    careMock.state = state;
    if (state === "empty") {
      Object.assign(careMock, { requests: [], trash: 0, changed: 0, duplicates: 0, scans: 0, texts: 0 });
      careMock.checked = ago(1);
      documentRows.set(documentRows.listed.filter((r) => r.card !== null && r.state === "in_place"));
    }
    if (state === "waiting") {
      careMock.checked = null;
      careMock.jobs.care_look = { ...job("care_look", 20_000), done: 8_200, result: { changed: 0 } };
    }
  },
};

function job(kind: Kind, total: number): Job {
  const at = { started_at: now(), stopped_at: null, finished_at: null };
  return { id: id(careMock.made++), kind, state: "running", total, done: 0, failed: 0, ...at, result: {} };
}

const size = (rows: Row[]) => rows.reduce((bytes, r) => bytes + (r.size ?? 0), 0);
const inState = (state: Row["state"]) => documentRows.listed.filter((r) => r.state === state);
const toPlace = (moved: (r: Row) => boolean) =>
  documentRows.set(documentRows.listed.map((r) => (moved(r) ? { ...r, state: "in_place" } : r)));

function extra() {
  const spare = inState("copy");
  return { copies: spare.length, texts: careMock.texts, bytes: size(spare) + careMock.texts * TEXT };
}

function lines(): Line[] {
  const waiting = inState("no_place");
  const files = waiting.map((r) => ({
    digest: r.digest ?? "",
    name: r.name ?? r.label,
    size: r.size ?? 0,
    cited: r.records,
  }));
  const spare = extra();
  const all: Line[] = [
    { code: "requests", count: careMock.requests.length, items: careMock.requests },
    { code: "zotero_trash", count: careMock.trash },
    { code: "not_found", count: inState("not_found").length },
    { code: "no_place", count: files.length, bytes: size(waiting), files },
    { code: "changed", count: careMock.changed, records: 2 * careMock.changed },
    { code: "duplicates", count: careMock.duplicates },
    { code: "no_card", count: documentRows.listed.filter((r) => r.card === null).length },
    { code: "scans", count: careMock.scans },
    { code: "extra", count: spare.copies + spare.texts, ...spare },
  ];
  return all.filter((line) => line.count > 0);
}

function status(): S["CareStatus"] {
  const look = careMock.jobs.care_look;
  const ended = look ? (look.finished_at ?? look.stopped_at) : careMock.checked;
  return {
    checked_at: careMock.checked,
    partial: look?.state === "stopped",
    due: look?.state !== "running" && (!ended || Date.now() - Date.parse(ended) > 10 * MINUTE),
    jobs: KINDS.flatMap((kind) => careMock.jobs[kind] ?? []),
  };
}

function view(): S["DocumentCare"] {
  const shown = (filter: string) => documentRows.listed.filter(FILTERS[filter] ?? (() => false)).length;
  const filters = {
    all: documentRows.listed.length,
    drafts: shown("drafts"),
    proposals: shown("proposals"),
    copy: shown("copy"),
    removed: documentRows.removed.length,
  };
  return { lines: lines(), filters, ...status() };
}

/** What each job leaves behind: its result, and the rows and numbers it changed. */
const ENDS: Record<Kind, (one: Job) => void> = {
  care_look: (one) => {
    careMock.checked = one.finished_at;
    one.result = { changed: 0 };
  },
  care_find: (one) => {
    const lost = inState("not_found");
    careMock.offers = (careMock.folder ? lost : []).map((r) => ({
      id: id(careMock.made++),
      card: r.card ?? r.id,
      label: r.label,
      name: "report-v2.pdf",
    }));
    one.done = 0;
    one.result = { found: 0, left: lost.length, bound: 0, cut: false, offers: careMock.offers };
  },
  care_keep: (one) => {
    if (careMock.refuse.care_keep) {
      one.failed = one.done;
      one.done = 0;
      one.result = { code: careMock.refuse.care_keep as Job["result"]["code"] };
    } else careMock.trash = 0;
  },
  care_cards: () => {
    makeCards();
  },
  care_scans: () => {
    careMock.scans = 0;
  },
  care_extra: (one) => {
    one.result = { ...extra(), stay: 0 };
    careMock.texts = 0;
    toPlace((r) => r.state === "copy");
  },
};

/** One question of the page about the jobs. */
function step() {
  if (careMock.state === "waiting") return;
  for (const kind of KINDS) {
    const one = careMock.jobs[kind];
    if (one?.state !== "running") continue;
    if (!careMock.half.has(kind)) {
      careMock.half.add(kind);
      one.done = Math.floor((one.total ?? 0) / 2);
      if (kind === "care_scans") one.result = { name: "journal-1987.pdf", page: 3, pages: 12 };
      continue;
    }
    Object.assign(one, { state: "done", done: one.total ?? 0, finished_at: now(), result: {} });
    ENDS[kind](one);
  }
}

/** A job as the presses answer it: without its result. */
const bare = (one: Job) =>
  HttpResponse.json(Object.fromEntries(Object.entries(one).filter(([name]) => name !== "result")));

function start(kind: Kind, total: number) {
  const running = careMock.jobs[kind];
  if (running?.state === "running") return kind === "care_look" ? bare(running) : problem(409, "job_running");
  const refused = careMock.refuse[kind];
  if (refused && kind !== "care_keep") return problem(409, refused);
  const made = job(kind, total);
  careMock.half.delete(kind);
  careMock.jobs[kind] = made;
  return bare(made);
}

const jobOf = (one: unknown) => KINDS.map((kind) => careMock.jobs[kind]).find((made) => made?.id === one);
const down = () => (careMock.state === "failed" ? problem(503, "db_unavailable") : undefined);

function answered(one: unknown) {
  const left = careMock.requests.filter((r) => r.id !== one);
  const known = left.length < careMock.requests.length;
  careMock.requests = left;
  return known;
}

export const handlersCare = [
  http.get("*/api/v1/documents/care", () => {
    step();
    return down() ?? HttpResponse.json(view());
  }),
  http.get("*/api/v1/documents/care/jobs", () => {
    step();
    return down() ?? HttpResponse.json(status());
  }),
  http.post("*/api/v1/documents/care/look", () => start("care_look", documentRows.listed.length)),
  http.post("*/api/v1/documents/care/find", async ({ request }) => {
    careMock.folder = Object.keys((await request.json()) as object).length > 0;
    return start("care_find", inState("not_found").length);
  }),
  http.post("*/api/v1/documents/care/keep", () => start("care_keep", careMock.trash)),
  http.post("*/api/v1/documents/care/cards", () =>
    start("care_cards", documentRows.listed.filter((r) => r.card === null).length),
  ),
  http.post("*/api/v1/documents/care/scans", () => start("care_scans", careMock.scans)),
  http.post("*/api/v1/documents/care/extra", async ({ request }) => {
    const shown = (await request.json()) as { copies: number; texts: number };
    const spare = extra();
    if (spare.copies > shown.copies || spare.texts > shown.texts) return problem(409, "care_changed");
    return start("care_extra", spare.copies);
  }),
  // «Стоп» and «Продолжить» of these jobs; another id goes to its own mock
  http.post("*/api/v1/documents/jobs/:id/stop", ({ params }) => {
    const one = jobOf(params.id);
    if (!one) return undefined;
    if (one.state === "running") Object.assign(one, { state: "stopped", stopped_at: now() });
    return bare(one);
  }),
  http.post("*/api/v1/documents/jobs/:id/continue", ({ params }) => {
    const one = jobOf(params.id);
    if (!one) return undefined;
    if (one.state === "stopped") Object.assign(one, { state: "running", stopped_at: null });
    return bare(one);
  }),
  // «Это он» and «Нет»
  http.post("*/api/v1/documents/find/apply", async ({ request }) => {
    const { ids = [], no = [] } = (await request.json()) as { ids?: string[]; no?: string[] };
    const taken = careMock.offers.filter((o) => ids.includes(o.id));
    if (taken.length < ids.length) return problem(409, "ticket_unavailable");
    const declined = careMock.offers.filter((o) => no.includes(o.id)).length;
    careMock.offers = careMock.offers.filter((o) => !ids.includes(o.id) && !no.includes(o.id));
    toPlace((r) => taken.some((o) => o.card === r.card));
    const found = careMock.jobs.care_find;
    if (found) found.result = { ...found.result, offers: careMock.offers };
    return HttpResponse.json({ added: taken.length, ...(no.length ? { declined } : {}) });
  }),
  // the file an agent asks for, and the files that wait for a place
  http.post("*/api/v1/documents/requests/:id/accept", ({ params }) =>
    answered(params.id) ? HttpResponse.json({ added: [], refused: [] }) : problem(404, "not_found"),
  ),
  http.post("*/api/v1/documents/requests/:id/decline", ({ params }) =>
    answered(params.id) ? HttpResponse.json({ declined: 1 }) : problem(404, "not_found"),
  ),
  http.post("*/api/v1/documents/held/save", async ({ request }) => {
    const { digests } = (await request.json()) as { digests?: string[] };
    const saved = inState("no_place").filter((r) => !digests || digests.includes(r.digest ?? ""));
    toPlace((r) => saved.includes(r));
    return HttpResponse.json({ saved: saved.length });
  }),
];
