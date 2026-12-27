import { useEffect } from "react";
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
