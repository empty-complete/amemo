import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import type { Family } from "../../ui/families";
import type { IconName } from "../../ui/icons";
import { usePagePlace } from "./memory";
import { tabs } from "./store";

/** A page tells its name and mark: to its tab and to the title of the window. While the name is not known
 * (undefined), the tab keeps the last one. asked: what the service answered about the thing of the page; it may be
 * gone, or closed to this person. */
export function usePageName(title: string | undefined, sign: IconName, asked?: unknown) {
  const { t } = useTranslation();
  const { __TSR_key: key } = usePagePlace();
  const gone = asked instanceof ApiError && [403, 404, 410].includes(asked.status);
  const name = gone ? t("page.not_found") : title;
  const mark = gone ? "cross" : sign;
  useEffect(() => {
    if (name) tabs.tell(key, name, mark);
  }, [key, name, mark]);
  useEffect(() => {
    if (!name) return;
    document.title = `${name} · amemo`;
    return () => {
      document.title = "amemo";
    };
  }, [name]);
}

/** The mark of a record, by what it speaks of. */
export function recordMark(kind: string, family: Family): IconName {
  if (kind === "person") return "user";
  if (kind === "parameter") return "ruler";
  return family === "object" ? "thing" : family === "source" ? "file" : "text";
}

const MARKS: Record<string, IconName> = {
  atom: "text",
  object: "file",
  documents: "file",
  far: "cloud",
  crystal: "crystal",
  base: "crystal",
  new: "note",
  search: "search",
  news: "bell",
  drafts: "text",
  changes: "history",
  review: "check",
  bundles: "down",
};

/** The mark of a page by its address alone, for a tab whose page was never open. */
export function markAt(href: string): IconName {
  const { pathname, searchParams } = new URL(href, "http://amemo");
  const page = pathname.split("/")[2];
  if (!page) return searchParams.get("view") === "map" ? "mapNodes" : "note";
  if (page !== "records") return MARKS[page] ?? "stack";
  if (searchParams.has("folder")) return "folder";
  return searchParams.has("crystal") ? "crystal" : searchParams.has("tag") ? "tag" : "stack";
}
