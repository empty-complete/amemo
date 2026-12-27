// «Коллекции» and «Группы» of the Zotero section (literature design 9.2): the whole library or ticked collections, and
// one tick for each group library, read whole: other people's data comes only by that tick. The lists are asked from
// Zotero by the service only while the section is open and the switch is on. What is ticked and no longer in Zotero
// stays in the list by its key, so that the tick can be removed. «Заметки и выделения» (lit-36): «Прочитать» also
// takes the highlights of the attachments.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { RegionState } from "../../ui/RegionState";
import type { Choice } from "./view";
import { lineOfCode, ZoteroState } from "./ZoteroState";
import "./i18n/load";

type Line = [key: string, name: string];

export function Collections({
  whole,
  picked,
  groups,
  notes,
  onPick,
  onNotes,
}: {
  whole: boolean;
  picked: string[];
  /** The ticked group libraries («group:42»). */
  groups: string[];
  notes: boolean;
  onPick: (choice: Choice) => void;
  onNotes: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ["zotero-collections"],
    queryFn: async () => data(await api.GET("/zotero/collections")),
    retry: false,
  });
  const refused = list.error instanceof ApiError ? lineOfCode(list.error.code) : null;
  const shared = list.data?.groups;
  const collections = withLost(
    (list.data?.collections ?? []).map((c) => [c.key, c.name]),
    list.data ? picked : [],
    (key) => t("zotero.absent", { name: key }),
  );
  const libraries = withLost(
    (shared ?? []).map((g) => [g.library, g.name]),
    shared ? groups : [],
    (library) => t("zotero.absent", { name: library.replace("group:", "") }),
  );
  const flip = (all: string[], key: string, on: boolean) =>
    on ? [...all, key] : all.filter((k) => k !== key);
  return (
    <>
      <fieldset className="zotero__collections">
        <legend>{t("zotero.collections")}</legend>
        <Check checked={whole} onChange={(on) => onPick({ whole: on, picked: [] })}>
          {t("zotero.whole")}
        </Check>
        {list.isPending && !whole && <RegionState state="loading" />}
        {refused && <ZoteroState line={refused} />}
        {list.error && !refused && (
          <p className="zotero__state">{errorText(list.error, t("region.offline"))}</p>
        )}
        {!whole &&
          collections.map(([key, name]) => (
            <Check
              key={key}
              checked={picked.includes(key)}
              onChange={(on) => onPick({ whole: false, picked: flip(picked, key, on) })}
            >
              {name}
            </Check>
          ))}
        <Check checked={notes} onChange={onNotes}>
          {t("zotero.notes")}
        </Check>
      </fieldset>
      {(libraries.length > 0 || shared === null) && (
        <fieldset className="zotero__collections">
          <legend>{t("zotero.groups")}</legend>
          {shared === null && <ZoteroState line="silent" />}
          {libraries.map(([library, name]) => (
            <Check
              key={library}
              checked={groups.includes(library)}
              onChange={(on) => onPick({ groups: flip(groups, library, on) })}
            >
              {name}
            </Check>
          ))}
        </fieldset>
      )}
    </>
  );
}

/** The rows of a list and after them the ticked keys Zotero no longer has. */
function withLost(rows: Line[], ticked: string[], lost: (key: string) => string): Line[] {
  const known = new Set(rows.map(([key]) => key));
  return [...rows, ...ticked.filter((k) => !known.has(k)).map((k): Line => [k, lost(k)])];
}
