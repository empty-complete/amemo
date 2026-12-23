import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { InfoTip } from "../../ui/InfoTip";
import { errorCode, installSpeech, type SpeechSettings, setSpeech, speechSettings } from "./api";
import "./speech.css";
import { Select } from "../../ui/Select";

export function SpeechSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const result = useQuery({
    ...speechSettings,
    refetchInterval: (query) => (query.state.data?.downloading ? 1200 : false),
  });
  const [custom, setCustom] = useState("");
  const languageId = useId();
  const update = (state: SpeechSettings) => {
    client.setQueryData(speechSettings.queryKey, state);
  };
  const save = useMutation({ mutationFn: setSpeech, onSuccess: update });
  const download = useMutation({ mutationFn: installSpeech, onSuccess: update });
  if (result.isPending) return <p role="status">{t("speech.loading")}</p>;
  if (!result.data) return <p role="status">{t(`speech.errors.${errorCode(result.error)}`)}</p>;
  const s = result.data;
  const error = save.error || download.error;
  const working = save.isPending || download.isPending;
  const blocked = working || !!s.downloading || !s.runtime;
  return (
    <div className="speech-settings">
      <div className="speech-settings__language">
        <span className="speech-settings__name">
          <span id={languageId}>{t("speech.language")}</span>
          <InfoTip>{t("speech.privacy")}</InfoTip>
        </span>
        <Select
          label={t("speech.language")}
          value={s.language}
          disabled={working}
          onChange={(v) => save.mutate({ language: v as SpeechSettings["language"] })}
        >
          <option value="auto">{t("speech.auto")}</option>
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </Select>
      </div>
      {!s.runtime && <p role="status">{t("speech.errors.speech_runtime_missing")}</p>}
      <ul className="speech-settings__models">
        {s.models.map((m) => (
          <li key={m.id}>
            <span>
              {m.label}
              {m.size_mb && <small className="muted">{t("speech.megabytes", { size: m.size_mb })}</small>}
            </span>
            {s.model === m.id ? (
              <span className="muted">{t("speech.active")}</span>
            ) : m.installed ? (
              <button
                type="button"
                className="pillbtn"
                disabled={working}
                onClick={() => save.mutate({ model: m.id })}
              >
                {t("speech.use")}
              </button>
            ) : (
              <button
                type="button"
                className="pillbtn"
                disabled={blocked}
                onClick={() => download.mutate(m.id)}
              >
                {t("speech.download")}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="speech-settings__custom"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && custom.trim()) download.mutate(custom.trim());
        }}
      >
        <label>
          {t("speech.custom")}
          <input
            className="fld"
            value={custom}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="Systran/faster-whisper-medium"
            onChange={(event) => setCustom(event.target.value)}
          />
        </label>
        <button className="pillbtn" type="submit" disabled={blocked || !custom.trim()}>
          {t("speech.download")}
        </button>
      </form>
      <div role="status" aria-live="polite">
        {s.downloading
          ? t("speech.downloading", { model: s.downloading })
          : error
            ? t(`speech.errors.${errorCode(error)}`)
            : s.failure
              ? `${s.failure.model} · ${t(`speech.errors.${s.failure.code}`)}`
              : null}
      </div>
    </div>
  );
}
