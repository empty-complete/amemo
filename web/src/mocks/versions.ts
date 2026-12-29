// Versions of one record in the mocks (contract: /records/{ref}/versions…, /versions/undo, /crystals/{id}/versions).
// One sample record (VERSIONED) has a version in the cloud crystal «Лаборатория». Tests choose what the service would
// answer through versionsMock: the state of the pair, the role, the connection, an old server, the answer «Оставить мою»,
// a failure of the next action, and the crystal summary. Every state the contract names can be served.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { crystalOf } from "./crystals";
import { db, newId, rememberEdit, sampleWriter } from "./db";

type S = components["schemas"];
export type VersionState = S["VersionState"];

export const VERSIONED = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
export const CLOUD_REF = "atm:0193b7c2-5e1a-7d40-9f2e-0000000c100b";
export const LAB = { id: "0193b7c2-0000-7000-8000-0000000000c1", name: "Лаборатория" };
export const MINE = { id: "0193b000-0000-7000-8000-000000000001", name: "Основной" };

const rev = (n: number) => `0193b7c2-0000-7000-8000-0000000f${n.toString(16).padStart(4, "0")}`;
/** Revision ids of the sample graph. */
export const R = {
  shared: rev(1),
  mine2: rev(2),
  mine3: rev(3),
  service: rev(5),
  lab2: rev(12),
  lab3: rev(13),
  branch: rev(21),
  proposal: rev(22),
};
export const ITEM = "0193b7c2-0000-7000-8000-0000000e0b01";
const ANNA: S["VersionPerson"] = {
  name: "Анна",
  others: false,
  agent: null,
  observed_model: null,
  effort: null,
};
const ME_PERSON: S["VersionPerson"] = {
  name: "Вы",
  others: false,
  agent: null,
  observed_model: null,
  effort: null,
};
const PETR: S["VersionPerson"] = {
  name: "Пётр",
  others: false,
  agent: null,
  observed_model: null,
  effort: null,
};

const CATALYST: S["VersionPerson"] = { ...ANNA, name: null, agent: "model:keeper" };

/** The program itself: nobody known wrote this revision. */
const PROGRAM: S["VersionPerson"] = {
  name: null,
  others: true,
  agent: null,
  observed_model: null,
  effort: null,
};

/** What the mock answers; tests change it, resetVersions() puts it back. */
export const versionsMock = {
  news: {} as Record<string, { ref: string; version: string }>,
  sample: null as { cloud: typeof LAB; author: string; synced: string } | null,
  undo: null as { changeset: string; ref: string; revision: number; state: VersionState | null } | null,
  /** null (the default in tests): the record has no other version (RecordView.versions absent); the browser
   * mocks start with "newer" */
  state: null as VersionState | null,
  role: "member" as "reader" | "member" | "admin",
  connection: "online" as S["VersionConnection"],
  server: "ok" as "ok" | "old",
  kept: false,
  dot: false,
  /** the next action answers with this problem code (version_moved, needs_connection, digest_mismatch, …) */
  fail: null as string | null,
  /** one revision only */
  single: false,
  /** an update of amemo wrote my newest text anew in a new form: the true head, no version for a reader */
  technical: false,
  /** my second version is Catalyst's: he obeyed the words of the note */
  obeyed: false,
  badSign: false,
  /** somebody wrote in the crystal after the suggestion began: it is merged, not accepted at once */
  since: false,
  /** the suggestion was not accepted; the answer reopen makes it wait again */
  declined: false,
  /** the review item of the suggestion: a new one each time it waits again */
  item: ITEM,
  /** the cloud record (CLOUD_REF) has no own version yet: its text may be copied into a personal crystal */
  ownMissing: false,
  /** the same record in other cloud crystals: RecordView.versions.family of CLOUD_REF */
  family: [] as S["FamilyMember"][],
  places: 2,
  /** the texts of a joining come in pieces, with what one side alone wrote; false: a server of 0.1.0a19 */
  laid: true,
  /** state "retired": why the cloud record is out of use there and what took its place */
  retired: { status: "rejected" } as Pick<NonNullable<S["RecordVersions"]["other"]>, "status" | "into">,
  /** who would read a cloud text in the main personal crystal: RecordView.versions of my record, and of a cloud
   * record without an own version; a cloud record with an own version carries none, as the service */
  exposes: { chats: [] as { id: string; name: string }[], catalyst: false },
  /** the same for the cloud and branch lines of the graph, a value of its own (the line, not the opened record) */
  lineExposes: { chats: [] as { id: string; name: string }[], catalyst: false },
  summary: {
    running: null as S["CrystalVersions"]["running"],
    done: 0,
    total: 812,
    shared: 412,
    counts: { same: 380, newer: 20, mine_newer: 0, sets_only: 7, look: 5, kept: 0, equal: 0 },
    later: false,
    /** the running or last bulk run: readable after a reload until the next run or its undo */
    last: null as S["CrystalVersionsRun"] | null,
  },
  /** what the actions received, newest last */
  calls: [] as { path: string; body: unknown }[],
};
export const cloudCrystal = () => versionsMock.sample?.cloud ?? LAB;
const earlier = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const who = (name: string): S["VersionPerson"] => ({ ...ME_PERSON, name });
const ownerHead = () => {
  const n = db.views[VERSIONED]?.revision ?? 3;
  return db.show && n > 3 ? rev(100 + n) : R.mine3;
};
const initial = JSON.stringify(versionsMock);
export function resetVersions() {
  Object.assign(versionsMock, JSON.parse(initial));
}

const problem = (status: number, code: string, detail = code) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const MARK: Partial<Record<VersionState, S["OtherVersion"]["state"]>> = {
  newer: "newer",
  mine_newer: "mine_newer",
  apart_clean: "apart",
  apart_same: "apart",
  retired: "retired",
};

/** RecordView.versions of a record, or undefined (no versions this login may read). */
export function recordVersions(ref: string): S["RecordVersions"] | undefined {
  const m = versionsMock;
  if (ref === CLOUD_REF && m.ownMissing)
    return {
      total: 1,
      other: null,
      dot: false,
      family: m.family,
      // who would read the cloud text in the main personal crystal: the record menu asks (svc2-1)
      exposes: m.exposes,
      can: { update: false, merge: false, keep: false, send: false, own: true, compare: false },
      send_off: null,
    };
  if (m.state === null || (ref !== VERSIONED && ref !== CLOUD_REF)) return undefined;
  const member = m.role !== "reader";
  const online = m.connection === "online";
  const sendOff: S["RecordVersions"]["send_off"] = !member
    ? "reader"
    : !online
      ? "offline"
      : m.server === "old"
        ? "old_server"
        : null;
  const live = !["gone", "own_retired", "unknown"].includes(m.state);
  const quiet = m.kept && (m.state === "newer" || m.state.startsWith("apart"));
  return {
    total: 2,
    other: {
      ref: ref === CLOUD_REF ? VERSIONED : CLOUD_REF,
      crystal: ref === CLOUD_REF ? MINE : cloudCrystal(),
      state: m.state,
      // a suggestion: its author and time; head stays the main cloud text
      who: m.state === "suggested_mine" ? ME_PERSON : m.state === "suggested_other" ? PETR : ANNA,
      at: m.state.startsWith("suggested") ? "2026-12-22T10:00:00Z" : "2026-12-21T14:02:00Z",
      places: m.state === "apart_same" ? m.places : 0,
      kept: m.kept,
      synced_at: m.sample?.synced ?? "2026-12-23T09:00:00Z",
      connection: m.connection,
      head: R.lab3,
      mine: ref === CLOUD_REF,
      proposal: m.state.startsWith("suggested") ? m.item : null,
      suggested: m.state.startsWith("suggested") ? R.proposal : null,
      ...(m.sample && {
        who: who(ref === CLOUD_REF ? db.person.name : m.sample.author),
        at: db.views[ref === CLOUD_REF ? VERSIONED : CLOUD_REF]?.recorded_at ?? earlier(2),
        head: ref === CLOUD_REF ? ownerHead() : R.lab3,
      }),
      ...(m.state === "retired" && ref === VERSIONED ? m.retired : {}),
    },
    dot: m.dot || quiet,
    ...(ref === CLOUD_REF ? {} : { exposes: m.exposes }),
    can: {
      update: live && m.state !== "same" && m.state !== "mine_newer" && ref === VERSIONED,
      merge: live && m.state.startsWith("apart") && ref === VERSIONED,
      keep: live && ["newer", "apart_clean", "apart_same", "retired"].includes(m.state) && !m.kept,
      send:
        live &&
        sendOff === null &&
        ["mine_newer", "apart_clean", "apart_same"].includes(m.state) &&
        ref === VERSIONED,
      own: false,
      compare: m.state !== "gone",
    },
    send_off: sendOff,
  };
}

/** SearchHit.other_version and RecordSummary.other_version: a mark only for newer, apart and retired. */
export function otherVersion(ref: string): S["OtherVersion"] | undefined {
  const s = versionsMock.state;
  const mark = s ? MARK[s] : undefined;
  if (!mark || ref !== VERSIONED || versionsMock.kept) return undefined;
  return { ref: CLOUD_REF, crystal: cloudCrystal(), state: mark };
}

/** GET /records?versions=…: does the sample record fall in this summary row. */
export function inVersionsRow(ref: string, row: string | null): boolean {
  if (!row) return true;
  const s = versionsMock.state;
  const rowOf: Partial<Record<VersionState, string>> = {
    newer: "newer",
    mine_newer: "mine_newer",
    apart_clean: "look",
    apart_same: "look",
    retired: "look",
    unknown: "look",
  };
  return ref === VERSIONED && s !== null && (versionsMock.kept ? row === "kept" : rowOf[s] === row);
}

function node(id: string, line: string, n: number, over: Partial<S["VersionNode"]> = {}): S["VersionNode"] {
  return {
    id,
    wire: id,
    code: id.slice(-7),
    line,
    n,
    parents: [],
    at: "2026-12-20T10:00:00Z",
    who: ME_PERSON,
    current: false,
    shared: false,
    merge: false,
    sent: false,
    only_yours: false,
    kept: false,
    has_text: true,
    can: [],
    ...over,
  };
}

/** The own current dot offers sending exactly when the strip's can.send does (the service's rule). */
function sendable(): boolean {
  return recordVersions(VERSIONED)?.can.send ?? false;
}

/** ?revision= or ?at=: a dot id, its last 7 signs or more, or a number on the line of the opened record; the
 * answer says whether it is there. */
function wanted(
  nodes: S["VersionNode"][],
  ref: string,
  revision: string | null,
): S["VersionGraph"]["wanted"] {
  if (revision === null) return null;
  const line = ref === CLOUD_REF ? "lab" : "mine";
  const numbered = /^\d+$/.test(revision)
    ? nodes.find((n) => n.line === line && n.n === Number(revision))
    : undefined;
  const signs = revision.replaceAll("-", "");
  const tail = /^[0-9a-f]{7,32}$/.test(signs);
  const fit = nodes.filter((n) => tail && n.id.replaceAll("-", "").endsWith(signs));
  const found = numbered ?? (fit.length === 1 ? fit[0] : undefined);
  return { revision, id: found?.id ?? null, found: found !== undefined };
}

function graph(ref: string, revision: string | null = null): S["VersionGraph"] {
  const m = versionsMock;
  const own: S["VersionLine"] = {
    id: "mine",
    ref: VERSIONED,
    kind: "own",
    crystal: MINE,
    who: null,
    other_device: false,
    head: R.mine3,
    state: null,
    base: null,
    synced_at: null,
    connection: null,
    answer: null,
    can: [],
    retired: false,
  };
  const view = db.views[ref];
  if (m.sample && view && ref !== VERSIONED && ref !== CLOUD_REF) {
    const nodes = Array.from({ length: view.revision }, (_, i) => {
      const n = view.revision - i;
      const event = db.events.find((e) => e.ref === ref && e.revision === n);
      const agent = event?.agent ?? view.agent;
      const person = event?.credit?.person ?? view.credit?.person;
      const author = agent.startsWith("model:")
        ? { ...ME_PERSON, name: null, agent }
        : { ...who(person?.name ?? db.person.name), uid: person?.uid };
      return node(rev(n), "mine", n, {
        at: event?.at ?? view.recorded_at,
        who: author,
        current: i === 0,
        parents: n > 1 ? [rev(n - 1)] : [],
        can: i ? ["take"] : [],
      });
    });
    const head = rev(view.revision);
    const versions: S["VersionLine"][] = [{ ...own, ref, crystal: crystalOf(ref), head }];
    const edit = pendingEdit(ref);
    if (edit) {
      const { item, proposed } = edit;
      nodes.push(
        node(item.id, "mine", view.revision + 1, {
          at: item.created_at,
          who: { ...ME_PERSON, name: null, agent: proposed.agent },
          parents: [head],
          can: ["take"],
        }),
      );
    }
    const other = m.news[ref];
    const remote = other && db.views[other.ref];
    if (other && remote) {
      const author = remote.credit?.person;
      nodes.push(
        node(other.version, "lab", remote.revision, {
          who: { ...who(author?.name ?? m.sample.author), uid: author?.uid },
          at: remote.recorded_at,
          current: true,
          can: ["take", "merge"],
        }),
      );
      versions.push({
        ...own,
        id: "lab",
        ref: other.ref,
        kind: "cloud",
        crystal: m.sample.cloud,
        head: other.version,
        state: "apart_same",
        connection: m.connection,
        synced_at: m.sample.synced,
        can: ["compare"],
      });
    }
    const named = wanted(nodes, ref, revision);
    return {
      shown: named?.id ?? head,
      versions,
      nodes,
      next: null,
      shortened: false,
      server: m.server,
      wanted: named,
    };
  }
  if (m.single || m.state === null) {
    const nodes = [node(R.shared, "mine", 1, { current: true, event: { kind: "created" } })];
    const named = wanted(nodes, ref, revision);
    return {
      shown: named?.id ?? R.shared,
      versions: [{ ...own, head: R.shared }],
      nodes,
      next: null,
      shortened: false,
      server: m.server,
      wanted: named,
    };
  }
  const cloud: S["VersionLine"] = {
    id: "lab",
    ref: CLOUD_REF,
    kind: "cloud",
    crystal: cloudCrystal(),
    who: null,
    other_device: false,
    head: R.lab3,
    state: m.state,
    base: m.state === "unknown" ? null : R.shared,
    synced_at: m.sample?.synced ?? "2026-12-23T09:00:00Z",
    connection: m.connection,
    answer: m.kept
      ? { id: "0193b7c2-0000-7000-8000-0000000a0001", answer: "keep", at: "2026-12-22T08:00:00Z" }
      : null,
    can: ["compare", "different"],
    retired: m.state === "retired",
    exposes: m.lineExposes,
  };
  const versions = [own, cloud];
  const take: S["VersionNode"]["can"] = ref === CLOUD_REF ? ["own"] : ["take", "merge"];
  const nodes = [
    node(R.mine3, "mine", 3, {
      current: true,
      parents: [R.mine2],
      at: "2026-12-23T08:00:00Z",
      only_yours: true,
      can: sendable() ? ["send"] : [],
    }),
    node(R.lab3, "lab", 3, {
      current: true,
      parents: [R.lab2],
      who: ANNA,
      at: "2026-12-21T14:02:00Z",
      can: take,
    }),
    node(R.lab2, "lab", 2, {
      parents: [R.shared],
      who: PETR,
      at: "2026-12-20T12:00:00Z",
      kept: m.kept,
      // an older accepted cloud revision: a member may write it again there
      can: m.role === "reader" ? take : [...take, "restore"],
    }),
    node(R.mine2, "mine", 2, {
      ...(m.badSign ? { sign: { state: "bad" as const, date: null } } : {}),
      ...(m.obeyed ? { who: CATALYST, did: ["link", "tag"] } : {}),
      parents: [R.shared],
      at: "2026-12-19T09:00:00Z",
      only_yours: true,
      can: ["take"],
    }),
    node(R.shared, "mine", 1, {
      shared: true,
      at: "2026-12-10T09:00:00Z",
      can: ["take"],
      event: { kind: "created" },
    }),
  ];
  if (m.sample) {
    const current = db.views[VERSIONED]?.revision ?? 3;
    for (const dot of nodes) {
      dot.who = dot.line === "lab" ? who(m.sample.author) : who(db.person.name);
      if (dot.id === R.mine2) dot.who = { ...ME_PERSON, name: null, agent: "model:claude-code" };
      dot.at = earlier((3 - dot.n) * 48 + (dot.line === "lab" ? 2 : 1));
      if (dot.id === R.mine3 && current > 3) Object.assign(dot, { current: false, can: ["take"] });
    }
    for (let n = 4; n <= current; n++) {
      const event = db.events.find((e) => e.ref === VERSIONED && e.revision === n);
      const merge = !!event?.merge;
      const dot = node(rev(100 + n), "mine", n, {
        who: who(db.person.name),
        at: event?.at ?? earlier(0),
        parents: merge ? [own.head, R.lab3] : [own.head],
        merge,
        current: n === current,
        can: n === current ? [] : ["take"],
      });
      nodes.unshift(dot);
      own.head = dot.id;
    }
    if (cloud.answer) cloud.answer.at = earlier(0);
  }
  const newest = nodes[0];
  if (m.technical && newest) {
    own.head = R.service;
    nodes.splice(
      0,
      1,
      node(R.service, "mine", 4, {
        current: true,
        technical: true,
        parents: [R.mine3],
        who: PROGRAM,
        at: "2026-12-23T08:30:00Z",
        can: newest.can,
      }),
      { ...newest, current: false, can: ["take"] },
    );
  }
  if (m.state === "suggested_other" || m.state === "suggested_mine") {
    versions.push({
      id: "branch",
      ref: CLOUD_REF,
      kind: "branch",
      crystal: LAB,
      who: m.state === "suggested_mine" ? ME_PERSON : PETR,
      other_device: m.state === "suggested_mine",
      head: R.proposal,
      state: m.state,
      base: R.lab2,
      synced_at: "2026-12-23T09:00:00Z",
      connection: m.connection,
      answer: null,
      can: ["compare"],
      retired: false,
      exposes: m.lineExposes,
    });
    const mineProposal = m.state === "suggested_mine";
    // the rule of the service: accepted without a look only while nobody wrote there after it began
    const answers: S["VersionNode"]["can"] =
      m.role === "reader" ? [] : mineProposal ? ["withdraw"] : [m.since ? "merge" : "accept", "branch"];
    if (answers.length > 1 && ref !== CLOUD_REF) answers.push("take");
    nodes.splice(
      2,
      0,
      node(R.proposal, "branch", 4, {
        parents: [R.lab2],
        who: mineProposal ? ME_PERSON : PETR,
        sent: mineProposal,
        ...(m.declined
          ? { event: { kind: "declined" as const }, can: take }
          : { proposal: m.item, can: answers }),
      }),
    );
  }
  const named = wanted(nodes, ref, revision);
  return {
    shown: named?.id ?? (m.sample && ref === CLOUD_REF ? cloud.head : own.head),
    versions,
    nodes,
    next: null,
    shortened: false,
    server: m.server,
    wanted: named,
  };
}

function pendingEdit(ref: string) {
  if (!db.show) return;
  const item = db.reviewItems.find((i) => i.ref === ref && i.reason === "edit" && i.state === "queued");
  const proposed = item && db.reviewViews[item.id]?.proposed;
  if (item && proposed) return { item, proposed };
}

export function proposedText(ref: string, n: number) {
  const view = db.views[ref];
  if (view && n === view.revision + 1) return pendingEdit(ref)?.proposed.payload;
}

/** RecordView.version_count: the rows of «Версии» without the technical ones; revision — a record alone. */
export function versionCount(ref: string, revision: number): number {
  if (versionsMock.news[ref] || pendingEdit(ref)) return revision + 1;
  return recordVersions(ref) ? graph(ref).nodes.filter((n) => !n.technical).length : revision;
}

/** What a version of the sample says in the place of these words of my present text. */
const PRESENT = "часто выше 90 %";
const WORDS: Record<string, string> = {
  [R.shared]: "иногда выше 80 %",
  [R.mine2]: "иногда выше 90 %",
  [R.lab2]: "часто выше 85 %",
  [R.lab3]: "почти всегда выше 90 %",
  [R.proposal]: "часто выше 85 %, а весной и 95 %",
};

/** The text of GET /records/{ref}?revision=n; without n — the present one of that record. */
export function versionPayload<T>(ref: string, n: number | null, payload: T): T {
  if (versionsMock.state === null || versionsMock.single) return payload;
  const stored = n === null ? undefined : (proposedText(ref, n) ?? db.revisions[ref]?.[n]);
  if (db.show && stored) return stored as T;
  if (db.show && ref === CLOUD_REF && n === db.views[ref]?.revision) return payload;
  if (db.show && ref !== VERSIONED && ref !== CLOUD_REF) return payload;
  if (db.show && (ref === CLOUD_REF || (n && n < 3))) {
    payload = (db.revisions[VERSIONED]?.[3] ?? db.views[VERSIONED]?.payload) as T;
  }
  const { versions, nodes } = graph(ref);
  const lines = versions.filter((l) => l.ref === ref);
  const node =
    n === null
      ? nodes.find((x) => x.id === lines[0]?.head)
      : nodes.find((x) => x.n === n && lines.some((l) => l.id === x.line));
  const words = node && WORDS[node.id];
  return words ? JSON.parse(JSON.stringify(payload).replace(PRESENT, words)) : payload;
}

const point = (id: string, ref = VERSIONED): S["VersionPoint"] => {
  if (db.show) {
    const { nodes, versions } = graph(ref);
    const dot = nodes.find((x) => x.id === id);
    const line = versions.find((x) => x.id === dot?.line);
    if (dot && line?.ref) {
      const name = line.kind === "own" ? "mine" : (line.crystal?.name ?? line.id);
      return { revision_id: id, ref: line.ref, line: name, n: dot.n, who: dot.who, at: dot.at };
    }
  }
  const mine = [R.shared, R.mine2, R.mine3].includes(id);
  const n = { [R.shared]: 1, [R.mine2]: 2, [R.mine3]: 3, [R.lab2]: 2, [R.lab3]: 3 }[id] ?? 1;
  return {
    revision_id: id,
    ref: mine ? VERSIONED : CLOUD_REF,
    line: mine ? "mine" : LAB.name,
    n,
    who: mine ? ME_PERSON : ANNA,
    at: "2026-12-21T14:02:00Z",
  };
};

const CHANGES: S["VersionChange"][] = [
  {
    field: "body",
    slot: "ru",
    kind: "text",
    from: "Толщина стекла 6 мм.",
    to: "Толщина стекла 8 мм.",
    added: [],
    removed: [],
  },
  {
    field: "tags",
    slot: null,
    kind: "set",
    from: null,
    to: null,
    added: [{ label: "закалка", ref: null }],
    removed: [],
  },
];

/** The result digest of a merge preview with this many choices: the write takes only it (as the service does). */
export const resultDigest = (chosen: number) => `sha256:result-${chosen}`;

const chosenOf = (body: Record<string, unknown> | null) =>
  Array.isArray(body?.choices) ? (body.choices as S["VersionChoice"][]) : [];

/** What Анна alone wrote in the other text: it is taken, unless one leaves it out. */
export const ADDED: S["VersionPlace"] = {
  id: "t1",
  field: "body",
  slot: "ru",
  name: null,
  lang: "ru",
  part: 9,
  own_text: true,
  base: "",
  mine: "",
  other: "Стекло хранят стоя.",
  both_allowed: true,
  side: "other",
};

function textAt(p: S["VersionPoint"]) {
  const view = db.views[p.ref];
  if (!view) return "";
  const payload = versionPayload(p.ref, p.n, view.payload) as { body?: { ru?: string } };
  return payload.body?.ru ?? "";
}

function changes(from: string, to: string): S["VersionChange"][] {
  if (from === to) return [];
  return [{ field: "body", slot: "ru", kind: "text", from, to, added: [], removed: [] }];
}

function samplePreview(chosen: S["VersionChoice"][], ref: string): S["VersionMergePreview"] {
  const pair = versionsMock.news[ref];
  const base = point(R.shared, ref);
  const heads = pair
    ? { mine: rev(db.views[ref]?.revision ?? 1), other: pair.version }
    : { mine: ownerHead(), other: R.lab3 };
  const mine = textAt(point(heads.mine, ref));
  const other = textAt(point(heads.other, ref));
  const choice = chosen.find((c) => c.id === "p1");
  const texts = { mine, other, both: [mine, other].join("\n\n"), text: choice?.text ?? "" };
  const ru = texts[choice?.take ?? "mine"];
  const place = { ...ADDED, id: "p1", part: 1, base: textAt(base), mine, other };
  delete place.side;
  return {
    base,
    heads,
    digest: "sha256:mock",
    joined: 0,
    places: [place],
    texts: { "body.ru": [{ id: place.id }] },
    result: {
      payload: { ...db.views[ref]?.payload, body: { ru } },
      changes: changes(mine, ru),
      digest: resultDigest(chosen.length),
      open: choice ? 0 : 1,
    },
    status: "needs_review",
    exposes: versionsMock.exposes,
  };
}

export function mergePreview(
  body: Record<string, unknown> | null = null,
  ref = VERSIONED,
): S["VersionMergePreview"] {
  const m = versionsMock;
  if (m.sample) return samplePreview(chosenOf(body), ref);
  // no shared past proven (state unknown): no base, every difference is a place
  const unproven = m.state === "unknown";
  const places: S["VersionPlace"][] =
    m.state === "apart_same" || unproven
      ? Array.from({ length: m.places }, (_, i) => ({
          id: `p${i + 1}`,
          field: "body",
          slot: "ru",
          name: null,
          lang: "ru",
          part: 3 + i,
          own_text: true,
          base: unproven ? null : "Толщина 4 мм.",
          mine: "Толщина 6 мм.",
          other: "Толщина 8 мм.",
          both_allowed: true,
        }))
      : [];
  const chosen = chosenOf(body);
  const pieces = [{ text: "Стекло калёное." }, ...places.map(({ id }) => ({ id })), { id: ADDED.id }];
  return {
    base: unproven ? null : point(R.shared),
    digest: "sha256:mock",
    heads: { mine: R.mine3, other: R.lab3 },
    joined: unproven ? 0 : 4,
    places,
    ...(m.laid && places.length ? { taken: [ADDED], texts: { "body.ru": pieces } } : {}),
    result: {
      payload: { kind: "note", body: { ru: "Толщина стекла 6 мм." } },
      changes: CHANGES,
      digest: resultDigest(chosen.length),
      open: places.filter((x) => !chosen.some((c) => c.id === x.id)).length,
    },
    status: "needs_review",
    exposes: m.exposes,
  };
}

const done = (ref: string, over: Partial<S["VersionActionResult"]> = {}): S["VersionActionResult"] => ({
  ref,
  revision: 4,
  revision_id: rev(4),
  changeset_id: "0193b7c2-0000-7000-8000-0000000c5001",
  answer: "0193b7c2-0000-7000-8000-0000000a0002",
  status: "needs_review",
  ...over,
});

/** The id of the item under which a suggestion waits again. */
const nextItem = (id: string) => `${id.slice(0, -2)}${String(Number(id.slice(-2)) + 1).padStart(2, "0")}`;

/** Common refusals of an action: a stored failure, a reader, no connection, an old server. */
function refused(kind: "local" | "server" | "send"): Response | undefined {
  const m = versionsMock;
  if (m.fail) {
    const code = m.fail;
    m.fail = null;
    const status =
      code === "reader_cannot_send" || code === "person_required"
        ? 403
        : code === "template_check"
          ? 422
          : 409;
    return problem(status, code);
  }
  if (kind === "local") return undefined;
  if (m.role === "reader") return problem(403, kind === "send" ? "reader_cannot_send" : "forbidden");
  if (m.connection !== "online") return problem(409, "needs_connection");
  if (m.server === "old") return problem(409, "old_server");
  return undefined;
}

async function record(path: string, request: Request) {
  const body = await request
    .clone()
    .json()
    .catch(() => null);
  versionsMock.calls.push({ path, body });
  return body as Record<string, unknown> | null;
}

export const RUN_CHANGESET = "0193b7c2-0000-7000-8000-0000000c5002";
/** A run as the service answers it: no changeset before the first batch is written. */
const runOf = (
  action: S["CrystalVersionsRun"]["action"],
  state: S["CrystalVersionsRun"]["state"],
  done: number,
  total: number,
): S["CrystalVersionsRun"] => ({
  action,
  state,
  done,
  skipped: 0,
  total,
  changeset_id: (action === "update" || action === "merge_sets") && done > 0 ? RUN_CHANGESET : null,
  pairing: action === "pair_equal" ? "0193b7c2-0000-7000-8000-0000000c5003" : null,
});

function saveVersions() {
  const { state, undo } = versionsMock;
  if (db.show) db.show.versions = { state, undo };
}

export function revertedVersion(changeset: string) {
  const undo = versionsMock.undo;
  if (!undo || undo.changeset !== changeset) return;
  versionsMock.state = undo.state;
  versionsMock.undo = null;
  saveVersions();
}

/** A version taken or joined in the walkthrough becomes the same head in the reader, history and editor. */
function applyVersion(ref: string, payload: unknown, merge: boolean) {
  const view = db.views[ref];
  const row = db.records.find((r) => r.ref === ref);
  if (!row || !view || !payload) return problem(409, "version_moved");
  const changeset = crypto.randomUUID();
  const revision = view.revision + 1;
  versionsMock.undo = { changeset, ref, revision, state: versionsMock.state };
  rememberEdit(ref, changeset);
  const at = earlier(0);
  const written = sampleWriter();
  Object.assign(view, written, { revision, payload, recorded_at: at });
  Object.assign(row, written, { label: view.payload.label.ru, recorded_at: at });
  const event = {
    type: "revision",
    id: newId("task"),
    ref,
    at,
    ...written,
    revision,
    label: row.label,
    merge,
    changeset,
  };
  db.events.push(event as (typeof db.events)[number]);
  if (ref === VERSIONED) {
    const same = JSON.stringify(payload) === JSON.stringify(db.views[CLOUD_REF]?.payload);
    versionsMock.state = same ? "same" : "mine_newer";
  }
  saveVersions();
  db.save();
  const revision_id = ref === VERSIONED ? ownerHead() : rev(revision);
  return HttpResponse.json(done(ref, { revision, revision_id, changeset_id: changeset }));
}

const BASE = "/api/v1/records/:ref/versions";
export const handlersVersions = [
  http.get(BASE, ({ params, request }) => {
    const asked = new URL(request.url).searchParams;
    return HttpResponse.json(graph(String(params.ref), asked.get("revision") ?? asked.get("at")));
  }),
  http.get(`${BASE}/compare`, ({ params, request }) => {
    const url = new URL(request.url);
    const from = url.searchParams.get("from") ?? ownerHead();
    const to = url.searchParams.get("to") ?? R.lab3;
    if (db.show) {
      const a = point(from, String(params.ref));
      const b = point(to, String(params.ref));
      const diff = changes(textAt(a), textAt(b));
      return HttpResponse.json({ from: a, to: b, same: !diff.length, changes: diff });
    }
    const same = versionsMock.state === "same" || from === to;
    return HttpResponse.json({ from: point(from), to: point(to), same, changes: same ? [] : CHANGES });
  }),
  http.post(`${BASE}/merge/preview`, async ({ params, request }) => {
    const body = await record("merge/preview", request);
    return refused("local") ?? HttpResponse.json(mergePreview(body, String(params.ref)));
  }),
  http.post(`${BASE}/merge`, async ({ params, request }) => {
    const body = await record("merge", request);
    const fail = refused("local");
    if (fail) return fail;
    const choices = (body?.choices as unknown[] | undefined) ?? [];
    // only the text the preview showed is written: its result digest comes back
    if (body?.digest !== resultDigest(choices.length)) return problem(409, "version_moved");
    if (
      (versionsMock.state === "apart_same" || versionsMock.state === "unknown") &&
      choices.length < versionsMock.places
    )
      return problem(400, "choice_missing");
    if (db.show) {
      const ref = String(params.ref);
      return applyVersion(ref, mergePreview(body, ref).result.payload, true);
    }
    return HttpResponse.json(done(String(params.ref)));
  }),
  http.post(`${BASE}/take`, async ({ params, request }) => {
    const body = await record("take", request);
    if (db.show) {
      const ref = String(params.ref);
      const p = point(String(body?.revision ?? R.lab3), ref);
      const payload = versionPayload(p.ref, p.n, db.views[p.ref]?.payload);
      const edit = pendingEdit(ref);
      const applied = applyVersion(ref, payload, false);
      if (applied.ok && edit && edit.item.id === p.revision_id) {
        edit.item.state = "done";
        const view = db.views[ref];
        if (view) view.open_items = view.open_items.filter((item) => item.id !== edit.item.id);
        db.save();
      }
      return applied;
    }
    return refused("local") ?? HttpResponse.json(done(String(params.ref)));
  }),
  http.post(`${BASE}/keep`, async ({ params, request }) => {
    await record("keep", request);
    const fail = refused("local");
    if (fail) return fail;
    versionsMock.kept = true;
    return HttpResponse.json(
      done(String(params.ref), { revision: null, revision_id: null, changeset_id: null, status: null }),
    );
  }),
  http.post(`${BASE}/own`, async ({ request }) => {
    await record("own", request);
    return (
      refused("local") ??
      HttpResponse.json(
        done(VERSIONED, { created: true, revision: 1, revision_id: rev(31), kind_changed: null }),
      )
    );
  }),
  http.post(`${BASE}/send/preview`, async ({ request }) => {
    await record("send/preview", request);
    const m = versionsMock;
    // the service's order: no connection, a reader, places both changed (merge first), then the server's features
    const blocked: S["VersionSendPreview"]["blocked"] =
      m.connection !== "online"
        ? "offline"
        : m.role === "reader"
          ? "reader"
          : m.state === "apart_same" && m.places > 0
            ? "places_open"
            : m.server === "old"
              ? "old_server"
              : null;
    if (m.sample) {
      const body = db.views[VERSIONED]?.payload ?? {};
      const diff = changes(textAt(point(R.lab3)), textAt(point(ownerHead())));
      return HttpResponse.json({
        crystal: m.sample.cloud,
        digest: "sha256:3f1c",
        body,
        changes: diff,
        new_tags: [],
        files: [],
        mentions: [],
        mentions_total: 0,
        blocked,
        only_yours: 1,
        parent_proven: true,
        places: m.state === "apart_same" ? m.places : 0,
      } satisfies S["VersionSendPreview"]);
    }
    return (
      refused("local") ??
      HttpResponse.json({
        crystal: LAB,
        digest: "sha256:3f1c",
        body: { kind: "note", text: { ru: "Толщина стекла 6 мм." }, tags: ["стекло"] },
        changes: CHANGES,
        new_tags: ["закалка"],
        files: [
          {
            object: "obj:0193b7c2-0000-7000-8000-0000000f0a01",
            name: "паспорт-стекла.pdf",
            kind: "file",
            media_type: "application/pdf",
            url: null,
            retrieved_at: null,
          },
          {
            object: "obj:0193b7c2-0000-7000-8000-0000000f0a02",
            name: "ГОСТ 30698",
            kind: "web",
            media_type: "text/html",
            url: "https://example.org/gost-30698",
            retrieved_at: "2026-12-20T10:00:00Z",
          },
        ],
        mentions: [{ label: "Мой черновик", ref: "atm:0193b7c2-5e1a-7d40-9f2e-000000000016" }],
        mentions_total: 1,
        blocked,
        only_yours: 2,
        parent_proven: true,
        places: m.state === "apart_same" ? m.places : 0,
      } satisfies S["VersionSendPreview"])
    );
  }),
  http.post(`${BASE}/send`, async ({ params, request }) => {
    const body = await record("send", request);
    const fail = refused("send");
    if (fail) return fail;
    if (body?.digest !== "sha256:3f1c") return problem(409, "digest_mismatch");
    if (versionsMock.state === "apart_same" && versionsMock.places > 0) return problem(409, "places_open");
    return HttpResponse.json(
      done(String(params.ref), {
        revision: null,
        revision_id: null,
        changeset_id: null,
        proposal: ITEM,
        status: null,
      }),
    );
  }),
  http.post(`${BASE}/different`, async ({ params, request }) => {
    await record("different", request);
    return (
      refused("local") ??
      HttpResponse.json(
        done(String(params.ref), {
          revision: null,
          revision_id: null,
          changeset_id: null,
          status: null,
        }),
      )
    );
  }),
  http.post(`${BASE}/proposals/:id/preview`, async ({ request }) => {
    const body = await record("proposals/preview", request);
    return refused("server") ?? HttpResponse.json({ ...mergePreview(body), take_whole: CHANGES.slice(0, 1) });
  }),
  http.post(`${BASE}/proposals/:id`, async ({ params, request }) => {
    const body = await record("proposals", request);
    const fail = refused("server");
    if (fail) return fail;
    const m = versionsMock;
    if (body?.answer === "accept") {
      const choices = chosenOf(body).length;
      // without the digest of a preview: only while nobody wrote there after the suggestion began
      if (body.digest === undefined ? m.since : body.digest !== resultDigest(choices))
        return problem(409, "version_moved");
      if ((m.state === "apart_same" || m.state === "unknown") && choices < m.places)
        return problem(400, "choice_missing");
    }
    if (body?.answer === "branch") m.declined = true;
    if (body?.answer === "reopen" && m.declined) {
      m.declined = false;
      m.item = nextItem(m.item);
    }
    // the merge of an accepted suggestion is a changeset that can be reverted
    const taken = body?.answer === "accept" || body?.answer === "take";
    return HttpResponse.json(
      done(String(params.ref), {
        proposal: body?.answer === "reopen" ? m.item : String(params.id),
        ...(taken ? {} : { changeset_id: null }),
        answer: null,
      }),
    );
  }),
  http.post("/api/v1/versions/undo", async ({ request }) => {
    const body = await record("undo", request);
    const fail = refused("local");
    if (fail) return fail;
    const s = versionsMock.summary;
    if (s.last?.changeset_id && body?.changeset === s.last.changeset_id) s.last = null;
    if (body?.answer) versionsMock.kept = false;
    const undo = versionsMock.undo;
    if (undo && body?.changeset === undo.changeset) {
      const { ref, revision } = undo;
      const view = db.views[ref];
      if (view?.revision !== revision) return problem(409, "version_moved");
      const row = db.records.find((r) => r.ref === ref);
      const payload = db.revisions[ref]?.[revision - 1];
      const previous = db.events.find((e) => e.ref === ref && e.revision === revision - 1);
      const recorded_at = previous?.at ?? earlier(1);
      const written = sampleWriter(previous?.agent, previous?.person ?? db.person);
      Object.assign(view, written, { revision: revision - 1, payload, recorded_at });
      if (row) Object.assign(row, written, { label: view.payload.label.ru, recorded_at });
      db.events = db.events.filter((e) => e.ref !== ref || e.revision !== revision);
      revertedVersion(undo.changeset);
      db.save();
    }
    return HttpResponse.json({ undone: 1, skipped: 0 });
  }),
  http.get("/api/v1/crystals/:id/versions", ({ params }) => {
    if (params.id !== cloudCrystal().id) return problem(404, "crystal_not_found");
    const s = versionsMock.summary;
    if (versionsMock.sample) {
      const { state, kept } = versionsMock;
      s.counts.same = Number(state === "same");
      s.counts.mine_newer = Number(state === "mine_newer");
      s.counts.look = Number(state === "apart_same" && !kept);
      s.counts.kept = Number(kept);
    }
    const run = s.last;
    if (s.running && run) {
      s.done = Math.min(s.done + 10, run.total);
      s.last = runOf(run.action, s.done < run.total ? "running" : "done", s.done, run.total);
      if (s.done >= run.total) s.running = null;
    }
    return HttpResponse.json({
      crystal: cloudCrystal(),
      running: s.running,
      done: s.done,
      total: s.total,
      shared: s.shared,
      counts: s.counts,
      stamp: "stamp-1",
      synced_at: versionsMock.sample?.synced ?? "2026-12-23T09:00:00Z",
      later: s.later,
      last: s.last,
      exposes: versionsMock.exposes,
    } satisfies S["CrystalVersions"]);
  }),
  http.post("/api/v1/crystals/:id/versions", async ({ request }) => {
    const body = (await record("crystal", request)) ?? {};
    const fail = refused("local");
    if (fail) return fail;
    const s = versionsMock.summary;
    const action = String(body.action) as S["CrystalVersionsRun"]["action"];
    if (action === "later") {
      s.later = true;
      return HttpResponse.json(runOf("later", "done", 0, 0));
    }
    if (action === "stop") {
      const run = s.last;
      s.running = null;
      if (run?.state === "running") s.last = runOf(run.action, "stopped", s.done, run.total);
      return HttpResponse.json({
        ...runOf(run?.action ?? "stop", "stopped", s.done, run?.total ?? 0),
        action: "stop",
      });
    }
    if (body.stamp !== "stamp-1") return problem(409, "stamp_stale");
    if (action === "pair_equal")
      return HttpResponse.json(runOf("pair_equal", "done", s.counts.equal, s.counts.equal));
    s.running = action as "update" | "merge_sets";
    s.done = 0;
    // the total is fixed at the click
    const total = action === "update" ? s.counts.newer : s.counts.sets_only;
    s.last = runOf(action, "running", 0, total);
    return HttpResponse.json(s.last, { status: 202 });
  }),
];
