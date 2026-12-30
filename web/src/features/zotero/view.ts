// The settings of the Zotero section in the cache. GET /zotero without check comes from the settings of the service
// alone and is answered at once; what Zotero itself says (?check=1) is another answer: Zotero may keep silent for
// seconds, and the switch does not wait for it.
import type { components } from "../../api/schema";

export type View = components["schemas"]["ZoteroSettings"];

/** What a tick sends: the own library's choice or all the ticked groups; what is not sent stays. */
export type Choice = { whole: boolean; picked: string[] } | { groups: string[] };

/** The settings: the section and «Отправить в Zotero» read one copy, so a press shows everywhere at once. */
export const SETTINGS = ["zotero", "settings"];
/** The line about Zotero. */
export const STATE = ["zotero", "state"];
