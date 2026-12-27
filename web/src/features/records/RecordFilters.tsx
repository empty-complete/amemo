// Строка фильтров над списком записей: теги (все сразу), вид, статус, объект. Значения — в адресе страницы.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ComboBox, Input, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q, type RecordFilter, VERSIONS_ROWS, type VersionsRow } from "../../api/queries";
import { authorOf, treeAuthor, type Writer, writersOf } from "../../app/shell/folderTree";
import { FilterChip, FilterPill, FilterRow } from "../../ui/FilterPill";
import { FirstLine, twins } from "../../ui/FirstLine";
import { Icon } from "../../ui/icons";
import { pickText } from "../../ui/lang";
import { Select } from "../../ui/Select";
import { useCrystal } from "../crystals/choice";
import { useDebounced, useSuggest } from "../write/Suggest";
import { knownSpelling, knownTag, useTagPool } from "../write/tagPool";
import { kindChoice, kindCode } from "./kindChoice";
import "../palette/palette.css";
import { useKindVocab } from "../crystals/kindVocab";
import { STATUSES, type Status } from "./useFilterOptions";

/** Whose records, when only some authors are listed («Все» of the library and Catalyst's node are no filter). */
export const oneAuthor = (f: RecordFilter) => {
  const author = authorOf(writersOf(f.author));
  return author === "all" ? undefined : author;
};

export const hasFilter = (f: RecordFilter) =>
  !!(f.tag?.length || f.kind?.length || f.status?.length || f.about || oneAuthor(f));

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

function ObjectFilter({ value, onChange }: { value?: string; onChange: (v?: string) => void }) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState("");
  const query = useDebounced(text);
  const hits = useQuery({ ...q.pick("atom", query), enabled: !value });
  const chosen = useQuery({ ...q.record(value ?? ""), enabled: !!value });
  if (value) {
    const label =
      pickText((chosen.data?.payload as { label?: never } | undefined)?.label, i18n.language) || value;
    return (
      <span className="pill obj" title={label}>
        <span className="pill__t">{label}</span>
        <button
          type="button"
          aria-label={t("edit.remove", { what: label })}
          onClick={() => onChange(undefined)}
        >
          <Icon name="cross" size={12} />
        </button>
      </span>
    );
  }
  const found = hits.data?.items ?? [];
  const same = twins(found.map((h) => h.label ?? h.ref));
  const items = found.map((h) => {
    const label = h.label ?? h.ref;
    return { ref: h.ref, label, line: same.has(label) };
  });
  return (
    <ComboBox
      aria-label={t("filters.object")}
      inputValue={text}
      onInputChange={setText}
      items={items}
      menuTrigger="focus"
      allowsEmptyCollection
      onSelectionChange={(k) => {
        if (k == null) return;
        onChange(String(k));
        setText("");
      }}
      className="refs__box"
    >
      <Input className="fld fld--inline" placeholder={t("filters.object_ph")} />
      <Popover className="palette" placement="bottom start">
        <ListBox className="palette__list">
          {(h: (typeof items)[number]) => (
            <ListBoxItem id={h.ref} textValue={h.label} className="palette__opt">
              <span className="palette__label">{h.label}</span>
              {h.line && <FirstLine recordRef={h.ref} />}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}

/** The chosen object as a chip beside the filter pill: its label, read like ObjectFilter's. */
function ObjectChip({ value, onRemove }: { value: string; onRemove: () => void }) {
  const { i18n } = useTranslation();
  const chosen = useQuery(q.record(value));
  const label =
    pickText((chosen.data?.payload as { label?: never } | undefined)?.label, i18n.language) || value;
  return <FilterChip onRemove={onRemove}>{label}</FilterChip>;
}

/** Фильтры складываются (И): the crystal, one «Фильтры» pill with tag, kind, status and object inside, then every
 * chosen filter as a chip with a cross. */
export function RecordFilters({
  value,
  onChange,
  lead,
}: {
  value: RecordFilter;
  onChange: (f: RecordFilter) => void;
  /** A control before the filters (the crystal switcher). */
  lead?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const kinds = useKindVocab(value.crystal ?? null);
  const set = (patch: Partial<RecordFilter>) => onChange({ ...value, ...patch });
  const kind = kindCode(kinds.data, value.kind?.[0] ?? "");
  const status = value.status?.[0] ?? "";
  const tags = value.tag ?? [];
  const versions = value.versions ?? "";
  const writers = writersOf(oneAuthor(value));
  const without = (writer: Writer) => {
    const rest = authorOf(writers.filter((w) => w !== writer));
    set({ author: rest === "all" ? undefined : treeAuthor(rest) });
  };
  // the filter «Версии» belongs to one cloud crystal: offered only while a cloud crystal is chosen, and dropped
  // when the person switches to a personal crystal or to all of them (the service needs the cloud crystal)
  const chosen = useCrystal().id;
  const cloud = useQuery({
    ...q.crystals(),
    select: (c) => (chosen ? !!c.crystals.find((x) => x.id === chosen)?.remote : false),
  });
  const withVersions = !!cloud.data;
  useEffect(() => {
    if (versions && cloud.isSuccess && !cloud.data) onChange({ ...value, versions: undefined });
  }, [versions, cloud.isSuccess, cloud.data, onChange, value]);
  const count = tags.length + (kind ? 1 : 0) + (status ? 1 : 0) + (value.about ? 1 : 0) + (versions ? 1 : 0);
  return (
    // biome-ignore lint/a11y/useSemanticElements: строка фильтров списка, не поля формы
    <div className="filters recfilters" role="group" aria-label={t("filters.title")}>
      {lead}
      <FilterPill count={count} onReset={() => onChange({})}>
        {/* the service lists the records of a versions row on their own: other filters are not offered with it */}
        {!versions && (
          <>
            <FilterRow label={t("filters.tag")}>
              <TagFilter value={tags} onChange={(tag) => set({ tag })} chips={false} />
            </FilterRow>
            <FilterRow label={t("filters.kind")}>
              <Select label={t("filters.kind")} value={kind} onChange={(v) => set({ kind: v ? [v] : [] })}>
                <option value="">{t("filters.kind_any")}</option>
                <optgroup label={t("filters.kinds")}>
                  {kinds.data?.map((k) => (
                    <option key={k.code} value={k.code}>
                      {kindChoice(kinds.data, k.code, i18n.language)}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </FilterRow>
            <FilterRow label={t("filters.status")}>
              <Select
                label={t("filters.status")}
                value={status}
                onChange={(v) => set({ status: v ? [v as Status] : [] })}
              >
                <option value="">{t("filters.status_any")}</option>
                {STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {t(`status.${st}`)}
                  </option>
                ))}
              </Select>
            </FilterRow>
            <FilterRow label={t("filters.object")}>
              <ObjectFilter value={value.about} onChange={(about) => set({ about })} />
            </FilterRow>
          </>
        )}
        {withVersions && (
          <FilterRow label={t("version.filter")}>
            <Select
              label={t("version.filter")}
              value={versions}
              onChange={(v) =>
                onChange(v ? { versions: v as VersionsRow } : { ...value, versions: undefined })
              }
            >
              <option value="">{t("version.filter_any")}</option>
              {VERSIONS_ROWS.map((row) => (
                <option key={row} value={row}>
                  {t(`version.row.${row}`)}
                </option>
              ))}
            </Select>
          </FilterRow>
        )}
      </FilterPill>
      {/* chosen in the library, not in the panel: the list says whose records it holds */}
      {writers.map((writer) => (
        <FilterChip key={writer} onRemove={() => without(writer)}>
          {t(`search.scope_${writer}`)}
        </FilterChip>
      ))}
      {tags.map((tag) => (
        <FilterChip key={`t:${tag}`} onRemove={() => set({ tag: tags.filter((x) => x !== tag) })}>
          {`#${tag}`}
        </FilterChip>
      ))}
      {kind && (
        <FilterChip onRemove={() => set({ kind: [] })}>
          {kindChoice(kinds.data, kind, i18n.language)}
        </FilterChip>
      )}
      {status && <FilterChip onRemove={() => set({ status: [] })}>{t(`status.${status}`)}</FilterChip>}
      {versions && (
        <FilterChip onRemove={() => set({ versions: undefined })}>{t(`version.row.${versions}`)}</FilterChip>
      )}
      {value.about && <ObjectChip value={value.about} onRemove={() => set({ about: undefined })} />}
    </div>
  );
}
