import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogTrigger, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q, type RecordFilter, recordQuery, VERSIONS_ROWS } from "../../api/queries";
import { FilterChip } from "../../ui/FilterPill";
import { agentName } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { rememberCrystal, useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { useDebounced, useSuggest } from "../write/Suggest";
import { say } from "../write/submitQueue";
import { knownSpelling, knownTag, useTagPool } from "../write/tagPool";
import { FilterValues } from "./FilterField";
import { kindGroupOf, kindGroups } from "./kindGroups";
import { matches, places, type Summary, subjects, useListRows, writer, writerId } from "./listRows";
import { listStart, PERIODS, tagsOf } from "./useFilterOptions";
import "../palette/palette.css";

/** Whose records, when only some authors are listed («Все» of the library and Catalyst's node are no filter). */
export const oneAuthor = (f: RecordFilter) =>
  f.author === "library,keeper"
    ? "keeper"
    : f.author === "mine" || f.author === "agents" || f.author === "keeper"
      ? f.author
      : undefined;

export const hasFilter = (f: RecordFilter) =>
  !!(
    f.tag?.length ||
    f.kind?.length ||
    f.status?.length ||
    subjects(f).length ||
    f.writers?.length ||
    f.period ||
    f.versions ||
    f.away ||
    f.words ||
    oneAuthor(f)
  );

/** Tags, all at once: typed with or without #, picked from the pool. A tag keeps its spelling: the filter is exact. */
export function TagFilter({
  value,
  onChange,
  chips = true,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  /** The chosen tags as chips before the field; the records page shows them beside its filter pill instead. */
  chips?: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const typed = text.trim().replace(/^#/, "");
  const query = useDebounced(typed);
  const crystal = useCrystal().id ?? undefined;
  const pool = useTagPool(query, focused, crystal ?? null);
  // the tags as of the last change: a lookup that answers late adds to them, not to the value of its own render
  const current = useRef(value);
  current.current = value;
  const choose = (tag: string, clear = true) => {
    const now = current.current;
    if (tag && !now.includes(tag)) {
      current.current = [...now, tag];
      onChange(current.current);
    }
    if (clear) setText("");
  };
  // typed text takes the pool's spelling, asked from the service if the list has not answered yet (the filter is
  // exact: «Зима» typed fast must still find «зима»); text typed meanwhile stays in the field
  const add = async (raw: string) => {
    const tag = raw.trim().replace(/^#/, "");
    setText("");
    if (tag) choose((await knownTag(qc, tag, crystal)) ?? tag, false);
  };
  const options = pool
    .filter((x) => !value.includes(x.tag))
    .map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }));
  // only a pool that answers what is typed now: Enter never picks a tag of an older query
  // Tab picks only what was typed for or chosen with the arrows: in an empty field it moves on to the next filter
  const sug = useSuggest(focused && query === typed ? options : [], focused ? 0 : null, (o) => choose(o.id), {
    tabPicks: typed.length > 0,
  });
  // a tag typed in full (case aside) is the one Enter adds, even when a longer or more frequent one is highlighted,
  // unless the arrows chose another one
  const whole = typed && query === typed ? knownSpelling(pool, typed) : undefined;
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && whole && !sug.moved) {
      e.preventDefault();
      choose(whole);
      return;
    }
    if (sug.onKey(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      add(text);
    } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
  };
  return (
    <span className="refs">
      {(chips ? value : []).map((v) => (
        <span key={v} className="pill">
          #{v}
          <button
            type="button"
            aria-label={t("edit.remove", { what: v })}
            onClick={() => onChange(value.filter((x) => x !== v))}
          >
            <Icon name="cross" size={12} />
          </button>
        </span>
      ))}
      <span className="suggest__wrap">
        <input
          className="fld fld--inline"
          role="combobox"
          aria-expanded={sug.open}
          aria-label={t("filters.tag")}
          value={text}
          placeholder={t("filters.tag_ph")}
          onChange={(e) => {
            setText(e.target.value);
            sug.reopen();
          }}
          onKeyDown={onKey}
          onFocus={() => {
            setFocused(true);
            sug.reopen();
          }}
          onBlur={() => setFocused(false)}
          {...sug.fieldProps}
        />
        {sug.list}
      </span>
    </span>
  );
}

const names = ["crystal", "kind", "writers", "tag", "about", "period", "versions"] as const;
type Field = (typeof names)[number];
type Option = { id: string; text: string; count?: number; selected: boolean };

/** Replace this tally with service counts when available. Partial pages supply names only. */
function filterValues(
  field: Field,
  value: RecordFilter,
  picked: Record<Field, string[]>,
  rows: Summary[],
  known: { id: string; text: string }[],
  complete: boolean,
  kind: (code: string) => { id: string; text: string },
  author: (row: Summary) => string,
  dates: { id: string; text: string; start: Date | null }[],
  lang: string,
) {
  const options = new Map<string, Option>();
  const add = (id: string, text: string) => {
    if (!text) return;
    const count = complete ? (options.get(id)?.count ?? 0) + 1 : undefined;
    options.set(id, { id, text, count, selected: picked[field].includes(id) });
  };
  if (!complete) for (const option of known) add(option.id, option.text);
  // Each number keeps the other filters. A second tag narrows the first one.
  const test = matches({
    ...value,
    writers: field === "writers" ? [] : picked.writers,
    subjects: field === "about" ? [] : picked.about,
    crystals: field === "crystal" ? [] : picked.crystal,
    period: field === "period" ? undefined : value.period,
  });
  for (const r of rows) {
    if (!test(r) || !picked.tag.every((tag) => r.tags?.includes(tag))) continue;
    const k = kind(r.kind_or_class);
    if (field !== "kind" && picked.kind.length && !picked.kind.includes(k.id)) continue;
    if (field === "crystal" && r.crystal) add(r.crystal.id, r.crystal.name);
    if (field === "kind") add(k.id, k.text);
    if (field === "writers") add(writer(r), author(r));
    if (field === "tag") for (const tag of r.tags ?? []) add(tag, tag);
    if (field === "about") for (const a of r.about ?? []) add(a.ref, a.label);
    if (field === "period") {
      for (const { id, text, start } of dates) if (start && new Date(r.recorded_at) >= start) add(id, text);
    }
  }
  const values = [...options.values()];
  const order = (v: Option) => dates.findIndex((x) => x.id === v.id);
  if (field === "period") values.sort((a, b) => order(a) - order(b));
  else values.sort((a, b) => a.text.localeCompare(b.text, lang));
  return values;
}

export function RecordFilters({
  value,
  folder = null,
  rows = [],
  loading = false,
  onChange,
}: {
  value: RecordFilter;
  folder?: string | null;
  rows?: Summary[];
  loading?: boolean;
  onChange: (f: RecordFilter) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, show] = useState(false);
  const [field, enter] = useState<Field | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && !field) menu.current?.focus();
  }, [open, field]);
  const { id, crystals, ready } = useCrystal();
  const cloud = crystals.find((c) => c.id === (value.crystal ?? id))?.remote;
  const { versions } = value;
  useEffect(() => {
    if (versions && ready && !cloud) onChange({ ...value, versions: undefined });
  }, [versions, ready, cloud, onChange, value]);
  const vocab = useKindVocab(value.crystal ?? null);
  const kinds = kindGroups(vocab.data, i18n.language);
  const kind = (code: string) => kindGroupOf(kinds, code);
  const group = (code: string) => kind(code)?.codes[0] ?? code;
  const picked: Record<Field, string[]> = {
    crystal: places(value),
    kind: [...new Set(value.kind?.map(group))],
    writers: value.writers ?? [],
    tag: value.tag ?? [],
    about: subjects(value),
    period: value.period ? [value.period] : [],
    versions: versions ? [versions] : [],
  };
  const scope = {
    author: value.author,
    away: value.away,
    status: value.status,
    versions,
    crystal: versions ? value.crystal : undefined,
  };
  const reading = open && !!field && field !== "versions";
  const all = useListRows(folder, scope, "counts", reading);
  const hidden = { ...value, away: true, status: undefined };
  const gone = useListRows(folder, hidden, 0, open && !field && !versions);
  const tags = useQuery({ ...tagsOf(value.crystal ?? null), enabled: open && field === "tag" });
  const about = useQueries({ queries: picked.about.map((ref) => q.record(ref)) });
  const title = (name: Field) => t(name === "versions" ? "version.filter" : `recordList.${name}`);
  const who = (r: Summary) => {
    const id = writer(r);
    if (id === "unknown") return t("search.authorUnknown");
    const person = r.credit ? r.credit.person : r.person;
    return agentName(id, i18n.language, id.startsWith("person:") ? person : undefined);
  };
  const authors = new Map(rows.map((r) => [writer(r), who(r)] as const));
  const { status } = recordQuery(folder, value);
  const others = useQueries({
    queries: picked.writers.map((id) => ({
      ...q.writerRow(id, status),
      enabled: !loading && !authors.has(id) && id.startsWith("person:") && writerId(id),
    })),
  });
  const objects = new Map(rows.flatMap((r) => (r.about ?? []).map((a) => [a.ref, a.label] as const)));
  const dates = PERIODS.map((id) => ({ id, text: t(`recordList.${id}`), start: listStart(id) }));
  const shownKind = (code: string) => ({ id: group(code), text: kind(code)?.label ?? code });
  const valuesFor = (name: Field): Option[] => {
    if (name === "versions") {
      return VERSIONS_ROWS.map((id) => ({ id, text: t(`version.row.${id}`), selected: versions === id }));
    }
    const known =
      name === "crystal"
        ? crystals.map((c) => ({ id: c.id, text: c.name }))
        : name === "kind"
          ? kinds.map((k) => shownKind(k.codes[0] ?? ""))
          : name === "tag"
            ? (tags.data ?? []).map(({ tag }) => ({ id: tag, text: tag }))
            : [];
    const complete = all.isSuccess && !all.hasNextPage && !all.isFetching;
    return filterValues(
      name,
      value,
      picked,
      complete ? all.items : [...rows, ...all.items],
      known,
      complete,
      shownKind,
      who,
      dates,
      i18n.language,
    );
  };
  const retry = () => (all.isFetchNextPageError ? all.fetchNextPage() : all.refetch());
  const live = useRef({ value, onChange });
  live.current = { value, onChange };
  useEffect(
    () => () => {
      live.current = { value: {}, onChange: () => {} };
    },
    [],
  );
  const apply = (patch: RecordFilter, remove = false) => {
    const before = Object.fromEntries(
      Object.keys(patch).map((key) => [key, value[key as keyof RecordFilter]]),
    );
    if ("crystal" in patch) rememberCrystal(patch.crystal ?? null);
    onChange({ ...value, ...patch });
    if (remove) {
      say("", t("recordList.removed"), t("write.undo"), () => {
        live.current.onChange({ ...live.current.value, ...before });
      });
    }
  };
  const update = (name: Field, keys: string[], remove = false) => {
    const only = keys.length === 1 ? keys[0] : undefined;
    const many = keys.length > 1 ? keys : undefined;
    if (name === "crystal") apply({ crystal: only, crystals: many, versions: undefined }, remove);
    else if (name === "about") apply({ about: only, subjects: many }, remove);
    else if (name === "period") apply({ period: PERIODS.find((p) => p === keys.at(-1)) }, remove);
    else if (name === "versions") apply({ versions: VERSIONS_ROWS.find((r) => r === keys.at(-1)) }, remove);
    else if (name === "kind") {
      const kept = value.kind?.filter((k) => keys.includes(group(k))) ?? [];
      const fresh = keys.filter((k) => !picked.kind.includes(k)).flatMap((k) => kind(k)?.codes ?? [k]);
      apply({ kind: [...kept, ...fresh], target: keys.length ? value.target : undefined }, remove);
    } else apply({ [name]: keys }, remove);
  };
  const label = (name: Field, key: string, index: number) => {
    switch (name) {
      case "crystal":
        return crystals.find((c) => c.id === key)?.name ?? "…";
      case "about": {
        const own = (about[index]?.data?.payload as { label?: LangString } | undefined)?.label;
        return objects.get(key) ?? (pickText(own, i18n.language) || "…");
      }
      case "writers": {
        if (key === "others") return t("picker.others");
        if (key === "mine" || key === "agents" || key === "keeper") return t(`search.scope_${key}`);
        if (key === "unknown") return t("search.authorUnknown");
        const row = others[index]?.data;
        return authors.get(key) ?? (row ? who(row) : agentName(key, i18n.language));
      }
      case "period":
        return t(`recordList.${key}`);
      case "versions":
        return t(`version.row.${key}`);
      case "kind":
        return kind(key)?.label ?? key;
      case "tag":
        return `#${key}`;
    }
  };
  const author = oneAuthor(value);
  return (
    <>
      <DialogTrigger
        isOpen={open}
        onOpenChange={(next) => {
          if (next) enter(null);
          show(next);
        }}
      >
        <Button className="crysel__btn record-filter">
          <Icon name="filter" />
          {t("filters.title")}
        </Button>
        <Popover className="palette record-filter__menu" placement="bottom end" offset={4}>
          <Dialog className="record-filter__inside" aria-label={t("filters.title")}>
            {field ? (
              <>
                <Button
                  className="record-filter__back"
                  aria-label={t("recordList.back")}
                  onPress={() => enter(null)}
                >
                  <Icon name="back" />
                  {title(field)}
                </Button>
                <FilterValues
                  key={field}
                  label={title(field)}
                  options={valuesFor(field)}
                  loading={reading && all.waiting}
                  onPick={(key) => {
                    const list = picked[field];
                    update(field, list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
                  }}
                />
                {reading && all.isError && <Button onPress={() => void retry()}>{t("region.retry")}</Button>}
              </>
            ) : (
              <ListBox
                className="palette__list"
                aria-label={t("filters.title")}
                ref={menu}
                onAction={(key) => {
                  if (key === "away") {
                    apply({ away: !value.away, status: undefined });
                    show(false);
                  } else enter(key as Field);
                }}
              >
                {names
                  .filter((n) => n !== "versions" || cloud)
                  .map((n) => (
                    <ListBoxItem className="palette__opt" key={n} id={n} textValue={title(n)}>
                      <span className="palette__label">{title(n)}</span>
                      <Icon name="chev" />
                    </ListBoxItem>
                  ))}
                {!versions && (!!gone.total || gone.partial || value.away) ? (
                  <ListBoxItem
                    className="palette__opt record-filter__away"
                    id="away"
                    textValue={t("recordList.away")}
                  >
                    <span className="palette__label">{t("recordList.away")}</span>
                    {!gone.partial && gone.isSuccess && <span>{gone.total}</span>}
                    {value.away && <Icon name="tick" />}
                  </ListBoxItem>
                ) : null}
              </ListBox>
            )}
          </Dialog>
        </Popover>
      </DialogTrigger>
      <div className="recfilters">
        {author && (
          <FilterChip onRemove={() => apply({ author: undefined }, true)}>
            {t(`search.scope_${author}`)}
          </FilterChip>
        )}
        {value.words && (
          <FilterChip onRemove={() => apply({ words: undefined }, true)}>{value.words}</FilterChip>
        )}
        {value.status?.map((status) => (
          <FilterChip
            key={status}
            onRemove={() => apply({ status: value.status?.filter((st) => st !== status) }, true)}
          >
            {t(`status.${status}`)}
          </FilterChip>
        ))}
        {names.map((n) => {
          if (!picked[n].length) return null;
          const words = picked[n].map((k, i) => label(n, k, i)).join(", ");
          const text = n === "tag" ? words : `${title(n)}: ${words}`;
          return (
            <span className="uifilter__chip" key={n}>
              <button
                type="button"
                className="record-filter__edit"
                title={text}
                onClick={() => {
                  enter(n);
                  show(true);
                }}
              >
                {text}
              </button>
              <button
                type="button"
                aria-label={t("filters.remove", { name: text })}
                onClick={() => update(n, [], true)}
              >
                <Icon name="cross" size={12} />
              </button>
            </span>
          );
        })}
        {value.away && (
          <FilterChip onRemove={() => apply({ away: undefined }, true)}>{t("recordList.away")}</FilterChip>
        )}
      </div>
    </>
  );
}
