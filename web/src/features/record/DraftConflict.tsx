// A text typed over another revision of the record: what each side says, and «Продолжить», which joins the three texts.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { RegionState } from "../../ui/RegionState";
import { DiffFields } from "../review/DiffFields";
import { fieldDiff } from "../review/diff";
import { DraftMerge } from "../versions/lazy";
import { type Draft, type Template, toProposal } from "../write/proposal";

type View = components["schemas"]["RecordView"];

export function DraftConflict({
  view,
  draft,
  template,
  resume,
  discard,
}: {
  view: View;
  draft: Draft;
  template?: Template;
  /** merged: the body of the three-way merge; absent only when the saved text did not change since the draft */
  resume: (merged?: Record<string, unknown>) => void;
  discard: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const base = view.payload as Record<string, unknown>;
  const changes = fieldDiff(base, toProposal(draft, template, { recordId: view.ref, base }).proposal.payload);
  const [merging, setMerging] = useState<{ base: string; payload: Record<string, unknown> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // «Продолжить»: the revision the draft started from, the saved text and the draft are merged as three texts
  const goOn = async () => {
    setBusy(true);
    setFailure("");
    try {
      const started = data(
        await api.GET("/records/{ref}", {
          params: { path: { ref: view.ref }, query: { revision: draft.revision ?? 1 } },
        }),
      );
      const was = started.payload as Record<string, unknown>;
      if (JSON.stringify(was) === JSON.stringify(base)) return resume();
      if (!started.revision_id) throw new Error("revision_id");
      setMerging({
        base: started.revision_id,
        payload: toProposal(draft, template, { recordId: view.ref, base: was }).proposal.payload,
      });
    } catch (e) {
      setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  if (merging)
    return (
      <section className="widget" aria-label={t("record.draft_conflict")}>
        <Suspense fallback={<RegionState state="loading" />}>
          <DraftMerge
            recordRef={view.ref}
            base={merging.base}
            payload={merging.payload}
            otherName={t("record.saved_text")}
            onCancel={() => setMerging(null)}
            onMerged={(payload, current) => {
              if (view.revision_id && current !== view.revision_id) {
                // saved again meanwhile: read the record and merge once more
                setMerging(null);
                setFailure(t("record.draft_moved"));
                void qc.invalidateQueries({ queryKey: ["record", view.ref] });
                return;
              }
              resume(payload);
            }}
          />
        </Suspense>
      </section>
    );
  return (
    <section className="widget" aria-label={t("record.draft_conflict")}>
      <h2>{t("record.draft_conflict")}</h2>
      <p>{t("record.draft_conflict_help", { n: view.revision })}</p>
      {changes.length ? <DiffFields changes={changes} /> : <p>{t("record.same_versions")}</p>}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <div className="hist__acts">
        <Button onPress={() => void goOn()} isPending={busy} isDisabled={busy}>
          {t("record.resume_draft")}
        </Button>
        <Button variant="outline" onPress={discard} isDisabled={busy}>
          {t("record.drop_old_draft")}
        </Button>
      </div>
    </section>
  );
}
