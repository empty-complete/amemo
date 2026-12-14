// Moving an Obsidian vault into a new crystal (spec 2026-12-13-amemo-migration-obsidian-design): the source is a
// folder on the machine of the service (the person of the local service only) or an uploaded .zip; a preview writes
// nothing; the run goes in the background and can be stopped and continued into the same crystal.
import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "../auth";
import { api, data, langHeaders } from "../client";
import { problemFromResponse } from "../errors";
import type { components } from "../schema";

export type MigrationSource = { path: string } | { upload_id: string };
export type MigrationPreview = components["schemas"]["MigrationPreview"];
export type Migration = components["schemas"]["Migration"];

export const migrationApi = {
  /** Upload a .zip of the vault (POST /bundles/inspect); the answer's upload_id is the source. */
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
  inspect: async (source: MigrationSource) =>
    data(await api.POST("/migrations/inspect", { body: { source: "obsidian", ...source } })),
  /** Into a new crystal (name) or again into an existing one (crystal) to continue or pull changes. */
  start: async (source: MigrationSource, target: { name: string } | { crystal: string }) =>
    data(await api.POST("/migrations", { body: { source: "obsidian", ...source, ...target } })),
  stop: async (id: string) => data(await api.POST("/migrations/{id}/stop", { params: { path: { id } } })),
};

/** A run, read again every second while it goes. */
export const migrationQuery = (id: string) =>
  queryOptions({
    queryKey: ["migration", id],
    queryFn: async () => data(await api.GET("/migrations/{id}", { params: { path: { id } } })),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1000 : false),
  });
