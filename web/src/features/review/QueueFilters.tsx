// «Фильтры» of the review queue: one button beside the search, as on the map; the choices open in a panel under it,
// one row each (label on the left, the select on the right). The button shows how many choices are set, and the
// panel ends with «Сбросить фильтры» while any is.

import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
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
  const { t } = useTranslation();
  const set = choices.filter((c) => c.value !== "");
  return (
    <DialogTrigger>
      <Button className="crysel__btn rfilters__btn" data-active={set.length > 0 || undefined}>
        <Icon name="funnel" size={14} />
        {t("filters.title")}
        {set.length > 0 && <span className="rfilters__count">{set.length}</span>}
      </Button>
      <Popover className="crymenu rfilters__panel" placement="bottom end" offset={4}>
        <Dialog className="rfilters__dialog" aria-label={t("filters.title")}>
          {choices.map((c) => (
            <div key={c.key} className="rfilters__row">
              <span>{c.label}</span>
              <Select label={c.label} value={c.value} onChange={(v) => onChange(c.key, v)}>
                {c.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.text}
                  </option>
                ))}
              </Select>
            </div>
          ))}
          {set.length > 0 && (
            <button type="button" className="navlink rfilters__reset" onClick={onReset}>
              {t("filters.clear")}
            </button>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
