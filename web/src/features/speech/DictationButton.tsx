import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { crystalSignals } from "../../ui/crystal/signals";
import { Icon } from "../../ui/icons";
import { DictationEffect } from "../../ui/motion/DictationEffect";
import { EffectBoundary } from "../../ui/motion/EffectBoundary";
import { effectsLevel } from "../../ui/motion/effects";
import { settingsWindow } from "../settings/store";
import { errorCode, speechSettings, transcribe } from "./api";
import { pcmWav, recordingSeconds } from "./audio";
import "./speech.css";

type Phase = "idle" | "starting" | "recording" | "transcribing";

export function DictationButton({
  onTranscript,
  onBusyChange,
  disabled = false,
}: {
  onTranscript: (text: string) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  // what has been recognised so far, shown in the dictation scene while the person speaks
  const [interim, setInterim] = useState("");
  // after dictation the scene collapses back into the field for a moment before it goes
  const [closing, setClosing] = useState(false);
  const live = useRef(false);
  useEffect(() => {
    const now = phase === "recording" || phase === "transcribing";
    const was = live.current;
    live.current = now;
    if (phase !== "idle") {
      setClosing(false);
      return;
    }
    if (!was) return;
    setClosing(true);
    const id = setTimeout(() => setClosing(false), 380);
    return () => clearTimeout(id);
  }, [phase]);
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
  const callbacks = useRef({ onTranscript, onBusyChange });
  callbacks.current = { onTranscript, onBusyChange };

  function cancel() {
    session.current?.abort();
    setNotice("");
  }
  useEffect(
    () => () => {
      const pending = session.current;
      session.current = null;
      if (pending) {
        pending.abort();
        callbacks.current.onBusyChange?.(false);
      }
    },
    [],
  );

  async function begin() {
    if (session.current) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    callbacks.current.onBusyChange?.(true);
    const finish = () => {
      if (session.current === controller) {
        session.current = null;
        recorder.current = null;
        setPhase("idle");
        setStream(null);
        setInterim("");
        callbacks.current.onBusyChange?.(false);
      }
    };
    signal.addEventListener("abort", finish, { once: true });
    setPhase("starting");
    setNotice("");
    let stream: MediaStream | undefined;
    const release = () => {
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
    try {
      const settings = await client.fetchQuery(speechSettings);
      if (signal.aborted) return;
      if (!settings.model || !settings.runtime) {
        finish();
        settingsWindow.open("speech");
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
      const interimOn = effectsLevel() !== "off";
      let interimRun: AbortController | null = null;
      const interimTimer = interimOn
        ? window.setInterval(() => {
            if (interimRun || !chunks.length || chunks.length > 60 || rec.state !== "recording") return;
            const run = new AbortController();
            interimRun = run;
            void pcmWav(new Blob(chunks, { type: rec.mimeType }))
              .then((wav) => transcribe(wav, run.signal))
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
      rec.onerror = () => {
        if (signal.aborted) return;
        controller.abort();
        setNotice("speech_recording_failed");
      };
      rec.onstop = async () => {
        clearTimeout(timer);
        dropInterim();
        release();
        if (signal.aborted) return;
        setPhase("transcribing");
        try {
          const wav = await pcmWav(new Blob(chunks, { type: rec.mimeType }));
          const text = await transcribe(wav, signal);
          if (!signal.aborted) {
            if (text.trim()) callbacks.current.onTranscript(text);
            else setNotice("speech_no_words");
          }
        } catch (error) {
          if (!signal.aborted) setNotice(errorCode(error));
        } finally {
          finish();
        }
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
  const label = t(`speech.${phase}`);
  return (
    <span className="dictation">
      <span className="dictation__micwrap">
        <button
          type="button"
          ref={mic}
          className="dictation__mic"
          title={label}
          aria-label={label}
          aria-pressed={phase === "recording"}
          disabled={phase === "starting" || phase === "transcribing" || (disabled && phase !== "recording")}
          onClick={() => (phase === "recording" ? recorder.current?.stop() : void begin())}
        >
          {phase === "recording" ? (
            <>
              <span className="dictation__stop" aria-hidden="true" />
              <span className="dictation__live" aria-hidden="true">
                <Icon name="mic" size={20} />
              </span>
            </>
          ) : (
            <Icon name="mic" size={20} />
          )}
        </button>
        {(phase === "recording" || phase === "transcribing" || closing) && (
          // decorative: whatever happens to the ring, dictation goes on
          <EffectBoundary fallback={null}>
            <DictationEffect
              phase={phase === "recording" ? "recording" : "transcribing"}
              closing={closing && phase === "idle"}
              stream={stream}
              text={interim}
              anchor={mic.current}
              onStop={() => recorder.current?.stop()}
            />
          </EffectBoundary>
        )}
      </span>
      {phase !== "idle" && (
        <>
          <span role="status">{t(`speech.status_${phase}`)}</span>
          <button type="button" className="dictation__cancel" onClick={cancel}>
            {t("speech.cancel")}
          </button>
        </>
      )}
      {notice && (
        <span role="status" className="dictation__notice">
          {t(`speech.errors.${notice}`)}
        </span>
      )}
    </span>
  );
}
