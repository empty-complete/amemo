import type { Link } from "./model";

export function induced(input: readonly string[], links: readonly Link[]) {
  const ids = new Set(input);
  return { ids: [...ids], links: links.filter((e) => ids.has(e.source) && ids.has(e.target)) };
}
