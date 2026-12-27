// The cached settings of the Zotero section. Only GET /zotero?check=1 answers with the line about Zotero (zotero);
// the answers of «Вся библиотека», a collection and «Прочитать» do not, so they keep the line already known.
import type { components } from "../../api/schema";

export type View = components["schemas"]["ZoteroSettings"];

/** What a tick sends: the own library's choice or all the ticked groups; what is not sent stays. */
export type Choice = { whole: boolean; picked: string[] } | { groups: string[] };

export function keepLine(old: View | undefined, fresh: View): View {
  return { ...fresh, zotero: fresh.zotero ?? old?.zotero ?? null };
}
