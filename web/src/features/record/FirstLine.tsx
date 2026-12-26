// The first line of a record (its summary, else its text): two records with the same name and date differ by it
// (merge, «Уже есть»).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { pickText } from "../../ui/lang";

type LangLike = { ru?: string | null; en?: string | null };

export function firstLine(payload: unknown, lang: string): string {
  const p = (payload ?? {}) as { summary_plain?: LangLike; body?: LangLike };
  const text = pickText(p.summary_plain, lang) || pickText(p.body, lang);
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
