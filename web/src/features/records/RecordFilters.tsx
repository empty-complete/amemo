import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Fragment, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogTrigger, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { AWAY, q, type RecordFilter, recordQuery, VERSIONS_ROWS } from "../../api/queries";
import { authorOf, treeAuthor, type Writer, writersOf } from "../../app/shell/folderTree";
import { FilterChip, filterLabel } from "../../ui/FilterPill";
import { agentName } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { RowsMove } from "../../ui/motion/RowsMove";
import { siteNames, useSiteGrants } from "../cloud/siteNames";
import { rememberCrystal, useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { useDebounced, useSuggest } from "../write/Suggest";
import { say } from "../write/submitQueue";
import { knownSpelling, knownTag, useTagPool } from "../write/tagPool";
import { FilterValues } from "./FilterField";
import { kindGroupOf, kindGroups } from "./kindGroups";
import { places, type Summary, subjects, writer, writerChoice, writerId } from "./listRows";
import { PERIODS, useRecordCounts } from "./useFilterOptions";
import "../palette/palette.css";

/** Whose records, when only some authors are listed («Все» of the library and Catalyst's node are no filter). */
export const oneAuthor = (f: RecordFilter) => {
  const author = authorOf(writersOf(f.author));
  return author === "all" ? undefined : author;
};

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
          className={`fld ${chips ? "fld--inline" : ""}`}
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
const countField = {
  crystal: "crystal",
  kind: "kind",
  writers: "author",
  tag: "tag",
  about: "subject",
  period: null,
  versions: null,
} as const;
type Option = { id: string; text: string; count?: number; selected: boolean };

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
  const [field, setField] = useState<Field | null>(null);
  const [text, setText] = useState("");
  const enter = (next: Field | null) => {
    setText("");
    setField(next);
  };
  const menu = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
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
    about: value.subjects ?? [],
    period: value.period ? [value.period] : [],
    versions: versions ? [versions] : [],
  };
  const by = !field ? (versions ? null : "status") : countField[field];
  const query = recordQuery(folder, by === "status" ? { ...value, away: true, status: undefined } : value);
  const menuCounts = useRecordCounts({ ...query, by: open && by ? by : "" }, text);
  const { counts } = menuCounts;
  const gone = counts.data?.status?.items.reduce((n, r) => n + (AWAY.some((s) => s === r.id) ? r.n : 0), 0);
  const dates = useQueries({
    queries:
      open && field === "period" ? PERIODS.map((period) => q.recordTotal(folder, { ...value, period })) : [],
  });
  const topics = value.about ? [...picked.about, value.about] : picked.about;
  const about = useQueries({ queries: topics.map((ref) => q.record(ref)) });
  const title = (name: Field) => t(name === "versions" ? "version.filter" : `recordList.${name}`);
  const who = (r: Summary) => {
    const id = writer(r);
    if (id === "unknown") return t("search.authorUnknown");
    const person = r.credit ? r.credit.person : r.person;
    return agentName(id, i18n.language, id.startsWith("person:") ? person : undefined);
  };
  const authors = new Map(rows.map((r) => [writer(r), who(r)] as const));
  const writers = [...picked.writers, ...menuCounts.items("author").map((r) => writerChoice(r.id))];
  const grants = useSiteGrants(writers.some((id) => id.startsWith("model:cloud-")));
  const sites = siteNames(writers, grants);
  const { status } = recordQuery(folder, value);
  const others = useQueries({
    queries: picked.writers.map((id) => ({
      ...q.writerRow(id, status),
      enabled: !loading && !authors.has(id) && id.startsWith("person:") && writerId(id),
    })),
  });
  const objects = new Map(rows.flatMap((r) => (r.about ?? []).map((a) => [a.ref, a.label] as const)));
  const valuesFor = (name: Field): Option[] => {
    if (name === "versions") {
      return VERSIONS_ROWS.map((id) => ({ id, text: t(`version.row.${id}`), selected: versions === id }));
    }
    if (name === "period") {
      return PERIODS.flatMap((id, i) => {
        const count = dates[i]?.data;
        return count ? [{ id, text: t(`recordList.${id}`), count, selected: value.period === id }] : [];
      });
    }
    const options = new Map<string, Option>();
    for (const r of menuCounts.items(countField[name])) {
      let id = r.id;
      let text = r.name ?? id;
      if (name === "kind") {
        text = kind(id)?.label ?? id;
        id = group(id);
      } else if (name === "writers") {
        id = writerChoice(id);
        text = id === "unknown" ? t("search.authorUnknown") : (sites.get(id) ?? agentName(id, i18n.language));
        if (id.startsWith("person:")) text = r.name ?? authors.get(id) ?? text;
      }
      const count = (options.get(id)?.count ?? 0) + r.n;
      options.set(id, { id, text, count, selected: picked[name].includes(id) });
    }
    if (counts.data?.[countField[name]]) {
      picked[name].forEach((id, i) => {
        if (options.has(id)) return;
        const text = name === "tag" ? id : label(name, id, i);
        options.set(id, { id, text, selected: true });
      });
    }
    return [...options.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  };
  const requests = field === "period" ? dates : by ? menuCounts.requests : [];
  const retry = () => {
    for (const r of requests) if (r.isError) void r.refetch();
  };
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
    else if (name === "about") apply({ subjects: keys.length ? keys : undefined }, remove);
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
        return sites.get(key) ?? authors.get(key) ?? (row ? who(row) : agentName(key, i18n.language));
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
  const scope = writersOf(oneAuthor(value));
  /** Which chips stand in the line, in their order. */
  const chips = [
    ...scope,
    value.words && "words",
    value.about && "about",
    ...names.filter((n) => picked[n].length),
    value.away && "away",
  ].join(" ");
  const without = (who: Writer) => {
    const rest = authorOf(scope.filter((w) => w !== who));
    apply({ author: rest === "all" ? undefined : treeAuthor(rest) }, true);
  };
  return (
    <>
      <DialogTrigger
        isOpen={open}
        onOpenChange={(next) => {
          if (next) enter(null);
          show(next);
        }}
      >
        <Button className="crysel__btn uifilter__btn record-filter" aria-label={t("filters.title")}>
          <Icon name="funnel" size={14} />
          <span>{t("filters.title")}</span>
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
                  more={by ? counts.data?.[by]?.more : false}
                  query={text}
                  setQuery={setText}
                  loading={menuCounts.waiting || requests.some((r) => r.isFetching)}
                  onPick={(key) => {
                    const list = picked[field];
                    update(field, list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
                  }}
                />
                {requests.some((r) => r.isError) && <Button onPress={retry}>{t("region.retry")}</Button>}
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
                {!versions && (!!gone || value.away) ? (
                  <ListBoxItem
                    className="palette__opt record-filter__away"
                    id="away"
                    textValue={t("recordList.away")}
                  >
                    <span className="palette__label">{t("recordList.away")}</span>
                    {gone !== undefined && <span>{gone}</span>}
                    {value.away && <Icon name="tick" />}
                  </ListBoxItem>
                ) : null}
              </ListBox>
            )}
          </Dialog>
        </Popover>
      </DialogTrigger>
      <div ref={line} className="recfilters">
        <RowsMove list={line} order={chips} />
        {/* chosen in the column, not in this menu: the list says whose records it holds */}
        {scope.map((who) => (
          <FilterChip key={who} onRemove={() => without(who)}>
            {t(`search.scope_${who}`)}
          </FilterChip>
        ))}
        {value.words && (
          <FilterChip onRemove={() => apply({ words: undefined }, true)}>{value.words}</FilterChip>
        )}
        {value.about && (
          <FilterChip onRemove={() => apply({ about: undefined }, true)}>
            {`${title("about")}: ${label("about", value.about, picked.about.length)}`}
          </FilterChip>
        )}
        {names.map((n) => {
          if (!picked[n].length) return null;
          const labels = picked[n].map((k, i) => label(n, k, i));
          const words = labels.join(", ");
          const text = n === "tag" || n === "crystal" ? words : `${title(n)}: ${words}`;
          return (
            <span className="uifilter__chip" key={n}>
              <button
                type="button"
                className="record-filter__edit"
                aria-label={text}
                data-tip=""
                onClick={() => {
                  enter(n);
                  show(true);
                }}
              >
                {n === "writers" && sites.size
                  ? labels.map((word, i) => (
                      <Fragment key={picked[n][i]}>
                        {i ? ", " : `${title(n)}: `}
                        {filterLabel(word, picked[n][i])}
                      </Fragment>
                    ))
                  : text}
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
