// The first line of a record (its summary, else its text): two records with the same name and date differ by it
// (merge, «Уже есть»).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { summaryOf, textOf } from "../../ui/textOf";

export function firstLine(payload: unknown, lang: string): string {
  const text = summaryOf(payload, lang) || textOf(payload, lang);
  return (
    text
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? ""
  );
}

export function FirstLine({ recordRef, className }: { recordRef: string; className?: string }) {
  const { i18n } = useTranslation();
  const record = useQuery(q.record(recordRef));
  const line = firstLine(record.data?.payload, i18n.language);
  return line ? (
    <span className={className ? `muted ${className}` : "muted"} title={line}>
      {line}
    </span>
  ) : null;
}
