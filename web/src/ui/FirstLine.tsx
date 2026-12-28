// The first line of a record (its summary, else its text) without the marks of Markdown, the second line of a row:
// two records with the same name and date differ by it wherever records are chosen or compared.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../api/queries";
import { plainPreview } from "./format";
import { summaryOf, textOf } from "./textOf";
import "./ui.css";

export function firstLine(payload: unknown, lang: string): string {
  for (const line of (summaryOf(payload, lang) || textOf(payload, lang)).split("\n")) {
    const words = plainPreview(line);
    // a rule across the page and an empty line are no words
    if (!/^[-*_\s]*$/.test(words)) return words;
  }
  return "";
}

/** The names that stand in a list more than once. A list that changes with every key shows the first line only under
 * them: the line is read with the record, one request for each. */
export function twins(names: readonly string[]): ReadonlySet<string> {
  return new Set(names.filter((name, i) => names.indexOf(name) !== i));
}

export function FirstLine({ recordRef, fallback }: { recordRef: string; fallback?: string }) {
  const { i18n } = useTranslation();
  const record = useQuery(q.record(recordRef));
  const line = firstLine(record.data?.payload, i18n.language) || fallback;
  return line ? (
    <span className="firstline" data-tip="">
      {line}
    </span>
  ) : null;
}
