import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Proposal, useProposal } from "../review/ReviewPage";
import { recordOf } from "./kinds";
import { NeedRow } from "./NeedRow";
import { Back } from "./parts";
import { lightQuestion } from "./record";
import { flat, needs, useVisit } from "./state";

/** One decision even when it is made on the record or on the page of documents. Loaded only for a page opened from
 * «Новое»: it stands above that page and does not hold it. */
export default function Question({ from, name, record }: { from: string; name: string; record?: string }) {
  const { i18n } = useTranslation();
  const { visit, id } = useVisit(from);
  const list = useQuery(needs);
  const rows = visit.rows.length ? visit.rows : (list.data?.items ?? []);
  const row = flat(rows).find((r) => r.key === name && (record ? recordOf(r) === record : r.kind === "file"));
  const changes = useProposal(row?.kind === "edit" || row?.kind === "import" ? name : undefined);
  const above = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (above.current && row && record) return lightQuestion(above.current, row, i18n.language, changes);
  }, [row, record, i18n.language, changes]);
  const box = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!row) return;
    if (!visit.rows.length) visit.rows = rows;
    visit.focus = row.key;
    if (row.kind !== "file") return;
    const el = box.current?.firstElementChild as HTMLElement | null;
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
    el?.classList.add("news-lit");
    const timer = setTimeout(() => el?.classList.remove("news-lit"), 900);
    return () => clearTimeout(timer);
  }, [visit, row, rows]);
  const show = row && ["edit", "import", "deviation", "versions", "file"].includes(row.kind);
  return (
    <div className="news-over" ref={above}>
      <Back from={from} />
      {show && (
        <div className="news-record">
          <ul className="needs" ref={box}>
            <NeedRow
              row={row}
              visit={visit}
              id={id}
              atRecord
              shownField={changes?.length === 1 ? changes[0]?.field : undefined}
            />
          </ul>
          {changes && <Proposal changes={changes} />}
        </div>
      )}
    </div>
  );
}
