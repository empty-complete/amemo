/** Команды чата Каталиста. Набранный «/» без пробела показывает подходящие с одной строкой пояснения. */
export const COMMANDS = [
  "deep_revision",
  "research",
  "literature_review",
  "team",
  "ontology",
] as const;
export type Command = (typeof COMMANDS)[number];

export function commandHints(text: string): Command[] {
  const typed = /^\/([a-z_]*)$/.exec(text)?.[1];
  if (typed === undefined) return [];
  return COMMANDS.filter((name) => name.startsWith(typed) && name !== typed);
}
