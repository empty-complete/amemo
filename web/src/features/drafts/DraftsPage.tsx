// «Черновики» (the library, under «Все записи»): every draft of this vault and login in one list. A row: the first
// line, when it was last changed, why it is still a draft; a press on it continues the draft in the capture field.
// One button saves it now, «Удалить» stands under ⋯ and asks once. A phone has no room for the button: its deed
// stands under ⋯ too.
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
import { Window, WindowFoot } from "../../ui/Window";
import { useTarget } from "../crystals/choice";
import { onPhone } from "../settings/turn";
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

/** What stands under ⋯ of a row; it is drawn as the menu opens, so it knows the window of that moment. */
function RowDeeds({ save, remove }: { save?: { label: string; run: () => void }; remove: () => void }) {
  const { t } = useTranslation();
  return (
    <Dropdown.Menu onAction={(id) => (id === "save" ? save?.run() : remove())}>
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
  const chosen = rows.filter((r) => sel.has(r.key));
  const titleOf = (r: DraftRow) => r.title ?? t("quick.private_draft");
  const mark = (keys: string[], on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  const list = rows.map((r) => ({
    id: r.key,
    title: titleOf(r),
    place: r.reason && <State reason={r.reason} />,
    at: r.updated ?? undefined,
    draft: r,
  }));
  // one button for one deed: a draft whose saving failed is saved again
  const saving = (r: DraftRow) =>
    r.canRemember
      ? { label: t(r.reason ? "drafts.again" : "capture.save"), run: () => void remember(r) }
      : undefined;

  function open(r: DraftRow) {
    // a shared text continues on its record («Продолжить» there)
    if (r.shared) return void navigate({ to: "/atom/$ref", params: { ref: r.shared.ref } });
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
                    <RowDeeds save={save} remove={() => setAsking([draft])} />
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
