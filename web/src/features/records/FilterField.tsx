import { useEffect, useRef } from "react";
import { ListBox, ListBoxItem } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { filterLabel } from "../../ui/FilterPill";
import { Icon } from "../../ui/icons";
import "./filterfield.css";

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
            <span className="palette__label">{filterLabel(o.text, o.id)}</span>
            <span>{o.count}</span>
            <span className="record-filter__check">{o.selected && <Icon name="tick" />}</span>
          </ListBoxItem>
        )}
      </ListBox>
    </>
  );
}
