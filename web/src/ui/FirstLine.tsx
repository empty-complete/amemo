// The first line of a record (its summary, else its text), the second line of a row: two records with the same name
// and date differ by it wherever records are chosen or compared.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../api/queries";
import { summaryOf, textOf } from "./textOf";
import "./ui.css";

export function firstLine(payload: unknown, lang: string): string {
  const text = summaryOf(payload, lang) || textOf(payload, lang);
  return (
    text
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? ""
  );
}

/** The names that stand in a list more than once. A list that changes with every key shows the first line only under
 * them: the line is read with the record, one request for each. */
export function twins(names: readonly string[]): ReadonlySet<string> {
  return new Set(names.filter((name, i) => names.indexOf(name) !== i));
}

export function FirstLine({ recordRef }: { recordRef: string }) {
  const { i18n } = useTranslation();
  const record = useQuery(q.record(recordRef));
  const line = firstLine(record.data?.payload, i18n.language);
  return line ? (
    <span className="firstline" title={line}>
      {line}
    </span>
  ) : null;
}
