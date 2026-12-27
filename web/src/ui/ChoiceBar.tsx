// The bar of a choice: how many rows are chosen, what can be done with them, each deed by its name, and ✕. On a phone
// it is one row at the bottom of the screen; the deeds that do not fit into it stand under «Ещё».
import { Button, Dropdown, Label } from "@heroui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./IconButton";
import { Icon } from "./icons";
import "./ui.css";

export type Deed = { id: string; label: string; run: () => void; disabled?: boolean; overflow?: boolean };

export function ChoiceBar({
  label,
  count,
  deeds,
  onClear,
  more = [],
  prompt,
}: {
  /** The accessible name of the bar: what is chosen. */
  label: string;
  count: number;
  /** The first ones keep their place longest when the bar is narrow. */
  deeds: readonly Deed[];
  onClear?: () => void;
  more?: readonly Deed[];
  prompt?: string;
}) {
  const { t } = useTranslation();
  const row = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(deeds.length);
  // a deed that does not fit wraps to the second line; it is not drawn there, but it can still be measured
  useLayoutEffect(() => {
    const box = row.current;
    if (!box) return;
    const measure = () => {
      const all = [...box.children] as HTMLElement[];
      const cut = all.findIndex((x) => x.offsetTop > (all[0]?.offsetTop ?? 0));
      const phone = box.closest(".record-list")?.clientWidth;
      const compact = all.findIndex((x) => x.hasAttribute("data-overflow"));
      const limit = phone && phone < 640 && compact >= 0 ? compact : all.length;
      setFit(cut < 0 ? limit : Math.min(limit, cut));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    return () => seen.disconnect();
  });
  const rest = [...deeds.slice(fit), ...more];
  return (
    <div className="choicebar" data-inline={!onClear || undefined} role="toolbar" aria-label={label}>
      <span className="choicebar__n" aria-live="polite">
        {!count && prompt ? prompt : t("select.count", { count })}
      </span>
      <div ref={row} className="choicebar__deeds">
        {deeds.map((d, i) => (
          <Button
            key={d.id}
            size="sm"
            variant="secondary"
            className={i < fit ? undefined : "choicebar__cut"}
            data-overflow={d.overflow || undefined}
            isDisabled={d.disabled}
            onPress={d.run}
          >
            {d.label}
          </Button>
        ))}
      </div>
      {rest.length > 0 && (
        <Dropdown>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t("record.more")}
            isDisabled={rest.every((d) => d.disabled)}
          >
            <Icon name="more" />
          </Button>
          <Dropdown.Popover>
            <Dropdown.Menu
              disabledKeys={rest.filter((d) => d.disabled).map((d) => d.id)}
              onAction={(id) => rest.find((d) => d.id === id)?.run()}
            >
              {rest.map((d) => (
                <Dropdown.Item key={d.id} id={d.id} textValue={d.label}>
                  <Label>{d.label}</Label>
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      )}
      {onClear && <IconButton icon="cross" label={t("select.clear")} onPress={onClear} />}
    </div>
  );
}
