import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Fold } from "../../ui/Fold";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Item, Row } from "../settings/Row";
import {
  installSpeech,
  refusalWords,
  type SpeechSettings,
  setSpeech,
  speechSettings,
  speechWords,
} from "./api";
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
      <RegionState state="error" message={refusalWords(result.error)} retry={() => void result.refetch()} />
    );
  const s = result.data;
  const working = save.isPending || download.isPending;
  const blocked = working || !!s.downloading || !s.runtime;
  /** the failure of one model in words: of its download, of its choice, or the one the service remembers */
  const failure = (id: string) => {
    if (s.downloading === id) return "";
    if (download.error && download.variables === id) return refusalWords(download.error);
    if (save.error && save.variables?.model === id) return refusalWords(save.error);
    return s.failure?.model === id ? speechWords(s.failure.code, s.failure) : "";
  };
  const bad = (words: string) => (
    <span className="fielderr" role="alert">
      {words}
    </span>
  );
  // a model named by hand gets its row when it downloads or has failed: for a person who comes back the fold with
  // the field is closed
  const named = [s.download, s.failure].find((one) => one && !s.models.some((m) => m.id === one.model));
  const models = named
    ? [...s.models, { id: named.model, label: named.label, installed: false, size_mb: 0 }]
    : s.models;
  // a name the service did not take has no row: the field says why
  const refused =
    download.error && !models.some((m) => m.id === download.variables) ? refusalWords(download.error) : "";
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
          hint={save.error && save.variables?.language ? bad(refusalWords(save.error)) : undefined}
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
          {models.map((m) => {
            const words = failure(m.id);
            return (
              <Item
                key={m.id}
                name={m.label}
                state={
                  s.downloading === m.id ? (
                    <span role="status">{t("speech.downloading")}</span>
                  ) : words ? (
                    bad(words)
                  ) : m.size_mb ? (
                    t("speech.megabytes", { size: m.size_mb })
                  ) : undefined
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
                      {t(m.installed ? "speech.use" : words ? "speech.again" : "speech.download")}
                    </Button>
                  )
                }
              />
            );
          })}
        </ul>
        <Fold className="setblock" level={4} summary={t("speech.custom")}>
          <form onSubmit={submit}>
            <Row label={t("speech.repository")} long hint={refused ? bad(refused) : undefined}>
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
      </Group>
    </>
  );
}
