// Crystals in the mocks (spec 2026-12-13-amemo-crystals-design): list, create, rename, move, merge, the crystal
// filter of reading requests, and migrations from Obsidian, Notion or Evernote with a run that can be stopped.
import { HttpResponse, http } from "msw";
import { card, db, live, MAIN_CRYSTAL, newId } from "./db";

const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const active = () => db.crystals.filter((c) => !c.retired);
/** Crystal id of a record: its placement or the main crystal. */
export const crystalIdOf = (ref: string) => db.placement[ref] ?? MAIN_CRYSTAL;
/** {id, name} of a record's crystal, as the service puts it on rows, hits and nodes. */
export function crystalOf(ref: string) {
  const id = crystalIdOf(ref);
  const c = db.crystals.find((x) => x.id === id);
  return { id, name: c?.name ?? "Основной" };
}
/** Rows with their crystal, narrowed by ?crystal= (one or several) like the service (before the limit). */
export function byCrystal<T extends { ref: string }>(items: T[], crystal?: string | string[] | null) {
  const placed = items.map((i) => ({ ...i, crystal: crystalOf(i.ref) }));
  const named = [crystal ?? []].flat().filter(Boolean);
  return named.length ? placed.filter((i) => named.includes(i.crystal.id)) : placed;
}
/** An unknown crystal in a reading request: 404 crystal_not_found, as the service answers. */
export function unknownCrystal(url: URL) {
  const named = url.searchParams.getAll("crystal");
  const id = named.find((one) => one && !db.crystals.some((c) => c.id === one));
  return id ? problem(404, "crystal_not_found", `no crystal ${id}`) : undefined;
}
const countAtoms = (id: string) =>
  db.records.filter(
    (r) => r.target === "atom" && crystalIdOf(r.ref) === id && (!db.show || (live(r) && !card(r))),
  ).length;
const view = (c: (typeof db.crystals)[number]) => ({
  id: c.id,
  name: c.name,
  main: c.main,
  ...(c.purpose ? { purpose: c.purpose } : {}),
  atoms: countAtoms(c.id),
  created_at: c.created_at,
  ...(c.remote !== undefined ? { remote: c.remote } : {}),
});
const taken = (name: string, but?: string) =>
  active().find((c) => c.id !== but && c.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
const uuid = () => newId("obj");

type Run = {
  id: string;
  source: string;
  state: "running" | "done" | "failed" | "interrupted";
  crystal: { id: string; name: string };
  progress: { phase: "files" | "notes" | "links"; done: number; total: number; brought?: number };
  started_at: string;
  finished_at: string | null;
  polls: number;
  error?: string;
  /** Again into an existing crystal: the report counts changed, unchanged and gone notes. */
  again?: boolean;
  overwrite: boolean;
  replace_other: boolean;
};
const runs = new Map<string, Run>();
const VAULT = { notes: 212, atoms: 208, folders: 14, tags: 37, links: 640, dangling: 12, files: 48 };

const PURPOSES = ["inbox", "agent_inbox", "catalyst"] as const;
const NAMES = { inbox: "Входящие", agent_inbox: "От агентов", catalyst: "Каталист" } as const;
// like destinations.ensure: the first read creates every missing destination crystal, so all three are listed
const destinations = () => {
  for (const purpose of PURPOSES)
    if (!active().some((x) => x.purpose === purpose))
      db.crystals.push({
        id: uuid(),
        name: NAMES[purpose],
        main: false,
        purpose,
        created_at: new Date().toISOString(),
      });
  return {
    destinations: PURPOSES.flatMap((purpose) => {
      const c = active().find((x) => x.purpose === purpose);
      return c ? [{ purpose, crystal: c.id, name: c.name }] : [];
    }),
  };
};

export const handlersCrystals = [
  http.get("/api/v1/crystals", () => HttpResponse.json({ crystals: active().map(view) })),
  // where new notes go (plan 01): one crystal per purpose, a crystal serves one purpose
  http.get("*/api/v1/catalyst/destinations", () => HttpResponse.json(destinations())),
  http.put("*/api/v1/catalyst/destinations", async ({ request }) => {
    const { purpose, crystal } = (await request.json()) as {
      purpose: (typeof PURPOSES)[number];
      crystal: string;
    };
    const target = active().find((c) => c.id === crystal);
    if (!target) return problem(404, "crystal_not_found", `no crystal ${crystal}`);
    if (target.purpose && target.purpose !== purpose)
      return problem(409, "destination_taken", "this crystal already serves another destination");
    if (purpose === "catalyst") return problem(409, "catalyst_memory_fixed", "catalyst memory fixed");
    for (const c of db.crystals) if (c.purpose === purpose) c.purpose = undefined;
    target.purpose = purpose;
    return HttpResponse.json(destinations());
  }),
  // projects: none wait in the mocks; a test sets its own list with server.use
  http.get("/api/v1/projects", () => HttpResponse.json({ projects: db.projects })),
  http.post("/api/v1/projects/decide", () => problem(404, "not_found", "no such project request")),
  // a folder is bound like amemo project bind: the root is the folder itself here (no git in the mocks)
  http.post("/api/v1/projects/bind", async ({ request }) => {
    const { path, crystal, force } = (await request.json()) as {
      path?: string;
      crystal?: string;
      force?: boolean;
    };
    const root = (path ?? "").trim().replace(/[\\/]+$/, "");
    if (!/^([a-z]:)?[\\/]/i.test(root)) return problem(400, "bad_request", `${path}: not a folder`);
    const c = db.crystals.find((x) => x.id === crystal && !x.retired);
    if (!c) return problem(404, "crystal_not_found", `no crystal ${crystal}`);
    const other = db.projects.find((p) => p.root === root && p.crystal !== c.id);
    if (other && !force)
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "The folder is bound to another crystal",
          status: 409,
          code: "binding_exists",
          detail: `${root} is bound to ${other.crystal_name ?? other.crystal}`,
          bound_to: other.crystal_name ?? other.crystal,
        },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    const now = new Date().toISOString();
    db.projects = [
      { root, crystal: c.id, crystal_name: c.name, state: "trusted", requested_at: now, decided_at: now },
      ...db.projects.filter((p) => p.root !== root),
    ];
    db.save();
    return HttpResponse.json({
      root,
      crystal: c.id,
      crystal_name: c.name,
      state: "trusted",
      file: `${root}/.amemo.toml`,
    });
  }),
  http.post("/api/v1/projects/unbind", async ({ request }) => {
    const { root, crystal } = (await request.json()) as { root?: string; crystal?: string };
    const had = db.projects.some((p) => p.root === root && p.crystal === crystal);
    db.projects = db.projects.filter((p) => !(p.root === root && p.crystal === crystal));
    db.save();
    return HttpResponse.json({
      root: root ?? "",
      crystal: crystal ?? "",
      removed: had,
      file: had ? "removed" : "absent",
    });
  }),
  http.post("/api/v1/crystals", async ({ request }) => {
    const { name } = (await request.json()) as { name?: string };
    if (typeof name !== "string")
      return problem(400, "bad_request", "name: the name of the crystal is required");
    if (!name.trim() || name.length > 80)
      return problem(422, "crystal_invalid", "crystal name: 1–80 characters");
    const same = taken(name);
    if (same) return problem(409, "crystal_exists", `a crystal named ${same.name} exists`);
    const made = { id: uuid(), name: name.trim(), main: false, created_at: new Date().toISOString() };
    db.crystals.push(made);
    db.save();
    return HttpResponse.json(view(made), { status: 201 });
  }),
  // the default names follow the language (the service renames only a name the person never changed)
  http.post("/api/v1/crystals/defaults", async ({ request }) => {
    const { lang } = (await request.json()) as { lang?: string };
    const names: Record<string, Record<string, string>> = {
      ru: { Main: "Основной", Inbox: "Входящие", "From agents": "От агентов", Catalyst: "Каталист" },
      en: { Основной: "Main", Входящие: "Inbox", "От агентов": "From agents", Каталист: "Catalyst" },
    };
    const table = names[lang ?? ""];
    if (!table) return problem(400, "bad_request", "lang: ru or en");
    const renamed = [];
    for (const c of db.crystals) {
      const to = table[c.name];
      if (c.retired || c.remote || !to || taken(to)) continue;
      renamed.push({ id: c.id, from: c.name, to });
      c.name = to;
    }
    if (renamed.length) db.save();
    return HttpResponse.json({ renamed });
  }),
  http.patch("/api/v1/crystals/:id", async ({ params, request }) => {
    const c = db.crystals.find((x) => x.id === params.id);
    if (!c) return problem(404, "crystal_not_found", `no crystal ${params.id}`);
    if (c.retired) return problem(409, "crystal_retired", "the crystal is merged");
    const { name } = (await request.json()) as { name?: string };
    if (typeof name !== "string" || !name.trim() || name.length > 80)
      return problem(422, "crystal_invalid", "crystal name: 1–80 characters");
    const same = taken(name, c.id);
    if (same) return problem(409, "crystal_exists", `a crystal named ${same.name} exists`);
    c.name = name.trim();
    db.save();
    return HttpResponse.json(view(c));
  }),
  http.post("/api/v1/crystals/:id/atoms", async ({ params, request }) => {
    const c = db.crystals.find((x) => x.id === params.id);
    if (!c) return problem(404, "crystal_not_found", `no crystal ${params.id}`);
    if (c.retired) return problem(409, "crystal_retired", "the crystal is merged");
    const { refs } = (await request.json()) as { refs: string[] };
    const moved = refs.map((ref) => {
      const from = crystalIdOf(ref);
      db.placement[ref] = c.id;
      return { ref, from, to: c.id, moved: from !== c.id };
    });
    db.save();
    return HttpResponse.json({ moved, count: moved.filter((m) => m.moved).length });
  }),
  http.post("/api/v1/crystals/:id/merge", async ({ params, request }) => {
    const c = db.crystals.find((x) => x.id === params.id);
    if (!c) return problem(404, "crystal_not_found", `no crystal ${params.id}`);
    if (c.main) return problem(409, "crystal_main", "the main crystal is not merged");
    if (c.retired) return problem(409, "crystal_retired", "the crystal is merged");
    const { into } = (await request.json()) as { into: string };
    const target = active().find((x) => x.id === into);
    if (!target) return problem(404, "crystal_not_found", `no crystal ${into}`);
    if (target.id === c.id) return problem(422, "crystal_invalid", "a crystal is not merged into itself");
    let atoms = 0;
    for (const r of db.records)
      if (crystalIdOf(r.ref) === c.id) {
        db.placement[r.ref] = target.id;
        atoms++;
      }
    c.retired = true;
    db.save();
    return HttpResponse.json({ from: c.id, into: view(target), atoms });
  }),
  // a migration: «пустое» is a source with nothing to take, «нет» is a missing folder
  http.post("/api/v1/migrations/inspect", async ({ request }) => {
    const body = (await request.json()) as {
      source?: string;
      path?: string;
      upload_id?: string | string[];
      crystal?: string;
    };
    const source = body.source ?? "obsidian";
    const into = body.crystal ? db.crystals.find((c) => c.id === body.crystal && !c.retired) : undefined;
    if (body.crystal && !into) return problem(404, "crystal_not_found", `no crystal ${body.crystal}`);
    const path = body.path ?? "";
    if (!path && !body.upload_id) return problem(400, "bad_request", "path or upload_id is required");
    if (path.includes("нет")) return problem(404, "not_found", `no folder ${path}`);
    const empty = path.includes("пусто");
    const name =
      source === "obsidian"
        ? (path.split(/[\\/]/).filter(Boolean).pop() ?? "Obsidian")
        : source === "notion"
          ? "Notion"
          : "Evernote";
    return HttpResponse.json({
      source,
      name,
      counts: empty
        ? {
            notes: 0,
            atoms: 0,
            folders: 0,
            tags: 0,
            links: 0,
            dangling: 0,
            files: 0,
            unused: 0,
            rejected: 0,
            elsewhere: 0,
            edited: 0,
            same_elsewhere: 0,
          }
        : {
            ...VAULT,
            files_size: 18_400_000,
            in_place: source === "obsidian" && path ? 31 : 0,
            unused: 5,
            rejected: 2,
            elsewhere: 0,
            edited: 0,
            same_elsewhere: 0,
          },
      dangling: empty ? [] : [{ path: "Проекты/Мачта.md", text: "[[Растяжки]]" }],
      unused: empty ? [] : ["Вложения/скан-01.png"],
      unsupported: empty ? [] : (UNSUPPORTED[source] ?? []),
      rejected: empty
        ? []
        : [
            { path: "Входящие/Без названия.md", reason: "empty note" },
            { path: "Шаблоны/Ежедневная.md", reason: "template" },
          ],
      warnings: [],
      elsewhere_list: [],
      edited_list: [],
      cloud_list: [],
      away_list: [],
      // the crystal named like the source holds its notes; another crystal holds nothing of it yet
      holders: active()
        .filter((c) => c.name === name)
        .map((c) => ({ id: c.id, name: c.name, notes: VAULT.atoms })),
      ...(into
        ? {
            into:
              into.name === name
                ? {
                    crystal: { id: into.id, name: into.name },
                    known: true,
                    new: 3,
                    changed: 5,
                    same: VAULT.atoms - 9,
                    same_elsewhere: 0,
                    edited: 1,
                    other: 0,
                    cloud: 0,
                    retired: 0,
                    moved: 0,
                    away: 0,
                    elsewhere: 0,
                    links: 4,
                    missing: 2,
                    missing_list: [
                      { path: "Проекты/Старая мачта.md", ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000f1" },
                      { path: "Входящие/Черновик.md", ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000f2" },
                    ],
                    changed_list: [
                      "Проекты/Мачта.md",
                      "Входящие/Ветер.md",
                      "Датчики/В-2.md",
                      "Датчики/П-1.md",
                      "Обходы/Март.md",
                    ],
                    edited_list: ["Проекты/Растяжки.md"],
                    edited_elsewhere_list: [],
                    other_list: [],
                    cloud_list: [],
                    away_list: [],
                    elsewhere_list: [],
                    foreign: false,
                  }
                : {
                    crystal: { id: into.id, name: into.name },
                    known: false,
                    new: VAULT.atoms,
                    changed: 0,
                    same: 0,
                    same_elsewhere: 0,
                    edited: 0,
                    other: 0,
                    cloud: 0,
                    retired: 0,
                    moved: 0,
                    away: 0,
                    elsewhere: 0,
                    links: VAULT.links,
                    missing: 0,
                    missing_list: [],
                    changed_list: [],
                    edited_list: [],
                    edited_elsewhere_list: [],
                    other_list: [],
                    cloud_list: [],
                    away_list: [],
                    elsewhere_list: [],
                    foreign: false,
                  },
          }
        : {}),
    });
  }),
  http.post("/api/v1/migrations", async ({ request }) => {
    const body = (await request.json()) as {
      source?: string;
      name?: string;
      crystal?: string;
      path?: string;
      overwrite?: boolean;
      replace_other?: boolean;
      again_of?: string;
    };
    // like the service: a continued run keeps the choice of the run it continues
    const before = body.again_of ? runs.get(body.again_of) : undefined;
    if (body.again_of && !before) return problem(404, "not_found", "no such migration");
    let crystal = body.crystal ? db.crystals.find((c) => c.id === body.crystal) : undefined;
    if (!crystal) {
      const name = (body.name ?? "").trim();
      if (!name) return problem(422, "crystal_invalid", "crystal name: 1–80 characters");
      const same = taken(name);
      if (same) return problem(409, "crystal_exists", `a crystal named ${same.name} exists`);
      crystal = { id: uuid(), name, main: false, created_at: new Date().toISOString() };
      db.crystals.push(crystal);
    }
    const run: Run = {
      id: uuid(),
      source: body.source ?? "obsidian",
      state: "running",
      crystal: { id: crystal.id, name: crystal.name },
      progress: {
        phase: "notes",
        done: 0,
        total: VAULT.notes,
        brought: before?.progress.brought ?? 0,
      },
      started_at: new Date().toISOString(),
      finished_at: null,
      polls: 0,
      error: (body.path ?? "").includes("сбой") ? "the vault folder could not be read" : undefined,
      again: before ? before.again : !!body.crystal,
      overwrite: body.overwrite ?? before?.overwrite ?? false,
      replace_other: body.replace_other ?? before?.replace_other ?? false,
    };
    runs.set(run.id, run);
    db.save();
    return HttpResponse.json(publicRun(run), { status: 202 });
  }),
  http.get("/api/v1/migrations/:id", ({ params }) => {
    const run = runs.get(String(params.id));
    if (!run) return problem(404, "not_found", "no such migration");
    if (run.state === "running") {
      run.polls++;
      run.progress.done = Math.min(run.progress.total, run.progress.done + 71);
      const writes = run.again ? (run.overwrite ? 9 : 8) : VAULT.atoms;
      const fraction = run.progress.done / run.progress.total;
      run.progress.brought = Math.max(run.progress.brought ?? 0, Math.floor(fraction * writes));
      if (run.error && run.polls > 1) {
        run.state = "failed";
        run.finished_at = new Date().toISOString();
      } else if (run.progress.done >= run.progress.total) {
        run.state = "done";
        run.finished_at = new Date().toISOString();
      }
    }
    return HttpResponse.json(publicRun(run));
  }),
  http.post("/api/v1/migrations/:id/stop", ({ params }) => {
    const run = runs.get(String(params.id));
    if (!run) return problem(404, "not_found", "no such migration");
    if (run.state === "running") {
      run.state = "interrupted";
      run.finished_at = new Date().toISOString();
    }
    return HttpResponse.json(publicRun(run));
  }),
];

/** What each source cannot carry, as the service counts it. */
const UNSUPPORTED: Record<string, { kind: string; count: number }[]> = {
  obsidian: [
    { kind: "canvas", count: 3 },
    { kind: "dataview", count: 9 },
  ],
  notion: [
    { kind: "database", count: 4 },
    { kind: "embed", count: 7 },
  ],
  evernote: [
    { kind: "encrypted", count: 2 },
    { kind: "reminder", count: 5 },
  ],
};

function publicRun(run: Run) {
  const { polls: _p, error, again, overwrite: _o, replace_other: _r, ...rest } = run;
  const done = run.state === "done";
  return {
    ...rest,
    existing: !!again,
    overwrite: run.overwrite,
    replace_other: run.replace_other,
    ...(run.state === "failed" ? { error } : {}),
    ...(done
      ? {
          report: {
            crystal: run.crystal,
            counts: again
              ? {
                  ...VAULT,
                  atoms: 3,
                  // with the box the edited note is written too: the preview promised 9 changes
                  revised: run.overwrite ? 6 : 5,
                  same: VAULT.atoms - 9,
                  kept: run.overwrite ? 0 : 1,
                  elsewhere: 0,
                  same_elsewhere: 0,
                  retired: 0,
                  unused: 5,
                  rejected: 2,
                }
              : {
                  ...VAULT,
                  revised: 0,
                  same: 0,
                  kept: 0,
                  elsewhere: 0,
                  same_elsewhere: 0,
                  retired: 0,
                  unused: 5,
                  rejected: 2,
                },
            rejected: [
              { path: "Входящие/Без названия.md", reason: "empty note" },
              { path: "Шаблоны/Ежедневная.md", reason: "template" },
            ],
            unused: ["Вложения/скан-01.png"],
            missing: again
              ? [
                  { path: "Проекты/Старая мачта.md", ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000f1" },
                  { path: "Входящие/Черновик.md", ref: "atm:0193b7c2-5e1a-7d40-9f2e-0000000000f2" },
                ]
              : [],
            kept: again && !run.overwrite ? ["Проекты/Растяжки.md"] : [],
            kept_during: [],
            elsewhere: [],
            skipped: [],
            unsupported: [{ kind: "canvas", count: 3 }],
            warnings: [],
          },
        }
      : {}),
  };
}

/** Reset between tests: forget the runs (db.reset forgets the crystals). */
export const resetRuns = () => runs.clear();

export { MAIN_CRYSTAL };
