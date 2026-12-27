// Where a new note goes (Figma K-08): the chosen crystal beside the file button of the composer. The name is
// shown whole or not at all: where it does not fit beside the other controls of the row, only the crystal glyph
// stays, with the full sentence in its tooltip and accessible name.
import { useLayoutEffect, useRef, useState } from "react";
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import "./crystals.css";

/** The glyph alone: focusable so the tooltip opens from the keyboard too. */
export function TargetGlyph({ label }: { label: string }) {
  return (
    <Tip text={label} placement="top">
      <Focusable>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: focusable only to open the tooltip from the keyboard */}
        <span role="img" tabIndex={0} aria-label={label} className="crystal-target__glyph">
          <Icon name="crystal" size={14} />
        </span>
      </Focusable>
    </Tip>
  );
}

export function CrystalTarget({ name }: { name: string }) {
  const { t } = useTranslation();
  const label = t("crystals.target", { name });
  const self = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [compact, setCompact] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for another name
  useLayoutEffect(() => {
    const el = self.current;
    const label = measure.current;
    if (!el || !label || typeof ResizeObserver === "undefined") return;
    const check = () => setCompact(label.getBoundingClientRect().width > el.clientWidth + 0.5);
    const sizes = new ResizeObserver(check);
    sizes.observe(el);
    sizes.observe(label);
    check();
    return () => sizes.disconnect();
  }, [name]);
  return (
    <span ref={self} className="crystal-target" data-compact={compact || undefined}>
      <span ref={measure} className="crystal-target__measure" aria-hidden="true">
        <CrystalLabel name={name} />
      </span>
      {compact ? <TargetGlyph label={label} /> : <CrystalLabel name={name} title={label} />}
    </span>
  );
}
