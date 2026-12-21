import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EditorProps } from "./teamTypes";

const fields = {
  initiative: ["low", "medium", "high"],
  tone: ["friendly", "curious", "reflective", "precise", "practical"],
  detail: ["brief", "balanced", "detailed"],
  focus: ["assistance", "questions", "alternatives", "sources", "structure"],
} as const;

export function StylePicker({ team, review, initial }: EditorProps & { initial?: string }) {
  const { t } = useTranslation();
  const [id, setId] = useState(initial || team.style);
  const [language, setLanguage] = useState(team.language);
  const [patch, setPatch] = useState<Record<string, string>>({});
  const [copy, setCopy] = useState(false);
  const chosen = team.styles.find((s) => s.id === id) || team.styles[0];
  if (!chosen) return null;
  return (
    <section>
      <label>
        {t("teamBuilder.style")}{" "}
        <select
          value={chosen.id}
          onChange={(e) => {
            setId(e.target.value);
            setPatch({});
            setCopy(false);
          }}
        >
          {team.styles.map((s) => (
            <option key={s.id} value={s.id}>
              {s.builtin ? t(`teamBuilder.${s.id}`) : s.id}
            </option>
          ))}
        </select>
      </label>
      <p>{t(`teamBuilder.example_${chosen.focus}`)}</p>
      <label>
        {t("teamBuilder.language")}{" "}
        <select value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
          {["system", "en", "ru"].map((v) => (
            <option key={v} value={v}>
              {t(`teamBuilder.${v}`)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={() => review({ action: "select", data: { style: chosen.id, language } })}
      >
        {t("teamBuilder.select")}
      </button>
      <details>
        <summary>{t("teamBuilder.customize")}</summary>
        {Object.entries(fields).map(([field, values]) => (
          <label key={field}>
            {t(`teamBuilder.${field}`)}{" "}
            <select
              value={patch[field] ?? chosen[field as keyof typeof fields]}
              onChange={(e) => setPatch({ ...patch, [field]: e.target.value })}
            >
              {values.map((v) => (
                <option key={v} value={v}>
                  {t(`teamBuilder.${v}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {!chosen.builtin && (
          <label>
            <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
            {t("teamBuilder.copy")}
          </label>
        )}
        <button
          type="button"
          onClick={() => review({ action: "style", data: { base: chosen.id, patch, copy } })}
        >
          {t("teamBuilder.preview")}
        </button>
      </details>
    </section>
  );
}
