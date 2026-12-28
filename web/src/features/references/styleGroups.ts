import type { ReferenceStyle } from "../../api/references";

export const styleGroups = (styles: ReferenceStyle[]) => {
  const group = (s: ReferenceStyle) => {
    if (s.origin === "added") return "own";
    if (s.purpose) return "gost";
    return ["ieee", "elsevier-with-titles", "nlm-citation-sequence"].includes(s.id) ? "numbers" : "author";
  };
  return ["numbers", "author", "gost", "own"]
    .map((key) => ({ key, items: styles.filter((s) => group(s) === key) }))
    .filter((g) => g.items.length > 0);
};

/** Keep initials, issue numbers and page ranges together on screen only. */
export const typeset = (text: string) =>
  text
    .replace(/(\d)–(?=\d)/g, "$1\u2060–\u2060")
    .replace(/(^|[\s(])(№|[А-ЯA-ZСсТт]\.|pp?\.) (?=\S)/g, "$1$2\u00a0")
    .replace(/(№\s\d+\.) – (?=С\.)/g, "$1\u00a0–\u00a0");
