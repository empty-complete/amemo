// Moving notes from another app into a new crystal (specs 2026-12-13-amemo-migration-obsidian-design and
// 2026-12-14-amemo-migration-notion-evernote-design): Obsidian, Notion or Evernote. The source is a folder on the
// machine of the service (the person of the local service only) or uploaded files (.zip; for Evernote one or more
// .enex); a preview writes nothing; the run goes in the background and can be stopped and continued into the same
// crystal.
import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "../auth";
import { api, data, langHeaders } from "../client";
import { problemFromResponse } from "../errors";
import type { components } from "../schema";

export type MigrationKind = "obsidian" | "notion" | "evernote";
export const MIGRATION_KINDS: MigrationKind[] = ["obsidian", "notion", "evernote"];
export type MigrationSource = { path: string } | { upload_id: string | string[] };
export type MigrationPreview = components["schemas"]["MigrationPreview"];
export type Migration = components["schemas"]["Migration"];

export const migrationApi = {
  /** Upload one file of the source (POST /bundles/inspect); the answer's upload_id is (a part of) the source. */
  upload: async (file: File): Promise<string> => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await apiFetch(`${location.origin}/api/v1/bundles/inspect`, {
      method: "POST",
      headers: langHeaders(),
      body: fd,
    });
    if (!res.ok) throw await problemFromResponse(res);
    return ((await res.json()) as { upload_id: string }).upload_id;
  },
  /** crystal — the same source again into this crystal: the preview says what is new, changed and gone. */
  inspect: async (kind: MigrationKind, source: MigrationSource, crystal?: string) =>
    data(
      await api.POST("/migrations/inspect", {
        body: { source: kind, ...source, ...(crystal ? { crystal } : {}) },
      }),
    ),
  /** Into a new crystal (name) or again into an existing one (crystal) to continue or pull changes. */
  start: async (
    kind: MigrationKind,
    source: MigrationSource,
    target: { name: string } | { crystal: string; overwrite?: boolean; again_of?: string },
  ) => data(await api.POST("/migrations", { body: { source: kind, ...source, ...target } })),
  stop: async (id: string) => data(await api.POST("/migrations/{id}/stop", { params: { path: { id } } })),
};

/** A run, read again every second while it goes. */
export const migrationQuery = (id: string) =>
  queryOptions({
    queryKey: ["migration", id],
    queryFn: async () => data(await api.GET("/migrations/{id}", { params: { path: { id } } })),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1000 : false),
  });
