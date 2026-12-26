// «Виды записей» кристалла (спецификация 2026-12-14-amemo-team-screens-design, раздел 3): установленные виды,
// у каждого — смысл одной строкой, число записей и переключатель «Разрешён в этом кристалле». Меняет человек в своём
// кристалле и администратор командного; остальные видят список без переключателей. Выключить вид с записями можно
// после подтверждения: записи остаются, новые не принимаются.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { setKinds, toggledKinds, tw } from "../../api/queries/teamWork";
import { IconButton } from "../../ui/IconButton";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import type { Crystal } from "../crystals/choice";
import { kindLabel } from "../records/RecordList";
import { Switch } from "../settings/Row";
import "./parts.css";
import "./team-work.css";

export function KindsDialog({
  crystal,
  editable,
  onClose,
}: {
  crystal: Crystal;
  editable: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const kinds = useQuery(tw.kinds(crystal.id, true));
  const vocab = useQuery(q.vocab("kind", crystal.id));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const codes = useMemo(() => (vocab.data ?? []).map((v) => v.code), [vocab.data]);
  const allowed = new Set(kinds.data?.restricted ? (kinds.data.allowed ?? []) : codes);
  // разрешённые — сверху, по списку на момент открытия: переключатель не двигает строку под курсором
  const first = useRef<Set<string> | null>(null);
  if (!first.current && kinds.data && vocab.data) first.current = new Set(allowed);
  const top = first.current;
  const rows = useMemo(() => {
    const by = new Intl.Collator(lang);
    // record kinds only: the object family (person, place, document…) is not chosen here (plan 2026-12-15, (d));
    // the server always allows it, whatever the list says
    return (vocab.data ?? [])
      .filter((v) => v.family !== "object")
      .map((v) => ({
        code: v.code,
        label: kindLabel(vocab.data, v.code, lang),
        meaning: pickText(v.definition, lang),
      }))
      .sort(
        (a, b) => Number(!!top?.has(b.code)) - Number(!!top?.has(a.code)) || by.compare(a.label, b.label),
      );
  }, [vocab.data, lang, top]);
  const counts = (kinds.data?.counts ?? {}) as Record<string, number>;

  const save = async (code: string, on: boolean) => {
    if (!kinds.data) return;
    const next = toggledKinds(kinds.data, codes, code, on);
    if (!next.length) {
      setFailure(t("teamwork.kinds.last_one"));
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      const saved = await setKinds(crystal.id, next, kinds.data.changed_at);
      // ответ PUT — без подсчёта: числа записей прежние
      qc.setQueryData(tw.kinds(crystal.id, true).queryKey, { ...saved, counts: kinds.data.counts });
      void qc.invalidateQueries({ queryKey: ["crystal-kinds", crystal.id, false] });
    } catch (e) {
      // другой администратор изменил список: перечитать и сказать, а не перезаписать
      if ((e as { code?: string } | null)?.code === "kinds_changed") {
        setFailure(t("teamwork.kinds.changed"));
        void kinds.refetch();
      } else setFailure(t("teamwork.kinds.failed", { why: errorText(e, t("region.offline")) }));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (code: string, on: boolean) => {
    // вид с записями и заметка (от неё зависит «было» текстом у отклонения) — после подтверждения
    if (!on && ((counts[code] ?? 0) > 0 || code === "note")) setAsking(code);
    else void save(code, on);
  };

  return (
    <>
      <ModalOverlay
        isOpen
        isDismissable
        onOpenChange={(open) => !open && onClose()}
        className="modal-overlay"
      >
        <Modal className="modal tw-kinds-modal">
          <Dialog className="modal__in" aria-label={`${t("teamwork.kinds.title")}: ${crystal.name}`}>
            <div className="tw-kinds__head">
              <Heading slot="title">{t("teamwork.kinds.title")}</Heading>
              <IconButton icon="cross" label={t("teamwork.kinds.close")} onPress={onClose} />
            </div>
            <p className="tw-kinds__crystal" title={crystal.name}>
              {crystal.name}
            </p>
            {!editable && <p>{t("teamwork.kinds.admin_only")}</p>}
            {kinds.data &&
              (kinds.data.restricted ? (
                <p>{t("teamwork.kinds.objects_always")}</p>
              ) : (
                <p>{t("teamwork.kinds.all_allowed")}</p>
              ))}
            {failure && (
              <p className="tw-form__error" role="alert">
                {failure}
              </p>
            )}
            {kinds.isPending || vocab.isPending ? (
              <RegionState state="loading" />
            ) : kinds.isError ? (
              <RegionState
                state="error"
                message={errorText(kinds.error, t("region.offline"))}
                retry={() => void kinds.refetch()}
              />
            ) : (
              <ul className="tw-kinds" aria-label={t("teamwork.kinds.title")}>
                {rows.map((r) => {
                  const on = allowed.has(r.code);
                  return (
                    <li key={r.code} data-kind={r.code}>
                      <span>
                        <span className="tw-kinds__name">{r.label}</span>
                        <span className="tw-kinds__meta">
                          {t("teamwork.kinds.count", { count: counts[r.code] ?? 0 })}
                          {r.meaning && ` · ${r.meaning}`}
                        </span>
                      </span>
                      {editable ? (
                        <Switch
                          label={`${r.label}: ${t("teamwork.kinds.allowed")}`}
                          checked={on}
                          disabled={busy}
                          onChange={(v) => toggle(r.code, v)}
                        />
                      ) : (
                        <span className="tw-kinds__state">
                          {on ? t("teamwork.kinds.on") : t("teamwork.kinds.off")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="crymerge__actions">
              <Button size="sm" variant="ghost" onPress={onClose}>
                {t("teamwork.kinds.close")}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
      {asking && (
        <ModalOverlay
          isOpen
          isDismissable
          onOpenChange={(open) => !open && setAsking(null)}
          className="modal-overlay"
        >
          <Modal className="modal">
            <Dialog className="modal__in" role="alertdialog" aria-describedby="tw-kinds-ask">
              <Heading slot="title">
                {t("teamwork.kinds.confirm_title", {
                  kind: rows.find((r) => r.code === asking)?.label ?? asking,
                })}
              </Heading>
              <p id="tw-kinds-ask">{t("teamwork.kinds.confirm_text")}</p>
              {asking === "note" && <p>{t("teamwork.kinds.note_needed")}</p>}
              <div className="crymerge__actions">
                <Button size="sm" variant="ghost" onPress={() => setAsking(null)}>
                  {t("teamwork.kinds.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isPending={busy}
                  onPress={() => {
                    const code = asking;
                    setAsking(null);
                    void save(code, false);
                  }}
                >
                  {t("teamwork.kinds.confirm_yes")}
                </Button>
              </div>
            </Dialog>
          </Modal>
        </ModalOverlay>
      )}
    </>
  );
}

export default KindsDialog;
