// The near ones of a record (GET /similar): «Похожие 3 ⌄» on the page of a record without links, and the panel.
// What a person called «not the same» (the pair in «Проверка» says it too) stands under them, with the way to take the
// word back.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { refreshAfterMerge, withdrawDistinct } from "../../api/queries/duplicates";
import type { components } from "../../api/schema";
import { IconButton } from "../../ui/IconButton";
import { MovingRows } from "../../ui/motion/RowsMove";
import { drawTitle } from "../../ui/textMarks";
import { recordPath } from "../records/RecordLinks";
import { failed } from "../write/submitQueue";
import { Failed } from "./Failed";
import { useTie } from "./useTie";
import "./i18n/load";

type View = components["schemas"]["RecordView"];
type Hit = components["schemas"]["SearchHit"];

/** The near records without those that are linked already. The ones that stood here when it opened stay in their order
 * for this visit: only the row one ties leaves. */
export function useNear(view: View) {
  const similar = useQuery(q.similar(view.ref));
  const links = useQuery(q.links(view.ref));
  const first = useRef<readonly Hit[] | null>(null);
  if (!first.current && similar.data) first.current = similar.data.items;
  const tied = new Set((links.data ?? []).map((l) => l.other.ref));
  const rows = (first.current ?? []).filter((r) => r.ref !== view.ref && !tied.has(r.ref));
  return {
    rows,
    pending: similar.isPending || links.isPending,
    failed: similar.isError,
    retry: similar.refetch,
  };
}

/** Why it is near: the thing both are about, else what the near one is about. */
function why(view: View, hit: Hit): string {
  const own = new Set((view.about ?? []).map((a) => a.ref));
  const about = hit.about ?? [];
  return (about.find((a) => own.has(a.ref)) ?? about[0])?.label ?? "";
}

export function NearRows({
  view,
  near,
  onTie,
  canTie,
}: {
  view: View;
  near: ReturnType<typeof useNear>;
  onTie?: () => void;
  canTie: boolean;
}) {
  const { t } = useTranslation();
  const tie = useTie(view);
  if (near.failed) return <Failed retry={() => void near.retry()} />;
  if (!near.rows.length) return near.pending ? null : <p className="muted">{t("page.similar_none")}</p>;
  return (
    <MovingRows className="near" aria-label={t("page.similar")} order={near.rows.map((r) => r.ref).join(" ")}>
      {near.rows.map((r) => (
        <li key={r.ref}>
          <Link {...recordPath(r.ref)}>
            <span className="near__title">{drawTitle(r.label ?? r.snippet)}</span>
            <span className="near__why">{why(view, r)}</span>
          </Link>
          {canTie && (
            <IconButton
              icon="link"
              label={t("page.link")}
              onPress={() => {
                tie({ ref: r.ref, label: r.label ?? r.snippet, kind: r.kind ?? "" });
                onTie?.();
              }}
            />
          )}
        </li>
      ))}
    </MovingRows>
  );
}

/** «Похожие» in the panel. onEmpty: the last one is linked, and nothing is left to show. */
export function Near({ view, canTie, onEmpty }: { view: View; canTie: boolean; onEmpty: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const near = useNear(view);
  const marks = view.distinct ?? [];
  const last = near.rows.length === 1 && !marks.length;
  const off = async (id: string) => {
    try {
      await withdrawDistinct(id);
      refreshAfterMerge(qc);
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    }
  };
  return (
    <>
      {(!marks.length || near.rows.length > 0 || near.failed) && (
        <NearRows view={view} near={near} canTie={canTie} onTie={last ? onEmpty : undefined} />
      )}
      {marks.length > 0 && (
        <>
          <h3 className="beside__h3">{t("page.not_same")}</h3>
          <MovingRows
            className="near"
            aria-label={t("page.not_same")}
            order={marks.map((m) => m.id).join(" ")}
          >
            {marks.map((m) => (
              <li key={m.id}>
                <Link {...recordPath(m.other.ref)}>
                  <span className="near__title">{drawTitle(m.other.label ?? m.other.ref)}</span>
                  <span className="near__why">{m.reason}</span>
                </Link>
                {canTie && (
                  <Button size="sm" variant="ghost" onPress={() => void off(m.id)}>
                    {t("page.not_same_off")}
                  </Button>
                )}
              </li>
            ))}
          </MovingRows>
        </>
      )}
    </>
  );
}
