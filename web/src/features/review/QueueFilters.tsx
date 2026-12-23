// «Фильтры» of the review queue: the app's filter pill beside the search (ui/FilterPill.tsx); one row per choice.
import { FilterPill, FilterRow } from "../../ui/FilterPill";
import { Select } from "../../ui/Select";

export type FilterChoice = {
  key: string;
  label: string;
  value: string;
  options: { value: string; text: string }[];
};

export function QueueFilters({
  choices,
  onChange,
  onReset,
}: {
  choices: FilterChoice[];
  onChange: (key: string, value: string) => void;
  onReset: () => void;
}) {
  return (
    <FilterPill count={choices.filter((c) => c.value !== "").length} onReset={onReset} placement="bottom end">
      {choices.map((c) => (
        <FilterRow key={c.key} label={c.label}>
          <Select label={c.label} value={c.value} onChange={(v) => onChange(c.key, v)}>
            {c.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.text}
              </option>
            ))}
          </Select>
        </FilterRow>
      ))}
    </FilterPill>
  );
}
