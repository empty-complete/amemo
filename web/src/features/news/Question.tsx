import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { q } from "../../api/queries";
import { DiffFields } from "../review/DiffFields";
import { fieldDiff } from "../review/diff";
import { NeedRow } from "./NeedRow";
import { Back } from "./parts";
import { flat, mark, needs, useVisit } from "./state";

function Proposal({ name }: { name: string }) {
  const id = mark(name).split(":").at(-1) ?? "";
  const { data } = useQuery(q.reviewItem(id));
  type Version = { payload?: Record<string, unknown> } | null;
  const current = (data?.current as Version)?.payload;
  const next = (data?.proposed as Version)?.payload;
  return current && next ? <DiffFields changes={fieldDiff(current, next)} /> : null;
}

/** One decision even when it is made on the record or on the page of documents. */
export function Question({
  from,
  name,
  children,
}: {
  from: string;
  name: string;
  children: ReactNode;
}) {
  const { visit, id } = useVisit(from);
  const list = useQuery(needs);
  const rows = visit.rows.length ? visit.rows : (list.data?.items ?? []);
  const row = flat(rows).find((r) => r.key === name);
  const box = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!row) return;
    if (!visit.rows.length) visit.rows = rows;
    visit.focus = row.key;
    if (row.kind !== "file") return;
    const el = box.current?.firstElementChild as HTMLElement | null;
    el?.focus();
    el?.classList.add("news-lit");
    const timer = setTimeout(() => el?.classList.remove("news-lit"), 900);
    return () => clearTimeout(timer);
  }, [visit, row, rows]);
  const show = row && ["edit", "import", "deviation", "versions", "declined", "file"].includes(row.kind);
  return (
    <>
      <Back from={from} />
      {show && (
        <div className="news-record">
          <ul className="needs" ref={box}>
            <NeedRow row={row} visit={visit} id={id} atRecord />
          </ul>
          {(row.kind === "edit" || row.kind === "import") && <Proposal name={name} />}
        </div>
      )}
      {children}
    </>
  );
}
