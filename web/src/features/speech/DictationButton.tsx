import { useQueryClient } from "@tanstack/react-query";
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { crystalSignals } from "../../ui/crystal/signals";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { DictationEffect } from "../../ui/motion/DictationEffect";
import { EffectBoundary } from "../../ui/motion/EffectBoundary";
import { effectsLevel } from "../../ui/motion/effects";
import { settingsWindow } from "../settings/store";
import { errorCode, speechSettings, transcribe, warmSpeech } from "./api";
import { pcmWav, recordingSeconds } from "./audio";
import "./field-i18n/load";
import "./speech.css";

/** failed: the last recognition did not come through; its sound is kept for «Ещё раз» until it is cancelled. */
export type Phase = "idle" | "starting" | "recording" | "transcribing" | "failed";

export type DictationHandle = { finish: (send: boolean) => void; cancel: () => void };
type Sound = { blob: Blob; broken: boolean };

// A field can leave while recording (another page or conversation). Its sound stays in memory for «Again».
// The final chunk can arrive after the next page opens. Reserve the key until the recorder hands it over.
const stopping = new Map<AbortController, string>();
const interrupted = new Map<string, Sound[]>();
const returning = new Map<string, () => void>();

type Options = {
  ref?: Ref<DictationHandle>;
  resumeKey?: string;
  draft?: string;
  onPhaseChange?: (phase: Phase) => void;
  onTranscript: (text: string, send?: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  /** A record offers the settings in a toast. Only an explicit finish may send an order. */
  record?: { off: () => void; insert: boolean; resume?: () => boolean };
};

export function useDictation({
  ref,
  resumeKey,
  draft = "",
  onPhaseChange,
  onTranscript,
  onBusyChange,
  record,
  disabled = false,
}: Options) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [phase, changePhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  // what has been recognised so far, shown in the dictation scene while the person speaks
  const [interim, setInterim] = useState("");
  // after dictation the scene collapses back into the field for a moment before it goes
  const [closing, setClosing] = useState(false);
  const live = useRef(false);
  const resting = phase === "idle" || phase === "failed";
  useEffect(() => {
    const now = phase === "recording" || phase === "transcribing";
    const was = live.current;
    live.current = now;
    if (!resting || !was) {
      setClosing(false);
      return;
    }
    setClosing(true);
    const id = setTimeout(() => setClosing(false), 380);
    return () => clearTimeout(id);
  }, [phase, resting]);
  // while the microphone records, the Catalyst crystal listens (its level comes from the dictation effect)
  const recording = phase === "recording";
  useEffect(() => {
    if (!recording) return;
    crystalSignals.set({ dictating: true });
    return () => crystalSignals.set({ dictating: false, level: 0 });
  }, [recording]);
  const mic = useRef<HTMLButtonElement>(null);
  const session = useRef<AbortController | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const again = useRef<() => void>(() => {});
  const callbacks = useRef({ onTranscript, onBusyChange, onPhaseChange, record });
  callbacks.current = { onTranscript, onBusyChange, onPhaseChange, record };
  const submit = useRef(false);
  const kept = useRef<Sound | null>(null);
  function setPhase(next: Phase) {
    changePhase(next);
    callbacks.current.onPhaseChange?.(next);
  }

  function save(sound: Sound) {
    if (!resumeKey || !sound.blob.size) return;
    interrupted.set(resumeKey, [...(interrupted.get(resumeKey) ?? []), sound]);
    returning.get(resumeKey)?.();
  }

  function resumePending() {
    if (!resumeKey) return false;
    if (!interrupted.has(resumeKey)) return [...stopping.values()].includes(resumeKey);
    returning.get(resumeKey)?.();
    return true;
  }

  function stop(send = false) {
    if (recorder.current?.state !== "recording") return;
    submit.current = send;
    recorder.current.stop();
  }

  function cancel() {
    kept.current = null;
    again.current = () => {};
    submit.current = false;
    session.current?.abort();
    if (!session.current) setPhase("idle");
    setNotice("");
  }
  function keepSound() {
    if (kept.current) save(kept.current);
    else if (resumeKey && session.current && recorder.current) stopping.set(session.current, resumeKey);
  }
  useImperativeHandle(ref, () => ({ finish: stop, cancel }));
  // Offer on opening the editor. Ending a turn during a shared save is not another opening.
  const ready = record ? !!record.resume : phase === "idle";
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore reads the current callbacks through refs
  useLayoutEffect(() => {
    if (!resumeKey || !ready) return;
    const restore = () => {
      const waiting = interrupted.get(resumeKey) ?? [];
      const sound = waiting[0];
      if (!sound || session.current || kept.current) return;
      const { record } = callbacks.current;
      if (record && !record.resume?.()) return;
      waiting.shift();
      if (!waiting.length) interrupted.delete(resumeKey);
      kept.current = sound;
      setNotice("speech_recording_failed");
      setPhase("failed");
      again.current = () => void begin(sound);
    };
    returning.set(resumeKey, restore);
    restore();
    return () => {
      returning.delete(resumeKey);
    };
  }, [resumeKey, ready]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one lifetime per draft, callbacks read through refs
  useLayoutEffect(() => {
    return () => {
      const pending = session.current;
      const { record } = callbacks.current;
      if (!record || record.insert) keepSound();
      session.current = null;
      pending?.abort();
      if (pending) callbacks.current.onBusyChange?.(false);
      callbacks.current.onPhaseChange?.("idle");
    };
  }, [resumeKey]);

  async function begin(resume?: Sound) {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    callbacks.current.onBusyChange?.(true);
    const finish = (waitForEditor = false) => {
      if (session.current === controller) {
        session.current = null;
        recorder.current = null;
        if (!waitForEditor) kept.current = null;
        again.current = () => {};
        submit.current = false;
        setPhase("idle");
        setStream(null);
        setInterim("");
        callbacks.current.onBusyChange?.(false);
      }
    };
    signal.addEventListener("abort", () => finish(), { once: true });
    // the sound lives until its text stands in the draft: a failure keeps it, and the field is free meanwhile
    // broken: the recording ended by itself, so the person hears that the words after it are not there
    const recognise = async (sound: Blob, broken: boolean) => {
      kept.current = { blob: sound, broken };
      setPhase("transcribing");
      setNotice("");
      try {
        const text = await transcribe(await pcmWav(sound), signal);
        if (signal.aborted) return;
        if (text.trim()) {
          if (submit.current && !broken) callbacks.current.onTranscript(text, true);
          else callbacks.current.onTranscript(text);
        }
        if (broken) setNotice("speech_recording_failed");
        else if (!text.trim()) setNotice("speech_no_words");
        finish(!!text.trim() && callbacks.current.record?.insert);
      } catch (error) {
        if (signal.aborted) return;
        if (!record) submit.current = false;
        const code = errorCode(error);
        setNotice(code);
        if (!sound.size) {
          finish();
          return;
        }
        again.current = () => {
          callbacks.current.onBusyChange?.(true);
          void recognise(sound, broken);
        };
        recorder.current = null;
        setPhase("failed");
        setStream(null);
        setInterim("");
        callbacks.current.onBusyChange?.(false);
        if (code === "speech_model_missing") settingsWindow.open("speech");
      }
    };
    if (resume) return recognise(resume.blob, resume.broken);
    setPhase("starting");
    setNotice("");
    let stream: MediaStream | undefined;
    const release = () => {
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
    try {
      const settings = await client.fetchQuery({ ...speechSettings, networkMode: "always" });
      if (signal.aborted) return;
      if (!settings.model || !settings.runtime) {
        finish();
        if (record) record.off();
        else settingsWindow.open("speech");
        return;
      }
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined" ||
        typeof OfflineAudioContext === "undefined"
      ) {
        setNotice("speech_microphone_unsupported");
        finish();
        return;
      }
      void warmSpeech().catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (signal.aborted) {
        release();
        return;
      }
      const rec = new MediaRecorder(stream);
      setStream(stream);
      const chunks: Blob[] = [];
      recorder.current = rec;
      rec.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      // while the scene is up, the recording so far is transcribed every few seconds (first minute only) for
      // the line under the ring; one request at a time, dropped when dictation stops
      const interimOn = !!record || effectsLevel() !== "off";
      let interimRun: AbortController | null = null;
      const interimTimer = interimOn
        ? window.setInterval(() => {
            if (interimRun || !chunks.length || chunks.length > 60 || rec.state !== "recording") return;
            const run = new AbortController();
            interimRun = run;
            void pcmWav(new Blob(chunks, { type: rec.mimeType }))
              .then((wav) => transcribe(wav, run.signal, true))
              .then((text) => {
                if (!run.signal.aborted && !signal.aborted) setInterim(text.trim());
              })
              .catch(() => {})
              .finally(() => {
                if (interimRun === run) interimRun = null;
              });
          }, 3500)
        : 0;
      const dropInterim = () => {
        clearInterval(interimTimer);
        interimRun?.abort();
        interimRun = null;
      };
      const stop = () => {
        dropInterim();
        if (rec.state !== "inactive") rec.stop();
      };
      const timer = window.setTimeout(stop, recordingSeconds * 1000);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          stop();
          release();
        },
        { once: true },
      );
      // after an error the recorder hands over what it has and stops: the words said before it are recognised
      let broken = false;
      rec.onerror = () => {
        broken = true;
      };
      rec.onstop = () => {
        clearTimeout(timer);
        dropInterim();
        release();
        const sound = new Blob(chunks, { type: rec.mimeType });
        if (signal.aborted) {
          if (stopping.delete(controller)) save({ blob: sound, broken });
          return;
        }
        if (broken && !sound.size) {
          setNotice("speech_recording_failed");
          finish();
        } else void recognise(sound, broken);
      };
      try {
        if (interimOn) rec.start(1000);
        else rec.start();
      } catch (error) {
        clearTimeout(timer);
        dropInterim();
        throw error;
      }
      setPhase("recording");
    } catch (error) {
      release();
      if (!signal.aborted) {
        setNotice(
          error instanceof DOMException
            ? error.name === "NotAllowedError"
              ? "speech_permission"
              : "speech_microphone_failed"
            : errorCode(error),
        );
        finish();
      }
    }
  }
  const label = t(`speech.${phase === "failed" ? "idle" : phase}`);
  const microphone = (
    <span className="dictation__micwrap">
      <Tip text={label} placement="top">
        <Focusable>
          <button
            type="button"
            ref={mic}
            className="iconbtn dictation__mic"
            aria-label={label}
            aria-pressed={recording}
            disabled={!recording && (phase !== "idle" || disabled)}
            onClick={() => (recording ? stop(!!record) : void begin())}
          >
            {recording ? (
              <span className="dictation__stop" aria-hidden="true" />
            ) : (
              <Icon name="mic" size={20} />
            )}
          </button>
        </Focusable>
      </Tip>
      {(phase === "recording" || phase === "transcribing" || closing) && (
        // decorative: whatever happens to the ring, dictation goes on
        <EffectBoundary fallback={null}>
          <DictationEffect
            phase={phase === "recording" ? "recording" : "transcribing"}
            closing={closing && resting}
            stream={stream}
            text={
              <>
                {draft}
                {interim && draft && !/\s$/u.test(draft) && " "}
                <span>{interim || (!draft && recording && t("speech.speak"))}</span>
              </>
            }
            anchor={mic.current}
            onStop={() => stop()}
          />
        </EffectBoundary>
      )}
    </span>
  );
  return {
    phase,
    notice,
    interim,
    microphone,
    begin,
    stop,
    cancel,
    keepSound,
    resumePending,
    retry: () => again.current(),
  };
}

export function DictationButton(options: Options) {
  const { t } = useTranslation();
  const { phase, notice, microphone, cancel, retry } = useDictation(options);
  return (
    <span className="dictation" data-busy={(phase !== "idle" && phase !== "failed") || undefined}>
      {microphone}
      {phase !== "idle" && (
        <span className="dictation__status">
          <span role="status" data-tip={phase === "failed" ? t(`speech.errors.${notice}`) : undefined}>
            {t(`speech.status_${phase}`)}
          </span>
          {phase === "failed" && (
            <button type="button" className="dictation__cancel" disabled={options.disabled} onClick={retry}>
              {t("speech.retry")}
            </button>
          )}
          <button type="button" className="dictation__cancel" onClick={cancel}>
            {t("speech.cancel")}
          </button>
        </span>
      )}
      {notice && phase === "idle" && (
        <span role="status" className="dictation__status dictation__notice">
          {t(`speech.errors.${notice}`)}
        </span>
      )}
    </span>
  );
}
