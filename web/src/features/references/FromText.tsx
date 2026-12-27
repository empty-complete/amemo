// «Из текста» (literature 8.3 and 8.4, lit-24): the person pastes the text of an article; the list is then of the
// cards whose labels it cites, [@label] and \cite{label}, in the order of first use. A bare @name is not a label.
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export function FromText({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (text: string | null) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value ?? "");
  // the list follows the text after a short pause, not on every key
  useEffect(() => {
    if (value === null) return;
    const timer = setTimeout(() => onChange(draft), 500);
    return () => clearTimeout(timer);
  }, [draft, value, onChange]);
  if (value === null)
    return (
      <Button size="sm" variant="ghost" onPress={() => onChange("")}>
        {t("refs.do.from_text")}
      </Button>
    );
  return (
    <textarea
      className="fld refs__text-field"
      aria-label={t("refs.do.from_text")}
      placeholder={t("refs.paste")}
      value={draft}
      rows={4}
      // biome-ignore lint/a11y/noAutofocus: the field opens on a press of «Из текста»
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}
