// «Черновики» (the library, under «Все записи»): every draft of this vault and login in one list. A row: the first
// line, when it was last changed, why it is still a draft; a press on it continues the draft in the capture field, or on
// the page of its record. One button saves a thought now, the rest stands under ⋯: «Скопировать» for the text of a
// record, and «Удалить», which asks once. A phone has no room for the button: its deed stands under ⋯ too.
import { Button, Dropdown, Label } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { ChoiceBar } from "../../ui/ChoiceBar";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { RowGrid, RowsWait } from "../../ui/RowGrid";
import { useCopy } from "../../ui/useCopy";
import { Window, WindowFoot } from "../../ui/Window";
import { useTarget } from "../crystals/choice";
import { arriveOwn } from "../record/arrival";
import { recordPath } from "../record/ref";
import { onPhone } from "../settings/turn";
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

/** Why it is still a draft. The words of a failure up to the colon have the warning colour. */
function State({ says, why }: { says: string; why?: string }) {
  const { t } = useTranslation();
  const [first, ...rest] = t(says, { why }).split(":");
  if (CALM.has(says)) return <span>{first}</span>;
  return (
    <span>
      <b className="drafts__failed">{first}</b>
      {rest.length > 0 && `:${rest.join(":")}`}
    </span>
  );
}

/** What stands under ⋯ of a row; it is drawn as the menu opens, so it knows the window of that moment. copy: the deed
 * of a text that waits for its record, the first in any window. */
function RowDeeds({
  copy,
  save,
  remove,
}: {
  copy?: () => void;
  save?: { label: string; run: () => void };
  remove: () => void;
}) {
  const { t } = useTranslation();
  const deeds: Record<string, (() => void) | undefined> = { copy, save: save?.run, delete: remove };
  return (
    <Dropdown.Menu onAction={(id) => deeds[id]?.()}>
      {copy ? (
        <Dropdown.Item id="copy" textValue={t("session.copy")}>
          <Label>{t("session.copy")}</Label>
        </Dropdown.Item>
      ) : null}
      {save && onPhone() ? (
        <Dropdown.Item id="save" textValue={save.label}>
          <Label>{save.label}</Label>
        </Dropdown.Item>
      ) : null}
      <Dropdown.Item id="delete" textValue={t("drafts.delete")}>
        <Label>{t("drafts.delete")}</Label>
      </Dropdown.Item>
    </Dropdown.Menu>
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
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const { copy, message } = useCopy(t("record.copy_failed"));
  const chosen = rows.filter((r) => sel.has(r.key));
  const titleOf = (r: DraftRow) => r.title ?? t(r.typed ? "signin.untitled" : "quick.private_draft");
  const mark = (keys: string[], on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  /** The crystal of the record a text is typed over, and why it waits. Where the thoughts go is said once, above the
   * list. */
  const placeOf = ({ typed, reason }: DraftRow) => {
    const home = target.crystals.length > 1 && target.crystals.find((c) => c.id === typed?.crystal);
    const says = typed ? typed.says : reason && `drafts.reason.${reason}`;
    return (
      <>
        {home && <CrystalLabel name={home.name} />}
        {says && <State says={says} why={typed?.why} />}
      </>
    );
  };
  const list = rows.map((r) => ({
    id: r.key,
    title: titleOf(r),
    place: placeOf(r),
    at: r.updated ?? undefined,
    draft: r,
  }));
  // one button for one deed: a draft whose saving failed is saved again
  const saving = (r: DraftRow) =>
    r.canRemember
      ? { label: t(r.reason ? "drafts.again" : "capture.save"), run: () => void remember(r) }
      : undefined;
  const copying = ({ typed }: DraftRow) =>
    typed &&
    (() => {
      setNotice(null);
      void copy(draftText(draftMark(typed.key) ?? "").text, t("record.copied"));
    });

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
  async function remember(r: DraftRow) {
    if (!scope) return;
    mark([r.key], true);
    setNotice(null);
    try {
      await rememberDraft(r, { scope, lang: i18n.language, markKind, crystal: target.id, qc });
      setNotice({ text: t("drafts.remembered") });
    } catch (e) {
      setNotice({ text: errorText(e, t("region.offline")), error: true });
    } finally {
      mark([r.key], false);
    }
  }
  async function remove(list: DraftRow[]) {
    const keys = list.map((r) => r.key);
    setAsking(null);
    mark(keys, true);
    setNotice(null);
    try {
      for (const r of list) await deleteDraft(r, qc);
      setNotice({ text: t("drafts.deleted", { count: list.length }) });
      setSel((prev) => new Set([...prev].filter((k) => !keys.includes(k))));
    } catch (e) {
      setNotice({ text: errorText(e, t("region.offline")), error: true });
    } finally {
      mark(keys, false);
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
          deeds={[{ id: "delete", label: t("drafts.delete"), run: () => setAsking(chosen) }]}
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
              disabled={busy.has(draft.key)}
              onClick={(e) => {
                props.onClick(e);
                if (!e.defaultPrevented) open(draft);
              }}
            />
          )}
          menu={({ draft }) => {
            const save = saving(draft);
            const working = busy.has(draft.key);
            return (
              <>
                {save && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="drafts__save"
                    isDisabled={working}
                    onPress={save.run}
                  >
                    {save.label}
                  </Button>
                )}
                <Dropdown>
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={t("record.more")}
                    isDisabled={working}
                  >
                    <Icon name="more" />
                  </Button>
                  <Dropdown.Popover>
                    <RowDeeds copy={copying(draft)} save={save} remove={() => setAsking([draft])} />
                  </Dropdown.Popover>
                </Dropdown>
              </>
            );
          }}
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
