// A proposal waiting in «Проверка»: the same joining as on the page of the versions. «Принять» joins it with the text of
// now (one chooses only where both changed), «Не принимать» closes the item: the text stays with its author. What was
// decided is taken back from the line that says it.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { LocalError } from "../../api/errors";
import { refreshVersions, type VersionUndo, versionsApi } from "../../api/queries/versions";
import { JoinRows } from "./Joining";
import type { Settle } from "./kept";
import { versionError } from "./words";
import "../record/i18n/load";
import "./i18n/load";
import "./versions.css";

/** What was decided, and the way back. settle: that of the joining it was accepted with. */
type Done = { text: string; undo?: VersionUndo; settle?: Settle };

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
  const [done, setDone] = useState<Done | null>(null);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<Done>) => {
    setBusy(true);
    setFailure("");
    try {
      setDone(await work());
    } catch (e) {
      setFailure(versionError(e, t));
    } finally {
      setBusy(false);
      refreshVersions(qc, recordRef);
    }
  };
  const failed = failure && (
    <p className="crymerge__error" role="alert">
      {failure}
    </p>
  );
  if (done)
    return (
      <div className="vproposal">
        <p className="recsync__status" role="status">
          {done.text}
        </p>
        <div className="vproposal__acts">
          {done.undo && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() =>
                run(async () => {
                  const { undone } = done.undo ? await versionsApi.undo(done.undo) : { undone: 0 };
                  // somebody has written since: nothing was taken back, and the line does not say it was
                  if (!undone) throw new LocalError(t("versions.done.not_undone"));
                  done.settle?.(false);
                  return { text: t("session.undone") };
                })
              }
            >
              {t("write.undo")}
            </Button>
          )}
          <Link
            className="navlink"
            to="/atom/$ref"
            params={{ ref: recordRef }}
            search={{ view: "versions" } as never}
          >
            {t("page.versions")}
          </Link>
        </div>
        {failed}
      </div>
    );
  return (
    <div className="vproposal">
      <p className="recsync__line">{t("page.proposes", { name: who })}</p>
      <JoinRows
        aim={{
          kind: "proposal",
          page: recordRef,
          recordRef,
          item: itemId,
          names: { mine: crystal, other: who },
        }}
        label={t("versions.act.accept")}
        onDone={(made, settle) =>
          setDone({
            text: t("versions.done.accept", { crystal }),
            undo: made?.changeset_id ? { accepted: made.changeset_id } : undefined,
            settle,
          })
        }
      >
        <AriaButton
          className="pillbtn join__cancel"
          isPending={busy}
          onPress={() =>
            run(async () => {
              await versionsApi.answer(recordRef, itemId, "branch");
              return {
                text: t("versions.done.decline"),
                undo: { declined: { ref: recordRef, item: itemId } },
              };
            })
          }
        >
          {t("versions.act.decline")}
        </AriaButton>
      </JoinRows>
      {failed}
    </div>
  );
}
