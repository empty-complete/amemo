// A suggested version waiting in the review queue: the same merge step as on the screen «Версии». «Принять» merges
// it with the main version of now (choose only where both changed), «Взять целиком» names what leaves the current
// text, «Оставить веткой» closes the item and keeps the text as a branch. Nobody's text is refused.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { refreshVersions, versionsApi } from "../../api/queries/versions";
import { MergeStep } from "./MergeStep";
import { versionError } from "./words";
import "./i18n/load";
import "./versions.css";

export function ProposalPane({
  recordRef,
  itemId,
  who,
  crystal,
}: {
  recordRef: string;
  itemId: string;
  /** The author of the suggestion, in the nominative. */
  who: string;
  crystal: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [done, setDone] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  if (done)
    return (
      <div className="vproposal">
        <p className="recsync__status" role="status">
          {done}
        </p>
        <Link
          className="navlink"
          to="/atom/$ref"
          params={{ ref: recordRef }}
          search={{ view: "versions" } as never}
        >
          {t("versions.title")}
        </Link>
      </div>
    );
  return (
    <div className="vproposal">
      <p className="recsync__line">{t("versions.strip.suggested_other", { who })}</p>
      <MergeStep
        aim={{ kind: "proposal", recordRef, item: itemId, otherName: who }}
        crystal={crystal}
        onDone={(_, what) => setDone(t(`versions.done.${what}`))}
      />
      <div className="vmerge__acts">
        <Button
          size="sm"
          variant="ghost"
          isPending={busy}
          onPress={async () => {
            setBusy(true);
            setFailure("");
            try {
              await versionsApi.answer(recordRef, itemId, "branch");
              refreshVersions(qc, recordRef);
              setDone(t("versions.done.branch"));
            } catch (e) {
              setFailure(versionError(e, t));
            } finally {
              setBusy(false);
            }
          }}
        >
          {t("versions.act.branch")}
        </Button>
      </div>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
