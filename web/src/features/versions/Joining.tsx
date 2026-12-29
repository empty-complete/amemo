// Two texts joined in the column of the record (FINAL 7): what one side alone changed is taken and marked, with a way to
// leave it out; where both did, one chooses mine, theirs or a text of one's own. The same rows stand in «Проверка».
import { type ReactNode, type RefObject, useCallback, useEffect, useId, useRef } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import type { VersionChange, VersionPlace } from "../../api/queries/versions";
import { shortcuts } from "../../app/shortcuts";
import { Tip } from "../../ui/IconButton";
import { type LangString, langOf, pickText, slotOf } from "../../ui/lang";
import { moveMode } from "../../ui/motion/effects";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { drawTitle } from "../../ui/textMarks";
import { ownDescription } from "../../ui/textOf";
import { useKindVocab } from "../crystals/kindVocab";
import { DATES, dateText, fieldKey, NAMES, names, nameText, plainText } from "../documents/card/bib";
import { Body } from "../record/Body";
import { Change } from "../record/Facts";
import { Failed } from "../record/Failed";
import { Frame } from "../record/Frame";
import { wikiTarget } from "../record/ref";
import { kindLabel } from "../records/RecordLinks";
import { DiffFields, Words } from "../review/DiffFields";
import { fromServiceChanges, repeatsTitle } from "../review/diff";
import { say } from "../write/submitQueue";
import { longTitle } from "../write/title";
import { Exposure } from "./Exposure";
import type { Picked, Take } from "./kept";
import { fragment, laidOut } from "./laid";
import { type JoinAim, type OnJoined, useJoin } from "./useJoin";
import "../documents/i18n/load";
import "./i18n/load";
import "../record/choice.css";
import "./versions.css";

type Join = ReturnType<typeof useJoin>;

/** What stands over the text; every other field stands under it. */
const ABOVE = ["label", "kind", "content", "qualifiers"];

/** «Осталось 2 ↓»: the next place without a choice, from the last one it went to. */
function useNext(column: RefObject<HTMLElement | null>) {
  const at = useRef("");
  return () => {
    const rows = [...(column.current?.querySelectorAll<HTMLElement>("[data-open]") ?? [])];
    const row = rows[rows.findIndex((x) => x.dataset.open === at.current) + 1] ?? rows[0];
    if (!row) return;
    at.current = row.dataset.open ?? "";
    const still = ["fade", "still"].includes(moveMode());
    row.scrollIntoView?.({ block: "center", behavior: still ? "auto" : "smooth" });
    row.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
  };
}

/** A field of the bibliography: its value, and the Latin one. */
function bibText(field: string, value: string): string {
  const part = (x: unknown) => {
    if (NAMES.has(field)) return names(x).map(nameText).filter(Boolean).join(", ");
    return DATES.has(field) ? dateText(x) : plainText(x);
  };
  const { bib, bib_en } = JSON.parse(value) as { bib?: unknown; bib_en?: unknown };
  return [part(bib), part(bib_en)].filter(Boolean).join(" / ");
}

/** One place both sides changed. */
function Choice({
  place: x,
  picked,
  caption,
  mine,
  other,
  head = "",
  home,
  onPick,
}: {
  place: VersionPlace;
  picked: Picked | undefined;
  /** What it is, when it does not stand in the text. */
  caption?: string;
  /** Whose the two texts are. */
  mine: string;
  other: string;
  /** The head of the table the text goes on in. */
  head?: string;
  /** The crystal of the record: its kinds. */
  home?: string | null;
  onPick: (take: Take, text?: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const kinds = useKindVocab(home, x.field === "kind");
  const own = picked?.take === "text";
  const made = !!picked && (!own || !!picked.text?.trim());
  const plain = (value: string | null) => {
    if (!value) return "";
    if (x.field === "kind") return kindLabel(kinds.data, value, i18n.language);
    return x.field === "bib" ? bibText(x.slot ?? "", value) : value;
  };
  const side = (take: "mine" | "other", label: string) => {
    const [text, against] = take === "mine" ? [x.mine, x.other] : [x.other, x.mine];
    const none = t(x.both_allowed ? "versions.merge.none" : "versions.merge.empty");
    const change = { field: x.field, slot: x.slot, kind: "value" as const, added: [], removed: [] };
    const [value] = fromServiceChanges([{ ...change, from: plain(against), to: plain(text) }]);
    const words = value?.pieces.filter((p) => p.op !== "del") ?? [];
    const said = words.map((p) => p.text).join("");
    let detail: ReactNode = <Words pieces={words} />;
    if (!text?.trim()) detail = none;
    else if (x.both_allowed)
      detail = (
        // the text is chosen by a press on it: a link in it goes nowhere here
        <span className="join__text" inert>
          <Body
            own
            was={against?.trim() ? fragment(against, head) : undefined}
            text={fragment(text, head)}
            target={wikiTarget}
          />
        </span>
      );
    return { value: take as Take, label, detail, said: `${label}. ${text?.trim() ? said : none}` };
  };
  return (
    <div
      ref={group}
      className="join__choice"
      data-open={made ? undefined : x.id}
      data-made={made || undefined}
    >
      {caption && (
        <p id={id} className="join__name">
          {caption}
        </p>
      )}
      <Radios<Take>
        labelledBy={caption ? id : undefined}
        label={caption ? undefined : t("versions.merge.what")}
        value={picked?.take ?? null}
        onChange={(take) => onPick(take)}
        options={[
          side("mine", mine),
          side("other", other),
          ...(x.own_text ? [{ value: "text" as const, label: t("versions.merge.text") }] : []),
        ]}
      />
      {own && (
        <textarea
          className="fld join__own"
          rows={2}
          aria-label={caption ? `${caption}: ${t("versions.merge.text")}` : t("versions.merge.text")}
          value={picked.text ?? ""}
          onChange={(e) => onPick("text", e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // it leaves only the field
            e.preventDefault();
            group.current?.querySelector<HTMLElement>("input:checked")?.focus();
          }}
        />
      )}
    </div>
  );
}

/** A piece one side alone wrote: it is in the text, unless one leaves it out. */
function Taken({
  place: x,
  out,
  who,
  head,
  onOut,
}: {
  place: VersionPlace;
  out: boolean;
  who: string;
  head: string;
  onOut: (out: boolean) => void;
}) {
  const { t } = useTranslation();
  const [wrote, left] = x.side === "mine" ? [x.mine, x.other] : [x.other, x.mine];
  const now = fragment(wrote ?? "", head);
  return (
    <div className="join__taken" data-out={out || undefined}>
      {out ? (
        <>
          {left?.trim() && <Body text={fragment(left, head)} target={wikiTarget} />}
          {wrote?.trim() && <Body was={now} text={fragment("", head)} target={wikiTarget} />}
        </>
      ) : (
        <Body was={fragment(left ?? "", head)} text={now} target={wikiTarget} />
      )}
      <p className="join__whose">
        <span>{who}</span>
        <button type="button" className="smallbtn" onClick={() => onOut(!out)}>
          {t(out ? "versions.merge.take" : "versions.merge.leave_out")}
        </button>
      </p>
    </div>
  );
}

/** The name of a place that does not stand in the text: «Свойства · Цена», «Заголовок · EN». */
function useCaption(payload?: Record<string, unknown>) {
  const { t, i18n } = useTranslation();
  return (x: VersionPlace) => {
    if (x.field === "body" || x.field === "description") {
      const shown = slotOf(payload?.[x.field] as LangString, i18n.language) ?? langOf(i18n.language);
      const part = x.field === "body" ? "failed" : "decided";
      const name = ownDescription(payload) && t(`teamwork.deviation.${part}`);
      return [name, x.lang !== shown && x.lang?.toUpperCase()].filter(Boolean).join(" · ") || undefined;
    }
    const field =
      x.field === "bib"
        ? t(`docs.field.${fieldKey(x.slot ?? "", "")}`, { defaultValue: x.slot ?? "" })
        : t(`review.field.${x.field}`, { defaultValue: x.field });
    return [field, x.name, x.lang?.toUpperCase()].filter(Boolean).join(" · ");
  };
}

/** What is joined, from the first choice to the last. mine: how my side is called next to a choice. */
function Rows({
  join,
  mine,
  other,
  home,
  titleSlot,
}: {
  join: Join;
  titleSlot?: string | null;
  mine: string;
  other: string;
  home?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const p = join.preview;
  const captionOf = useCaption(p?.result.payload);
  if (!p) return null;
  const { choices, pick, drop } = join;
  const choice = (x: VersionPlace, caption?: string, head?: string) => (
    <Choice
      key={x.id}
      place={x}
      picked={choices[x.id]}
      caption={caption}
      mine={mine}
      other={other}
      head={head}
      home={home}
      onPick={(take, text) => pick(x, take, text)}
    />
  );
  // a server of 0.1.0a19 does not lay the texts out: their places stand under one another
  const texts = p.texts ? laidOut(p, lang) : [];
  const drawn = new Set(texts.flatMap((x) => x.pieces.map((y) => y.place?.id)));
  const rest = p.places.filter((x) => !drawn.has(x.id));
  const above = (x: VersionPlace) => ABOVE.includes(x.field);
  const two = ownDescription(p.result.payload);
  // A change already shown in the title, a question or the text needs no second reading.
  const fields = new Set<string>();
  const legacy: VersionChange[] = [];
  for (const change of p.result.changes) {
    const { field, slot } = change;
    if (field === "tags" || (field === "label" && titleSlot && slot === titleSlot)) continue;
    if (repeatsTitle(change, p.result.changes)) continue;
    let unseen = false;
    if (field === "body" || field === "description") {
      // Before 0.1.0a20 only this comparison carries the words that came in without a question: it stands alone, and
      // beside the pieces to choose the text is only named. Without a common text every difference is a piece.
      if (!p.texts && !p.places.length) {
        legacy.push(change);
        continue;
      }
      if (texts.some((x) => x.field === field && x.slot === slot)) continue;
      unseen = !p.texts && !!p.base;
    }
    if (!unseen && p.places.some((x) => x.field === field && x.slot === slot)) continue;
    const name = field.startsWith("bib")
      ? t("edit.source_card")
      : t(`review.field.${field}`, { defaultValue: t("versions.others_line") });
    fields.add(field === "label" && slot ? `${name} · ${slot.toUpperCase()}` : name);
  }
  return (
    <>
      {rest.filter(above).map((x) => choice(x, captionOf(x)))}
      {texts.map((x) => (
        <div key={`${x.field}.${x.slot}`} className="rec__text join__body">
          {(two || !x.here) && (
            <p className="join__name">
              {[
                two && t(`teamwork.deviation.${x.field === "body" ? "failed" : "decided"}`),
                !x.here && x.slot.toUpperCase(),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
          {x.pieces.map(({ place, text, head }, i) => {
            // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one preview stay in their order
            if (!place) return <Body key={i} text={fragment(text, head)} target={wikiTarget} />;
            if (!place.side) return choice(place, undefined, head);
            return (
              <Taken
                key={place.id}
                place={place}
                head={head}
                out={!!choices[place.id]}
                who={place.side === "mine" ? mine : other}
                onOut={(out) => (out ? pick(place, place.side === "mine" ? "other" : "mine") : drop(place))}
              />
            );
          })}
        </div>
      ))}
      {rest.filter((x) => !above(x)).map((x) => choice(x, captionOf(x)))}
      {legacy.length > 0 && <DiffFields changes={fromServiceChanges(legacy)} plainBody />}
      {fields.size > 0 && <p className="muted">{[...fields].join(" · ")}</p>}
    </>
  );
}

/** The grey line: who with whom, how many places are left, and what went wrong. */
function Line({ join, words, onNext }: { join: Join; words?: string; onNext: () => void }) {
  const { t } = useTranslation();
  const left = join.open.length;
  const { failure, preview } = join;
  return (
    <div className="rec__meta">
      {words && <span className="meta__part">{words}</span>}
      {left > 0 && (
        <span className="meta__part">
          <Button className="smallbtn" onPress={onNext}>
            <span>{t("versions.merge.left", { count: left })}</span>
            <span aria-hidden="true">↓</span>
          </Button>
        </span>
      )}
      {failure && (
        <span className="meta__part meta__warn" role="alert">
          {failure}
        </span>
      )}
      <span role="status" className="sr-only">
        {!!preview?.places.length && !left && t("versions.merge.all_chosen")}
      </span>
    </div>
  );
}

const dimOf = (join: Join) => !join.preview || join.open.length > 0;

/** «Сохранить»: dimmed while a place is open, and then a press goes to it. */
function SaveButton({ join, label, onNext }: { join: Join; label: string; onNext: () => void }) {
  const dim = dimOf(join);
  return (
    <Tip text={shortcuts.save.keys}>
      <Button
        className="pillbtn rec__done"
        aria-disabled={dim || undefined}
        isPending={join.busy}
        onPress={() => (dim ? onNext() : join.save())}
      >
        <span className="join__save">{label}</span>
      </Button>
    </Tip>
  );
}

/** The same by its key, wherever the focus is. onEscape: what Esc does here. */
function useKeys(
  join: Join,
  onNext: () => void,
  column: RefObject<HTMLElement | null>,
  onEscape?: () => void,
) {
  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (e.defaultPrevented) return;
    if (onEscape && e.key === "Escape") {
      e.preventDefault();
      onEscape();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (dimOf(join)) onNext();
      else join.save();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    // a choice takes every Enter for its own press and lets none out: here it is heard first. A button keeps its own
    const inside = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
      if (!(e.target instanceof Element && e.target.closest("[role=radiogroup]"))) return;
      keys.current(e);
      e.stopPropagation();
    };
    const rows = column.current;
    rows?.addEventListener("keydown", inside, true);
    window.addEventListener("keydown", onKey);
    return () => {
      rows?.removeEventListener("keydown", inside, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [column]);
}

/** The joining as a mode of the page of a record. */
export function Joining({
  aim,
  title,
  home,
  crystal = "",
  onDone,
  onCancel,
  onBack,
}: {
  aim: JoinAim;
  /** The title of the page it opens on. */
  title: string;
  /** The crystal of the record: its kinds. */
  home?: string | null;
  /** The crystal the other text lies in, for the question who else will read it. */
  crystal?: string;
  /** Written. made: what a joining of two versions has made. */
  onDone: OnJoined;
  /** «Отмена» and Esc. */
  onCancel: () => void;
  /** «Вернуться»: the joining opens again, with what was chosen. */
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const column = useRef<HTMLDivElement>(null);
  const join = useJoin(aim, onDone);
  const next = useNext(column);
  const { preview: p, choices } = join;
  const mine = t(aim.kind === "proposal" ? "versions.merge.now" : "versions.merge.mine");
  // the title as it is joined by now; one that only the other side changed is marked
  const label = p?.result.payload.label as LangString | undefined;
  const slot = slotOf(label, lang);
  const at = p?.places.find((x) => x.field === "label" && x.slot === slot);
  const picked = at && choices[at.id];
  const chosen = picked && { mine: at.mine, other: at.other, both: null, text: picked.text }[picked.take];
  const now = chosen || pickText(label, lang) || title;
  const was = p?.result.changes.find((c) => c.field === "label" && c.slot === slot)?.from ?? undefined;

  const cancel = () => {
    if (join.busy) return;
    onCancel();
    if (join.chosen) say(aim.page, t("versions.merge.kept"), t("versions.merge.back"), onBack);
  };
  useKeys(join, next, column, () => (join.asking ? join.answer(false) : cancel()));
  // the button that opened it is gone: the title takes the focus, so that the line under it is read next
  const focus = useCallback((el: HTMLHeadingElement | null) => el?.focus({ preventScroll: true }), []);
  const save = aim.into ? t("versions.merge.save_into", { crystal: aim.into }) : t("versions.merge.save");
  return (
    <Frame
      of={aim.page}
      name={now}
      label="rec-title"
      tools={
        <span className="join__tools">
          <Button className="pillbtn join__cancel" isDisabled={join.busy} onPress={cancel}>
            {t("versions.cancel")}
          </Button>
          <SaveButton join={join} label={save} onNext={next} />
        </span>
      }
    >
      <div ref={column} className="join" data-into={aim.into ? true : undefined}>
        <h1 ref={focus} id="rec-title" className="rec__title" tabIndex={-1} data-long={longTitle(now)}>
          <Change was={at || was === undefined ? undefined : drawTitle(was)} now={drawTitle(now)} />
        </h1>
        <Line join={join} words={t("versions.merge.names", aim.names)} onNext={next} />
        {join.asking && (
          <div className="rec__under">
            <Exposure
              exposes={p?.exposes}
              crystal={crystal}
              busy={join.busy}
              onCancel={() => join.answer(false)}
              onOk={() => join.answer(true)}
            />
          </div>
        )}
        {join.loading && <RegionState state="loading" />}
        {join.failed && <Failed text={join.failed} retry={join.retry} />}
        <Rows join={join} mine={mine} other={aim.names.other} home={home} titleSlot={slot} />
      </div>
    </Frame>
  );
}

/** The same in «Проверка», where the page is another one: the rows, and the button under them. */
export function JoinRows({
  aim,
  label,
  onDone,
  children,
}: {
  aim: JoinAim;
  /** The button that writes the joined text. */
  label: string;
  onDone: OnJoined;
  /** The other deeds of the place. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const column = useRef<HTMLDivElement>(null);
  const join = useJoin(aim, onDone);
  const next = useNext(column);
  useKeys(join, next, column);
  return (
    <div ref={column} className="join">
      <Line join={join} onNext={next} />
      {join.loading && <RegionState state="loading" />}
      {join.failed && <Failed text={join.failed} retry={join.retry} />}
      <Rows join={join} mine={t("versions.merge.now")} other={aim.names.other} />
      <div className="join__acts">
        {children}
        <SaveButton join={join} label={label} onNext={next} />
      </div>
    </div>
  );
}
