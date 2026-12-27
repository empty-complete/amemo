// Versions of one record in several crystals (spec 2026-12-23-amemo-record-versions-design; contract: the paths
// /records/{ref}/versions…, /versions/undo and /crystals/{id}/versions). The service decides states and rights; the
// screens only show what it answers and send what the person chose.
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, data } from "../client";
import type { components } from "../schema";

type S = components["schemas"];
export type VersionGraph = S["VersionGraph"];
export type VersionLine = S["VersionLine"];
export type VersionNode = S["VersionNode"];
export type VersionCompare = S["VersionCompare"];
export type VersionChange = S["VersionChange"];
export type VersionPlace = S["VersionPlace"];
export type VersionChoice = S["VersionChoice"];
export type VersionMergePreview = S["VersionMergePreview"];
export type VersionSendPreview = S["VersionSendPreview"];
export type VersionActionResult = S["VersionActionResult"];
export type RecordVersions = S["RecordVersions"];
export type OtherVersion = S["OtherVersion"];
export type VersionState = S["VersionState"];
export type VersionPerson = S["VersionPerson"];
export type VersionExposure = S["VersionExposure"];
export type CrystalVersions = S["CrystalVersions"];
export type CrystalVersionsRun = S["CrystalVersionsRun"];
/** What takes a deed back: the changeset or the answer of one about my versions, the changeset of an accepted
 * suggestion, or the suggestion that was not accepted. */
export type VersionUndo =
  | { changeset?: string; answer?: string; pairing?: string }
  | { accepted: string }
  | { declined: { ref: string; item: string } };
export type VersionsRow = "newer" | "mine_newer" | "sets_only" | "look" | "kept" | "equal";

const rec = (ref: string) => ({ params: { path: { ref } } });

export const versionsQ = {
  /** revision: a dot the answer must hold (an address or ?revision=n); wanted says whether it was found. */
  graph: (ref: string, revision?: string) =>
    queryOptions({
      queryKey: ["versions", ref, "graph", revision ?? null],
      queryFn: async () =>
        data(
          await api.GET("/records/{ref}/versions", {
            params: { path: { ref }, query: { limit: 200, ...(revision ? { revision } : {}) } },
          }),
        ),
    }),
  compare: (ref: string, from: string, to: string) =>
    queryOptions({
      queryKey: ["versions", ref, "compare", from, to],
      queryFn: async () =>
        data(
          await api.GET("/records/{ref}/versions/compare", {
            params: { path: { ref }, query: { from, to } },
          }),
        ),
      staleTime: 30_000,
    }),
  /** Not cached between openings: a merge must start from the heads of now. */
  /** base "taken": the merge opened from the send window compares from the taken text, as the send does */
  mergePreview: (ref: string, other: string, base?: "taken") =>
    queryOptions({
      queryKey: ["versions", ref, "merge", other, ...(base ? [base] : [])],
      queryFn: async () =>
        data(
          await api.POST("/records/{ref}/versions/merge/preview", {
            ...rec(ref),
            body: { with: other, ...(base ? { base } : {}) },
          }),
        ),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  /** The result with the given choices: the text that will be written and its digest, which the write carries. */
  mergeResult: (
    ref: string,
    aim: { with: string; base?: "taken" } | { item: string },
    choices: VersionChoice[],
    digest: string,
  ) =>
    queryOptions({
      queryKey: ["versions", ref, "result", aim, choices, digest],
      queryFn: async () =>
        data(
          "with" in aim
            ? await api.POST("/records/{ref}/versions/merge/preview", {
                ...rec(ref),
                body: { with: aim.with, choices, digest, ...(aim.base ? { base: aim.base } : {}) },
              })
            : await api.POST("/records/{ref}/versions/proposals/{id}/preview", {
                params: { path: { ref, id: aim.item } },
                body: { choices, digest },
              }),
        ),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  /** An unsaved draft against the text saved since it was started (three texts, nothing written). */
  draftPreview: (ref: string, base: string, payload: Record<string, unknown>) =>
    queryOptions({
      queryKey: ["versions", ref, "draft", base, JSON.stringify(payload)],
      queryFn: async () =>
        data(
          await api.POST("/records/{ref}/versions/draft/preview", {
            ...rec(ref),
            body: { base_revision: base, payload },
          }),
        ),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  proposalPreview: (ref: string, item: string) =>
    queryOptions({
      queryKey: ["versions", ref, "proposal", item],
      queryFn: async () =>
        data(
          await api.POST("/records/{ref}/versions/proposals/{id}/preview", {
            params: { path: { ref, id: item } },
          }),
        ),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  sendPreview: (ref: string, crystal: string) =>
    queryOptions({
      queryKey: ["versions", ref, "send", crystal],
      queryFn: async () =>
        data(await api.POST("/records/{ref}/versions/send/preview", { ...rec(ref), body: { crystal } })),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    }),
  crystal: (id: string) =>
    queryOptions({
      queryKey: ["versions", "crystal", id],
      queryFn: async () => data(await api.GET("/crystals/{id}/versions", { params: { path: { id } } })),
    }),
};

export const versionsApi = {
  /** The next page of dots (VersionGraph.next). */
  page: async (ref: string, cursor: string) =>
    data(
      await api.GET("/records/{ref}/versions", { params: { path: { ref }, query: { limit: 200, cursor } } }),
    ),
  take: async (ref: string, revision: string, head: string) =>
    data(await api.POST("/records/{ref}/versions/take", { ...rec(ref), body: { revision, head } })),
  keep: async (ref: string, other: string) =>
    data(await api.POST("/records/{ref}/versions/keep", { ...rec(ref), body: { with: other } })),
  /** «Отклонить и мою»: my record is put to the review and refuted there, the road that gives a record this status. */
  reject: async (ref: string) => {
    const { item_id: id } = data(await api.POST("/review/enqueue", { body: { ref, reason: "audit" } }));
    return data(
      await api.POST("/review/items/{id}/resolve", {
        params: { path: { id } },
        body: { outcome: "refuted" },
      }),
    );
  },
  own: async (ref: string, from?: string) =>
    data(await api.POST("/records/{ref}/versions/own", { ...rec(ref), body: from ? { from } : {} })),
  /** digest: result.digest of the preview asked with these same choices (versionsQ.mergeResult); the place digest
   * answers 409 version_moved. With no places the first preview's result.digest is enough. */
  merge: async (
    ref: string,
    other: string,
    heads: S["VersionHeads"],
    choices: VersionChoice[],
    digest: string,
    base?: "taken",
  ) =>
    data(
      await api.POST("/records/{ref}/versions/merge", {
        ...rec(ref),
        body: { with: other, heads, choices, digest, ...(base ? { base } : {}) },
      }),
    ),
  send: async (ref: string, crystal: string, digest: string, head: string) =>
    data(await api.POST("/records/{ref}/versions/send", { ...rec(ref), body: { crystal, digest, head } })),
  // with crystal the answer is always VersionActionResult (FamilyAnswer comes only with `with`)
  different: async (ref: string, crystal: string) =>
    data(
      await api.POST("/records/{ref}/versions/different", { ...rec(ref), body: { crystal } }),
    ) as S["VersionActionResult"],
  /** «Одна запись» (net-2): other stands under ref, the record where the person clicked. */
  one: async (ref: string, other: string) =>
    data(await api.POST("/records/{ref}/versions/one", { ...rec(ref), body: { with: other } })),
  /** «Разные записи» between two rows of cloud crystals; undo: true takes the answer back. */
  apart: async (ref: string, other: string, undo = false) =>
    data(
      await api.POST("/records/{ref}/versions/different", {
        ...rec(ref),
        body: { with: other, ...(undo ? { undo: true } : {}) },
      }),
    ) as S["FamilyAnswer"],
  answer: async (
    ref: string,
    item: string,
    answer: "accept" | "take" | "branch" | "withdraw" | "reopen",
    heads?: S["VersionHeads"],
    choices?: VersionChoice[],
    digest?: string,
  ) =>
    data(
      await api.POST("/records/{ref}/versions/proposals/{id}", {
        params: { path: { ref, id: item } },
        body: {
          answer,
          ...(heads ? { heads } : {}),
          ...(choices ? { choices } : {}),
          ...(digest ? { digest } : {}),
        },
      }),
    ),
  /** The draft with the choices applied: result.payload and the places that are left; never writes. */
  draftApply: async (
    ref: string,
    base: string,
    payload: Record<string, unknown>,
    choices: VersionChoice[],
    digest: string,
  ) =>
    data(
      await api.POST("/records/{ref}/versions/draft/preview", {
        ...rec(ref),
        body: { base_revision: base, payload, choices, digest },
      }),
    ),
  undo: async (by: VersionUndo): Promise<{ undone: number; skipped: number }> => {
    if ("accepted" in by) {
      const r = data(
        await api.POST("/changesets/{id}/revert", { params: { path: { id: by.accepted } }, body: {} }),
      );
      return { undone: r.restored.length, skipped: r.skipped.length };
    }
    if ("declined" in by) {
      await versionsApi.answer(by.declined.ref, by.declined.item, "reopen");
      return { undone: 1, skipped: 0 };
    }
    return data(await api.POST("/versions/undo", { body: by }));
  },
  apply: async (crystal: string, action: CrystalVersionsRun["action"], stamp?: string) =>
    data(
      await api.POST("/crystals/{id}/versions", {
        params: { path: { id: crystal } },
        body: { action, ...(stamp ? { stamp } : {}) },
      }),
    ),
};

/** After an action: the record, its versions, lists with marks and the crystal summaries read again. */
export function refreshVersions(qc: QueryClient, ref?: string) {
  void qc.invalidateQueries({ queryKey: ["versions"] });
  // the opened record first, then every other: a suggestion lives in a record of its own
  if (ref) void qc.invalidateQueries({ queryKey: ["record", ref] });
  void qc.invalidateQueries({ queryKey: ["record"] });
  // an answered suggestion leaves the queue, its counters and the marks of the crystal
  for (const k of [
    "history",
    "records",
    "search",
    "review-items",
    "review-item",
    "review-stats",
    "base",
    "sync-records",
  ])
    void qc.invalidateQueries({ queryKey: [k] });
}
