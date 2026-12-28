// The former detail view now only supplies the marked changes at a record.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { mark } from "../news/state";
import { DiffFields } from "./DiffFields";
import { fieldDiff } from "./diff";
import "../record/record.css";

export function Proposal({ name }: { name: string }) {
  const id = mark(name).split(":").at(-1) ?? "";
  const { data } = useQuery(q.reviewItem(id));
  type Version = { payload?: Record<string, unknown> } | null;
  const current = (data?.current as Version)?.payload;
  const next = (data?.proposed as Version)?.payload;
  return current && next ? (
    <div className="ritem">
      <DiffFields changes={fieldDiff(current, next)} />
    </div>
  ) : null;
}
