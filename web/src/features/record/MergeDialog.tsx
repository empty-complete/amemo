// «Объединить с…» (спецификация дубликатов): вторая запись того же вида, какая остаётся (по умолчанию старшая) и
// объединённый текст — предложенный службой, его можно править. Из очереди проверки вторая запись уже известна.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import {
  createdAt,
  dup,
  type MergeResult,
  type MergeText,
  mergeRecords,
  older,
  refreshAfterMerge,
} from "../../api/queries/duplicates";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { FirstLine } from "./FirstLine";
import "../write/write.css";
import "./merge.css";

type Rec = { ref: string; label: string };
type Lang = Record<string, string>;
const LIVE = ["draft", "needs_review", "auto_verified", "verified"];

/** Слот языка, в котором человек правит текст: язык интерфейса, если он есть в названии, иначе первый. */
function slotOf(value: Lang | undefined, lang: string): string {
  if (!value || value[lang] !== undefined) return lang;
  return Object.keys(value)[0] ?? lang;
}

/** The merged text with one language of it as the person left it; the other language stays. Nothing left — null. */
function edited(value: Lang | undefined, slot: string, text: string): Lang | null {
  const out: Lang = { ...value };
  if (text.trim()) out[slot] = text;
  else delete out[slot];
  return Object.keys(out).length ? out : null;
}

/** «Название · 15 декабря 2026 г., 00:19» — две записи с одним названием различаются временем создания. */
function When({ ref_ }: { ref_: string }) {
  const { i18n } = useTranslation();
  const at = createdAt(ref_);
  return at ? <span className="muted merge__when">{formatDate(at, i18n.language, true)}</span> : null;
}

function Picker({
  kind,
  current,
  crystal,
  onPick,
}: {
  kind: string;
  current: string;
  /** Only records of this crystal merge with the current one. */
  crystal?: string | null;
  onPick: (r: Rec) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const found = useQuery(q.search({ q: text, kind: [kind], status: LIVE, limit: 8, crystal }));
  const items = (found.data?.items ?? []).filter((h) => h.ref !== current);
  return (
    <div className="merge__pick">
      <input
        className="fld"
        type="search"
        // biome-ignore lint/a11y/noAutofocus: окно открыто ради этого поля
        autoFocus
        aria-label={t("merge.find")}
        placeholder={t("merge.find")}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {text.trim() && found.isSuccess && items.length === 0 && <p className="muted">{t("merge.none")}</p>}
      <ul className="merge__found">
        {items.map((h) => (
          <li key={h.ref}>
            <button
              type="button"
              className="merge__hit"
              onClick={() => onPick({ ref: h.ref, label: h.label ?? h.ref })}
            >
              <span className="merge__name">{h.label ?? h.ref}</span>
              <When ref_={h.ref} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MergeDialog({
  current,
  kind,
  other: given,
  reviewItem,
  onClose,
  onMerged,
  crystal,
  edition,
}: {
  current: Rec;
  kind: string;
  /** The crystal of the current record. */
  crystal?: string | null;
  /** Вторая запись, если уже известна (пункт очереди «дубликат»). */
  other?: Rec;
  reviewItem?: string;
  onClose: () => void;
  onMerged?: (r: MergeResult) => void;
  /** «Другая редакция» (literature 5.9): only the values that differ are chosen, the older card stays, and the
   * choices go with the edition request instead of a merge, with the card shown as staying (read-9 live-screens-2). */
  edition?: (choices: Record<string, "survivor" | "retired">, survivor: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [other, setOther] = useState<Rec | undefined>(given);
  const [keep, setKeep] = useState<string | null>(null);
  const survivor = other ? (keep ?? older(current.ref, other.ref)) : "";
  const retired = other ? (survivor === current.ref ? other.ref : current.ref) : "";
  const preview = useQuery(dup.preview(survivor, retired));
  const body = preview.data?.body as
    | { label?: Lang; aliases?: string[]; summary_plain?: Lang; body?: Lang; description?: Lang }
    | undefined;
  const slot = slotOf(body?.label, i18n.language);
  const longSlot = slotOf(body?.body, slot);
  // a deviation has a second text with a name of its own; in any other record its words stand in the text
  const decidedSlot = slotOf(body?.description, slot);
  const [label, setLabel] = useState("");
  const [aliases, setAliases] = useState("");
  const [summary, setSummary] = useState("");
  const [long, setLong] = useState("");
  const [decided, setDecided] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Record<string, "survivor" | "retired">>({});
  const conflicts = preview.data?.conflicts ?? [];
  const field = (f: string) => t(`dup.f.${f}`, { defaultValue: f.replaceAll("_", " ") });
  const shown = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  // предложенный текст приходит заново, когда меняется, какая запись остаётся
  useEffect(() => {
    if (!body) return;
    setLabel(body.label?.[slot] ?? "");
    setAliases((body.aliases ?? []).join("\n"));
    setSummary(body.summary_plain?.[slot] ?? "");
    setLong(body.body?.[longSlot] ?? "");
    setDecided(body.description?.[decidedSlot] ?? "");
  }, [body, slot, longSlot, decidedSlot]);
  const names = useMemo(
    () => ({ [current.ref]: current.label, ...(other ? { [other.ref]: other.label } : {}) }),
    [current, other],
  );
  const submit = async () => {
    if (!other || !body) return;
    if (edition) {
      setBusy(true);
      setError(null);
      try {
        await edition(choices, survivor);
        onClose();
      } catch (e) {
        setError(errorText(e, t("region.offline")));
      } finally {
        setBusy(false);
      }
      return;
    }
    const text: MergeText = {
      label: { ...(body.label ?? {}), [slot]: label.trim() },
      aliases: aliases
        .split("\n")
        .map((a) => a.trim())
        .filter(Boolean),
      summary_plain: edited(body.summary_plain, slot, summary.trim()),
      ...(body.body || long.trim() ? { body: edited(body.body, longSlot, long) } : {}),
      ...(body.description ? { description: edited(body.description, decidedSlot, decided) } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const done = await mergeRecords({
        survivor,
        retired,
        text,
        ...(conflicts.length ? { choices } : {}),
        ...(reviewItem ? { review_item: reviewItem } : {}),
      });
      refreshAfterMerge(qc);
      onMerged?.(done);
      onClose();
    } catch (e) {
      setError(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal modal--wide merge">
        <Dialog className="modal__in" aria-describedby="merge-text">
          <Heading slot="title">{edition ? t("docs.pair.do.edition") : t("merge.title")}</Heading>
          <p id="merge-text">{t("merge.intro", { label: current.label })}</p>
          {edition && other ? (
            preview.isError && <p className="fielderr">{errorText(preview.error, t("region.offline"))}</p>
          ) : !other ? (
            <Picker kind={kind} current={current.ref} crystal={crystal} onPick={setOther} />
          ) : (
            <>
              <RadioGroup
                aria-label={t("merge.keep")}
                className="merge__keep"
                value={survivor}
                onChange={(v) => setKeep(v)}
              >
                <span className="merge__lbl">{t("merge.keep")}</span>
                {[current.ref, other.ref].map((ref) => (
                  <Radio key={ref} value={ref} className="merge__opt">
                    {({ isSelected }) => (
                      <>
                        <span className="merge__name" title={names[ref]}>
                          {names[ref]}
                        </span>
                        <When ref_={ref} />
                        {isSelected && <Icon name="check" />}
                        <FirstLine recordRef={ref} className="merge__line" />
                      </>
                    )}
                  </Radio>
                ))}
              </RadioGroup>
              {preview.isError && <p className="fielderr">{errorText(preview.error, t("region.offline"))}</p>}
              <label className="merge__field">
                <span className="merge__lbl">{t("merge.name")}</span>
                <input className="fld" value={label} onChange={(e) => setLabel(e.target.value)} />
              </label>
              <label className="merge__field">
                <span className="merge__lbl">{t("merge.aliases")}</span>
                <textarea
                  className="fld"
                  rows={2}
                  value={aliases}
                  onChange={(e) => setAliases(e.target.value)}
                />
              </label>
              <label className="merge__field">
                <span className="merge__lbl">{t("merge.text")}</span>
                <textarea
                  className="fld"
                  rows={4}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                />
              </label>
              {!!preview.data?.changes?.length && (
                <p className="muted">
                  {t("merge.changes")}: {preview.data.changes.map(field).join(", ")}
                </p>
              )}
              {!!preview.data?.left?.length && (
                <p className="muted">
                  {t("merge.left")}: {preview.data.left.map(field).join(", ")}
                </p>
              )}
              {(body?.body || long) && (
                <label className="merge__field">
                  <span className="merge__lbl">
                    {t(kind === "deviation" ? "teamwork.deviation.failed" : "merge.body")}
                  </span>
                  <textarea className="fld" rows={6} value={long} onChange={(e) => setLong(e.target.value)} />
                </label>
              )}
              {body?.description && (
                <label className="merge__field">
                  <span className="merge__lbl">{t("teamwork.deviation.decided")}</span>
                  <textarea
                    className="fld"
                    rows={4}
                    value={decided}
                    onChange={(e) => setDecided(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          {other && conflicts.length > 0 && (
            <fieldset className="merge__conflicts">
              <legend className="merge__lbl">{t("merge.choose")}</legend>
              {conflicts.map((c) => (
                <RadioGroup
                  key={c.field}
                  aria-label={field(c.field)}
                  className="merge__keep"
                  value={choices[c.field] ?? null}
                  onChange={(v) => setChoices((x) => ({ ...x, [c.field]: v as "survivor" | "retired" }))}
                >
                  <span className="merge__lbl">{field(c.field)}</span>
                  {(["survivor", "retired"] as const).map((side) => (
                    <Radio key={side} value={side} className="merge__opt">
                      {({ isSelected }) => (
                        <>
                          <span className="merge__name">{shown(c[side])}</span>
                          <span className="muted merge__when">
                            {side === "survivor" ? t("merge.from_kept") : t("merge.from_other")}
                          </span>
                          {isSelected && <Icon name="check" />}
                        </>
                      )}
                    </Radio>
                  ))}
                </RadioGroup>
              ))}
            </fieldset>
          )}
          {error && (
            <p className="fielderr" role="alert">
              {error}
            </p>
          )}
          <div className="crymerge__actions">
            <Button size="sm" variant="ghost" onPress={onClose}>
              {t("merge.cancel")}
            </Button>
            <Button
              size="sm"
              isDisabled={
                !other ||
                !body ||
                (!edition && !label.trim()) ||
                busy ||
                conflicts.some((c) => !choices[c.field])
              }
              onPress={submit}
            >
              <Icon name={edition ? "fork" : "merge"} />
              {edition ? t("docs.pair.do.edition") : t("merge.do")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export default MergeDialog;
