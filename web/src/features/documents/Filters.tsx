// The filters and the search of «Документы» (lit-17a): «Все», «Черновики», «Не найдены», «С копией»,
// «С предложениями», «Без места», and «Поиск». One filter at a time; the search waits for a short pause in typing.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { type DocumentFilter, FILTERS } from "./useDocuments";

export function Filters({
  filter,
  onFilter,
  onSearch,
}: {
  filter: DocumentFilter;
  onFilter: (f: DocumentFilter) => void;
  onSearch: (q: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => onSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text, onSearch]);
  return (
    <div className="docs-filters">
      <fieldset className="docs-filters__set" aria-label={t("filters.title")}>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            className="docs-filter"
            aria-pressed={filter === f}
            onClick={() => onFilter(f)}
          >
            {t(`docs.filter.${f}`)}
          </button>
        ))}
      </fieldset>
      <label className="docs-search">
        <Icon name="search" size={14} />
        <input
          type="search"
          value={text}
          aria-label={t("docs.search")}
          placeholder={t("docs.search")}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
    </div>
  );
}
