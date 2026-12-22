// What this browser remembers about tags follows a rename (spec 2026-12-21-amemo-tag-management-design, «Что помнит
// браузер»): the map filter kept on this device and the tag filter in the address.
import { savedScope, saveScope } from "../map/prefs";

/** The tag list with from replaced by to, once each; a list without from comes back as it is (the same object). */
export function renamed(tags: string[], from: string, to: string): string[] {
  if (!tags.includes(from)) return tags;
  return [...new Set(tags.map((t) => (t === from ? to : t)))];
}

/** The map filter remembered on this device (amemo.map.scope) takes the new name; a storage that throws changes
 * nothing. */
export function followRename(from: string, to: string) {
  try {
    const scope = savedScope();
    if (!scope.tag?.includes(from)) return;
    saveScope({ ...scope, tag: renamed(scope.tag, from, to) });
  } catch {
    // no storage: nothing is remembered, nothing to follow
  }
}
