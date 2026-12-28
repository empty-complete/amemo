import type { components } from "../../api/schema";
import { pickText } from "../../ui/lang";

export { recordPath } from "../record/ref";

type Vocab = components["schemas"]["VocabEntry"][];

/** Подпись вида или класса словами, с заглавной буквы: в словарях ядра подписи строчные («факт»).
 * На языке интерфейса, иначе на другом (pickText); нет в словаре — код как есть. */
export function kindLabel(vocab: Vocab | undefined, code: string, lang: string) {
  const v = vocab?.find((x) => x.code === code);
  const text = pickText(v?.label, lang).trim();
  return text ? text.charAt(0).toLocaleUpperCase(lang) + text.slice(1) : code;
}
