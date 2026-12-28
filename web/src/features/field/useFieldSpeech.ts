import { type RefObject, useEffect, useRef, useState } from "react";
import type { DictationHandle, Phase } from "../speech/DictationButton";

/** Recognition changes the same draft as typing. Send only once that exact text is in the field. */
export function useFieldSpeech(
  field: RefObject<HTMLTextAreaElement | null>,
  value: string,
  edit: (text: string) => void,
  send: () => void,
  resumeKey: string,
) {
  const ref = useRef<DictationHandle>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const pending = useRef<string | null>(null);
  const recording = phase === "recording";
  const busy = phase === "starting" || phase === "transcribing";
  useEffect(() => {
    if (recording) field.current?.focus();
  }, [field, recording]);
  useEffect(() => {
    if (pending.current === null || phase !== "idle") return;
    const text = pending.current;
    pending.current = null;
    if (text === value) send();
  }, [phase, value, send]);

  function onTranscript(words: string, submit = false) {
    const area = field.current;
    if (!area || !words.trim()) return;
    const before = area.value;
    const text = before + (before && !/\s$/u.test(before) ? " " : "") + words;
    pending.current = submit ? text : null;
    edit(text);
    requestAnimationFrame(() => {
      if (field.current !== area || area.value !== text) return;
      area.focus();
      area.setSelectionRange(text.length, text.length);
    });
  }

  return {
    button: { ref, draft: value, onTranscript, onPhaseChange: setPhase, resumeKey },
    recording,
    busy,
    phase,
    active: recording || busy,
    send: () => {
      if (recording) ref.current?.finish(true);
      else if (!busy) send();
    },
    escape: () => {
      if (recording) ref.current?.finish(false);
      if (phase === "starting") ref.current?.cancel();
      return recording || busy;
    },
  };
}

export type FieldSpeech = ReturnType<typeof useFieldSpeech>;
