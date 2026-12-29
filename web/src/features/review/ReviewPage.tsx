// The former detail view now only supplies the marked changes at a record.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { mark } from "../news/state";
import { DiffFields } from "./DiffFields";
import { type FieldChange, fieldDiff } from "./diff";
import "../record/record.css";

export function useProposal(name?: string) {
  const { i18n } = useTranslation();
  const id =
    mark(name ?? "")
      .split(":")
      .at(-1) ?? "";
  const { data } = useQuery({ ...q.reviewItem(id), enabled: !!id });
  type Version = { payload?: Record<string, unknown> } | null;
  const current = (data?.current as Version)?.payload;
  const next = (data?.proposed as Version)?.payload;
  // biome-ignore lint/correctness/useExhaustiveDependencies: fieldDiff names parts in the screen language
  return useMemo(() => (current && next ? fieldDiff(current, next) : null), [current, next, i18n.language]);
}

export function Proposal({ changes }: { changes: FieldChange[] }) {
  return (
    <div className="ritem">
      <DiffFields changes={changes} />
    </div>
  );
}
