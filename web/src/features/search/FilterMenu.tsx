// «Фильтры» over the results, the same choice as in the search window: the five kinds, then the values of one
// with ticks. It stays open while one ticks; ← or the first row goes back, Esc closes.
import { useState } from "react";
import { Button, Dialog, DialogTrigger, ListBox, ListBoxItem, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { filterLabel } from "../../ui/FilterPill";
import { Icon } from "../../ui/icons";
import { type Chip, chipId, FILTERS, type FilterOf, holds, withChip, without } from "../find/chips";
import type { Options } from "../find/options";
import "../palette/palette.css";
import "./search.css";

/** As many values stand there at once; the letters of the search window find the rest. */
const VALUES = 200;

export function FilterMenu({
  open,
  onOpenChange,
  options,
  chips,
  onChange,
  onClear,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: Options;
  chips: readonly Chip[];
  onChange: (chips: readonly Chip[]) => void;
  /** «Сбросить фильтры»: also what only an address can ask for. */
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const [of, look] = useState<FilterOf | null>(null);
  const show = (next: boolean) => {
    if (next) look(null);
    onOpenChange(next);
  };
  return (
    <DialogTrigger isOpen={open} onOpenChange={show}>
      <Button className="crysel__btn uifilter__btn" aria-label={t("filters.title")}>
        <Icon name="funnel" size={14} />
        <span>{t("filters.title")}</span>
      </Button>
      <Popover className="palette sres__menu" placement="bottom end" offset={4}>
        <Dialog className="sres__dialog" aria-label={t("filters.title")}>
          {of ? (
            // biome-ignore lint/a11y/noStaticElementInteractions: ← comes up from the rows
            <div
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") look(null);
              }}
            >
              <Button
                className="sres__back"
                aria-label={`${t("find.back")}: ${t(`find.by.${of}`)}`}
                onPress={() => look(null)}
              >
                <Icon name="back" />
                {t(`find.by.${of}`)}
              </Button>
              <ListBox
                key={of}
                className="palette__list"
                aria-label={t(`find.by.${of}`)}
                autoFocus="first"
                onAction={(id) => {
                  const chip = options[of].find((o) => chipId(o.chip) === id)?.chip;
                  if (chip) onChange(holds(chips, chip) ? without(chips, chip) : withChip(chips, chip));
                }}
              >
                {options[of].slice(0, VALUES).map(({ chip, name }) => {
                  const on = holds(chips, chip);
                  return (
                    <ListBoxItem
                      key={chipId(chip)}
                      id={chipId(chip)}
                      className="palette__opt"
                      textValue={name}
                      aria-label={on ? `${name}, ${t("find.on")}` : name}
                    >
                      <span className="palette__label">
                        {of === "author" ? filterLabel(name, chip.value) : name}
                      </span>
                      {on && <Icon name="tick" />}
                    </ListBoxItem>
                  );
                })}
              </ListBox>
            </div>
          ) : (
            <ListBox
              key="kinds"
              className="palette__list"
              aria-label={t("filters.title")}
              autoFocus="first"
              onAction={(id) => {
                const kind = FILTERS.find((x) => x === id);
                if (kind) return look(kind);
                onClear();
                show(false);
              }}
            >
              {FILTERS.map((x) => (
                <ListBoxItem key={x} id={x} className="palette__opt" textValue={t(`find.by.${x}`)}>
                  <span className="palette__label">{t(`find.by.${x}`)}</span>
                  <Icon name="chev" />
                </ListBoxItem>
              ))}
              {chips.length > 1 && (
                <ListBoxItem id="clear" className="palette__opt sres__clear" textValue={t("filters.clear")}>
                  <span className="palette__label">{t("filters.clear")}</span>
                </ListBoxItem>
              )}
            </ListBox>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
