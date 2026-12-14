import { lazy, useEffect, useMemo, useRef, useState } from "react";
import { EffectBoundary } from "./EffectBoundary";
import { effectsStill, hasWebGL2, useDarkTheme, useEffectsLevel, useWindowVisible } from "./effects";
import { speakingGate, voiceLevel } from "./voiceLevel";
import "./motion.css";

const VoiceRingLive = lazy(() => import("./lazy/VoiceRingLive"));

/** Canvas size; the ring itself is about half of it, ~48 px round the 40 px button (frames: 38–42 round 32). */
const RING = 96;

export type VoicePhase = "recording" | "transcribing";

/** Plain level meter: a short bar under the microphone, its length the voice level. The static form of the ring. */
function LevelMeter({ read, active }: { read: () => number; active: boolean }) {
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
    <span className="fx-meter" data-testid="fx-level-meter">
      <span ref={bar} className="fx-meter__bar" />
    </span>
  );
}

/**
 * The dictation ring around the microphone button (frames D-01, D-02): `voice-ring`, type `mono`, driven by the
 * stream dictation records. «listening» while quiet, «speaking» while the voice is above the gate, «processing»
 * while speech turns into text. Decorative: the dictation status stays in text next to the button.
 */
export function VoiceRingMark({ phase, stream }: { phase: VoicePhase; stream: MediaStream | null }) {
  const level = useEffectsLevel();
  const visible = useWindowVisible();
  const dark = useDarkTheme();
  const still = effectsStill();
  const meter = useMemo(() => voiceLevel(stream), [stream]);
  useEffect(() => () => meter.release(), [meter]);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (phase !== "recording" || !visible) return;
    const gate = speakingGate();
    let raf = 0;
    let shown = false;
    const tick = (now: number) => {
      const next = gate(meter.read(), now);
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
    };
  }, [phase, visible, meter]);
  const state = phase === "transcribing" ? "processing" : speaking ? "speaking" : "listening";
  const fallback = <LevelMeter read={meter.read} active={phase === "recording" && visible} />;
  const ring = level !== "off" && visible && hasWebGL2();
  return (
    <span className="fx-voice" aria-hidden="true" data-state={state} data-fx={ring ? "ring" : "meter"}>
      {ring ? (
        <EffectBoundary fallback={fallback}>
          <VoiceRingLive size={RING} state={state} level={meter.read} still={still} dark={dark} />
        </EffectBoundary>
      ) : (
        fallback
      )}
    </span>
  );
}
