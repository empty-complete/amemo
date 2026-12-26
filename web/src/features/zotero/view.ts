// The cached settings of the Zotero section. Only GET /zotero?check=1 answers with the line about Zotero (zotero);
// the answers of «Вся библиотека», a collection and «Прочитать» do not, so they keep the line already known.
import type { components } from "../../api/schema";

export type View = components["schemas"]["ZoteroSettings"];

export function keepLine(old: View | undefined, fresh: View): View {
  return { ...fresh, zotero: fresh.zotero ?? old?.zotero ?? null };
}
