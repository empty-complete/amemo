// «Черновики» (the library, under «Все записи»): every draft of this vault and login in one list, built like the
// records list. A row: the first line, when it was last changed, the crystal it goes to, why it is still a draft;
// actions as icon buttons: continue in the capture field, remember now, delete (asks once).
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { IconButton } from "../../ui/IconButton";
import { RegionState } from "../../ui/RegionState";
import { RelativeTime } from "../../ui/RelativeTime";
import { useCrystal } from "../crystals/choice";
import { useMentionKind } from "../write/mentionKind";
import { continueDraft, type DraftRow, deleteDraft, rememberDraft, useDrafts } from "./drafts";
import "../records/records.css";
import "../write/write.css";
import "./drafts.css";

export function DraftsPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { rows, scope, ready, device } = useDrafts(i18n.language);
  const { writeId: crystalId, crystal, crystals, inbox, main } = useCrystal();
  const target = crystal ?? (!crystalId ? (inbox ?? main) : null);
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
  const toggle = (key: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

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
      await rememberDraft(r, { scope, lang: i18n.language, markKind, crystal: crystalId, device, qc });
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
      for (const r of list) await deleteDraft(r, device, qc);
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
        <div className="selbar" role="toolbar" aria-label={t("drafts.bar")}>
          <span className="selbar__n" aria-live="polite">
            {t("drafts.selected", { count: chosen.length })}
          </span>
          <span className="spacer" />
          <Button size="sm" variant="outline" onPress={() => setAsking(chosen)}>
            {t("drafts.delete")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setSel(new Set())}>
            {t("select.clear")}
          </Button>
        </div>
      )}
      <p
        className="drafts__notice"
        role={notice?.error ? "alert" : "status"}
        data-error={notice?.error || undefined}
      >
        {notice?.text ?? ""}
      </p>
      {!ready ? (
        <RegionState state="loading" />
      ) : rows.length === 0 ? (
        <RegionState state="empty" text={t("drafts.empty")} />
      ) : (
        <ul className="rows" aria-labelledby="drafts-title">
          {rows.map((r) => {
            const title = titleOf(r);
            const working = busy.has(r.key);
            return (
              <li key={r.key} data-selected={sel.has(r.key) || undefined}>
                <input
                  type="checkbox"
                  className="row__chk"
                  aria-label={t("select.one", { what: title })}
                  checked={sel.has(r.key)}
                  onChange={() => toggle(r.key)}
                />
                <div className="row drafts__row" aria-busy={working || undefined}>
                  <span className="main">
                    <span className="line1">
                      <span className="ttl" data-private={r.title ? undefined : ""}>
                        {title}
                      </span>
                    </span>
                    {((crystals.length > 1 && target) || r.reason) && (
                      <span className="line2">
                        {crystals.length > 1 && target && (
                          <CrystalLabel
                            name={target.name}
                            title={t("crystals.target", { name: target.name })}
                          />
                        )}
                        {r.reason && <span>{t(`drafts.reason.${r.reason}`)}</span>}
                      </span>
                    )}
                  </span>
                  <span className="row__side">
                    {r.updated && <RelativeTime at={r.updated} />}
                    <span className="drafts__actions">
                      <IconButton
                        icon="pencil"
                        label={t("drafts.continue")}
                        isDisabled={working}
                        onPress={() => open(r)}
                      />
                      {r.canRemember ? (
                        <IconButton
                          icon="remember"
                          label={t("capture.save")}
                          isDisabled={working}
                          onPress={() => void remember(r)}
                        />
                      ) : (
                        <span className="iconbtn" aria-hidden="true" />
                      )}
                      <IconButton
                        icon="trash"
                        label={t("drafts.delete")}
                        isDisabled={working}
                        onPress={() => setAsking([r])}
                      />
                    </span>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ModalOverlay
        isOpen={asking != null}
        onOpenChange={(o) => !o && setAsking(null)}
        isDismissable
        className="modal-overlay"
      >
        <Modal className="modal">
          <Dialog className="modal__in" aria-describedby="drafts-ask-text">
            <Heading slot="title">
              {asking?.length === 1
                ? t("drafts.ask_one", { what: titleOf(asking[0] as DraftRow) })
                : t("drafts.ask_many", { count: asking?.length ?? 0 })}
            </Heading>
            <p id="drafts-ask-text">{t("drafts.ask_text")}</p>
            <div className="drafts__ask">
              <Button size="sm" variant="ghost" onPress={() => setAsking(null)}>
                {t("crystals.cancel")}
              </Button>
              <Button size="sm" variant="danger" onPress={() => asking && void remove(asking)}>
                {t("drafts.delete")}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </section>
  );
}
