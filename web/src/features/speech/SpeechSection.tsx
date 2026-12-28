import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "../../app/i18n";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { announce } from "../settings/Message";
import { PageHead } from "../settings/PageHead";
import { Gray, GrayRows, Group, Item, Row } from "../settings/Row";
import {
  cancelSpeech,
  installSpeech,
  modelSize,
  refusalWords,
  removeSpeech,
  type SpeechSettings,
  setSpeech,
  speechSettings,
  speechWords,
} from "./api";
import { ModelWindow, Progress } from "./ModelWindow";
import "./i18n/load";
import "./speech.css";

type Model = SpeechSettings["models"][number];
const nameOf = (m: Model) => (m.name ? i18n.t(`speech.${m.name}`) : m.label);
const sizeOf = (m: Model) => modelSize(m.size_mb * 1e6, i18n.language);
const failed = (error: unknown) => announce({ text: refusalWords(error), error: true });

export function speechSummary(s: SpeechSettings) {
  const chosen = s.models.find((m) => m.id === s.model && m.installed);
  if (!chosen) return i18n.t("speech.not_set");
  const language = s.language === "auto" ? i18n.t("speech.auto") : i18n.t(`lang.${s.language}`);
  return `${language}, ${nameOf(chosen)}`;
}

function useUpdate() {
  const client = useQueryClient();
  return (state: SpeechSettings) => {
    void client.cancelQueries({ queryKey: speechSettings.queryKey });
    client.setQueryData(speechSettings.queryKey, state);
  };
}

export function SpeechLanguage({ way }: { way?: string }) {
  const { t } = useTranslation();
  const result = useQuery(speechSettings);
  const save = useMutation({ mutationFn: setSpeech, onSuccess: useUpdate() });
  const name = t("speech.language");
  const fault = save.error ? refusalWords(save.error) : !result.data && result.isError && t("speech.failed");
  const control = result.data ? (
    <Select
      label={name}
      value={result.data.language}
      disabled={save.isPending}
      onChange={(v) => save.mutate({ language: v as SpeechSettings["language"] })}
    >
      <option value="auto">{t("speech.auto")}</option>
      <option value="ru">Русский</option>
      <option value="en">English</option>
    </Select>
  ) : (
    <Gray />
  );
  if (way) return <Item name={name} state={way} action={control} fault={fault} />;
  return (
    <Row label={name} fault={fault}>
      {control}
    </Row>
  );
}

// The page can close while Undo is offered or a removal is in flight. A second removal can start meanwhile.
type Removal = "pending" | { error: unknown };
let removals = new Map<string, Removal>();
const watchers = new Set<() => void>();
function watch(fn: () => void) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}
function mark(id: string, value?: Removal) {
  removals = new Map(removals);
  if (value) removals.set(id, value);
  else removals.delete(id);
  for (const fn of watchers) fn();
}

function clearRefusal(id: string) {
  const removal = removals.get(id);
  if (removal && removal !== "pending") mark(id);
}

/** Keep the files until Undo expires, even for an unpublished link. */
function remove(m: Model, chosen: boolean, update: (state: SpeechSettings) => void) {
  mark(m.id, "pending");
  announce({
    text: i18n.t("speech.removed", { size: sizeOf(m) }),
    button: i18n.t("speech.undo"),
    press: () => {
      mark(m.id);
      if (chosen) void setSpeech({ model: m.id }).then(update, failed);
    },
    finish: () => {
      void removeSpeech(m.id).then(
        (next) => {
          update(next);
          mark(m.id);
        },
        (error) => mark(m.id, { error }),
      );
    },
  });
}

function RemoveWindow({ model, others, close }: { model: Model; others: Model[]; close: () => void }) {
  const { t } = useTranslation();
  const update = useUpdate();
  const [next, setNext] = useState(others[0]?.id ?? "off");
  const save = useMutation({
    mutationFn: setSpeech,
    onSuccess: (s) => {
      update(s);
      close();
      remove(model, true, update);
    },
  });
  return (
    <Window title={t("speech.ask", { name: nameOf(model) })} busy={save.isPending} onOpenChange={close}>
      <Row label={t("speech.instead")} fault={save.error && refusalWords(save.error)}>
        <Select label={t("speech.instead")} value={next} onChange={setNext} disabled={save.isPending}>
          {others.map((m) => (
            <option key={m.id} value={m.id}>
              {nameOf(m)}
            </option>
          ))}
          <option value="off">{t("speech.without")}</option>
        </Select>
      </Row>
      <WindowFoot>
        <Button variant="ghost" onPress={close} isDisabled={save.isPending}>
          {t("speech.cancel_button")}
        </Button>
        <Button
          variant="danger"
          isPending={save.isPending}
          onPress={() => save.mutate({ model: next === "off" ? null : next })}
        >
          {t("speech.delete")}
        </Button>
      </WindowFoot>
    </Window>
  );
}

export function SpeechSection() {
  const { t } = useTranslation();
  const removed = useSyncExternalStore(watch, () => removals);
  const result = useQuery({
    ...speechSettings,
    refetchInterval: (query) => (query.state.data?.downloading ? 800 : false),
  });
  return (
    <>
      <PageHead lead={t("speech.privacy")} />
      <Group>
        <SpeechLanguage />
      </Group>
      <Group title={t("speech.models")} info={t("speech.hint")} short>
        {result.data ? (
          <Models state={result.data} removed={removed} />
        ) : result.isPending ? (
          <GrayRows />
        ) : (
          <RegionState
            state="error"
            message={refusalWords(result.error)}
            retry={() => void result.refetch()}
          />
        )}
      </Group>
    </>
  );
}

function Models({ state: s, removed }: { state: SpeechSettings; removed: ReadonlyMap<string, Removal> }) {
  const { t } = useTranslation();
  const update = useUpdate();
  const [custom, setCustom] = useState(false);
  const [ask, setAsk] = useState<Model>();
  const pending = (id: string) => removed.get(id) === "pending";
  const save = useMutation({ mutationFn: setSpeech, onSuccess: update });
  const download = useMutation({ mutationFn: installSpeech, onSuccess: update });
  const stop = useMutation({
    mutationFn: cancelSpeech,
    onError: failed,
    onSuccess: (next) => {
      update(next);
      announce({ text: t("speech.stopped") });
    },
  });
  useEffect(() => {
    for (const id of removed.keys()) {
      if (s.model === id || s.downloading === id || !s.models.some((m) => m.id === id && m.installed))
        clearRefusal(id);
    }
  }, [removed, s]);
  const previous = useRef(s.downloading);
  useEffect(() => {
    const id = previous.current;
    previous.current = s.downloading;
    if (!id || custom || s.downloading || !s.models.some((m) => m.id === id && m.installed)) return;
    if (s.model === id) announce({ text: t("speech.configured") });
    else
      announce({
        text: t("speech.here"),
        button: t("speech.use"),
        press: () => void setSpeech({ model: id }).then(update, failed),
      });
  }, [s, custom, t, update]);

  const working = save.isPending || download.isPending || stop.isPending;
  const blocked = working || !!s.downloading || !s.runtime;
  const models = s.models.filter((m) => !pending(m.id));
  const named = [s.download, s.failure].find((one) => one && !models.some((m) => m.id === one.model));
  if (named && !pending(named.model))
    models.push({ id: named.model, label: named.label, name: null, installed: false, size_mb: 0 });
  return (
    <>
      {!s.runtime && (
        <p className="muted speech__line" role="status">
          {t("speech.errors.speech_runtime_missing")}
        </p>
      )}
      <ul className="setlist" aria-label={t("speech.models")} data-tail="">
        {models.map((m) => {
          const job = s.download?.model === m.id && !custom ? s.download : null;
          const installed = m.installed;
          const chosen = m.id === s.model;
          const removal = installed && !chosen && !job && removed.get(m.id);
          const error =
            removal && removal !== "pending"
              ? refusalWords(removal.error)
              : download.variables === m.id && download.error
                ? refusalWords(download.error)
                : save.variables?.model === m.id && save.error
                  ? refusalWords(save.error)
                  : s.failure?.model === m.id && !job
                    ? speechWords(s.failure.code, s.failure)
                    : "";
          const action = installed ? "speech.use" : error ? "speech.again" : "speech.download";
          return (
            <Item
              key={m.id}
              name={nameOf(m)}
              state={job ? <Progress job={job} /> : m.size_mb ? sizeOf(m) : undefined}
              fault={error && <span role="alert">{error}</span>}
              done={chosen ? t("speech.active") : undefined}
              action={
                job ? (
                  <Button
                    size="sm"
                    variant="outline"
                    isPending={stop.isPending}
                    onPress={() => stop.mutate()}
                  >
                    {t("speech.stop")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    isPending={
                      (download.isPending && download.variables === m.id) ||
                      (save.isPending && save.variables?.model === m.id)
                    }
                    isDisabled={installed ? working : blocked}
                    onPress={() => {
                      clearRefusal(m.id);
                      if (installed) save.mutate({ model: m.id });
                      else if (m.id.includes("~")) setCustom(true);
                      else download.mutate(m.id);
                    }}
                  >
                    {t(action)}
                  </Button>
                )
              }
              menu={
                installed && (
                  <More
                    label={`${t("record.more")}, ${nameOf(m)}`}
                    deeds={[
                      {
                        id: "remove",
                        label: t("speech.remove"),
                        disabled: working,
                        run: () => (chosen ? setAsk(m) : remove(m, false, update)),
                      },
                    ]}
                  />
                )
              }
            />
          );
        })}
      </ul>
      <Row label={t("speech.custom")}>
        <Button size="sm" variant="outline" isDisabled={blocked} onPress={() => setCustom(true)}>
          {t("speech.add")}
        </Button>
      </Row>
      <Leaving>
        {ask && (
          <RemoveWindow
            model={ask}
            others={models.filter((m) => m.installed && m.id !== ask.id)}
            close={() => setAsk(undefined)}
          />
        )}
      </Leaving>
      <Leaving>{custom && <ModelWindow state={s} update={update} close={() => setCustom(false)} />}</Leaving>
    </>
  );
}
