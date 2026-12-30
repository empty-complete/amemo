import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { i18n } from "../../app/i18n";
import { InfoTip } from "../../ui/InfoTip";
import { Window, WindowFoot } from "../../ui/Window";
import { announce } from "../settings/Message";
import { Fault, Row, Waiting } from "../settings/Row";
import {
  cancelSpeech,
  checkSpeech,
  errorCode,
  installSpeech,
  modelSize,
  refusalWords,
  type SpeechModelFacts,
  type SpeechSettings,
  setSpeech,
  speechWords,
} from "./api";

export function Progress({ job }: { job: NonNullable<SpeechSettings["download"]> }) {
  const { t, i18n } = useTranslation();
  if (job.phase === "testing") return <Waiting>{t("speech.testing")}</Waiting>;
  if (!job.total) return <Waiting>{t("speech.downloading")}</Waiting>;
  const mb = (n: number) => Math.round(n / 1e6).toLocaleString(i18n.language);
  const words = t("speech.progress", { done: mb(job.bytes), total: mb(job.total) });
  return (
    <span className="speech-progress" role="status">
      <progress aria-label={words} max={job.total} value={job.bytes} />
      {words}
    </span>
  );
}

function Facts({ facts }: { facts: SpeechModelFacts }) {
  const { t, i18n } = useTranslation();
  const size = (n: number) => modelSize(n, i18n.language);
  return (
    <div className="speech-facts" role="status">
      <strong>{facts.label}</strong>
      <span>
        {size(facts.bytes)}
        {facts.license && ` · ${facts.license}`}
        {facts.russian && ` · ${t("speech.russian")}`} · {t("speech.free", { size: size(facts.free) })}
      </span>
      {!facts.russian && (
        <span>
          {t("speech.unknown")}
          <InfoTip tone="warning">{t("speech.unknown_hint")}</InfoTip>
        </span>
      )}
      {!facts.license && (
        <span>
          {t("speech.licence")}
          <InfoTip tone="warning">{t("speech.licence_hint")}</InfoTip>
        </span>
      )}
    </div>
  );
}

function problem(error: unknown) {
  switch (errorCode(error)) {
    case "speech_model_id":
      return i18n.t("speech.bad_link");
    case "speech_model_ggml":
    case "speech_model_original":
      return i18n.t("speech.format");
    case "speech_model_none":
      return i18n.t("speech.none");
    case "speech_model_english":
      return i18n.t("speech.english");
    case "speech_model_closed":
      return i18n.t("speech.closed");
    case "speech_model_file":
      if (error instanceof ApiError && typeof error.extra.file === "string")
        return i18n.t("speech.missing", { file: error.extra.file });
      break;
    case "speech_no_space":
      if (error instanceof ApiError && typeof error.extra.needed === "number")
        return i18n.t("speech.space", { size: modelSize(error.extra.needed, i18n.language) });
  }
  return refusalWords(error);
}

export function ModelWindow({
  state,
  update,
  close,
}: {
  state: SpeechSettings;
  update: (next: SpeechSettings) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [link, setLink] = useState("");
  const [guard, setGuard] = useState(false);
  const check = useMutation({ mutationFn: checkSpeech });
  const start = useMutation({ mutationFn: installSpeech, onSuccess: update });
  const choose = useMutation({
    mutationFn: setSpeech,
    onSuccess: (next) => {
      update(next);
      close();
    },
  });
  const stop = useMutation({
    mutationFn: cancelSpeech,
    onSuccess: (next) => {
      update(next);
      setGuard(false);
      start.reset();
      announce({ text: t("speech.stopped") });
    },
  });
  const facts = check.data;
  const job = start.data && facts && state.download?.model === facts.id ? state.download : null;
  const ready = start.data && facts && state.models.some((m) => m.id === facts.id && m.installed);
  const failure = start.data && facts && state.failure?.model === facts.id ? state.failure : null;
  const error = check.error ?? start.error ?? stop.error ?? choose.error;
  const words = error ? problem(error) : failure && speechWords(failure.code, failure);
  const busy = start.isPending || stop.isPending || choose.isPending;
  const locked = busy || check.isPending;
  const loading = job && job.phase !== "testing";
  const leave = () => {
    if (guard) setGuard(false);
    else if (loading) setGuard(true);
    else close();
  };
  useEffect(() => {
    if (words) field.current?.focus();
  }, [words]);

  return (
    <Window title={t("speech.custom")} onOpenChange={leave} busy={busy}>
      {ready && facts ? (
        <div className="speech-facts" role="status">
          <strong>{t("speech.ready", { name: facts.label })}</strong>
          <span>{t("speech.speak")}</span>
        </div>
      ) : job ? (
        <div className="speech-facts">
          {loading && <strong>{job.label}</strong>}
          <Progress job={job} />
        </div>
      ) : (
        <>
          <Row label={t("speech.link")} info={t("speech.link_hint")}>
            <input
              ref={field}
              className="fld"
              aria-label={t("speech.link")}
              aria-invalid={!!words}
              aria-describedby={words ? id : undefined}
              value={link}
              spellCheck={false}
              autoCapitalize="none"
              placeholder={t("speech.source")}
              readOnly={locked}
              onChange={(event) => {
                setLink(event.target.value);
                check.reset();
                start.reset();
                choose.reset();
                setGuard(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && link.trim() && !locked) {
                  event.preventDefault();
                  if (!facts) check.mutate(link.trim());
                }
              }}
            />
          </Row>
          {facts && !words && <Facts facts={facts} />}
        </>
      )}
      {words && (
        <Fault role="alert">
          <span id={id}>{words}</span>
        </Fault>
      )}
      {check.isPending && <Waiting>{t("speech.testing")}</Waiting>}
      {guard && loading && <p role="alert">{t("speech.guard")}</p>}
      <WindowFoot>
        {!ready && !job && (
          <Button variant="ghost" onPress={close} isDisabled={busy}>
            {t("speech.cancel_button")}
          </Button>
        )}
        {guard && loading ? (
          <>
            <Button variant="outline" autoFocus isDisabled={busy} onPress={() => setGuard(false)}>
              {t("speech.back")}
            </Button>
            <Button variant="danger" isPending={stop.isPending} onPress={() => stop.mutate()}>
              {t("speech.stop")}
            </Button>
          </>
        ) : loading ? (
          <Button variant="outline" isPending={stop.isPending} onPress={() => stop.mutate()}>
            {t("speech.stop")}
          </Button>
        ) : job || check.isPending ? null : facts && (ready || facts.installed) ? (
          <>
            {ready && state.model !== facts.id && (
              <Button variant="ghost" onPress={close} isDisabled={busy}>
                {t("speech.keep")}
              </Button>
            )}
            <Button
              isPending={choose.isPending}
              onPress={() => (state.model === facts.id ? close() : choose.mutate({ model: facts.id }))}
            >
              {t(state.model === facts.id ? "speech.close" : "speech.choose")}
            </Button>
          </>
        ) : facts ? (
          <Button isPending={start.isPending} onPress={() => start.mutate(facts.link)}>
            {t("speech.download")}
          </Button>
        ) : (
          <Button isDisabled={!link.trim()} onPress={() => check.mutate(link.trim())}>
            {t("speech.check")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
}
