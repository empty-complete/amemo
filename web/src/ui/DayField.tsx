import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { dayOf, isDay, typedDay } from "./day";
import { InfoTip } from "./InfoTip";
import "./ui.css";

/** A day, typed in the order of the language of the program, not of the browser. An empty one says what it is for. What
 * is no day stays as it was typed, with a mark, and is given to the form so: nothing else goes in its place. */
export function DayField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const id = useId();
  // null: nobody types here now
  const [typed, setTyped] = useState<string | null>(null);
  const wrong = (typed === null && !!value && !isDay(value)) || undefined;
  return (
    <span className="dayfld" data-invalid={wrong}>
      <input
        className="fld"
        inputMode="numeric"
        aria-label={label}
        aria-invalid={wrong}
        aria-describedby={wrong && id}
        placeholder={typed === null ? hint : t("edit.day_form")}
        value={typed ?? typedDay(value, lang)}
        onFocus={() => setTyped(typedDay(value, lang))}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(dayOf(e.target.value, lang) ?? e.target.value.trim());
        }}
        onBlur={() => setTyped(null)}
      />
      {wrong && (
        <InfoTip id={id} tone="warning">
          {t("edit.day_wrong")}
        </InfoTip>
      )}
    </span>
  );
}
