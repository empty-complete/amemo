import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { listStart } from "../../features/records/period";
import type { Scope } from "../../features/search/scope";
import { KEEPER_AGENT, MERGING_AGENT } from "../../ui/format";
import { api, data } from "../client";
import type { components, paths } from "../schema";

/** Фабрики запросов: компоненты не знают путей API, только эти функции. */
/** Фильтр списка записей (адрес страницы /records). */
export interface RecordFilter {
  target?: "atom";
  tag?: string[];
  kind?: string[];
  status?: components["schemas"]["Status"][];
  about?: string;
  /** Only records of this crystal (GET /crystals); absent — every crystal. */
  crystal?: string;
  /** Whose records by current writer (the library tree: TreeAuthor). */
  author?: TreeAuthor;
  /** Records with another version in a cloud crystal, by its state (the filter «Версии»). */
  versions?: VersionsRow;
  writers?: string[];
  /** Any of the selected subjects or crystals, within the other filters. */
  subjects?: string[];
  crystals?: string[];
  period?: "today" | "week" | "month" | "year";
  away?: boolean;
  words?: string;
}

/** The rows of a crystal's summary of versions, also the filter «Версии» of Records. */
export type VersionsRow = "newer" | "mine_newer" | "sets_only" | "look" | "kept" | "equal";
export const VERSIONS_ROWS: VersionsRow[] = ["newer", "mine_newer", "sets_only", "look", "kept", "equal"];

type Writer = "mine" | "agents" | "keeper" | "others";
/** The author filter of the library tree and its lists (AuthorScope of the API): some writers with commas between
 * them; library — all but Catalyst's own notes, which stand in a node of their own, also beside its other records
 * (library,keeper). */
export type TreeAuthor = Scope | Writer | "library" | "memory" | `${Writer},${string}` | `library,${string}`;

export const LIVE: components["schemas"]["Status"][] = ["draft", "needs_review", "auto_verified", "verified"];
export const AWAY: components["schemas"]["Status"][] = ["deprecated", "superseded", "rejected"];

/** Параметры /records для папки и фильтра; пустые не передаются. */
export function recordQuery(folder: string | null, f: RecordFilter) {
  const writers = f.writers?.includes(KEEPER_AGENT) ? [...f.writers, MERGING_AGENT] : f.writers;
  const crystal = f.crystal ?? (f.crystals?.length ? f.crystals : undefined);
  const since = f.period && listStart(f.period)?.toISOString();
  return {
    ...(folder ? { folder } : {}),
    ...(f.target ? { target: f.target } : {}),
    ...(f.tag?.length ? { tag: f.tag } : {}),
    ...(f.kind?.length ? { kind: f.kind } : {}),
    status: f.status?.length ? f.status : f.away ? AWAY : LIVE,
    ...(f.about ? { about: f.about } : {}),
    ...(f.subjects?.length ? { subject: f.subjects } : {}),
    ...(crystal ? { crystal } : {}),
    ...(f.author && f.author !== "all" ? { author: f.author } : {}),
    ...(writers?.length ? { writer: writers } : {}),
    ...(since ? { since } : {}),
    ...(f.words ? { words: f.words } : {}),
    ...(f.versions ? { versions: f.versions } : {}),
  };
}

/** Род файла в поиске объектов (параметр type у /objects). */
export type ObjectType = NonNullable<NonNullable<paths["/objects"]["get"]["parameters"]["query"]>["type"]>;

/** Ход обхода (GET /maintenance/progress): что Каталист сейчас читает и предлагает. */
export type MaintenanceProgress = components["schemas"]["MaintenanceProgress"];

export const q = {
  /** Ход обхода для кристалла Каталиста, строки хода в панели и в строке состояния — один запрос на всех.
   * Только владельцу кристалла (служба отвечает 403 остальным, старая служба — 404): включать с `enabled: owner`.
   * Пока обход идёт — опрос каждые 1,5 с, иначе раз в 15 с; после «Запустить обход» его ключ обновляют сразу. */
  maintenanceProgress: () =>
    queryOptions({
      queryKey: ["maintenance-progress"],
      queryFn: async () => data(await api.GET("/maintenance/progress")),
      refetchInterval: (query) => (query.state.data?.running ? 1500 : 15_000),
      retry: false,
    }),
  session: () =>
    queryOptions({
      queryKey: ["session"],
      queryFn: async () => data(await api.GET("/session")),
      staleTime: 5 * 60_000,
    }),
  thoughtSuggestions: (text: string, scope: string, locale: string, crystal?: string | null) =>
    queryOptions({
      queryKey: ["thought-suggestions", scope, locale, text, crystal ?? null],
      queryFn: async ({ signal }) =>
        data(
          await api.POST("/thought-suggestions", {
            body: { text, ...(crystal ? { crystal } : {}) },
            signal,
          }),
        ),
      gcTime: text ? 0 : 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    }),
  updates: () =>
    queryOptions({
      queryKey: ["updates"],
      queryFn: async () => data(await api.GET("/updates")),
    }),
  /** crystal: the counts and the name of one crystal («О кристалле»); without it every crystal. */
  base: (crystal?: string | null) =>
    queryOptions({
      queryKey: ["base", crystal ?? null],
      queryFn: async () => data(await api.GET("/base", { params: { query: crystal ? { crystal } : {} } })),
      refetchInterval: 60_000,
    }),
  /** The folder tree; view — one crystal's tree and the author filter of its counts (the library). */
  folders: (view: { crystal?: string | null; author?: TreeAuthor } = {}) =>
    queryOptions({
      queryKey: ["folders", view.crystal ?? null, view.author ?? "all"],
      queryFn: async () =>
        data(
          await api.GET("/folders", {
            params: {
              query: {
                ...(view.crystal ? { crystal: view.crystal } : {}),
                ...(view.author && view.author !== "all" ? { author: view.author } : {}),
              },
            },
          }),
        ),
    }),
  records: (folder: string | null) =>
    queryOptions({
      queryKey: ["records", folder],
      queryFn: async () => data(await api.GET("/records", { params: { query: recordQuery(folder, {}) } })),
    }),
  recordCounts: (query: paths["/records/counts"]["get"]["parameters"]["query"]) =>
    queryOptions({
      queryKey: ["records", "counts", query],
      queryFn: async ({ signal }) => data(await api.GET("/records/counts", { params: { query }, signal })),
      retry: false,
    }),
  recordTotal: (folder: string | null, f: RecordFilter) => {
    const query = { ...recordQuery(folder, f), limit: 1 };
    return queryOptions({
      queryKey: ["records", "total", query],
      queryFn: async ({ signal }) =>
        data(await api.GET("/records", { params: { query }, signal })).total ?? 0,
      retry: false,
    });
  },
  writerRow: (author: string, status = LIVE) =>
    queryOptions({
      queryKey: ["writer-row", author, status],
      queryFn: async () => {
        const query = { author, limit: 1, status };
        return data(await api.GET("/records", { params: { query } })).items[0] ?? null;
      },
      staleTime: 30_000,
    }),
  /** Список записей страницами по cursor (предел контракта — 200): «Все записи» и папка доходят до конца.
   * Фильтры складываются (И): теги — все сразу, виды и статусы — любой из. */
  recordPages: (folder: string | null, f: RecordFilter = {}, nested = true, group = "pages") =>
    infiniteQueryOptions({
      queryKey: ["records", folder, group, f, nested],
      ...(f.target ? { staleTime: 0 } : {}),
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam, signal }) =>
        data(
          await api.GET("/records", {
            signal,
            params: {
              query: {
                ...recordQuery(folder, f),
                ...(nested ? {} : { nested: false }),
                limit: group === "total" ? 1 : 200,
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
          }),
        ),
      getNextPageParam: (last) => last.next_cursor ?? null,
    }),
  /** The newest records of a folder for the tree of the left column, without its subfolders; «-» — records in none.
   * The rest of them stands on the page of the folder. */
  treeRecords: (folder: string, f: RecordFilter = {}) =>
    queryOptions({
      queryKey: ["records", folder, "tree", f],
      queryFn: async () => {
        const query = { ...recordQuery(folder, f), nested: false, limit: 50 };
        return data(await api.GET("/records", { params: { query } }));
      },
    }),
  search: (p: {
    q: string;
    kind: string[];
    status: string[];
    limit: number;
    author?: Scope;
    crystal?: string | null;
  }) =>
    queryOptions({
      queryKey: ["search", p],
      enabled: p.q.trim().length > 0,
      queryFn: async () =>
        data(
          await api.GET("/search", {
            params: {
              query: {
                q: p.q,
                kind: p.kind.length ? p.kind : undefined,
                status: p.status.length ? (p.status as never) : LIVE,
                limit: p.limit,
                author: p.author && p.author !== "all" ? p.author : undefined,
                crystal: p.crystal || undefined,
              },
            },
          }),
        ),
    }),
  vocab: (scheme: string, crystal?: string | null) =>
    queryOptions({
      queryKey: ["vocab", scheme, ...(crystal ? [crystal] : [])],
      queryFn: async () =>
        data(
          await api.GET("/vocab/{scheme}", {
            params: { path: { scheme }, query: { crystal: crystal ?? undefined } },
          }),
        ),
      staleTime: Infinity,
    }),
  record: (ref: string) =>
    queryOptions({
      queryKey: ["record", ref],
      queryFn: async () => data(await api.GET("/records/{ref}", { params: { path: { ref } } })),
    }),
  /** Запись с прежней ревизией n: сравнение и «Вернуть эту ревизию». */
  recordAt: (ref: string, n: number) =>
    queryOptions({
      queryKey: ["record", ref, "rev", n],
      queryFn: async () =>
        data(await api.GET("/records/{ref}", { params: { path: { ref }, query: { revision: n } } })),
      staleTime: Infinity,
    }),
  history: (ref: string) =>
    queryOptions({
      queryKey: ["history", ref],
      queryFn: async () => data(await api.GET("/records/{ref}/history", { params: { path: { ref } } })),
    }),
  /** Splits and named groups of a record (card section «Parts and groups»). */
  derived: (ref: string) =>
    queryOptions({
      queryKey: ["derived", ref],
      queryFn: async () => data(await api.GET("/records/{ref}/derived", { params: { path: { ref } } })),
    }),
  molecule: (id: string) =>
    queryOptions({
      queryKey: ["molecule", id],
      queryFn: async () => data(await api.GET("/molecules/{id}", { params: { path: { id } } })),
    }),
  links: (ref: string) =>
    queryOptions({
      queryKey: ["links", ref],
      queryFn: async () => data(await api.GET("/records/{ref}/links", { params: { path: { ref } } })),
    }),
  similar: (ref: string) =>
    queryOptions({
      queryKey: ["similar", ref],
      queryFn: async () => data(await api.GET("/similar", { params: { query: { ref } } })),
      staleTime: 5 * 60_000,
    }),
  about: (about: string) =>
    queryOptions({
      queryKey: ["records-about", about],
      queryFn: async () => data(await api.GET("/records", { params: { query: { about, status: LIVE } } })),
    }),
  /** The records that name this one («О чём»): how many of each kind, and the newest of them. One request for the closed
   * lines of a page; what stands in a line is asked when the line opens (mentionPages). */
  mentions: (ref: string) =>
    queryOptions({
      queryKey: ["records-about", ref, "first"],
      queryFn: async () => data(await api.GET("/records", { params: { query: { about: ref, limit: 5 } } })),
    }),
  mentionPages: (ref: string, kinds: readonly string[]) =>
    infiniteQueryOptions({
      queryKey: ["records-about", ref, "kinds", kinds],
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam }) => {
        const query = {
          about: ref,
          kind: [...kinds],
          limit: 50,
          ...(pageParam ? { cursor: pageParam } : {}),
        };
        return data(await api.GET("/records", { params: { query } }));
      },
      getNextPageParam: (last) => last.next_cursor ?? null,
    }),
  /** Свойства записи по профилю её вида (amem.card/2). */
  card: (ref: string) =>
    queryOptions({
      queryKey: ["card", ref],
      queryFn: async () => data(await api.GET("/records/{ref}/properties", { params: { path: { ref } } })),
    }),
  object: (id: string) =>
    queryOptions({
      queryKey: ["object", id],
      queryFn: async () => data(await api.GET("/objects/{id}", { params: { path: { id } } })),
    }),
  objectText: (id: string, n: number, page?: number) =>
    queryOptions({
      queryKey: ["object-text", id, n, page],
      queryFn: async () =>
        data(
          await api.GET("/objects/{id}/versions/{n}/text", { params: { path: { id, n }, query: { page } } }),
        ),
      staleTime: Infinity,
    }),
  sheet: (id: string, n: number, name: string) =>
    queryOptions({
      queryKey: ["sheet", id, n, name],
      queryFn: async () =>
        data(
          await api.GET("/objects/{id}/versions/{n}/sheet", { params: { path: { id, n }, query: { name } } }),
        ),
      staleTime: Infinity,
    }),
  templates: (target?: "atom" | "entity", crystal?: string | null, view?: "library") =>
    queryOptions({
      queryKey: ["templates", target ?? "all", ...(crystal ? [crystal] : []), ...(view ? [view] : [])],
      queryFn: async () =>
        data(
          await api.GET("/templates", { params: { query: { target, crystal: crystal ?? undefined, view } } }),
        ),
      staleTime: 5 * 60_000,
    }),
  /** Подсказки при наборе: часть названия без учёта регистра (/suggest), пустой текст — последние записи.
   * Форма — как у выдачи поиска (items с ref, label, kind / entity_class), чтобы поля и окна не менялись. */
  pick: (target: "atom" | "entity", text: string, limit = 8, kind?: string, crystal?: string | null) =>
    queryOptions({
      queryKey: [
        "pick",
        target,
        text,
        ...(limit === 8 ? [] : [limit]),
        ...(kind ? [kind] : []),
        ...(crystal ? [{ crystal }] : []),
      ],
      queryFn: async () => {
        const list = data(
          await api.GET("/suggest", {
            params: { query: { q: text, target, limit, kind, crystal: crystal ?? undefined } },
          }),
        );
        return {
          items: list.map((x) => ({
            ref: x.ref,
            label: x.label,
            kind: x.target === "atom" ? x.kind_or_class : undefined,
            entity_class: x.target === "entity" ? x.kind_or_class : undefined,
          })),
        };
      },
      staleTime: 15_000,
    }),
  /** Atoms of one kind (the kind `@` marks in the quick capture): ref and label, up to the contract's page limit. */
  ofKind: (kind: string) =>
    queryOptions({
      queryKey: ["records", "of-kind", kind],
      queryFn: async () => {
        const query = { kind: [kind], limit: 200, status: LIVE };
        const { items } = data(await api.GET("/records", { params: { query } }));
        return items.map((r) => ({ ref: r.ref, label: r.label }));
      },
      staleTime: 30_000,
    }),
  /** Теги на записях с частотой (подсказки # и поля тегов); text — начало тега; recent — сначала теги последних записей;
   * crystal — только записи этого кристалла (как на карте). */
  tags: (text: string, order?: "recent", crystal?: string) =>
    queryOptions({
      queryKey: ["tags", text, order ?? "frequent", crystal ?? ""],
      queryFn: async () =>
        data(
          await api.GET("/tags", {
            params: { query: { q: text || undefined, limit: 8, order, crystal: crystal || undefined } },
          }),
        ),
      staleTime: 30_000,
    }),
  /** Every tag by name with its record count (Settings → Tags). Under ["tags"], so whatever refreshes the tag pool
   * after a write refreshes this list too. */
  tagsAll: () =>
    queryOptions({
      queryKey: ["tags", { all: true }],
      queryFn: async () => data(await api.GET("/tags", { params: { query: { all: true } } })),
      staleTime: 30_000,
    }),
  objects: (text: string) =>
    queryOptions({
      queryKey: ["objects", text],
      queryFn: async () =>
        data(await api.GET("/objects", { params: { query: { q: text || undefined, limit: 20 } } })),
    }),
  /** Объекты для «+ Источник» страницами: часть имени и род файла (pdf, sheet, doc, slides, image). */
  objectPages: (text: string, type?: ObjectType) =>
    infiniteQueryOptions({
      queryKey: ["objects", text, "pages", type ?? null],
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam }) =>
        data(
          await api.GET("/objects", {
            params: {
              query: { q: text || undefined, type, limit: 30, ...(pageParam ? { cursor: pageParam } : {}) },
            },
          }),
        ),
      getNextPageParam: (last) => last.next_cursor ?? null,
    }),
  tasks: (object: string) =>
    queryOptions({
      queryKey: ["tasks", object],
      queryFn: async () => data(await api.GET("/tasks", { params: { query: { object } } })),
    }),
  reviewQueue: (p: {
    state: "open" | "done";
    who?: "person" | "model" | "all";
    reason?: string;
    object?: string;
    about?: string;
    q?: string;
    crystal?: string;
    folder?: string;
  }) =>
    infiniteQueryOptions({
      queryKey: ["review-items", p],
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam }) =>
        data(
          await api.GET("/review/queue", {
            params: {
              query: {
                ...p,
                reason: p.reason as components["schemas"]["ReviewReason"] | undefined,
                cursor: pageParam ?? undefined,
                limit: 50,
              },
            },
          }),
        ),
      getNextPageParam: (last) => last.next_cursor ?? null,
    }),
  reviewItem: (id: string) =>
    queryOptions({
      queryKey: ["review-item", id],
      queryFn: async () => data(await api.GET("/review/items/{id}", { params: { path: { id } } })),
    }),
  reviewStats: (days = 7) =>
    queryOptions({
      queryKey: ["review-stats", days],
      queryFn: async () => data(await api.GET("/review/stats", { params: { query: { days } } })),
    }),
  backups: () =>
    queryOptions({ queryKey: ["backups"], queryFn: async () => data(await api.GET("/backups")) }),
  /** Карта: окрестность записи (ref) или обзор базы; tag, kind, folder сужают только обзор. */
  graph: (p: {
    ref?: string;
    depth?: number;
    project?: string;
    limit?: number | "all";
    author?: Scope;
    tag?: string[];
    kind?: string;
    folder?: string;
    crystal?: string | null;
  }) =>
    queryOptions({
      queryKey: ["graph", p],
      queryFn: async () =>
        data(
          await api.GET("/graph", {
            params: {
              query: {
                ref: p.ref,
                depth: p.depth,
                author: p.author,
                project: p.project,
                limit: p.limit,
                ...(p.tag?.length ? { tag: p.tag } : {}),
                ...(p.kind ? { kind: [p.kind] } : {}),
                ...(p.folder ? { folder: p.folder } : {}),
                ...(p.crystal ? { crystal: p.crystal } : {}),
              },
            },
          }),
        ),
      staleTime: 60_000,
    }),
  overview: (scope: {
    project?: string;
    tag?: string[];
    kind?: string;
    folder?: string;
    crystal?: string | null;
  }) => q.graph({ ...scope, limit: "all" }),
  /** Compact roles of the semantic graph in an author scope (rules graph-roles/1). */
  graphRoles: (scope: Scope = "all") =>
    queryOptions({
      queryKey: ["graph-roles", scope],
      queryFn: async () => data(await api.GET("/graph/roles", { params: { query: { scope } } })),
      staleTime: 60_000,
    }),
  /** Witnesses of one selected bridge on the same scope and snapshot as graphRoles. */
  graphBridge: (p: { ref: string; snapshot: string; scope: Scope }) =>
    queryOptions({
      queryKey: ["graph-bridge", p],
      queryFn: async () => data(await api.GET("/graph/roles/bridge", { params: { query: p } })),
      staleTime: 60_000,
      retry: false,
    }),
  /** Repositories that ask to bind agents' records to a crystal, waiting or trusted (this device only). */
  projects: () =>
    queryOptions({
      queryKey: ["projects"],
      queryFn: async () => data(await api.GET("/projects")),
      staleTime: 30_000,
      retry: false,
    }),
  /** Active crystals of the base, each with its record count (the main one first). */
  crystals: () =>
    queryOptions({
      queryKey: ["crystals"],
      queryFn: async () => data(await api.GET("/crystals")),
      staleTime: 30_000,
    }),
  changes: (p: { who: "all" | "person" | "model"; since?: string }) =>
    queryOptions({
      queryKey: ["changes", p],
      queryFn: async () =>
        data(await api.GET("/changes", { params: { query: { who: p.who, since: p.since } } })),
    }),
};

/** Адрес файла версии — для pdf.js и «Открыть файл». */
export const contentUrl = (id: string, n: number) =>
  `${globalThis.location?.origin ?? ""}/api/v1/objects/${encodeURIComponent(id)}/versions/${n}/content`;

/** Адрес вложения заметки: документ, изменённый на своём месте после записи, открывается таким, какой он сейчас. */
export const attachmentUrl = (id: string, n: number) => `${contentUrl(id, n)}?now=1`;
