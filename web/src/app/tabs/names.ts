import { useEffect } from "react";
import type { Family } from "../../ui/families";
import type { IconName } from "../../ui/icons";
import { usePagePlace } from "./memory";
import { tabs } from "./store";

/** A page tells its name and mark: to its tab and to the title of the window. While the name is not known
 * (undefined), the tab keeps the last one. */
export function usePageName(name: string | undefined, mark: IconName) {
  const { __TSR_key: key } = usePagePlace();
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
