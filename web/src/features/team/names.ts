// Records by name in one line: the first few and the number of the rest.
const NAMED = 3;

export function firstNames(
  t: (key: string, o?: Record<string, unknown>) => string,
  names: string[],
  total = names.length,
): string {
  const first = names.slice(0, NAMED);
  const rest = total - first.length;
  return [first.join(", "), rest > 0 && t("team.off_more", { count: rest })].filter(Boolean).join(" ");
}
