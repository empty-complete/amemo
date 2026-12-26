// Versions of one record in the mocks (contract: /records/{ref}/versions…, /versions/undo, /crystals/{id}/versions).
// One sample record (VERSIONED) has a version in the cloud crystal «Лаборатория». Tests choose what the service would
// answer through versionsMock: the state of the pair, the role, the connection, an old server, «Оставить мою», a
// failure of the next action, and the crystal summary. Every state the contract names can be served.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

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

/** What the mock answers; tests change it, resetVersions() puts it back. */
export const versionsMock = {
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
  /** one revision only: «Других версий нет» */
  single: false,
  /** the cloud record (CLOUD_REF) has no own version yet: «Вести свою версию» */
  ownMissing: false,
  places: 2,
  exposes: { chats: [] as { id: string; name: string }[], catalyst: false },
  summary: {
    running: null as S["CrystalVersions"]["running"],
    done: 0,
    total: 812,
    shared: 412,
    counts: { same: 380, newer: 20, mine_newer: 0, sets_only: 7, look: 5, kept: 0, equal: 0 },
    later: false,
  },
  /** what the actions received, newest last */
  calls: [] as { path: string; body: unknown }[],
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
      crystal: ref === CLOUD_REF ? MINE : LAB,
      state: m.state,
      who: m.state === "suggested_mine" ? ME_PERSON : ANNA,
      at: "2026-12-21T14:02:00Z",
      places: m.state === "apart_same" ? m.places : 0,
      kept: m.kept,
      synced_at: "2026-12-23T09:00:00Z",
      connection: m.connection,
      head: R.lab3,
      mine: ref === CLOUD_REF,
      proposal: m.state.startsWith("suggested") ? ITEM : null,
    },
    dot: m.dot || quiet,
    exposes: m.exposes,
    can: {
      update: live && m.state !== "same" && m.state !== "mine_newer" && ref === VERSIONED,
      merge: live && m.state.startsWith("apart") && ref === VERSIONED,
      keep: live && ["newer", "apart_clean", "apart_same", "retired"].includes(m.state) && !m.kept,
      send: member && online && m.server === "ok" && m.state === "mine_newer",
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
  return { ref: CLOUD_REF, crystal: LAB, state: mark };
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
    folded: 0,
    can: [],
    ...over,
  };
}

function graph(ref: string): S["VersionGraph"] {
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
    can: m.role !== "reader" && m.connection === "online" && m.server === "ok" ? ["send"] : [],
  };
  if (m.single || m.state === null)
    return {
      shown: R.mine3,
      versions: [{ ...own, head: R.shared }],
      nodes: [node(R.shared, "mine", 1, { current: true })],
      next: null,
      shortened: false,
      server: m.server,
    };
  const cloud: S["VersionLine"] = {
    id: "lab",
    ref: CLOUD_REF,
    kind: "cloud",
    crystal: LAB,
    who: null,
    other_device: false,
    head: R.lab3,
    state: m.state,
    base: m.state === "unknown" ? null : R.shared,
    synced_at: "2026-12-23T09:00:00Z",
    connection: m.connection,
    answer: m.kept
      ? { id: "0193b7c2-0000-7000-8000-0000000a0001", answer: "keep", at: "2026-12-22T08:00:00Z" }
      : null,
    can: ["compare", "different"],
  };
  const versions = [own, cloud];
  const take: S["VersionNode"]["can"] = ref === CLOUD_REF ? ["own"] : ["take", "merge"];
  const nodes = [
    node(R.mine3, "mine", 3, {
      current: true,
      parents: [R.mine2],
      at: "2026-12-23T08:00:00Z",
      only_yours: true,
      can: m.role !== "reader" && m.server === "ok" && m.connection === "online" ? ["send"] : [],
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
      can: take,
    }),
    node(R.mine2, "mine", 2, {
      parents: [R.shared],
      at: "2026-12-19T09:00:00Z",
      only_yours: true,
      can: ["take"],
    }),
    node(R.shared, "mine", 1, { shared: true, at: "2026-12-10T09:00:00Z", folded: 14, can: ["take"] }),
  ];
  if (m.state === "suggested_other" || m.state === "suggested_mine") {
    versions.push({
      id: "branch",
      ref: null,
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
    });
    const mineProposal = m.state === "suggested_mine";
    nodes.splice(
      2,
      0,
      node(R.proposal, "branch", 1, {
        parents: [R.lab2],
        who: mineProposal ? ME_PERSON : PETR,
        sent: mineProposal,
        proposal: ITEM,
        can: m.role === "reader" ? [] : mineProposal ? ["withdraw"] : ["accept", "branch"],
      }),
    );
  }
  return { shown: R.mine3, versions, nodes, next: null, shortened: false, server: m.server };
}

const point = (id: string): S["VersionPoint"] => {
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
    field: "text",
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

function mergePreview(): S["VersionMergePreview"] {
  const m = versionsMock;
  // no shared past proven (state unknown): no base, every difference is a place
  const unproven = m.state === "unknown";
  const places: S["VersionPlace"][] =
    m.state === "apart_same" || unproven
      ? Array.from({ length: m.places }, (_, i) => ({
          id: `p${i + 1}`,
          field: "text",
          slot: "ru",
          part: 3 + i,
          base: unproven ? null : "Толщина 4 мм.",
          mine: "Толщина 6 мм.",
          other: "Толщина 8 мм.",
          both_allowed: true,
        }))
      : [];
  return {
    base: unproven ? null : point(R.shared),
    digest: "sha256:mock",
    heads: { mine: R.mine3, other: R.lab3 },
    joined: unproven ? 0 : 4,
    places,
    result: { payload: { kind: "note", text: { ru: "Толщина стекла 6 мм." } }, changes: CHANGES },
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
  changeset_id:
    action === "update" || action === "merge_sets" ? "0193b7c2-0000-7000-8000-0000000c5002" : null,
  pairing: action === "pair_equal" ? "0193b7c2-0000-7000-8000-0000000c5003" : null,
});

const BASE = "/api/v1/records/:ref/versions";
export const handlersVersions = [
  http.get(BASE, ({ params }) => HttpResponse.json(graph(String(params.ref)))),
  http.get(`${BASE}/compare`, ({ request }) => {
    const url = new URL(request.url);
    const from = url.searchParams.get("from") ?? R.mine3;
    const to = url.searchParams.get("to") ?? R.lab3;
    const same = versionsMock.state === "same" || from === to;
    return HttpResponse.json({ from: point(from), to: point(to), same, changes: same ? [] : CHANGES });
  }),
  http.post(`${BASE}/merge/preview`, async ({ request }) => {
    await record("merge/preview", request);
    return refused("local") ?? HttpResponse.json(mergePreview());
  }),
  http.post(`${BASE}/merge`, async ({ params, request }) => {
    const body = await record("merge", request);
    const fail = refused("local");
    if (fail) return fail;
    const choices = (body?.choices as unknown[] | undefined) ?? [];
    if (
      (versionsMock.state === "apart_same" || versionsMock.state === "unknown") &&
      choices.length < versionsMock.places
    )
      return problem(400, "choice_missing");
    return HttpResponse.json(done(String(params.ref)));
  }),
  http.post(`${BASE}/take`, async ({ params, request }) => {
    await record("take", request);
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
      HttpResponse.json(done(VERSIONED, { created: true, revision: 1, revision_id: rev(31) }))
    );
  }),
  http.post(`${BASE}/send/preview`, async ({ request }) => {
    await record("send/preview", request);
    const m = versionsMock;
    const blocked: S["VersionSendPreview"]["blocked"] =
      m.role === "reader"
        ? "reader"
        : m.connection !== "online"
          ? "offline"
          : m.server === "old"
            ? "old_server"
            : null;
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
            kind: "page",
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
        places: 0,
      } satisfies S["VersionSendPreview"])
    );
  }),
  http.post(`${BASE}/send`, async ({ params, request }) => {
    const body = await record("send", request);
    const fail = refused("send");
    if (fail) return fail;
    if (body?.digest !== "sha256:3f1c") return problem(409, "digest_mismatch");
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
    await record("proposals/preview", request);
    return refused("server") ?? HttpResponse.json({ ...mergePreview(), take_whole: CHANGES.slice(0, 1) });
  }),
  http.post(`${BASE}/proposals/:id`, async ({ params, request }) => {
    await record("proposals", request);
    return refused("server") ?? HttpResponse.json(done(String(params.ref), { proposal: String(params.id) }));
  }),
  http.post("/api/v1/versions/undo", async ({ request }) => {
    await record("undo", request);
    return refused("local") ?? HttpResponse.json({ undone: 1, skipped: 0 });
  }),
  http.get("/api/v1/crystals/:id/versions", ({ params }) => {
    if (params.id !== LAB.id) return problem(404, "crystal_not_found");
    const s = versionsMock.summary;
    if (s.running) s.done = Math.min(s.done + 10, s.counts.newer);
    return HttpResponse.json({
      crystal: LAB,
      running: s.running && s.done < s.counts.newer ? s.running : null,
      done: s.done,
      total: s.total,
      shared: s.shared,
      counts: s.counts,
      stamp: "stamp-1",
      synced_at: "2026-12-23T09:00:00Z",
      later: s.later,
      last: null,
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
      s.running = null;
      return HttpResponse.json(runOf("stop", "stopped", s.done, s.counts.newer));
    }
    if (body.stamp !== "stamp-1") return problem(409, "stamp_stale");
    if (action === "pair_equal")
      return HttpResponse.json(runOf("pair_equal", "done", s.counts.equal, s.counts.equal));
    s.running = action as "update" | "merge_sets";
    s.done = 0;
    const total = action === "update" ? s.counts.newer : s.counts.sets_only;
    return HttpResponse.json(runOf(action, "running", 0, total), { status: 202 });
  }),
];
