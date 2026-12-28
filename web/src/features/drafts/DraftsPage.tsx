// «Черновики» (the library, under «Все записи»): every draft of this vault and login in one list, the texts of records
// that wait too. A press on a row goes on with it: in the capture field, or on the page of its record. The deeds stand
// under ⋯ and in the bar of the chosen ones: «Скопировать» for the text of a record, «Запомнить», and «Удалить», which
// asks once.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { errorText } from "../../api/errors";
import { ChoiceBar, type Deed } from "../../ui/ChoiceBar";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { InfoTip } from "../../ui/InfoTip";
import { More } from "../../ui/More";
import { RegionState } from "../../ui/RegionState";
import { RowGrid, RowsWait } from "../../ui/RowGrid";
import { useCopy } from "../../ui/useCopy";
import { Window, WindowFoot } from "../../ui/Window";
import { useTarget } from "../crystals/choice";
import { arriveOwn } from "../record/arrival";
import { recordPath } from "../record/ref";
import { draftMark, draftText } from "../write/drafts";
import { useMentionKind } from "../write/mentionKind";
import { continueDraft, type DraftRow, deleteDraft, rememberDraft, useDrafts } from "./drafts";
import { goOn } from "./waiting";
import "../records/records.css";
import "./drafts.css";

/** Nothing has failed: the person wants the text here, or it goes by itself. */
const CALM = new Set([
  "drafts.reason.private",
  "drafts.reason.public_saved",
  "session.held",
  "session.offline",
  "session.undone",
  "session.removed",
]);

/** Why it is still a draft. Of a failure the row shows the state alone; the reason, after the colon, is under a mark. */
function State({ says, why }: { says: string; why?: string }) {
  const { t, i18n } = useTranslation();
  const words = t(says, { why });
  if (CALM.has(says)) return <span>{words}</span>;
  const [state, ...rest] = words.split(": ");
  const reason = rest.join(": ");
  return (
    <>
      <b className="drafts__failed">{state}</b>
      {reason && (
        <>
          <span className="sr-only">: {reason}</span>
          <InfoTip inside tone="warning">
            {reason.charAt(0).toLocaleUpperCase(i18n.language) + reason.slice(1)}
          </InfoTip>
        </>
      )}
    </>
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
  const { copy, message } = useCopy(t("record.copy_failed"));
  const chosen = rows.filter((r) => sel.has(r.key));
  const titleOf = (r: DraftRow) => r.title ?? t(r.typed ? "signin.untitled" : "quick.private_draft");
  /** Why it waits: a refusal just now goes before the reason kept with it. */
  const needOf = ({ key, typed, reason }: DraftRow) => {
    const failure = failures.get(key);
    if (failure)
      return (
        <span role="alert">
          <State says="drafts.refused" why={failure} />
        </span>
      );
    const says = typed ? typed.says : reason && `drafts.reason.${reason}`;
    return says && <State says={says} why={typed?.why} />;
  };
  /** The crystal of the record a text is typed over. Where the thoughts go is said once, above the list. */
  const placeOf = ({ typed }: DraftRow) => {
    const home = target.crystals.length > 1 && target.crystals.find((c) => c.id === typed?.crystal);
    return home && <CrystalLabel name={home.name} />;
  };
  const list = rows.map((r) => ({
    id: r.key,
    title: titleOf(r),
    need: needOf(r),
    place: placeOf(r),
    at: r.updated ?? undefined,
    draft: r,
  }));

  function deeds(drafts: DraftRow[], batch = false): Deed[] {
    const eligible = drafts.filter((r) => r.canRemember);
    const first = eligible[0];
    const typed = batch ? undefined : drafts[0]?.typed;
    const actions: Deed[] = [];
    if (typed) {
      actions.push({
        id: "copy",
        label: t("session.copy"),
        disabled: busy,
        run: () => {
          setNotice(null);
          void copy(draftText(draftMark(typed.key) ?? "").text, t("record.copied"));
        },
      });
    }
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
    if (r.typed) {
      const to = goOn(r.typed);
      if ("search" in to) return void navigate({ to: "/new", search: to.search });
      if (to.own) arriveOwn(to.ref);
      return void navigate(recordPath(to.ref));
    }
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
        {message || (notice?.text ?? "")}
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
