// «Вставить текст статьи» (literature 8.3 and 8.4, lit-24): the person pastes the text of an article; the list is
// then of the cards whose labels it cites, [@label] and \cite{label}, in the order of first use. A bare @name is not
// a label.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function FromText({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const field = useRef<HTMLTextAreaElement>(null);
  // the menu it is opened from keeps the window inert until it closes: the cursor comes a frame later
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  // the list follows the text after a short pause, not on every key
  useEffect(() => {
    const timer = setTimeout(() => onChange(draft), 500);
    return () => clearTimeout(timer);
  }, [draft, onChange]);
  return (
    <textarea
      ref={field}
      className="fld refs__text-field"
      aria-label={t("refs.from_text")}
      placeholder={t("refs.paste")}
      value={draft}
      rows={4}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}
