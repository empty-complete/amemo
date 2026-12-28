import type { components } from "../../api/schema";
import { pickText } from "../../ui/lang";
import { kindLabel } from "./RecordLinks";

type Vocab = components["schemas"]["VocabEntry"][];

/** A URL may contain a reviewed alias even though the controls select canonical kind codes. */
export function kindCode(vocab: Vocab | undefined, code: string) {
  return vocab?.find((kind) => kind.aliases?.some((alias) => alias.code === code))?.code ?? code;
}

/** A kind as it is offered for choice: its name and, after a dash, the names of its reviewed aliases, so a person or
 * a search finds the kind under either word. The value chosen is always the kind code. */
export function kindChoice(vocab: Vocab | undefined, code: string, lang: string) {
  const name = kindLabel(vocab, code, lang);
  const aliases = (vocab?.find((v) => v.code === code)?.aliases ?? [])
    .map((a) => pickText(a.label, lang) || a.code)
    .filter(Boolean);
  return aliases.length ? `${name} — ${aliases.join(", ")}` : name;
}
