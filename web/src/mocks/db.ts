// Изменяемое хранилище моков: всё, что записано через /submit, сразу видно чтению.
// Тесты зовут reset() после каждого теста; в браузере состояние живёт до перезагрузки.
import type { components } from "../api/schema";
import cardFx from "./fixtures/card-e3.json";
import type changesFx from "./fixtures/changes.json";
import foldersFx from "./fixtures/folders.json";
import graphFx from "./fixtures/graph-base.json";
import objectsFx from "./fixtures/objects-b.json";
import recordsFx from "./fixtures/records.json";
import viewsFx from "./fixtures/records-b.json";
import reviewItemsFx from "./fixtures/review-items.json";
import reviewViewsFx from "./fixtures/review-views.json";
import templatesFx from "./fixtures/templates.json";
import type { Own } from "./people";
import type { Given } from "./rights";
import type { versionsMock } from "./versions";

const clone = <T>(x: T): T => structuredClone(x);

/** The main crystal has the id of the base (fixtures/base.json). */
export const MAIN_CRYSTAL = "0193b000-0000-7000-8000-000000000001";
/** The id of the key made on this computer. */
export const MADE_ID = "jv5yl7W5ArXzS7iJxD_Ki5yBmxfvkNLuY4VYsRPR9C0";

type Grant = components["schemas"]["CloudGrant"];
// each shape of a row by itself: a record of any shape may lie outside a folder
type Row<T> = T extends unknown ? Omit<T, "folder"> & { folder: string | null } : never;
type Summary = Row<(typeof recordsFx.items)[number]> & {
  merged?: boolean;
  asks?: boolean;
  credit?: components["schemas"]["RevisionCredit"];
};
type Credit = Pick<components["schemas"]["RecordView"], "credit" | "person">;
type Relations = Pick<components["schemas"]["RecordView"], "merge" | "distinct">;
type View = (typeof viewsFx)[keyof typeof viewsFx] & Credit & Relations;
type Card = typeof cardFx;
type Obj = (typeof objectsFx)[keyof typeof objectsFx];
type Template = (typeof templatesFx)[number];
type Event = (typeof changesFx.events)[number] & Record<string, unknown> & Credit;
type GNode = (typeof graphFx.nodes)[number];
type GEdge = (typeof graphFx.edges)[number] & { note?: components["schemas"]["LinkView"]["note"] };
type SampleState = {
  mode: "sample" | "first";
  wizard: boolean;
  card?: Own;
  gone?: string[];
  snapshots?: components["schemas"]["Backup"][];
  styles?: components["schemas"]["ReferenceStyle"][];
  hiddenStyles?: components["schemas"]["ReferenceStyle"][];
  documents?: components["schemas"]["DocumentRow"][];
  proposals?: components["schemas"]["CardProposal"][];
  forgotten?: string[];
  versions?: Pick<typeof versionsMock, "state" | "undo">;
  rights?: {
    version: number;
    given: [string, Given][];
    chosen: [string, components["schemas"]["CatalystPolicyMode"]][];
  };
  vetoes?: components["schemas"]["LinkVetoView"][];
  merges?: Record<string, { survivor: string; retired: string; previous: GEdge[]; added: string[] }>;
  edits: Record<string, Record<string, { row: Summary; view: View }>>;
};
export interface Task {
  id: string;
  kind: "parse";
  object: string;
  version: number;
  note: string | null;
  state: "open" | "claimed" | "done" | "cancelled";
  created_by: string;
  claimed_by: null;
  claimed_until: null;
}

function folderPaths(): string[] {
  const out: string[] = [];
  const walk = (fs: typeof foldersFx.folders) => {
    for (const f of fs) {
      out.push(f.path);
      walk(f.children as never);
    }
  };
  walk(foldersFx.folders);
  return out;
}

function fresh() {
  return {
    show: null as SampleState | null,
    records: clone(recordsFx.items) as Summary[],
    away: {} as Record<string, { before: string; at: string }>,
    busy: [] as string[],
    liveDrafts: {} as Record<string, components["schemas"]["LiveDraft"]>,
    views: clone(viewsFx) as Record<string, View>,
    card: clone(cardFx) as Card,
    objects: clone(objectsFx) as Record<string, Obj>,
    templates: clone(templatesFx) as Template[],
    /** What the person added to a kind out of the box (PUT /templates/{code}/page), by its code. */
    kindPages: {} as Record<string, Pick<components["schemas"]["TemplateView"], "start" | "added">>,
    folders: folderPaths(),
    events: [] as Event[],
    graph: { nodes: [] as GNode[], edges: [] as GEdge[] },
    tasks: [] as Task[],
    reviewItems: clone(reviewItemsFx) as (typeof reviewItemsFx)[number][],
    reviewViews: clone(reviewViewsFx) as Record<string, (typeof reviewViewsFx)[keyof typeof reviewViewsFx]>,
    decisions: [] as { id: string; outcome: string; by: string; at: string }[],
    submits: 0,
    /** The answers of /submit by client_key: a packet sent twice is written once. */
    answered: {} as Record<string, Record<string, unknown>>,
    /** Прежние тела записей по номеру ревизии: GET /records/{ref}?revision=n. */
    revisions: {} as Record<string, Record<number, unknown>>,
    /** Crystals of the base (main first); a record without a placement is in the main one. */
    crystals: [{ id: MAIN_CRYSTAL, name: "Основной", main: true, created_at: "2026-01-10T09:00:00Z" }] as {
      id: string;
      name: string;
      main: boolean;
      purpose?: "inbox" | "agent_inbox" | "catalyst";
      created_at: string;
      retired?: boolean;
      /** A team crystal connected on this device: its exchange (GET /crystals). */
      remote?: Record<string, unknown> | null;
    }[],
    placement: {} as Record<string, string>,
    /** Projects bound on this device (GET /projects): root, crystal, its name, state and dates. */
    projects: [] as {
      root: string;
      crystal: string;
      crystal_name: string | null;
      state: "pending" | "trusted";
      requested_at: string;
      decided_at: string | null;
    }[],
    /** The person of this service (GET /identity): the display name signs their records. */
    person: { uid: "0193b000-0000-7000-8000-0000000000a0", name: "anna", agent: "person:anna" },
    /** The private key of the person (net-5): its state and id; the secret is never in a mock either. It is
     * here already, as after the first step; a test of a new amemo begins with noKey() of mocks/people. */
    key: { state: "open", id: MADE_ID, saved: null, was: [] } as {
      state: "none" | "open" | "locked" | "absent" | "missing" | "no_work";
      id: string | null;
      saved: string | null;
      was: string[];
      /** The person went on from the first step without a key (POST /people/me/step). */
      skipped?: boolean;
    },
    /** Apps with access (GET /cloud-access/grants): in force, and switched off by a restore of a copy. */
    access: { grants: [], restored: [] } as { grants: Grant[]; restored: Grant[] },
    /** Fields over the session fixture (an e2e run seeds { local: true } for the person of the local app). */
    session: {} as { local?: boolean; role?: components["schemas"]["Session"]["role"] },
  };
}

const KEY = "amemo.mock.db";
const stored = (key = KEY) => {
  try {
    const v = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(key);
    return v ? (JSON.parse(v) as ReturnType<typeof fresh>) : null;
  } catch {
    return null;
  }
};

/** В браузере состояние моков живёт в sessionStorage вкладки: переход по адресу его не теряет. */
export const db = { ...fresh(), ...(stored() ?? {}), reset() {}, save() {} };
/** Bytes selected in this tab stay in memory and never enter session storage. */
export const uploads = new Map<string, ArrayBuffer>();
db.reset = () => {
  uploads.clear();
  Object.assign(db, fresh());
};

export const graphEdges = () => (db.show ? db.graph.edges : [...graphFx.edges, ...db.graph.edges]);
export const edgeId = ({ src, rel, dst }: GEdge) => `${src}~${rel}~${dst}`;

export const live = (r: { status: string }) => !["deprecated", "superseded", "rejected"].includes(r.status);

/** Catalyst's own notes have their own branch in the library. */
export function inLibrary(row: { ref: string; status: string }, query?: URLSearchParams) {
  if (!query?.has("status") && !live(row)) return false;
  if (query?.has("author") || query?.has("writer") || query?.has("crystal")) return true;
  return db.views[row.ref]?.agent !== "model:keeper";
}

/** A document stands under «Документы»: neither the lists of records nor their counts have its card. */
export const card = (row: { ref: string; kind_or_class: string }) =>
  row.kind_or_class === "document" && "bib" in (db.views[row.ref]?.payload ?? {});

/** The record, its current text and the change feed name the same writer. */
export function sampleWriter(agent = db.person.agent, by: components["schemas"]["PersonRef"] = db.person) {
  const person = agent.startsWith("person:") ? { uid: by.uid, name: by.name } : undefined;
  return { agent, person, credit: { writer: agent, person } };
}

/** Keep the walkthrough and the first launch separate from each other and from ordinary browser tests. */
export function openSample(mode: "sample" | "first") {
  const saved = stored(`${KEY}.${mode}`);
  db.reset();
  if (saved?.show?.mode === mode) {
    saved.show.edits ??= {};
    Object.assign(db, saved);
  }
  return !!db.show;
}

db.save = () => {
  try {
    if (typeof sessionStorage === "undefined") return;
    const { reset: _r, save: _s, ...data } = db;
    sessionStorage.setItem(db.show ? `${KEY}.${db.show.mode}` : KEY, JSON.stringify(data));
  } catch {
    // хранилище недоступно — состояние до перезагрузки
  }
};

/** Keep the status, credit and list fields that are outside the previous payload. */
export function rememberEdit(ref: string, changeset: string) {
  const view = db.views[ref];
  const row = db.records.find((r) => r.ref === ref);
  if (!db.show || !view || !row) return;
  db.show.edits[changeset] ??= {};
  db.show.edits[changeset][ref] = clone({ view, row });
  db.revisions[ref] = { ...db.revisions[ref], [view.revision]: view.payload };
}

export function restoreEdit(ref: string, changeset: string) {
  const before = db.show?.edits[changeset]?.[ref];
  const current = db.views[ref];
  if (!before || !current || current.revision !== before.view.revision + 1) return false;
  for (const open of before.view.open_items) {
    const item = db.reviewItems.find((i) => i.id === open.id);
    if (item && item.reason === "edit") item.state = open.state;
  }
  db.views[ref] = before.view;
  db.records = db.records.map((r) => (r.ref === ref ? before.row : r));
  db.events = db.events.filter((e) => e.ref !== ref || e.changeset !== changeset);
  return true;
}

/** Undo a new thought, only while the person has not changed it since. */
export function retireSample(ref: string, back = false) {
  const view = db.views[ref];
  const row = db.records.find((r) => r.ref === ref);
  if (!view || !row || view.revision !== 1 || !!db.away[ref] !== back) return false;
  if (back) {
    view.status = row.status = db.away[ref]?.before ?? "verified";
    delete db.away[ref];
    Reflect.deleteProperty(view, "away_at");
  } else {
    const at = new Date().toISOString();
    db.away[ref] = { before: row.status, at };
    view.status = row.status = "deprecated";
    Object.assign(view, { away_at: at });
  }
  db.save();
  return true;
}

let n = 0;
/** Короткий уникальный ref в стиле UUIDv7 образца. */
export function newId(prefix: "atm" | "ent" | "obj" | "task") {
  n += 1;
  const tail = (Date.now() % 1e10).toString(16).padStart(9, "0") + n.toString(16).padStart(3, "0");
  const hex = `0193b7c2-5e1a-7d40-9f2e-${tail.slice(-12)}`;
  return prefix === "obj" || prefix === "task" ? hex : `${prefix}:${hex}`;
}

/** Дерево папок со счётчиками из записей — как ответ службы. */
export function folderTree(
  /** Records counted (the author and crystal filters of GET /folders). */
  counted: (r: (typeof db.records)[number]) => boolean = () => true,
  /** Folders of the tree (one crystal's tree); the parents of a kept folder stay. */
  kept: (path: string) => boolean = () => true,
) {
  const records = db.records.filter((r) => counted(r) && live(r));
  const count = (p: string) => records.filter((r) => r.folder === p || r.folder?.startsWith(`${p}/`)).length;
  type F = { path: string; name: string; count: number; children: F[] };
  const roots: F[] = [];
  const byPath = new Map<string, F>();
  const paths = db.folders.filter((p) =>
    db.folders.some((q) => (q === p || q.startsWith(`${p}/`)) && kept(q)),
  );
  for (const p of [...paths].sort((a, b) => a.split("/").length - b.split("/").length)) {
    const node: F = { path: p, name: p.split("/").pop() ?? p, count: count(p), children: [] };
    byPath.set(p, node);
    const parent = p.includes("/") ? byPath.get(p.slice(0, p.lastIndexOf("/"))) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  return { folders: roots, unfiled: records.filter((r) => !r.folder).length, total: records.length };
}
