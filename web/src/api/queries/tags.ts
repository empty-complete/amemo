// Tag changes (spec 2026-12-21-amemo-tag-management-design): rename a tag in every record of the personal crystals,
// or merge it into the tag the service names (409 tag_exists carries it as target). Reading is q.tagsAll().
import { api, data } from "../client";
import type { components } from "../schema";

export type TagRenameResult = components["schemas"]["TagRenameResult"];

export const tagApi = {
  rename: async (from: string, to: string, merge = false) =>
    data(await api.POST("/tags/rename", { body: { from, to, merge } })),
};
