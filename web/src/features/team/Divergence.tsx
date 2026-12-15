// A divergence (plan 2026-12-14-amemo-crystal-sync, decision 14): both texts side by side (stacked on a phone) with who
// wrote each and when, the differences marked, and three actions — keep the current one, take the other one, write a
// merged text. Any member resolves it. No text is lost either way: the one not chosen stays in the history.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { refreshTeam, remoteApi } from "../../api/queries/team";
import type { components } from "../../api/schema";
import { agentName, formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { wordDiff } from "../review/diff";
import { teamError } from "./words";
import "./i18n/load";
import "./team-dialogs.css";

type View = components["schemas"]["ReviewItemView"];
type Revision = {
  revision?: number;
  payload?: Record<string, unknown>;
  recorded_at?: string;
  agent?: string;
};

/** The text a person compares: the title and the body in the language of the interface. */
function textOf(rev: Revision | null | undefined, lang: string) {
  const p = (rev?.payload ?? {}) as { label?: LangString; body?: LangString };
  return { label: pickText(p.label, lang) ?? "", body: pickText(p.body, lang) ?? "" };
}

/** The body with a new text in the language of the interface; the other slots stay. */
function withBody(payload: Record<string, unknown>, body: string, lang: string): Record<string, unknown> {
  const old = payload.body;
  if (old && typeof old === "object") {
    const slots = old as Record<string, string>;
    const slot = Object.hasOwn(slots, lang) ? lang : (Object.keys(slots)[0] ?? lang);
    return { ...payload, body: { ...slots, [slot]: body } };
  }
  return { ...payload, body };
}

function Side({
  title,
  rev,
  mine,
  other,
  op,
}: {
  title: string;
  rev: Revision | null | undefined;
  mine: string;
  other: string;
  op: "del" | "add";
}) {
  const { t, i18n } = useTranslation();
  const pieces = wordDiff(op === "del" ? mine : other, op === "del" ? other : mine);
  // a stable key per piece: where it starts in the joined text
  let at = 0;
  const keyed = pieces.map((p) => {
    const k = `${at}-${p.op}`;
    at += p.text.length;
    return { ...p, k };
  });
  return (
    <section className="diverge__side" aria-label={title}>
      <h3 className="diverge__head">{title}</h3>
      <p className="diverge__by">
        {t("team.divergence.by", {
          who: agentName(rev?.agent ?? "", i18n.language),
          when: rev?.recorded_at ? formatDate(rev.recorded_at, i18n.language, true) : "—",
        })}
      </p>
      <div className="diverge__text">
        {keyed.map((p) =>
          p.op === "same" ? (
            <Fragment key={p.k}>{p.text}</Fragment>
          ) : p.op === op ? (
            <mark key={p.k} className="diverge__mark" data-op={op}>
              {p.text}
            </mark>
          ) : null,
        )}
      </div>
    </section>
  );
}

export function DivergenceView({ view, onDone }: { view: View; onDone?: (status: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const lang = i18n.language;
  const current = view.current as Revision | null;
  const other = view.proposed as Revision | null;
  const a = textOf(current, lang);
  const b = textOf(other, lang);
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState(b.body || a.body);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const open = view.item.state === "queued" || view.item.state === "claimed";

  const act = async (what: "keep" | "take" | "merge") => {
    setBusy(true);
    setFailure("");
    try {
      if (what === "merge" && current?.payload)
        await remoteApi.edit(
          view.record.ref,
          current.revision,
          withBody(current.payload, merged, lang),
          t("team.divergence.merged"),
        );
      await remoteApi.resolve(view.item.id, what === "take" ? "confirmed" : "refuted");
      refreshTeam(qc);
      void qc.invalidateQueries({ queryKey: ["review-item", view.item.id] });
      void qc.invalidateQueries({ queryKey: ["record"] });
      onDone?.(t(`team.divergence.done_${what}`));
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="diverge">
      <p className="diverge__intro">{t("team.divergence.intro")}</p>
      {a.label !== b.label && (
        <p className="diverge__labels">
          <span>{a.label}</span> → <span>{b.label}</span>
        </p>
      )}
      <div className="diverge__sides">
        <Side title={t("team.divergence.current")} rev={current} mine={a.body} other={b.body} op="del" />
        <Side title={t("team.divergence.other")} rev={other} mine={b.body} other={a.body} op="add" />
      </div>
      {!open ? (
        <p className="teamdlg__note" role="status">
          {t("team.divergence.gone")}
        </p>
      ) : merging ? (
        <label className="teamdlg__field">
          <span>{t("team.divergence.merged")}</span>
          <textarea
            className="fld diverge__merged"
            rows={8}
            value={merged}
            onChange={(e) => setMerged(e.target.value)}
          />
        </label>
      ) : null}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      {open && (
        <div className="diverge__acts">
          {merging ? (
            <>
              <Button size="sm" variant="ghost" onPress={() => setMerging(false)} isDisabled={busy}>
                {t("team.cancel")}
              </Button>
              <Button
                size="sm"
                isPending={busy}
                isDisabled={!merged.trim()}
                onPress={() => void act("merge")}
              >
                {t("team.divergence.save")}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="secondary" isPending={busy} onPress={() => void act("keep")}>
                {t("team.divergence.keep")}
              </Button>
              <Button size="sm" variant="secondary" isPending={busy} onPress={() => void act("take")}>
                {t("team.divergence.take")}
              </Button>
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setMerging(true)}>
                <Icon name="pencil" />
                {t("team.divergence.merge")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The divergence of a record in a dialog, opened from the record page. */
export function DivergenceDialog({
  itemId,
  onClose,
}: {
  itemId: string;
  onClose: (status?: string) => void;
}) {
  const { t } = useTranslation();
  const v = useQuery(q.reviewItem(itemId));
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal teamdlg teamdlg--diverge">
        <Dialog className="modal__in">
          <Heading slot="title">{t("team.divergence.title")}</Heading>
          {v.isPending ? (
            <RegionState state="loading" />
          ) : v.isError ? (
            <RegionState
              state="error"
              message={errorText(v.error, t("region.offline"))}
              retry={() => v.refetch()}
            />
          ) : (
            <DivergenceView view={v.data} onDone={(s) => onClose(s)} />
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={() => onClose()}>
              {t("team.close")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
