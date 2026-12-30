import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import type { DocumentFilter } from "./useDocuments";

export function Filters({
  filter,
  counts,
  onFilter,
  words,
  onWords,
  onSearch,
}: {
  filter: DocumentFilter;
  counts: Partial<Record<DocumentFilter, number>>;
  onFilter: (f: DocumentFilter) => void;
  words: string;
  onWords: (text: string) => void;
  onSearch: (q: string) => void;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    const timer = setTimeout(() => onSearch(words.trim()), 250);
    return () => clearTimeout(timer);
  }, [words, onSearch]);
  const tabs: DocumentFilter[] = ["all"];
  if (counts.removed || filter === "removed") tabs.push("removed");
  if (!tabs.includes(filter)) tabs.push(filter);
  const label = (id: DocumentFilter) => [t(`docs.filter.${id}`), counts[id]].join(" ").trim();
  return (
    <div className="docs-filters">
      {tabs.length > 1 && (
        <>
          <fieldset className="docs-filters__set" aria-label={t("filters.title")}>
            {tabs.map((id) => (
              <button
                key={id}
                type="button"
                className="docs-filter"
                aria-pressed={id === filter}
                onClick={() => onFilter(id)}
              >
                {label(id)}
              </button>
            ))}
          </fieldset>
          <div className="docs-filters__small">
            <Select
              label={t("filters.title")}
              value={filter}
              onChange={(id) => onFilter(id as DocumentFilter)}
            >
              {tabs.map((id) => (
                <option key={id} value={id}>
                  {label(id)}
                </option>
              ))}
            </Select>
          </div>
        </>
      )}
      <span className="docs-filters__search">
        <Icon name="search" />
        <input
          className="fld docs-search"
          type="search"
          value={words}
          aria-label={t("docs.page.search")}
          placeholder={t("docs.page.search")}
          onChange={(e) => onWords(e.target.value)}
        />
      </span>
    </div>
  );
}
