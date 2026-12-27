import type { components } from "../../api/schema";

type ObjectView = components["schemas"]["ObjectView"];

/** The version that stands for the file: the one put back at its path when the last one is lost (`back`, given
 * by the service only when the place proves it), otherwise the last one. An old copy never stands in for it. */
export function fileVersion(o: ObjectView) {
  const newest = o.versions.at(-1);
  return (o.back != null && o.versions.find((v) => v.n === o.back)) || newest;
}
