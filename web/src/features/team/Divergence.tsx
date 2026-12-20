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

type Slots = Record<string, string>;
/** One text the two versions differ in: a field, and its language slot ("" — a plain string field). */
export type TextDiff = { field: string; slot: string; current: string; other: string };

const isSlots = (v: unknown): v is Slots =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
const isText = (v: unknown) => v === undefined || typeof v === "string" || isSlots(v);

/** Every text field the two payloads differ in, in each language slot present in either; and the other fields that
 * differ but are not text (they stay as in the current version, and the person is told so). */
export function textDiffs(current: Record<string, unknown>, other: Record<string, unknown>) {
  const texts: TextDiff[] = [];
  const others: string[] = [];
  for (const field of [...new Set([...Object.keys(current), ...Object.keys(other)])]) {
    const a = current[field];
    const b = other[field];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (!isText(a) || !isText(b)) {
      others.push(field);
      continue;
    }
    if (typeof a === "string" || typeof b === "string" || (a === undefined && b === undefined)) {
      const x = typeof a === "string" ? a : isSlots(a) ? Object.values(a).join("\n") : "";
      const y = typeof b === "string" ? b : isSlots(b) ? Object.values(b).join("\n") : "";
      if (x !== y) texts.push({ field, slot: "", current: x, other: y });
      continue;
    }
    const sa = (a ?? {}) as Slots;
    const sb = (b ?? {}) as Slots;
    for (const slot of [...new Set([...Object.keys(sa), ...Object.keys(sb)])])
      if ((sa[slot] ?? "") !== (sb[slot] ?? ""))
        texts.push({ field, slot, current: sa[slot] ?? "", other: sb[slot] ?? "" });
  }
  return { texts, others };
}

/** The current payload with every merged text put in its field and slot; the other fields stay. */
export function withTexts(
  payload: Record<string, unknown>,
  texts: TextDiff[],
  merged: Record<string, string>,
) {
  const out: Record<string, unknown> = { ...payload };
  for (const d of texts) {
    const value = merged[`${d.field}|${d.slot}`] ?? d.other;
    if (!d.slot) out[d.field] = value;
    else out[d.field] = { ...(isSlots(out[d.field]) ? (out[d.field] as Slots) : {}), [d.slot]: value };
  }
  return out;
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
  const diffs = textDiffs(current?.payload ?? {}, other?.payload ?? {});
  const [merging, setMerging] = useState(false);
  // each text starts as the other edit's text (the one not yet current); the person edits it into the merge
  const [merged, setMerged] = useState<Record<string, string>>(() =>
    Object.fromEntries(diffs.texts.map((d) => [`${d.field}|${d.slot}`, d.other || d.current])),
  );
  const fieldName = (d: TextDiff) =>
    `${t(`team.divergence.field.${d.field}`, { defaultValue: d.field })}${d.slot ? ` (${d.slot})` : ""}`;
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
          withTexts(current.payload, diffs.texts, merged),
          t("team.divergence.merged"),
        );
      await remoteApi.resolve(view.item.id, what === "take" ? "confirmed" : "refuted");
      refreshTeam(qc);
      void qc.invalidateQueries({ queryKey: ["review-item", view.item.id] });
      void qc.invalidateQueries({ queryKey: ["record"] });
      void qc.invalidateQueries({ queryKey: ["tags"] });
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
        <div className="diverge__merge">
          {diffs.texts.map((d) => (
            <label key={`${d.field}|${d.slot}`} className="teamdlg__field">
              <span>{fieldName(d)}</span>
              <textarea
                className="fld diverge__merged"
                rows={d.field === "label" ? 2 : 6}
                value={merged[`${d.field}|${d.slot}`] ?? ""}
                onChange={(e) => setMerged((m) => ({ ...m, [`${d.field}|${d.slot}`]: e.target.value }))}
              />
            </label>
          ))}
          {diffs.others.length > 0 && (
            <p className="teamdlg__note">
              {t("team.divergence.others", {
                fields: diffs.others
                  .map((f) => t(`team.divergence.field.${f}`, { defaultValue: f }))
                  .join(", "),
              })}
            </p>
          )}
        </div>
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
                isDisabled={diffs.texts.length === 0}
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
