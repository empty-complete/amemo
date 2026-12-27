import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Item, Row } from "../settings/Row";
import { errorCode, installSpeech, type SpeechSettings, setSpeech, speechSettings } from "./api";
import "./i18n/load";
import "./speech.css";

/** «Общие › Диктовка»: the language of speech and the list of models; what went wrong stands in the row of its model. */
export function SpeechSection() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const result = useQuery({
    ...speechSettings,
    refetchInterval: (query) => (query.state.data?.downloading ? 1200 : false),
  });
  const [custom, setCustom] = useState("");
  const update = (state: SpeechSettings) => {
    client.setQueryData(speechSettings.queryKey, state);
  };
  const save = useMutation({ mutationFn: setSpeech, onSuccess: update });
  const download = useMutation({ mutationFn: installSpeech, onSuccess: update });
  if (result.isPending) return <RegionState state="loading" />;
  if (!result.data)
    return (
      <RegionState
        state="error"
        message={t(`speech.errors.${errorCode(result.error)}`)}
        retry={() => void result.refetch()}
      />
    );
  const s = result.data;
  const working = save.isPending || download.isPending;
  const blocked = working || !!s.downloading || !s.runtime;
  /** the failure of one model: of its download, of its choice, or the one the service remembers */
  const failure = (id: string) => {
    if (s.downloading === id) return "";
    if (download.error && download.variables === id) return errorCode(download.error);
    if (save.error && save.variables?.model === id) return errorCode(save.error);
    return s.failure?.model === id ? s.failure.code : "";
  };
  const bad = (code: string) => (
    <span className="fielderr" role="alert">
      {t(`speech.errors.${code}`)}
    </span>
  );
  const listed = (id: string | null | undefined) => s.models.some((m) => m.id === id);
  // a model named by hand has no row until it is downloaded: its state stands by the field
  const named =
    download.variables && !listed(download.variables)
      ? download.variables
      : s.failure && !listed(s.failure.model)
        ? s.failure.model
        : "";
  const wrong = named ? failure(named) : "";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!blocked && custom.trim()) download.mutate(custom.trim());
  };
  return (
    <>
      <Group>
        <Row
          label={t("speech.language")}
          info={t("speech.privacy")}
          hint={save.error && save.variables?.language ? bad(errorCode(save.error)) : undefined}
        >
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
        </Row>
      </Group>
      <Group title={t("speech.models")}>
        {!s.runtime && (
          <p className="muted speech__line" role="status">
            {t("speech.errors.speech_runtime_missing")}
          </p>
        )}
        <ul className="setlist" aria-label={t("speech.models")}>
          {s.models.map((m) => {
            const code = failure(m.id);
            return (
              <Item
                key={m.id}
                name={m.label}
                state={
                  s.downloading === m.id ? (
                    <span role="status">{t("speech.downloading")}</span>
                  ) : code ? (
                    bad(code)
                  ) : (
                    m.size_mb && t("speech.megabytes", { size: m.size_mb })
                  )
                }
                action={
                  s.model === m.id ? (
                    t("speech.active")
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      isPending={
                        s.downloading === m.id ||
                        (download.isPending && download.variables === m.id) ||
                        (save.isPending && save.variables?.model === m.id)
                      }
                      isDisabled={m.installed ? working : blocked}
                      onPress={() => (m.installed ? save.mutate({ model: m.id }) : download.mutate(m.id))}
                    >
                      {t(m.installed ? "speech.use" : code ? "speech.again" : "speech.download")}
                    </Button>
                  )
                }
              />
            );
          })}
        </ul>
        <Fold className="setblock" level={4} summary={t("speech.custom")}>
          <form onSubmit={submit}>
            <Row label={t("speech.repository")} long hint={wrong ? bad(wrong) : undefined}>
              <input
                className="fld"
                aria-label={t("speech.repository")}
                value={custom}
                spellCheck={false}
                autoCapitalize="none"
                placeholder="Systran/faster-whisper-medium"
                onChange={(event) => setCustom(event.target.value)}
              />
              <Button type="submit" size="sm" variant="outline" isDisabled={blocked || !custom.trim()}>
                {t("speech.download")}
              </Button>
            </Row>
          </form>
        </Fold>
        {s.downloading && !listed(s.downloading) && (
          <p className="muted speech__line" role="status">
            {s.downloading} · {t("speech.downloading")}
          </p>
        )}
      </Group>
    </>
  );
}
