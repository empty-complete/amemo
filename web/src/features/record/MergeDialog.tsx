// «Объединить с…» (спецификация дубликатов): вторая запись того же вида, какая остаётся (по умолчанию старшая) и
// объединённый текст — предложенный службой, его можно править. Из очереди проверки вторая запись уже известна.
// Старшая всегда стоит первой, откуда бы ни открыли окно, и строки не меняются местами при выборе.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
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
import { FirstLine, twins } from "../../ui/FirstLine";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { Window, WindowFoot } from "../../ui/Window";
import "../write/write.css";
import "./merge.css";

type Rec = { ref: string; label: string };
type Lang = Record<string, string>;
/** The texts of the result that a person can change. */
type Part = "label" | "aliases" | "summary" | "long" | "decided";
/** What a person has typed into a field: in which language, and over which proposed text. */
type Typed = { text: string; slot: string; over: string };
/** Which value stays where the records differ, by field. */
type Choices = Record<string, "survivor" | "retired">;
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

const lines = (text: string) =>
  text
    .split("\n")
    .map((a) => a.trim())
    .filter(Boolean);

/** The other names a person has edited, over the list of the other choice: what they added or took out holds there. */
function carried(typed: Typed, proposed: string): string {
  if (typed.over === proposed) return typed.text;
  const was = lines(typed.over);
  const now = lines(typed.text);
  const kept = lines(proposed).filter((a) => now.includes(a) || !was.includes(a));
  return [...kept, ...now.filter((a) => !was.includes(a) && !kept.includes(a))].join("\n");
}

/** The other record is to stay: a chosen value remains the chosen one, on the other side. */
function turned(choices: Choices): Choices {
  const out: Choices = {};
  for (const [field, side] of Object.entries(choices))
    out[field] = side === "survivor" ? "retired" : "survivor";
  return out;
}

/** «15 декабря 2026 г., 00:19» — две записи с одним названием различаются временем создания. */
function When({ ref_, fate }: { ref_: string; fate?: string | null }) {
  const { i18n } = useTranslation();
  const at = createdAt(ref_);
  const words = [at && formatDate(at, i18n.language, true), fate].filter(Boolean);
  return words.length ? <span className="muted merge__when">{words.join(" · ")}</span> : null;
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
  const same = twins(items.map((h) => h.label ?? h.ref));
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
              {same.has(h.label ?? h.ref) && <FirstLine recordRef={h.ref} />}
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
  edition?: (choices: Choices, survivor: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [other, setOther] = useState<Rec | undefined>(given);
  const [keep, setKeep] = useState<string | null>(null);
  const pair = other ? [current, other].sort((a, b) => (older(a.ref, b.ref) === a.ref ? -1 : 1)) : [];
  const survivor = keep ?? pair[0]?.ref ?? "";
  const retired = pair.find((r) => r.ref !== survivor)?.ref ?? "";
  const preview = useQuery(dup.preview(survivor, retired));
  const body = preview.data?.body as
    | { label?: Lang; aliases?: string[]; summary_plain?: Lang; body?: Lang; description?: Lang }
    | undefined;
  const slot = slotOf(body?.label, i18n.language);
  // the proposal comes anew when another record is to stay; what a person has typed stands over it, in the language
  // it was typed in: the other language keeps its proposal
  const [typed, setTyped] = useState<Partial<Record<Part, Typed>>>({});
  const slots: Record<Part, string> = {
    label: typed.label?.slot ?? slot,
    aliases: slot,
    summary: typed.summary?.slot ?? slot,
    long: typed.long?.slot ?? slotOf(body?.body, slot),
    // a deviation has a second text with a name of its own; in any other record its words stand in the text
    decided: typed.decided?.slot ?? slotOf(body?.description, slot),
  };
  const label = body?.label?.[slots.label] ?? "";
  // a name typed over the first record covers the name of the second: that one goes to the other names
  const covered = !!typed.label && !!label && ![typed.label.over, typed.label.text.trim()].includes(label);
  const proposed: Record<Part, string> = {
    label,
    aliases: [...(covered ? [label] : []), ...(body?.aliases ?? [])].join("\n"),
    summary: body?.summary_plain?.[slots.summary] ?? "",
    long: body?.body?.[slots.long] ?? "",
    decided: body?.description?.[slots.decided] ?? "",
  };
  const text = (part: Part) => {
    const mine = typed[part];
    if (!mine) return proposed[part];
    return part === "aliases" ? carried(mine, proposed.aliases) : mine.text;
  };
  const has = (part: Part) => typed[part] !== undefined || !!proposed[part];
  const input = (part: Part) => ({
    className: "fld",
    value: text(part),
    // nothing is typed over a proposal that is not on the screen yet
    readOnly: !body,
    onChange: (e: { target: { value: string } }) => {
      const { value } = e.target;
      setTyped((x) => ({
        ...x,
        [part]: {
          text: value,
          slot: slots[part],
          // a name keeps the one it was first typed over; the list of names is a new one after each choice
          over: (part === "aliases" ? undefined : x[part]?.over) ?? proposed[part],
        },
      }));
    },
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Choices>({});
  const conflicts = preview.data?.conflicts ?? [];
  const field = (f: string) => t(`dup.f.${f}`, { defaultValue: f.replaceAll("_", " ") });
  const shown = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const submit = async () => {
    if (!body) return;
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
    const merged: MergeText = {
      label: { ...(body.label ?? {}), [slots.label]: text("label").trim() },
      aliases: lines(text("aliases")),
      summary_plain: edited(body.summary_plain, slots.summary, text("summary").trim()),
      ...(body.body || text("long").trim() ? { body: edited(body.body, slots.long, text("long")) } : {}),
      ...(body.description ? { description: edited(body.description, slots.decided, text("decided")) } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const done = await mergeRecords({
        survivor,
        retired,
        text: merged,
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
  const failed = preview.isError && (
    <p className="fielderr">{errorText(preview.error, t("region.offline"))}</p>
  );
  if (!other)
    return (
      <Window title={t("merge.menu")} onOpenChange={(open) => !open && onClose()}>
        <Picker kind={kind} current={current.ref} crystal={crystal} onPick={setOther} />
      </Window>
    );
  return (
    <Window
      title={edition ? t("docs.pair.do.edition") : t("merge.title")}
      onOpenChange={(open) => !open && onClose()}
    >
      {edition ? (
        failed
      ) : (
        <>
          <Radios
            label={t("merge.title")}
            value={survivor}
            onChange={(ref) => {
              setKeep(ref);
              setChoices(turned);
            }}
            options={pair.map((r) => ({
              value: r.ref,
              label: r.label,
              detail: (
                <>
                  <FirstLine recordRef={r.ref} />
                  <When
                    ref_={r.ref}
                    fate={r.ref === retired ? t(r === pair[0] ? "merge.to_second" : "merge.to_first") : null}
                  />
                </>
              ),
            }))}
          />
          {failed}
          <label className="merge__field">
            <span className="merge__lbl">{t("merge.name")}</span>
            <input {...input("label")} />
          </label>
          {has("aliases") && (
            <label className="merge__field">
              <span className="merge__lbl">{t("merge.aliases")}</span>
              <textarea rows={2} {...input("aliases")} />
            </label>
          )}
          <label className="merge__field">
            <span className="merge__lbl">{t("merge.text")}</span>
            <textarea rows={4} {...input("summary")} />
          </label>
          {has("long") && (
            <label className="merge__field">
              <span className="merge__lbl">
                {t(kind === "deviation" ? "teamwork.deviation.failed" : "merge.body")}
              </span>
              <textarea rows={6} {...input("long")} />
            </label>
          )}
          {(body?.description || has("decided")) && (
            <label className="merge__field">
              <span className="merge__lbl">{t("teamwork.deviation.decided")}</span>
              <textarea rows={4} {...input("decided")} />
            </label>
          )}
          {!!preview.data?.left?.length && (
            <p className="muted">
              {t("merge.left")}: {preview.data.left.map(field).join(", ")}
            </p>
          )}
        </>
      )}
      {conflicts.length > 0 && (
        <fieldset className="merge__conflicts">
          <legend className="merge__lbl">{t("merge.choose")}</legend>
          {conflicts.map((c, i) => (
            <div key={c.field} className="merge__field">
              <span id={`${ids}-${i}`} className="merge__lbl">
                {field(c.field)}
              </span>
              <Radios
                labelledBy={`${ids}-${i}`}
                value={choices[c.field] ?? null}
                onChange={(v) => setChoices((x) => ({ ...x, [c.field]: v }))}
                options={(["survivor", "retired"] as const).map((side) => ({
                  value: side,
                  label: shown(c[side]),
                  detail: t(side === "survivor" ? "merge.from_kept" : "merge.from_other"),
                }))}
              />
            </div>
          ))}
        </fieldset>
      )}
      {error && (
        <p className="fielderr" role="alert">
          {error}
        </p>
      )}
      <WindowFoot>
        <Button size="sm" variant="ghost" onPress={onClose}>
          {t("merge.cancel")}
        </Button>
        <Button
          size="sm"
          isDisabled={
            !body || (!edition && !text("label").trim()) || busy || conflicts.some((c) => !choices[c.field])
          }
          onPress={submit}
        >
          <Icon name={edition ? "fork" : "merge"} />
          {edition ? t("docs.pair.do.edition") : t("merge.do")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

export default MergeDialog;
