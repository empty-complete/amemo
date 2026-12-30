import { afterEach, expect, test, vi } from "vitest";
import type { components } from "../api/schema";
import { readLocale } from "../app/i18n";
import { readTheme } from "../app/theme";
import { appsPage, resetApps, row } from "../test/apps";
import fillCases from "../test/documents-fill.json";
import { agentName, writerLine } from "../ui/format";
import { readEffectsChoice } from "../ui/motion/effects";
import { resetConnections } from "./connections";
import { db } from "./db";
import { chatHandlers } from "./handlers-chat";
import { deviceDrafts } from "./handlers-d";
import { documentSettings } from "./handlers-e";
import { resetUpdates } from "./handlers-u";
import { needsMock } from "./needs";
import { server } from "./node";
import { peopleMock } from "./people";
import { rightsMock } from "./rights";
import { prepareShow, showMode, startShow } from "./show";
import { TEAM } from "./team";
import { CLOUD_REF, R, resetVersions, VERSIONED } from "./versions";

type S = components["schemas"];

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  deviceDrafts.clear();
  documentSettings.docs = { path: null, exists: false, locked: false };
  resetConnections();
  resetUpdates();
  vi.useRealTimers();
});

// setup.ts checks the JSON of every call against the OpenAPI contract.
async function call<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const response = await fetch(`${location.origin}/api/v1/${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, path).toBe(true);
  return response.json();
}

test("a tab remembers the walkthrough, with the local owner and no duplicate people", async () => {
  expect(showMode(new URLSearchParams())).toBeNull();
  expect(showMode(new URLSearchParams("?show"))).toBe("sample");
  expect(showMode(new URLSearchParams())).toBe("sample");
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = new Date();
  now.setFullYear(now.getFullYear() + 5);
  vi.setSystemTime(now);
  startShow("sample");
  expect([readLocale(), readTheme(), readEffectsChoice()]).toEqual(["ru", "system", "all"]);
  expect(await call("session")).toMatchObject({ local: true, person: { name: "Мария Лунина" } });
  expect(await call("identity")).toMatchObject({ card_step: "passed" });
  expect(await call("people/me")).toMatchObject({ card: { verified: true, name: "Мария Лунина" } });
  expect(peopleMock.own.card?.sig).toBeTruthy();
  expect(peopleMock.own.card?.about).toBe("Метеоролог станции");
  const members = await call<{ members: { name: string }[] }>(`crystals/${TEAM}/team/members`);
  const names = [db.person.name, ...peopleMock.rows.map((r) => r.name)];
  expect(names).toEqual(["Мария Лунина", "Анна Белова", "Тимур Ким"]);
  expect(members.members.map((m) => m.name)).toEqual(names);
  expect(db.crystals.map((c) => c.name)).toEqual([
    "Основной",
    "Входящие",
    "Каталист",
    "От агентов",
    "Метеостанция",
  ]);
  expect(db.records.length).toBeGreaterThanOrEqual(15);
  expect(new Set(db.records.map((r) => r.ref)).size).toBe(db.records.length);
  const recent = now.getTime() - 366 * 86_400_000;
  for (const row of db.records) {
    expect(Date.parse(row.recorded_at)).toBeGreaterThanOrEqual(recent);
    expect(db.views[row.ref]?.recorded_at).toBe(row.recorded_at);
  }
  expect(db.records.filter((row) => row.kind_or_class === "person").map((row) => row.label)).toEqual([
    "Иван Орлов",
    "Иван Орлов",
  ]);
  const places = (await call<S["Connections"]>("connections")).families.flatMap((f) => f.places);
  expect(places).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "claude-code", state: "connected" }),
      expect.objectContaining({ id: "claude-web", state: "connected" }),
      expect.objectContaining({ id: "codex", state: "not_connected" }),
      expect.objectContaining({ kind: "wsl", state: "connected" }),
    ]),
  );
});

test("the record head, writer filter, changes and versions all name the same person", async () => {
  prepareShow("sample");
  const counts = await call<S["RecordCounts"]>("records/counts?by=author");
  const changes = await call<{ events: S["ChangeEvent"][] }>("changes");
  const names = { maria: "Мария Лунина", belova: "Анна Белова", kim: "Тимур Ким" };
  for (const [id, name] of Object.entries(names)) {
    const agent = `person:${id}`;
    const event = changes.events.find((e) => e.agent === agent && e.ref !== CLOUD_REF);
    expect(agentName(event?.agent, "ru", event?.person)).toBe(name);
    expect(counts.author?.items.find((r) => r.id === agent)?.name).toBe(name);
    const view = await call<S["RecordView"]>(`records/${event?.ref}`);
    expect(writerLine(view.credit?.writer, view.credit?.person, db.person.uid).text).toBe(name);
    expect(view.person).toEqual(view.credit?.person);
    const graph = await call<S["VersionGraph"]>(`records/${event?.ref}/versions`);
    expect(graph.nodes[0]?.who.name).toBe(name);
  }
});

test("the apps page leaves the loading state and shows both Windows and WSL", async () => {
  prepareShow("sample");
  await appsPage();
  expect(row("claude-code")).toHaveTextContent("Claude Code");
  expect(row("claude-code@wsl:Debian")).toHaveTextContent("Debian");
  expect(row("claude-web")).toHaveTextContent("Claude Cloud");
  expect(row("codex")).toHaveTextContent("Codex");
  resetApps();
});

test("first launch signs a card, then the apps step stays passed across reloads", async () => {
  expect(showMode(new URLSearchParams("?show=first"))).toBe("first");
  prepareShow("first");
  expect(await call("identity")).toMatchObject({ card_step: "due" });
  expect(await call("people/me")).toMatchObject({ card: null });
  const { window } = await call<{ window: string }>("identity/window", { for: "card" });
  expect(await call("people/me/sign", { window })).toMatchObject({ card: { verified: true } });
  expect(await call("identity")).toMatchObject({ card_step: "passed" });
  expect(await call("connections")).toMatchObject({ wizard_due: true });
  await call("connections/wizard", {});
  prepareShow("first");
  expect(await call("connections")).toMatchObject({ wizard_due: false });
  expect(await call("identity")).toMatchObject({ card_step: "passed" });
});

test("the cloud grant keeps the actual rights and subsequent choices on reload", async () => {
  prepareShow("sample");
  const who = `grant:${db.access.grants[0]?.id}`;
  const read = () => call<S["Rights"]>(`rights?who=${who}`);
  const initial = await read();
  rightsMock.reset();
  prepareShow("sample");
  expect(await read()).toEqual(initial);
  const change = { who, version: initial.version, crystal: TEAM, mode: "deny" };
  const changed = await call<S["Rights"]>("rights", change, "PUT");
  expect(changed.crystals.find((c) => c.id === TEAM)?.effective).toBe("deny");
  rightsMock.reset();
  prepareShow("sample");
  expect(await read()).toEqual(changed);
});

test("a sign-in waits for its code, becomes a grant and can be undone from news", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  prepareShow("sample");
  const asks = () => call<{ requests: S["CloudSignIn"][] }>("cloud-access/requests");
  const grants = () => call<{ grants: S["CloudGrant"][] }>("cloud-access/grants");
  const id = (await asks()).requests[0]?.id;
  await call(`cloud-access/requests/${id}`, { decision: "approve" });
  expect((await asks()).requests).toMatchObject([{ id, approved: true }]);
  await vi.advanceTimersByTimeAsync(2500);
  const grant = (await grants()).grants.find((g) => g.request_id === id);
  expect(grant).toBeDefined();
  expect((await asks()).requests).toHaveLength(0);
  expect((await call<S["Needs"]>("needs")).items.some((item) => item.kind === "signin")).toBe(false);
  const url = `${location.origin}/api/v1/cloud-access/grants/${grant?.id}`;
  const revoke = await fetch(url, { method: "DELETE" });
  expect(revoke.status).toBe(204);
  expect((await grants()).grants.some((g) => g.request_id === id)).toBe(false);
  expect((await asks()).requests).toMatchObject([{ id, approved: false }]);
});

test("news names records that open, including one pair, and an answer can be undone", async () => {
  prepareShow("sample");
  const { items } = await call<S["Needs"]>("needs");
  expect(items.length).toBeGreaterThan(10);
  const all = items.flatMap((row) => [row, ...row.items]);
  const versions = all.filter((row) => row.kind === "versions");
  expect(versions).toHaveLength(3);
  for (const row of versions) {
    const { version } = row.values as NonNullable<S["NeedValues"]["versions"]>;
    const path = `records/${row.refs[0]?.ref}/versions`;
    const graph = await call<S["VersionGraph"]>(`${path}?revision=${version}`);
    expect(graph.wanted).toMatchObject({ found: true, id: version });
    const node = graph.nodes.find((n) => n.id === version);
    expect(node?.who.name).toBe("Анна Белова");
    const preview = await call<S["VersionMergePreview"]>(`${path}/merge/preview`, {});
    expect(preview.heads.other).toBe(version);
    expect(preview.places[0]?.mine).not.toBe(preview.places[0]?.other);
  }
  for (const row of all) {
    for (const r of row.refs) expect(db.views[r.ref]?.payload.label.ru).toBe(r.title);
  }
  const pair = all.find((row) => row.refs[0]?.title === "Иван Орлов");
  expect(pair?.refs).toHaveLength(2);
  const key = pair?.key ?? "";
  const { undo } = await call<{ undo: string }>(`needs/${key}`, { answer: "right" });
  expect(needsMock.gone.has(key)).toBe(true);
  await call(`needs/answers/${undo}/undo`, {});
  expect(needsMock.gone.has(key)).toBe(false);
});

test("the Orlov pair can be distinguished or merged, including links, then restored", async () => {
  prepareShow("sample");
  const pair = needsMock.rows.find((row) => row.refs[0]?.title === "Иван Орлов");
  const survivor = pair?.refs[0]?.ref ?? "";
  const retired = pair?.refs[1]?.ref ?? "";
  const mark = await call<{ id: string }>("duplicates/distinct", { a: survivor, b: retired });
  expect(await call(`records/${retired}`)).toMatchObject({ distinct: [{ other: { ref: survivor } }] });
  await call(`duplicates/distinct/${mark.id}/withdraw`, {});
  expect(db.views[survivor]?.distinct).toEqual([]);
  const link = { src: retired, dst: VERSIONED, rel: "refines" };
  await call("submit", { proposals: [], links: [link] });
  const preview = await call<S["MergeProposal"]>(`merges/preview?survivor=${survivor}&retired=${retired}`);
  const result = await call<S["MergeResult"]>("merges", { survivor, retired });
  expect(db.views[survivor]?.payload).toEqual(preview.body);
  expect(needsMock.gone.has(pair?.key ?? "")).toBe(true);
  expect(await call(`records/${retired}`)).toMatchObject({ merge: { into: { ref: survivor } } });
  expect(await call(`records/${survivor}/links`)).toMatchObject([{ other: { ref: VERSIONED } }]);
  await call(`merges/${result.id}/undo`, {});
  expect(await call(`records/${retired}/links`)).toMatchObject([{ other: { ref: VERSIONED } }]);
  const again = await call<S["MergeResult"]>("merges", { survivor, retired });
  await call(`changesets/${again.changeset_id}/revert`, {});
  expect(db.views[retired]?.merge?.into).toBeFalsy();
  expect(needsMock.gone.has(pair?.key ?? "")).toBe(false);
});

test("the library, map and list count the same records, with Catalyst in its own crystal", async () => {
  prepareShow("sample");
  const { crystals } = await call<{ crystals: S["Crystal"][] }>("crystals");
  const memory = crystals.find((c) => c.purpose === "catalyst");
  const list = (query: string) =>
    call<{ total: number; items: { ref: string }[] }>(`records?limit=200${query}`);
  const notes = await list("&author=memory");
  expect(notes.total).toBe(3);
  expect(memory?.atoms).toBe(notes.total);
  expect(notes.items.every((r) => db.placement[r.ref] === memory?.id)).toBe(true);
  expect(await call("folders?author=memory")).toMatchObject({ total: notes.total });
  const all = await list("");
  expect(all.items.length).toBe(all.total);
  // the card of a document is in none of the three
  expect(db.records.some((r) => r.kind_or_class === "document")).toBe(true);
  expect(await call("folders?author=library")).toMatchObject({ total: all.total });
  const map = await call<S["GraphResult"]>("graph?limit=all");
  expect(new Set(map.nodes.map((n) => n.ref))).toEqual(new Set(all.items.map((r) => r.ref)));
  expect(map.total).toBe(all.total);
});

test("a capture and an edit use submit and survive a new page in the same tab", async () => {
  prepareShow("sample");
  const crystal = db.crystals.find((c) => c.purpose === "inbox")?.id;
  const proposal = (ru: string) => ({
    target: "atom",
    payload: { kind: "note", label: { ru }, body: { ru }, summary_plain: { ru } },
  });
  const count = async () => {
    const { crystals } = await call<{ crystals: S["Crystal"][] }>("crystals");
    return crystals.find((c) => c.id === crystal)?.atoms ?? 0;
  };
  const before = await count();
  const written = await call<{ changeset_id: string }>("submit", { proposals: [proposal("Обход")] });
  expect(await count()).toBe(before + 1);
  const ref = db.records[0]?.ref ?? "";
  expect(db.placement[ref]).toBe(crystal);
  const out = await call<{ changeset_id: string; retired: string[] }>(
    `changesets/${written.changeset_id}/revert`,
    {},
  );
  expect(out.retired).toEqual([ref]);
  expect(db.views[ref]?.status).toBe("deprecated");
  await call(`changesets/${out.changeset_id}/revert/undo`, {});
  await call("submit", { proposals: [{ ...proposal("Обход мачты"), record_id: ref.slice(4) }] });
  const denied = await fetch(`${location.origin}/api/v1/changesets/${written.changeset_id}/revert`, {
    method: "POST",
    body: "{}",
  });
  expect(denied.status).toBe(409);
  prepareShow("sample");
  expect(await call(`records/${ref}`)).toMatchObject({
    revision: 2,
    payload: { body: { ru: "Обход мачты" } },
  });
  expect(db.records[0]?.label).toBe("Обход мачты");
  const history = await call<S["VersionGraph"]>(`records/${ref}/versions`);
  const [head, old] = history.nodes;
  const diff = await call<S["VersionCompare"]>(
    `records/${ref}/versions/compare?from=${old?.id}&to=${head?.id}`,
  );
  expect(diff.changes[0]).toMatchObject({ from: "Обход", to: "Обход мачты" });
  const map = await call<{ nodes: { ref: string }[]; edges: unknown[] }>("graph?limit=all");
  expect(map.nodes.some((n) => n.ref === ref)).toBe(true);
  expect(map.edges.length).toBeGreaterThan(15);
  expect(db.views[VERSIONED]?.sources.length).toBeGreaterThan(0);
});

test("undo restores tags and the mast note shows its pending edit and Catalyst tag", async () => {
  prepareShow("sample");
  const before = db.records.filter((row) => row.kind_or_class === "person");
  const proposals = before.map(({ ref }) => ({
    target: "atom",
    record_id: ref.slice(4),
    payload: { ...db.views[ref]?.payload, tags: ["обход"] },
  }));
  const tags = await call<{ changeset_id: string }>("submit", { proposals });
  const undo = (id: string) => call<S["RevertResult"]>(`changesets/${id}/revert`, {});
  const result = await undo(tags.changeset_id);
  expect(result.restored).toEqual(before.map((r) => r.ref));
  for (const { ref } of before) {
    expect(db.views[ref]?.revision).toBe(1);
    expect(db.records.find((r) => r.ref === ref)?.tags).not.toContain("обход");
  }
  const item = db.reviewItems.find((i) => i.reason === "edit");
  const path = `records/${item?.ref}`;
  const view = await call<S["RecordView"]>(path);
  const graph = await call<S["VersionGraph"]>(`${path}/versions`);
  expect(view.version_count).toBe(graph.nodes.length);
  const edit = graph.nodes.find((n) => n.id === item?.id);
  const proposed = await call<S["RecordView"]>(`${path}?revision=${edit?.n}`);
  expect(proposed.payload).not.toEqual(view.payload);
  const accepted = await call<S["VersionActionResult"]>(`${path}/versions/take`, {
    revision: edit?.id,
    head: graph.nodes[0]?.id,
  });
  expect(db.reviewItems.find((i) => i.id === item?.id)?.state).toBe("done");
  await call("versions/undo", { changeset: accepted.changeset_id });
  expect(db.reviewItems.find((i) => i.id === item?.id)?.state).toBe("queued");
  const answer = await call<S["NoteAnswered"]>(`${path}/person`, { person: before[0]?.ref });
  expect((await call<S["RecordView"]>(path)).catalyst).toBeUndefined();
  await undo(answer.changeset);
  expect((await call<S["RecordView"]>(path)).catalyst).toEqual(view.catalyst);
  await undo(view.catalyst?.changeset ?? "");
  const restored = await call<S["RecordView"]>(path);
  expect(restored.catalyst).toBeUndefined();
  expect(restored.payload).toMatchObject({ tags: [] });
});

test("the map and both record pages share links written, withdrawn and restored", async () => {
  prepareShow("sample");
  const link = { src: VERSIONED, dst: CLOUD_REF, rel: "refines" };
  const add = () => call("submit", { proposals: [], links: [link] });
  await add();
  const graph = await call<S["GraphResult"]>("graph?limit=all");
  const read = (ref: string) => call<S["LinkView"][]>(`records/${ref}/links`);
  const edges = graph.edges.filter((e) => e.rel !== "about");
  const refs = [...new Set(edges.flatMap(({ src, dst }) => [src, dst]))];
  const pages = new Map(await Promise.all(refs.map(async (ref) => [ref, await read(ref)] as const)));
  for (const { src, dst, rel } of edges) {
    const out = pages.get(src)?.find((l) => l.other.ref === dst && l.rel === rel && l.direction === "out");
    const back = pages.get(dst)?.find((l) => l.other.ref === src && l.rel === rel && l.direction === "in");
    expect(out?.id).toBeTruthy();
    expect(back?.id).toBe(out?.id);
  }
  const id = pages.get(link.src)?.find((l) => l.other.ref === link.dst)?.id;
  const { veto_id } = await call<{ veto_id: string }>(`links/${id}/withdraw`, { reason: "Ошибка" });
  expect((await read(link.dst)).some((l) => l.id === id)).toBe(false);
  expect(await call(`link-vetoes?atom=${link.src}`)).toMatchObject({ total: 1 });
  await add();
  await call(`link-vetoes/${veto_id}/restore`, {});
  expect((await read(link.dst)).some((l) => l.id === id)).toBe(true);
});

test("full search keeps the window's text matches, places and time filter", async () => {
  prepareShow("sample");
  const query = "q=психрометр иней";
  const window = await call<S["Found"]>(`find?${query}`);
  const full = await call<{ items: S["SearchHit"][] }>(`search?${query}`);
  expect(window.records?.items.length).toBeGreaterThan(0);
  for (const { ref, place } of window.records?.items ?? []) {
    const hit = full.items.find((item) => item.ref === ref);
    expect(hit?.recorded_at).toBeTruthy();
    expect(hit?.place).toEqual(place);
    expect(hit?.snippet).toBeTruthy();
  }
  const since = new Date().toISOString();
  expect(await call(`search?${query}&since=${since}`)).toMatchObject({ items: [] });
});

test("a snapshot and file permissions are visible on the next read", async () => {
  prepareShow("sample");
  const saved = await call<S["Backup"]>("backups/snapshot", { with_files: true });
  expect((await call<S["Backup"][]>("backups"))[0]).toMatchObject({ name: saved.name, kind: "snapshot" });
  const manual = (await call<S["DocumentRows"]>("documents")).items.find((r) => r.state === "in_place");
  const file = `objects/${manual?.object}`;
  for (const allowed of [true, false]) {
    await call(`${file}/agents`, { allowed }, "PUT");
    expect(await call(file)).toMatchObject({ agents: allowed });
  }
  const version = `${file}/versions/${manual?.version}`;
  expect(await call(`${version}/copy`, {})).toEqual({ state: "copy" });
  expect(await call(`${version}/copy`, undefined, "DELETE")).toEqual({ state: "in_place" });
  await call(`${file}/forget-text`, {});
  expect(await call(`${version}/text`)).toEqual({ pages: [] });
  expect(await call("documents/find", { paths: ["D:\\Документы"] })).toMatchObject({ found: 1 });
});

test("the walkthrough accepts the same fill requests as the personal service", async () => {
  prepareShow("sample");
  async function add(name: string) {
    const response = await fetch(`${location.origin}/api/v1/documents/add?name=${name}.txt&source=drop`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: `Paper ${name}`,
    });
    const { added } = (await response.json()) as S["DocumentAdded"];
    return added[0]?.card;
  }
  const a = await add("A");
  const b = await add("B");
  const x = (await call<S["DocumentAdded"]>("documents/add", { identifier: "10.1234/absent" })).cards?.[0];
  if (!a || !b || !x) throw new Error("Missing sample cards");
  const tokens = new Map<string, string | string[]>([
    ["$a", a],
    ["$A", a.toUpperCase()],
    ["$b", b],
    ["$x", x],
    ["$max", Array(40).fill(a)],
    ["$over", Array(41).fill(a)],
  ]);
  function expand(_key: string, value: unknown) {
    if (typeof value !== "string") return value;
    return tokens.get(value) ?? value;
  }
  const contents = () => JSON.stringify([db.views[`atm:${a}`], db.views[`atm:${b}`]]);
  const cases: {
    raw?: string;
    body?: unknown;
    status: number;
    code?: string;
    files?: number;
    plan?: string;
    job?: number;
    done?: boolean;
  }[] = fillCases;
  for (const item of cases) {
    const before = contents();
    const body = item.raw ?? JSON.stringify(item.body, expand);
    const response = await fetch(`${location.origin}/api/v1/documents/fill`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const context = JSON.stringify(item);
    expect(response.status, context).toBe(item.status);
    const result = await response.json();
    if (item.code) {
      expect(result, context).toMatchObject({ status: item.status, code: item.code });
    } else if (item.plan) {
      expect(result.plan, context).toEqual(expect.any(String));
      expect(result.plan, context).toBeTruthy();
      if (!tokens.has(item.plan)) tokens.set(item.plan, result.plan);
      expect(result, context).toEqual({ files: item.files, plan: tokens.get(item.plan) });
    } else if (item.files !== undefined) {
      expect(result, context).toEqual({ files: item.files });
    } else if (item.job) {
      expect(result, context).toMatchObject({ job: { kind: "fill", total: item.job } });
    } else {
      expect(item.done, context).toBe(true);
      expect(result, context).toEqual({ written: expect.any(Array), proposal: null });
    }
    if (!item.done && !item.job) expect(contents(), context).toBe(before);
  }
});

test("a file becomes a card, takes missing fields and exports only the chosen document", async () => {
  prepareShow("sample");
  const response = await fetch(`${location.origin}/api/v1/documents/add?name=log.txt&source=drop`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: "Измерения",
  });
  const { added } = (await response.json()) as S["DocumentAdded"];
  const content = `objects/${added[0]?.id}/versions/1/content`;
  const bytes = await fetch(`${location.origin}/api/v1/${content}`);
  expect(await bytes.text()).toBe("Измерения");
  const card = added[0]?.card;
  const cards = [card];
  const doc = `documents/${card}`;
  expect(await call(doc)).toMatchObject({ label: "log.txt", files: [{ object: added[0]?.id }] });
  expect(await call("documents/fill", { cards })).toEqual({ files: 1 });
  expect(await call("documents/fill", { cards, ask: true })).toMatchObject({ written: ["number-of-pages"] });
  expect(await call("documents/lookup", { cards })).toMatchObject({ cards: 1 });
  const { job } = await call<S["LookupResults"]>("documents/lookup", { cards, search: true });
  const picks = [{ card, candidate: 0 }];
  expect(await call("documents/lookup/apply", { job: job.id, picks })).toMatchObject({ written: 1 });
  expect(await call(doc)).toMatchObject({ bib: { "number-of-pages": "1", publisher: "Метеоприбор" } });
  const source = { refs: [`atm:${card}`] };
  for (const format of ["csl", "ris", "bibtex"]) {
    const file = await call<S["ExportFile"]>("references/export", { source, format, paths: false });
    expect(file.count).toBe(1);
    expect(file.text).toContain("log.txt");
  }
  await call("references/styles/fetch", { id: "apa" });
  const table = await call<S["ReferenceStyles"]>("references/styles");
  expect(table.styles.some((s) => s.id === "apa")).toBe(true);
  const records = [VERSIONED];
  await call("zotero/send", { records, files: "none" });
  expect(await call("zotero/send/files", { records, files: "linked" })).toMatchObject({ files: 1 });
  prepareShow("sample");
  expect(await call(doc)).toMatchObject({
    files: [{ state: "not_found" }],
    bib: { publisher: "Метеоприбор" },
  });
});

test("the paper, the reader and the file agree on the document", async () => {
  prepareShow("sample");
  const { items } = await call<S["DocumentRows"]>("documents");
  expect(items.length).toBeGreaterThanOrEqual(6);
  expect(db.views[CLOUD_REF]?.payload.label.ru).not.toBe(db.views[VERSIONED]?.payload.label.ru);
  for (const row of items) {
    const cited = await call<{ items: { id: string }[] }>(`documents/${row.card}/atoms`);
    expect(row.records).toBe(cited.items.length);
    expect(cited.items.map((item) => item.id)).not.toContain(CLOUD_REF.slice(4));
  }
  expect(items.every((r) => r.author && r.year && db.views[`atm:${r.card}`])).toBe(true);
  expect(items.map((r) => r.state)).toEqual(expect.arrayContaining(["not_found", "changing"]));
  const manual = items.find((r) => r.name?.endsWith(".pdf"));
  const doc = await call<S["DocumentCard"]>(`documents/${manual?.card}`);
  expect(doc.bib).toMatchObject({ title: "Руководство МС-1", author: [{ literal: "Метеоприбор" }] });
  const file = doc.files[0];
  const content = `objects/${file?.object}/versions/${file?.version}`;
  const pdf = await fetch(`${location.origin}/api/v1/${content}/content`);
  expect(pdf.headers.get("content-type")).toContain("application/pdf");
  expect((await pdf.arrayBuffer()).byteLength).toBeGreaterThan(100);
  await Promise.all(
    [
      `documents/${file?.object}`,
      `documents/${file?.object}/graph`,
      `documents/${doc.card}/atoms`,
      `documents/${doc.card}/proposals`,
      `documents/${doc.card}/highlights`,
      `objects/${file?.object}`,
      `objects/${file?.object}/around`,
      `${content}/text`,
    ].map((path) => call(path)),
  );
  expect(await call("zotero")).toMatchObject({ enabled: true, zotero: { state: "ready" } });
  expect(await call("zotero/read", {})).toMatchObject({ enabled: true });
  expect(await call("zotero/send/preview", { records: [doc.card] })).toMatchObject({ create: 1, files: 1 });
  await call("zotero/send", { records: [doc.card], files: "none" });
  const list = await call<S["ReferenceList"]>("references/list", { refs: [VERSIONED], style: "ieee" });
  expect(list.text).toContain("Руководство МС-1");
});

test("editing the local text does not join the cloud version after reload", async () => {
  prepareShow("sample");
  const path = `records/${VERSIONED}`;
  const ru = "Проверить показания зимой.";
  const payload = { kind: "note", label: { ru }, body: { ru }, summary_plain: { ru } };
  await call("submit", { proposals: [{ target: "atom", record_id: VERSIONED.slice(4), payload }] });
  resetVersions();
  prepareShow("sample");
  expect(await call(path)).toMatchObject({ revision: 4, versions: { can: { merge: true } } });
  const graph = await call<S["VersionGraph"]>(`${path}/versions`);
  expect(graph.versions.find((v) => v.ref === CLOUD_REF)?.state).toBe("apart_same");
});

test("compare, take, undo and join use the two actual texts of the station", async () => {
  prepareShow("sample");
  const path = `records/${VERSIONED}/versions`;
  const graph = await call<S["VersionGraph"]>(path);
  expect(graph.versions.map((v) => v.crystal?.id)).toContain(TEAM);
  expect(graph.nodes.map((n) => n.who.agent ?? n.who.name)).toEqual(
    expect.arrayContaining(["Мария Лунина", "Анна Белова", "model:claude-code"]),
  );
  const compare = await call<S["VersionCompare"]>(`${path}/compare?from=${R.mine3}&to=${R.lab3}`);
  expect(compare.changes[0]?.to).toContain("почти всегда");
  expect(await call(`${path}/send/preview`, {})).toMatchObject({ crystal: { id: TEAM } });
  const taken = await call<S["VersionActionResult"]>(`${path}/take`, { revision: R.lab3, head: R.mine3 });
  expect(db.views[VERSIONED]?.payload).toEqual(db.views[CLOUD_REF]?.payload);
  resetVersions();
  prepareShow("sample");
  expect(await call(`records/${VERSIONED}`)).toMatchObject({ versions: { other: { state: "same" } } });
  await call("versions/undo", { changeset: taken.changeset_id });
  resetVersions();
  prepareShow("sample");
  expect(db.views[VERSIONED]?.revision).toBe(3);
  const choices = [{ id: "p1", take: "text", text: "Утром выше 90 %." }];
  const preview = await call<S["VersionMergePreview"]>(`${path}/merge/preview`, { choices });
  expect(preview.result.open).toBe(0);
  await call(`${path}/merge`, { choices, digest: preview.result.digest });
  expect(await call(`records/${VERSIONED}`)).toMatchObject({ revision: 4, payload: preview.result.payload });
  expect((await call<S["VersionGraph"]>(path)).nodes[0]?.parents).toEqual([R.mine3, R.lab3]);
});

function talkScene() {
  const { talk, scene } = prepareShow("sample");
  server.use(...chatHandlers(talk, scene));
  return talk;
}

test("a reply grows, can be stopped, then the next reply cites a real record", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const talk = talkScene();
  const path = "chat/conversations/linker";
  const { providers } = await call<{ providers: S["AgentProvider"][] }>("chat/providers");
  expect(providers[0]?.account.label).toBe("lunina@example.org");
  const send = async (id: string, message = "Что известно?") => {
    const body = { message, client_key: id, thread: talk.thread.id };
    const pending = call<S["ChatTurn"]>(path, body);
    await vi.waitFor(async () => {
      expect(await call("chat/agents")).toMatchObject({ asking: { id, stage: "answering" } });
    });
    return { pending };
  };
  const id = crypto.randomUUID();
  const first = await send(id);
  const events = () => call<{ text: string }>(`${path}/turns/${id}/events`);
  const start = await events();
  await vi.advanceTimersByTimeAsync(1400);
  const later = await events();
  expect(later.text.length).toBeGreaterThan(start.text.length);
  expect(await call(`${path}/stop`, { client_key: id })).toEqual({ stopped: true });
  expect(await first.pending).toMatchObject({ cut: true, answer: later.text });
  const next = await send(crypto.randomUUID());
  await vi.advanceTimersByTimeAsync(4200);
  const reply = await next.pending;
  expect(reply.answer).toContain("[1]");
  expect(reply.answer).not.toContain(start.text);
  expect(db.views[reply.sources[0]?.ref ?? ""]).toBeDefined();
  for (const [question, words] of [
    ["На какой высоте ставим мачту?", "двух метров"],
    ["Кто и когда пришлёт расчёт?", "Тимур"],
    ["А влажность?", "Иней"],
  ] as const) {
    const request = await send(crypto.randomUUID(), question);
    await vi.advanceTimersByTimeAsync(4200);
    const answer = await request.pending;
    expect(answer.answer).toContain(words);
    expect(db.views[answer.sources[0]?.ref ?? ""]).toBeDefined();
  }
});

test("the owner's words go to the inbox once, a folded note waits for a click", async () => {
  const { thread } = talkScene();
  const path = "chat/conversations/linker";
  const message = (message: string) => ({ thread: thread.id, message, client_key: crypto.randomUUID() });
  const before = db.records.length;
  const said = message("Запиши: Сверить В-2.");
  const answer = await call<S["ChatTurn"]>(path, said);
  await call(path, said);
  const ref = answer.offer?.record ?? "";
  expect(db.placement[ref]).toBe(db.crystals.find((c) => c.purpose === "inbox")?.id);
  expect(db.records[0]).toMatchObject({ ref, label: "Сверить В-2." });
  const folded = await call<S["ChatTurn"]>(path, message("Зафиксируй вывод"));
  expect(folded.offer?.state).toBe("offered");
  expect(db.records).toHaveLength(before + 1);
  await call(`${path}/turns/${folded.id}/note`, { text: folded.offer?.text });
  expect(db.records).toHaveLength(before + 2);
});

test("the sidebar, record tabs, search and settings all have contract answers", async () => {
  const talk = talkScene();
  const crystal = `crystals/${TEAM}`;
  const refs = db.records.filter((row) => row.kind_or_class === "person").map((row) => row.ref);
  const pages = [
    "session identity people people/me asks base crystals projects folders tags needs catalyst/done",
    "records records/counts?by=kind,tag,author records?limit=200 changes drafts live/drafts",
    "search?q=В-2 suggest?q=В-2 find?q=В-2 search/far similar?ref=" + VERSIONED,
    "graph graph/roles review/queue review/stats duplicates/candidates duplicates/clear enrichment/proposals",
    "templates vocab/kind vocab/property vocab/rel objects tasks speech updates connections",
    "settings/documents documents documents/care documents/care/jobs documents/jobs documents/types",
    "zotero/collections references/styles references/styles/find?q=gost backups backups/outside autobackup",
    "cloud-access cloud-access/grants cloud-access/requests rights?who=* rights/agents rights/notice",
    "maintenance maintenance/lessons maintenance/progress maintenance/passes link-proposals link-vetoes",
    "chat/agents chat/usage chat/own-model chat/starters chat/threads/linker chat/providers",
    "chat/providers/claude/models chat/providers/openai/models catalyst/usage catalyst/consent catalyst/team",
    "catalyst/memory catalyst/settings catalyst/research/browser catalyst/jobs catalyst/notices",
    "catalyst/policy chat/providers/opencode/models",
    "catalyst/dialogue/badge catalyst/dialogue/mentions catalyst/destinations",
    `chat/conversations/linker?thread=${talk.thread.id} catalyst/jobs/${talk.jobs[0]?.job.id}`,
    `live/drafts/${VERSIONED} records/${CLOUD_REF} rights/crystals/${TEAM} people/${peopleMock.rows[0]?.who}`,
    `merges/preview?survivor=${refs[0]}&retired=${refs[1]}`,
    `review/items/${db.reviewItems[0]?.id} graph?ref=${VERSIONED}`,
    ..."history kind links properties derived versions".split(" ").map((p) => `records/${VERSIONED}/${p}`),
    ..."news kinds sync/records sync/plan versions ontology about about/owner about/links"
      .split(" ")
      .map((p) => `${crystal}/${p}`),
    ..."members log tokens invitations ids asks authors people settings"
      .split(" ")
      .map((p) => `${crystal}/team/${p}`),
    `${crystal}/far/recent ${crystal}/far/records ${crystal}/far/records/${CLOUD_REF.slice(4)}`,
  ];
  await Promise.all(pages.flatMap((paths) => paths.split(" ")).map((path) => call(path)));
  await call(`catalyst/dialogue/threads/${talk.thread.id}`, {});
});
