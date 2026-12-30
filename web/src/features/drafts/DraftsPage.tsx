// «Черновики» (the library, under «Все записи»; FINAL 22): every text of this vault and login that is not among the
// records yet, in one list. The state stands before the name, and one press goes on with the text where it was begun:
// in the capture field, on the page of its record, or in its joining. The deeds are under «⋯» and ask nothing.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { RegionState } from "../../ui/RegionState";
import { RowGrid, RowsWait } from "../../ui/RowGrid";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { Why } from "../../ui/Why";
import { useTarget } from "../crystals/choice";
import { arriveOwn } from "../record/arrival";
import { copyText } from "../record/copyText";
import { recordPath } from "../record/ref";
import { useSince } from "../record/since";
import { writeGate } from "../team/state";
import { ASIDE, authorOf, loadDraft, NEW, refOf } from "../write/drafts";
import { useMentionKind } from "../write/mentionKind";
import { asSentence, type Lost, lostBy, lostWords } from "../write/session";
import { failed, remark, say } from "../write/submitQueue";
import { bring, bringBack, deleteDraft, putAway, textOf, writeOn } from "./deeds";
import { continueDraft, type DraftRow, rememberDraft, useDrafts } from "./drafts";
import { goOn } from "./waiting";
import "../records/records.css";
import "./drafts.css";

/** «Есть правка: Михаил Орлов.» */
function Apart({ words, of }: { words: string; of: string }) {
  const { t } = useTranslation();
  const saved = useQuery(q.record(refOf(of))).data;
  const { since } = useSince(saved, loadDraft(of)?.revision);
  const who = since.join(", ");
  const others = asSentence(t(since.length > 1 ? "session.changed_many" : "session.changed_by", { who }));
  return <Why inside warn words={words} text={who ? others : t("drafts.why.changed")} />;
}

export function DraftsPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { rows, scope, ready } = useDrafts(lang);
  const target = useTarget();
  const [markKind] = useMentionKind();
  const who = useQuery(q.session()).data;
  const crystals = useQuery(q.crystals()).data?.crystals;
  /** What the check said of a thought that was written once more. */
  const [refused, setRefused] = useState(new Map<string, string>());
  const [sending, setSending] = useState("");

  /** The crystal its text was typed for takes no text of this person any more. */
  const lostOf = ({ state, typed, shared }: DraftRow): { lost: Lost; name?: string } | null => {
    if (state === "gone" || !who || !(typed || shared)) return null;
    const home = crystals?.find((c) => c.id === (typed ?? shared)?.crystal);
    const gate = writeGate(home?.remote)[typed?.key.startsWith(NEW) ? "create" : "change"];
    const lost = typed?.lost ? "record_closed" : lostBy(gate, who.can_write);
    return lost && { lost, name: home?.name };
  };
  const list = rows.map((draft) => {
    const { key, typed, title, updated } = draft;
    const right = lostOf(draft);
    const state = right ? "no" : draft.state;
    /** What stands before the name: the state, and why, where there is something to say. */
    const lead = () => {
      if (state === "gone") return <Why inside words={t("drafts.state.gone")} text={t("drafts.why.gone")} />;
      if (state !== "no") return t(`drafts.state.${state}`);
      const words = t("session.failed");
      if (typed && !right && draft.reason === "apart") return <Apart words={words} of={typed.key} />;
      const said = refused.get(key) ?? draft.why;
      const why = said ? asSentence(said) : t(`drafts.why.${draft.reason}`);
      return <Why inside warn words={words} text={right ? lostWords(right.lost, right.name) : why} />;
    };
    return {
      id: key,
      title: title ?? t(typed ? "signin.untitled" : "quick.private_draft"),
      lead: lead(),
      grey: state === "gone",
      at: updated ?? undefined,
      stands: state,
      draft,
    };
  });
  type Row = (typeof list)[number];

  // after a deed the focus stays on the row that came into its place, or goes to the one that came back
  const table = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useRef<{ at: number; last: number } | { id: string } | null>(null);
  const drawn = rows.map((r) => `${r.key} ${r.state}`).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn — the list has changed
  useEffect(() => {
    const to = next.current;
    if (!to) return;
    next.current = null;
    // the menu gives the focus back first
    requestAnimationFrame(() => {
      const all = [...(table.current?.querySelectorAll<HTMLElement>(".rowgrid__row") ?? [])];
      const row = "id" in to ? all.find((x) => x.dataset.row === to.id) : all[Math.min(to.at, to.last)];
      (row?.querySelector<HTMLElement>(".rowgrid__open") ?? heading.current)?.focus();
    });
  }, [drawn]);
  const live = rows.filter((r) => r.state !== "gone").length;
  /** The row goes from its place: to the grey ones, or for good. */
  const leaves = (r: DraftRow, grey: boolean) => {
    next.current = { at: rows.indexOf(r), last: Math.max((grey ? live : rows.length) - 2, 0) };
  };

  const run = async (deed: () => Promise<void>) => {
    try {
      await deed();
    } catch (e) {
      next.current = null;
      failed(errorText(e, t("region.offline")));
    }
  };
  const isBack = (id: string) => {
    next.current = { id };
    remark(t("drafts.back"));
  };
  const away = (r: DraftRow) =>
    run(async () => {
      if (!scope || !who) return;
      const here = { qc, scope, lang, by: authorOf(who), service: !who.role };
      leaves(r, true);
      const back = await putAway(r, here);
      say(r.key, t("session.removed"), t("session.back"), () => isBack(back()));
    });
  const remove = (r: DraftRow) => {
    leaves(r, false);
    const back = deleteDraft(r);
    say(r.key, t("drafts.deleted"), t("write.undo"), () => {
      next.current = { id: r.key };
      back();
    });
  };
  const again = (r: DraftRow) =>
    run(async () => {
      if (!scope || sending) return;
      setSending(r.key);
      const said = new Map(refused);
      said.delete(r.key);
      leaves(r, true);
      try {
        const ctx = { scope, lang, markKind, crystal: target.id, qc, epoch: auth.generation() };
        await rememberDraft(r, ctx);
      } catch (e) {
        next.current = null;
        // nobody answered: the row says so by itself
        if (e instanceof ApiError && e.status >= 400 && e.status < 500)
          said.set(r.key, errorText(e, t("region.offline")));
        failed(t("session.failed"));
      } finally {
        setRefused(said);
        setSending("");
      }
    });
  const menuOf = ({ draft: r, stands: state }: Row): MenuRow[] => {
    const { local, held } = r;
    const thought = (local ?? held)?.text.trim();
    const copy = () => run(async () => copyText(await textOf(r), t("record.copied")));
    const words = { id: "copy", label: t("session.copy_text"), run: () => void copy() };
    // a thought of files alone has none
    const texts = thought || !(local || held) ? [words] : [];
    if (state === "gone")
      return [
        { id: "back", label: t("session.back"), run: () => isBack(bringBack(r)) },
        ...texts,
        { id: "delete", label: t("drafts.delete"), apart: true, run: () => remove(r) },
      ];
    const goes = state === "no" && thought && !local?.files?.length;
    const send = { id: "again", label: t("drafts.again"), disabled: !!sending, run: () => void again(r) };
    return [
      ...(goes ? [send] : []),
      ...texts,
      { id: "away", label: t("drafts.away"), apart: true, run: () => void away(r) },
    ];
  };

  function open({ draft: r, stands: state }: Row, row: HTMLElement) {
    if (state === "gone")
      return row.closest("li")?.querySelector<HTMLElement>(".rowgrid__menu button")?.click();
    const { shared, typed } = r;
    /** What is not finished opens in writing, the rest as it stands. */
    const toRecord = (ref: string, writes: boolean) => {
      if (writes) arriveOwn(ref, typed?.joins ? "join" : "text");
      void navigate(recordPath(ref));
    };
    if (shared) return toRecord(shared.ref, state === "half");
    if (typed) {
      const laid = typed.key.startsWith(ASIDE);
      const key = laid ? bring(typed.key, "other") : typed.key;
      const lies = !key.startsWith(ASIDE);
      if (lies && (state === "half" || laid)) writeOn(key);
      const to = goOn({ ...typed, key });
      if ("search" in to) return void navigate({ to: "/new", search: to.search });
      if (!to.versions) return toRecord(to.ref, lies && state !== "no" && (state === "half" || laid));
      const search = { view: "versions", step: "merge", ...to.versions };
      return void navigate({ ...recordPath(to.ref), search: search as never });
    }
    if (!scope) return;
    continueDraft(r, scope, lang);
    void navigate({ to: "/", search: {} });
  }

  return (
    <section aria-labelledby="drafts-title" className="drafts">
      <div className="page-head sheet-head">
        <h1 ref={heading} id="drafts-title" tabIndex={-1}>
          {t("drafts.title")}
        </h1>
      </div>
      {!ready ? (
        <RegionState state="loading" skeleton={<RowsWait count={4} />} />
      ) : rows.length === 0 ? (
        <RegionState state="empty" text={t("drafts.empty")} />
      ) : (
        <div ref={table}>
          <RowGrid
            rows={list}
            aria-labelledby="drafts-title"
            open={(row, props) => (
              <button
                type="button"
                {...props}
                aria-haspopup={row.grey ? "menu" : undefined}
                onClick={(e) => {
                  props.onClick(e);
                  if (!e.defaultPrevented) open(row, e.currentTarget);
                }}
              />
            )}
            menu={(row) => <StepMenu aside label={t("record.more")} rows={() => menuOf(row)} />}
          />
        </div>
      )}
    </section>
  );
}
