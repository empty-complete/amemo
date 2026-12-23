import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { Fold } from "../../ui/Fold";
import { Select } from "../../ui/Select";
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
    <section className="team-form">
      <div className="team-field">
        <span>{t("teamBuilder.style")}</span>
        <Select
          label={t("teamBuilder.style")}
          value={chosen.id}
          onChange={(value) => {
            setId(value);
            setPatch({});
            setCopy(false);
          }}
        >
          {team.styles.map((s) => (
            <option key={s.id} value={s.id}>
              {s.builtin ? t(`teamBuilder.${s.id}`) : s.id}
            </option>
          ))}
        </Select>
      </div>
      <p className="muted">{t(`teamBuilder.example_${chosen.focus}`)}</p>
      <div className="team-field">
        <span>{t("teamBuilder.language")}</span>
        <Select
          label={t("teamBuilder.language")}
          value={language}
          onChange={(value) => setLanguage(value as typeof language)}
        >
          {["system", "en", "ru"].map((v) => (
            <option key={v} value={v}>
              {t(`teamBuilder.${v}`)}
            </option>
          ))}
        </Select>
      </div>
      <div className="cat-finding__buttons">
        <Button size="sm" onPress={() => review({ action: "select", data: { style: chosen.id, language } })}>
          {t("teamBuilder.select")}
        </Button>
      </div>
      <Fold summary={t("teamBuilder.customize")} level={4}>
        <div className="team-form">
          {Object.entries(fields).map(([field, values]) => (
            <div className="team-field" key={field}>
              <span>{t(`teamBuilder.${field}`)}</span>
              <Select
                label={t(`teamBuilder.${field}`)}
                value={patch[field] ?? chosen[field as keyof typeof fields]}
                onChange={(value) => setPatch({ ...patch, [field]: value })}
              >
                {values.map((v) => (
                  <option key={v} value={v}>
                    {t(`teamBuilder.${v}`)}
                  </option>
                ))}
              </Select>
            </div>
          ))}
          {!chosen.builtin && (
            <Check checked={copy} onChange={setCopy}>
              {t("teamBuilder.copy")}
            </Check>
          )}
          <div className="cat-finding__buttons">
            <Button
              size="sm"
              variant="outline"
              onPress={() => review({ action: "style", data: { base: chosen.id, patch, copy } })}
            >
              {t("teamBuilder.preview")}
            </Button>
          </div>
        </div>
      </Fold>
    </section>
  );
}
