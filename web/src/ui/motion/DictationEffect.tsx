import { lazy, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { crystalSignals } from "../crystal/signals";
import { EffectBoundary } from "./EffectBoundary";
import {
  effectsStill,
  hasCanvas2D,
  hasWebGL2,
  stillVoice,
  useDarkTheme,
  useEffectsLevel,
  useWindowVisible,
} from "./effects";
import { fixedLevel, SILENT, speakingGate, type VoiceLevel, voiceLevel } from "./voiceLevel";
import "./motion.css";

const DictationSceneLive = lazy(() => import("./lazy/DictationSceneLive"));

export type VoicePhase = "recording" | "transcribing";

/** The ordinary recording indicator: a short bar under the microphone, its length the voice level. */
function LevelMeter({ read, active, state }: { read: () => number; active: boolean; state?: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const tick = () => {
      if (bar.current) bar.current.style.transform = `scaleX(${Math.max(0.08, read())})`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [read, active]);
  return (
    <span className="fx-voice" aria-hidden="true" data-fx={state ? "scene" : "meter"} data-state={state}>
      <span className="fx-meter" data-testid="fx-level-meter">
        <span ref={bar} className="fx-meter__bar" />
      </span>
    </span>
  );
}

/**
 * Dictation's moment. «all»: the capture card turns into a scene, a large voice-ring (type mono) in the centre
 * over a dark core, the voice spectrum running into it from both sides; «calm»: the ring and a plain level line;
 * «off», a hidden window, no canvas or any failure: the field stays and the microphone shows a level meter.
 * `anchor` is the microphone button: the scene covers the capture card around it, which keeps its size.
 */
export function DictationEffect({
  phase,
  stream,
  text,
  anchor,
  closing = false,
  onStop,
}: {
  phase: VoicePhase;
  /** Dictation has ended: the scene collapses back into the field; nothing else is drawn. */
  closing?: boolean;
  stream: MediaStream | null;
  text: ReactNode;
  anchor: HTMLElement | null;
  onStop: () => void;
}) {
  const level = useEffectsLevel();
  const visible = useWindowVisible();
  const dark = useDarkTheme();
  // one analyser per stream, made and released by an effect (safe under StrictMode's second mount)
  const [meter, setMeter] = useState<VoiceLevel>(SILENT);
  useEffect(() => {
    // still screenshots may fix the level, so the ring, the state and the pull do not depend on the clock
    const fixed = effectsStill() ? stillVoice() : null;
    const next = fixed === null ? voiceLevel(stream) : fixedLevel(fixed);
    setMeter(next);
    return () => next.release();
  }, [stream]);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (phase !== "recording" || !visible) return;
    const gate = speakingGate();
    let raf = 0;
    let shown = false;
    let sent = -1;
    let sentAt = 0;
    const tick = (now: number) => {
      const read = meter.read();
      // the Catalyst crystal pulses with the same voice: ten steps, at most ten updates a second
      const step = Math.round(read * 10) / 10;
      if (step !== sent && now - sentAt >= 100) {
        sent = step;
        sentAt = now;
        crystalSignals.set({ level: step });
      }
      const next = gate(read, now);
      if (next !== shown) {
        shown = next;
        setSpeaking(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      setSpeaking(false);
      crystalSignals.set({ level: 0 });
    };
  }, [phase, visible, meter]);
  const stop = useRef(onStop);
  stop.current = onStop;
  const card = anchor?.closest<HTMLElement>(".field-card, .thought-composer") ?? null;
  const scene = level !== "off" && !!card && hasCanvas2D();
  // Esc stops dictation while the scene is up
  useEffect(() => {
    if (!scene || phase !== "recording" || closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        stop.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scene, phase, closing]);

  const state = phase === "transcribing" ? "processing" : speaking ? "speaking" : "listening";
  const meterForm = (
    <LevelMeter
      read={meter.read}
      active={phase === "recording" && visible}
      state={scene ? state : undefined}
    />
  );
  if (!scene || !card) return closing ? null : meterForm;
  return (
    <>
      {meterForm}
      {createPortal(
        <EffectBoundary fallback={null}>
          <DictationSceneLive
            card={card}
            mic={anchor}
            state={state}
            meter={meter}
            pull={level === "all"}
            ring={hasWebGL2()}
            running={visible}
            still={effectsStill()}
            dark={dark}
            text={text}
            closing={closing}
            onStop={() => stop.current()}
          />
        </EffectBoundary>,
        card,
      )}
    </>
  );
}
