// The one picker of the lists: kinds, tags, projects, authors, statuses, crystals and the period in one field
// of chips. It gives plain lists back; the screen decides what to do with them (its address, a request).
import { useEffect, useRef, useState } from "react";
import { ListBox, ListBoxItem } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ChipField } from "../../ui/ChipField";
import { Icon } from "../../ui/icons";
import { sentence } from "../kinds/shown";
import { type KindGroup, kindGroupOf } from "./kindGroups";
import {
  type Author,
  FILTERS,
  type FilterName,
  type FilterValue,
  periodStart,
  useFilterOptions,
} from "./useFilterOptions";
import "../write/write.css";
import "./filterfield.css";

const chosen = (value: FilterValue, name: FilterName) => (value[name] ?? []) as readonly string[];

/** The option a value belongs to: kinds of one name share theirs. */
const idOf = (name: FilterName, v: string, kinds: KindGroup[]) =>
  `${name}:${name === "kind" ? (kindGroupOf(kinds, v)?.codes[0] ?? v) : v}`;

/** What the field holds after a choice: only the fields that changed are new lists. */
function changed(value: FilterValue, before: string[], after: string[], kinds: KindGroup[]): FilterValue {
  const next = { ...value };
  for (const name of FILTERS) {
    const had = before.filter((id) => id.startsWith(`${name}:`));
    const has = after.filter((id) => id.startsWith(`${name}:`));
    if (had.length === has.length && had.every((id) => has.includes(id))) continue;
    // a kept value stays as it was given: an old link with one of two codes is not widened silently
    const kept = chosen(value, name).filter((v) => has.includes(idOf(name, v, kinds)));
    const fresh = has
      .filter((id) => !had.includes(id))
      .map((id) => id.slice(name.length + 1))
      .flatMap((v) => (name === "kind" ? (kindGroupOf(kinds, v)?.codes ?? [v]) : [v]));
    let list = [...kept, ...fresh];
    // one period at a time; «Мои» and «Все кристаллы» stand alone
    const alone = (v: string) => name === "period" || v === "mine" || v === "all";
    if (name === "period" || name === "crystal") {
      const last = fresh.at(-1);
      if (last !== undefined) list = alone(last) ? [last] : list.filter((v) => !alone(v));
    }
    Object.assign(next, { [name]: list });
  }
  return next;
}

export function FilterField({
  fields,
  value,
  onChange,
  crystal,
  authors,
  label,
  allLabel,
}: {
  /** What this screen can filter by. */
  fields: readonly FilterName[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
  /** The crystal of the screen: only its kinds, tags and projects are offered; none — those of all. */
  crystal?: string | null;
  /** How many records each author has, when the screen knows: «Другие» is quiet without them. */
  authors?: Partial<Record<Author, number>>;
  /** The accessible name; «Фильтры» by default. */
  label?: string;
  /** What an empty field means here: «Все, кроме отклонённых». By default it names what can be typed. */
  allLabel?: string;
}) {
  const { t, i18n } = useTranslation();
  const [opened, setOpened] = useState(false);
  const [text, setText] = useState("");
  const [day, setDay] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dropped = useRef(false);
  const asked = day !== null;
  useEffect(() => {
    if (!asked) return;
    // a frame later: React Aria keeps the focus where it was until the press on the option is over
    const frame = requestAnimationFrame(() =>
      box.current?.querySelector<HTMLInputElement>("[type=date]")?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [asked]);
  const { groups, kinds, loading, error, retry } = useFilterOptions({
    fields,
    value,
    opened,
    text,
    onDay: () => setDay(""),
    crystal,
    authors,
  });
  const offered = FILTERS.filter((name) => fields.includes(name));
  const ids = [...new Set(offered.flatMap((name) => chosen(value, name).map((v) => idOf(name, v, kinds))))];
  const words = offered.slice(0, 4).map((name) => t(`picker.word.${name}`));
  // leaving the day takes it, Esc does not; a year that is only half typed is not a day yet
  const endDay = () => {
    const year = (day && periodStart(day)?.getFullYear()) || 0;
    if (day && year > 1900 && !dropped.current) onChange({ ...value, period: [day] });
    dropped.current = false;
    setDay(null);
  };
  return (
    <div className="filterfield" ref={box}>
      <ChipField
        label={label ?? t("filters.title")}
        allLabel={allLabel ?? `${sentence(words.join(", "), i18n.language)}…`}
        groups={groups}
        value={ids}
        onChange={(next) => onChange(changed(value, ids, next, kinds))}
        onOpenChange={setOpened}
        onSearch={setText}
        loading={loading}
        error={error}
        onRetry={retry}
      />
      {asked && (
        <input
          className="fld filterfield__day"
          type="date"
          aria-label={t("picker.day")}
          value={day}
          onChange={(e) => setDay(e.target.value)}
          onBlur={endDay}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            dropped.current = e.key === "Escape";
            box.current?.querySelector<HTMLInputElement>("[role=combobox]")?.focus();
          }}
        />
      )}
    </div>
  );
}

/** A short list of counted choices, with its own search only for long lists. */
export function FilterValues({
  label,
  options,
  loading,
  more,
  query,
  setQuery,
  onPick,
}: {
  label: string;
  options: { id: string; text: string; count?: number; selected: boolean }[];
  loading: boolean;
  more?: boolean;
  query: string;
  setQuery: (text: string) => void;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.focus();
  }, []);
  const found = options.filter((o) => o.text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return (
    <>
      {(more || options.length > 20 || query) && (
        <input
          className="fld"
          aria-label={t("recordList.find")}
          placeholder={t("recordList.find")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
      )}
      <ListBox
        className="palette__list"
        aria-label={label}
        ref={list}
        onAction={(key) => onPick(String(key))}
        items={found}
        renderEmptyState={() => (
          <span className="muted">{t(loading ? "records.loading_more" : "recordList.nothing")}</span>
        )}
      >
        {(o) => (
          <ListBoxItem
            aria-label={o.selected ? `${o.text} ✓` : o.text}
            textValue={o.text}
            className="palette__opt"
          >
            <span className="palette__label">{o.text}</span>
            <span>{o.count}</span>
            <span className="record-filter__check">{o.selected && <Icon name="tick" />}</span>
          </ListBoxItem>
        )}
      </ListBox>
    </>
  );
}
