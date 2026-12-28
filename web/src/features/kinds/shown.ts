// How the names of kinds are written, and in what order every list has them.
import { pickText } from "../../ui/lang";
import type { Template } from "../write/proposal";

/** Sentence case for a kind name. Pack vocabularies write labels in lower case («расчёт»), lists show «Расчёт». */
export function sentence(name: string, lang: string): string {
  return name.charAt(0).toLocaleUpperCase(lang) + name.slice(1);
}

/** The meaning of a kind without the pack's own code in brackets: «сам автор (basis author).» → «сам автор.» */
export function plainMeaning(text: string): string {
  return text.replace(/\s*\(basis [a-z_]+\)/g, "");
}

/** The kinds as every list of them shows them: «Заметка» first, then by name. */
export function kindRows(kinds: readonly Template[], lang: string): { kind: Template; name: string }[] {
  const names = new Intl.Collator(lang);
  return kinds
    .map((kind) => ({ kind, name: sentence(pickText(kind.label, lang) || kind.code, lang) }))
    .sort(
      (a, b) =>
        Number(b.kind.code === "note") - Number(a.kind.code === "note") || names.compare(a.name, b.name),
    );
}
