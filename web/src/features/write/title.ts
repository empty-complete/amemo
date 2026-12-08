/** The service notes titles longer than this (amemo/check/level1.py LABEL_MAX). */
export const TITLE_MAX = 80;

/** Title of a captured thought: its first line, cut at a word boundary when it is longer than TITLE_MAX. */
export function titleOf(text: string): string {
  const line = text.split("\n")[0] ?? "";
  if (line.length <= TITLE_MAX) return line;
  const room = line.slice(0, TITLE_MAX - 1);
  const space = room.search(/\s\S*$/);
  return `${(space > TITLE_MAX / 2 ? room.slice(0, space) : room).trimEnd()}…`;
}
