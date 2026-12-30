import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { VoiceRing } from "voice-ring";
import { stillVoice } from "../effects";
import { barValue, drawFrame, type Geometry, Lane, laneCount, stillLanes } from "../spectrum";
import type { VoiceLevel } from "../voiceLevel";

export interface SceneProps {
  card: HTMLElement;
  /** The microphone button, which stays in its corner over the scene. */
  mic: HTMLElement | null;
  state: "listening" | "speaking" | "processing";
  meter: VoiceLevel;
  /** «all»: spectrum and pull; «calm»: the ring and a plain level line. */
  pull: boolean;
  /** voice-ring draws (WebGL2 is there); else a plain ring is drawn on the canvas. */
  ring: boolean;
  running: boolean;
  still: boolean;
  dark: boolean;
  text: ReactNode;
  /** Dictation has ended: the scene collapses back into the field, the microphone goes home. */
  closing?: boolean;
  onStop: () => void;
}

export const SCENE_HEIGHT = 208; // the scene grows over what is below the card, to this height
const TOP = 18; // above the ring
const GAP = 12; // above and below the words
const EDGE = 12; // the microphone's distance from the scene's corner
const RING = 1.04; // the ring's radius over the core's

/**
 * The dictation scene over the capture card: the card's content fades (the card keeps its size), a large
 * voice-ring sits in the centre over a dark core, and the voice spectrum runs toward it from both edges and is
 * drawn into the core. Decorative: the dictation status stays in text for assistive technology.
 */
export default function DictationSceneLive(p: SceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [geo, setGeo] = useState<Geometry | null>(null);
  // an error in the drawing loop reaches the error boundary through a render
  const [failed, setFailed] = useState<unknown>(null);
  if (failed) throw failed;
  const live = useRef(p);
  live.current = p;

  // the card shows the scene; its own content fades and comes back when the scene goes (or fails)
  useLayoutEffect(() => {
    p.card.dataset.scene = "";
    return () => {
      delete p.card.dataset.scene;
      p.card.style.removeProperty("--scene-shift");
    };
  }, [p.card]);

  // the microphone's own place in the card, without the shift into the scene's corner
  const wrap = (p.mic?.closest(".dictation__micwrap") as HTMLElement | null) ?? null;
  const [home, setHome] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      // the scene covers the card's border box and grows below it; the card itself keeps its size
      const width = p.card.offsetWidth;
      const height = Math.max(p.card.offsetHeight, SCENE_HEIGHT);
      const box = p.card.getBoundingClientRect();
      let mic: { x: number; y: number; w: number; h: number } | null = null;
      if (wrap) {
        const shift = wrap.style.transform;
        wrap.style.transform = "";
        const m = wrap.getBoundingClientRect();
        wrap.style.transform = shift;
        mic = { x: m.left - box.left, y: m.top - box.top, w: m.width, h: m.height };
      }
      setHome(mic);
      // the ring is large and centred, with room for two lines of text under it and the microphone in the corner
      const foot = EDGE + (mic?.h ?? 44) + GAP + 48;
      const ring = Math.max(18, Math.min((height - foot - GAP - TOP) / 2, width * 0.2, 96));
      const cy = TOP + ring;
      setGeo({
        width,
        height,
        cx: width / 2,
        cy,
        r: ring / RING,
        foot,
        mic: mic && { x: EDGE + mic.w / 2, y: height - EDGE - mic.h / 2, r: Math.max(mic.w, mic.h) / 2 },
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(p.card);
    return () => ro.disconnect();
  }, [p.card, wrap]);

  // the microphone moves into the scene's bottom corner on its own clear backing, and back when it closes
  useLayoutEffect(() => {
    if (!wrap || !home || !geo) return;
    // The panel has room above the field. Its bottom edge stays in place.
    const bottom = p.card.classList.contains("chat-compose") ? p.card.offsetHeight : geo.height;
    const send = p.card.querySelector(".field-row__send");
    const edge = send ? p.card.getBoundingClientRect().right - send.getBoundingClientRect().right : EDGE;
    const shift = p.closing ? 0 : bottom - EDGE - home.h - home.y;
    p.card.style.setProperty("--scene-shift", `${shift}px`);
    wrap.style.transform = p.closing ? "" : `translate(${edge - home.x}px, ${shift}px)`;
  }, [wrap, home, geo, p.closing, p.card]);
  useLayoutEffect(
    () => () => {
      if (wrap) wrap.style.transform = "";
    },
    [wrap],
  );

  // a still frame is drawn again when its state changes; a live loop reads the state from `live` every frame
  const stillState = p.still ? p.state : null;
  useEffect(() => {
    const el = canvas.current;
    if (!el || !geo) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = Math.round(geo.width * dpr);
    el.height = Math.round(geo.height * dpr);
    const ctx = el.getContext("2d");
    if (!ctx) throw new Error("no 2D canvas");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const style = getComputedStyle(p.card);
    const ink = style.getPropertyValue("--foreground").trim() || (p.dark ? "#eeeeea" : "#302f2b");
    const look = { ink, core: p.dark ? "#0b0b0a" : "#262522", pull: p.pull };
    const count = laneCount(geo.width);
    const plainRing = (loud: number, t: number) => {
      if (live.current.ring) return;
      ctx.strokeStyle = p.pull ? "#e9e7e1" : ink;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.5 + 1.5 * loud;
      ctx.beginPath();
      ctx.arc(geo.cx, geo.cy, geo.r * (RING + 0.02 * Math.sin(t * 1.3)), 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };

    if (stillState) {
      // one fixed frame for screenshots: a speech-shaped history, no clock; a fixed test level wins
      const state = stillState;
      const fixed = stillVoice();
      const loud = fixed ?? (state === "speaking" ? 0.75 : state === "listening" ? 0.12 : 0.05);
      const bars = fixed ?? (state === "speaking" ? 0.85 : 0.35);
      drawFrame(ctx, geo, stillLanes(count, bars), loud, 1.2, look);
      plainRing(loud, 1.2);
      return;
    }
    if (!p.running) return;
    const lanes: [Lane, Lane] = [new Lane(count), new Lane(count)];
    let loud = 0;
    let last = performance.now();
    let seed = 0;
    let raf = 0;
    const frame = (now: number) => {
      try {
        draw(now);
        raf = requestAnimationFrame(frame);
      } catch (error) {
        setFailed(error);
      }
    };
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { meter, state } = live.current;
      const level = state === "processing" ? 0 : meter.read();
      const bands = state === "processing" ? null : meter.bands();
      loud += (level - loud) * (level > loud ? 0.35 : 0.06);
      lanes[0].step(dt, () => barValue(level, bands?.[seed++ % 3] ?? 0, seed));
      lanes[1].step(dt, () => barValue(level, bands?.[3 + (seed++ % 4)] ?? 0, seed));
      drawFrame(ctx, geo, lanes, loud, now / 1000, look);
      plainRing(loud, now / 1000);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [geo, p.dark, p.pull, stillState, p.running, p.card]);

  // released when the scene closes
  useEffect(
    () => () => {
      const el = canvas.current;
      if (el) {
        el.width = 0;
        el.height = 0;
      }
    },
    [],
  );

  if (!geo) return null;
  const card = { "--scene-h": `${geo.height}px`, "--card-h": `${p.card.offsetHeight}px` } as CSSProperties;
  // voice-ring draws its ring at 0.23 of its canvas: the ring sits on the core's edge
  const ringSize = Math.round((geo.r * RING * 2) / 0.46);
  return (
    <div
      className="fx-scene"
      aria-hidden="true"
      data-state={p.state}
      data-closing={p.closing ? "" : undefined}
      style={{ ...card, height: geo.height }}
    >
      <canvas ref={canvas} className="fx-scene__canvas" style={{ width: geo.width, height: geo.height }} />
      <button
        type="button"
        tabIndex={-1}
        className="fx-scene__ring"
        style={{ left: geo.cx - ringSize / 2, top: geo.cy - ringSize / 2, width: ringSize, height: ringSize }}
        onClick={p.onStop}
      >
        {p.ring && (
          <VoiceRing
            type="mono"
            size={ringSize}
            state={p.state}
            level={p.meter.read}
            theme={p.pull ? "dark" : p.dark ? "dark" : "light"}
            paused={p.still || !p.running}
          />
        )}
      </button>
      <p className="fx-scene__text" style={{ top: geo.height - geo.foot }}>
        <span>{p.text}</span>
      </p>
    </div>
  );
}
