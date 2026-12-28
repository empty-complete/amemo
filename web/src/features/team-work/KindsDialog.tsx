// «Виды в этом кристалле» (спецификация 2026-12-14-amemo-team-screens-design, раздел 3): установленные виды,
// у каждого — смысл одной строкой, число записей и переключатель «Разрешён в этом кристалле». Меняет человек в своём
// кристалле и администратор командного; остальные видят список без переключателей. Выключить вид с записями можно
// после подтверждения: записи остаются, новые не принимаются.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { setKinds, toggledKinds, tw } from "../../api/queries/teamWork";
import { ChipField } from "../../ui/ChipField";
import { InfoTip } from "../../ui/InfoTip";
import { pickText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import type { Crystal } from "../crystals/choice";
import { plainMeaning } from "../kinds/shown";
import { kindLabel } from "../records/RecordLinks";
import { Row, Switch } from "../settings/Row";
import "../team/i18n/load";
import "./parts.css";
import "./team-work.css";

export function KindsRow(props: { crystal: Crystal; editable: boolean }) {
  return <KindsDialog {...props} />;
}

export function KindsDialog({
  crystal,
  editable,
  onClose,
}: {
  crystal: Crystal;
  editable: boolean;
  onClose?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const kinds = useQuery(tw.kinds(crystal.id, true));
  const vocab = useQuery(q.vocab("kind", crystal.id));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  // the server always allows a person, a place, a document (the family object), whatever the list says: such a kind
  // has no switch, and the list sent holds none that was not in it
  const codes = useMemo(
    () => (vocab.data ?? []).filter((v) => v.family !== "object").map((v) => v.code),
    [vocab.data],
  );
  const allowed = new Set(kinds.data?.restricted ? (kinds.data.allowed ?? []) : codes);
  // разрешённые — сверху, по списку на момент открытия: переключатель не двигает строку под курсором
  const first = useRef<Set<string> | null>(null);
  if (!first.current && kinds.data && vocab.data) first.current = new Set(allowed);
  const top = first.current;
  const rows = useMemo(() => {
    const by = new Intl.Collator(lang);
    return (vocab.data ?? [])
      .map((v) => ({
        code: v.code,
        label: kindLabel(vocab.data, v.code, lang),
        meaning: plainMeaning(pickText(v.definition, lang)),
        always: v.family === "object",
        first: v.family === "object" || !!top?.has(v.code),
      }))
      .sort((a, b) => Number(b.first) - Number(a.first) || by.compare(a.label, b.label));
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

  const options = rows.filter((r) => !r.always).map((r) => ({ id: r.code, text: r.label }));
  const excluded = options.filter((o) => !allowed.has(o.id));
  const title = t("storage.kinds");
  const fault = failure || ((kinds.isError || vocab.isError) && t("region.offline"));
  if (!onClose && !editable && !excluded.length && !fault) return null;
  return (
    <>
      {!onClose ? (
        <Row
          label={title}
          info={crystal.remote ? t("team.always_allowed") : undefined}
          value={editable ? undefined : excluded.map((o) => o.text).join(", ")}
          fault={fault}
        >
          {editable && (
            <ChipField
              label={title}
              groups={[{ id: "kind", options }]}
              allLabel={t("storage.any_kind")}
              value={excluded.map((o) => o.id)}
              loading={kinds.isPending || vocab.isPending}
              disabled={busy || !kinds.data || !vocab.data}
              onChange={(next) => {
                const added = next.find((id) => allowed.has(id));
                const removed = excluded.find((o) => !next.includes(o.id));
                if (added) toggle(added, false);
                else if (removed) toggle(removed.id, true);
              }}
            />
          )}
          {(kinds.isError || vocab.isError) && (
            <Button
              size="sm"
              variant="outline"
              onPress={() => {
                void kinds.refetch();
                void vocab.refetch();
              }}
            >
              {t("region.retry")}
            </Button>
          )}
        </Row>
      ) : (
        <Window
          title={t("teamwork.kinds.title")}
          label={`${t("teamwork.kinds.title")}: ${crystal.name}`}
          onOpenChange={(open) => !open && onClose()}
        >
          <p className="tw-kinds__crystal" data-tip="">
            {crystal.name}
            {crystal.remote && <InfoTip>{t("team.always_allowed")}</InfoTip>}
          </p>
          {!editable && <p>{t("teamwork.kinds.admin_only")}</p>}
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
                const on = r.always || allowed.has(r.code);
                return (
                  <li key={r.code} data-kind={r.code}>
                    <span>
                      <span className="tw-kinds__name">{r.label}</span>
                      <span className="tw-kinds__meta">
                        {t("teamwork.kinds.count", { count: counts[r.code] ?? 0 })}
                        {r.meaning && ` · ${r.meaning}`}
                      </span>
                    </span>
                    {editable && !r.always ? (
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
        </Window>
      )}
      {asking && (
        <Window
          title={t("teamwork.kinds.confirm_title", {
            kind: rows.find((r) => r.code === asking)?.label ?? asking,
          })}
          role="alertdialog"
          describedBy="tw-kinds-ask"
          onOpenChange={(open) => !open && setAsking(null)}
        >
          <p id="tw-kinds-ask">{t("teamwork.kinds.confirm_text")}</p>
          {asking === "note" && <p>{t("teamwork.kinds.note_needed")}</p>}
          <WindowFoot>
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
          </WindowFoot>
        </Window>
      )}
    </>
  );
}

export default KindsDialog;
