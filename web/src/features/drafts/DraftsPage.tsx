// «Черновики» (the library, under «Все записи»): every draft of this vault and login in one list. A row: the first
// line, when it was last changed, why it is still a draft; a press on it continues the draft in the capture field.
// Remember and Delete stand in the row menu and the bar of the selection.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { errorText } from "../../api/errors";
import { ChoiceBar, type Deed } from "../../ui/ChoiceBar";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { More } from "../../ui/More";
import { RegionState } from "../../ui/RegionState";
import { RowGrid, RowsWait } from "../../ui/RowGrid";
import { Window, WindowFoot } from "../../ui/Window";
import { useTarget } from "../crystals/choice";
import { useMentionKind } from "../write/mentionKind";
import { continueDraft, type DraftRow, deleteDraft, type Reason, rememberDraft, useDrafts } from "./drafts";
import "../records/records.css";
import "./drafts.css";

/** Why it is still a draft. The words of a failure up to the colon have the warning colour. */
function State({ reason }: { reason: Reason }) {
  const { t } = useTranslation();
  const [first, ...why] = t(`drafts.reason.${reason}`).split(":");
  if (reason === "private" || reason === "public_saved") return <span>{first}</span>;
  return (
    <span>
      <b className="drafts__failed">{first}</b>
      {why.length > 0 && `:${why.join(":")}`}
    </span>
  );
}

export function DraftsPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { rows, scope, ready } = useDrafts(i18n.language);
  const target = useTarget();
  const [markKind] = useMentionKind();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<DraftRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(new Map<string, string>());
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const chosen = rows.filter((r) => sel.has(r.key));
  const titleOf = (r: DraftRow) => r.title ?? t("quick.private_draft");
  const list = rows.map((r) => ({
    id: r.key,
    title: titleOf(r),
    need: failures.has(r.key) ? (
      <span className="drafts__failed" role="alert">
        {failures.get(r.key)}
      </span>
    ) : (
      r.reason && <State reason={r.reason} />
    ),
    at: r.updated ?? undefined,
    draft: r,
  }));

  function deeds(drafts: DraftRow[], batch = false): Deed[] {
    const eligible = drafts.filter((r) => r.canRemember);
    const first = eligible[0];
    const actions: Deed[] = [];
    if (first) {
      const retry = !batch && (first.reason || failures.has(first.key));
      actions.push({
        id: "save",
        label: t(retry ? "drafts.again" : "capture.save"),
        disabled: busy,
        run: () => void remember(eligible, batch),
      });
    }
    actions.push({ id: "delete", label: t("drafts.delete"), disabled: busy, run: () => setAsking(drafts) });
    return actions;
  }

  function open(r: DraftRow) {
    // a shared text continues on its record («Продолжить» there)
    if (r.shared) return void navigate({ to: "/atom/$ref", params: { ref: r.shared.ref } });
    if (!scope) return;
    continueDraft(r, scope, i18n.language);
    void navigate({ to: "/", search: {} });
  }
  async function remember(drafts: DraftRow[], batch: boolean) {
    if (!scope || busy) return;
    const ctx = { scope, lang: i18n.language, markKind, crystal: target.id, qc, epoch: auth.generation() };
    const saved = new Set<string>();
    const refused = new Map(failures);
    setBusy(true);
    setNotice(null);
    for (const draft of drafts) {
      try {
        await rememberDraft(draft, ctx);
        saved.add(draft.key);
        refused.delete(draft.key);
      } catch (e) {
        refused.set(draft.key, errorText(e, t("region.offline")));
      }
    }
    setFailures(refused);
    setSel((prev) => new Set([...prev].filter((key) => !saved.has(key))));
    if (batch) setNotice({ text: t("drafts.saved", { count: saved.size }) });
    else if (saved.size) setNotice({ text: t("drafts.remembered") });
    setBusy(false);
  }
  async function remove(list: DraftRow[]) {
    const keys = list.map((r) => r.key);
    setAsking(null);
    setBusy(true);
    setNotice(null);
    try {
      for (const r of list) await deleteDraft(r, qc);
      setNotice({ text: t("drafts.deleted", { count: list.length }) });
      setSel((prev) => new Set([...prev].filter((k) => !keys.includes(k))));
    } catch (e) {
      setNotice({ text: errorText(e, t("region.offline")), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="drafts-title" className="drafts">
      <div className="page-head">
        <h1 id="drafts-title">{t("drafts.title")}</h1>
        {rows.length > 0 && <span className="count">{t("drafts.count", { count: rows.length })}</span>}
      </div>
      {chosen.length > 0 && (
        <ChoiceBar
          label={t("drafts.bar")}
          count={chosen.length}
          deeds={deeds(chosen, true)}
          onClear={() => setSel(new Set())}
        />
      )}
      {target.crystal && target.crystals.length > 1 && rows.some((r) => r.canRemember) && (
        <p className="drafts__target">
          {t("crystals.target")}
          <CrystalLabel name={target.crystal.name} />
        </p>
      )}
      <p
        className="drafts__notice"
        role={notice?.error ? "alert" : "status"}
        data-error={notice?.error || undefined}
      >
        {notice?.text ?? ""}
      </p>
      {!ready ? (
        <RegionState state="loading" skeleton={<RowsWait count={4} />} />
      ) : rows.length === 0 ? (
        <RegionState state="empty" text={t("drafts.empty")} />
      ) : (
        <RowGrid
          rows={list}
          selected={sel}
          onSelect={setSel}
          aria-labelledby="drafts-title"
          open={({ draft }, props) => (
            <button
              type="button"
              {...props}
              disabled={busy}
              onClick={(e) => {
                props.onClick(e);
                if (!e.defaultPrevented) open(draft);
              }}
            />
          )}
          menu={({ draft }) => <More deeds={deeds([draft])} />}
        />
      )}
      <Window
        title={
          asking?.length === 1
            ? t("drafts.ask_one", { what: titleOf(asking[0] as DraftRow) })
            : t("drafts.ask_many", { count: asking?.length ?? 0 })
        }
        describedBy="drafts-ask-text"
        isOpen={asking != null}
        onOpenChange={(o) => !o && setAsking(null)}
      >
        <p id="drafts-ask-text">{t("drafts.ask_text")}</p>
        <WindowFoot>
          <Button size="sm" variant="ghost" onPress={() => setAsking(null)}>
            {t("crystals.cancel")}
          </Button>
          <Button size="sm" variant="danger" onPress={() => asking && void remove(asking)}>
            {t("drafts.delete")}
          </Button>
        </WindowFoot>
      </Window>
    </section>
  );
}
