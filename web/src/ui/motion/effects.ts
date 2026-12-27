// Effects setting (Settings → Оформление → «Эффекты») and the conditions every effect checks before it runs.
// «all»: every effect; «calm»: no save wave and no glass, the voice ring and the thinking orbs stay; «off»: only
// the static forms. With no choice saved, the system's "reduce motion" selects «calm».
// The same choice sets how the page itself moves (styles/move.css): see moveMode below.
import { useSyncExternalStore } from "react";

export type EffectsLevel = "all" | "calm" | "off";
export type EffectsChoice = EffectsLevel | "system";
export const EFFECTS_LEVELS: EffectsLevel[] = ["all", "calm", "off"];

const KEY = "amemo.effects";
/** Test hook (ui-review): "1" (or a wave point 0–1) draws every effect as one fixed still frame. */
const STILL_KEY = "amemo.effects.still";
const STILL_VOICE_KEY = "amemo.effects.still.voice";
/** Test hook (e2e, screenshots): "still" — nothing on the page moves. Effects drawn on a canvas do not read it. */
const MOVE_KEY = "amemo.motion";

const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const reduceQuery = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

function subscribe(f: () => void) {
  subs.add(f);
  const mq = reduceQuery();
  mq?.addEventListener?.("change", f);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === MOVE_KEY) f();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    subs.delete(f);
    mq?.removeEventListener?.("change", f);
    window.removeEventListener("storage", onStorage);
  };
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** What the person chose; "system" when nothing is saved. */
export function readEffectsChoice(): EffectsChoice {
  const v = read(KEY);
  return v === "all" || v === "calm" || v === "off" ? v : "system";
}

let memory: EffectsChoice | null = null;
/** The choice in force: the saved one, or the one kept for this page when there is no storage. */
const chosen = () => memory ?? readEffectsChoice();

/** The level in force: the choice, or «calm» under the system's reduced motion, else «all». */
export function effectsLevel(): EffectsLevel {
  const choice = chosen();
  if (choice !== "system") return choice;
  return reduceQuery()?.matches ? "calm" : "all";
}

export function setEffectsChoice(choice: EffectsChoice) {
  try {
    if (choice === "system") window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, choice);
    memory = null;
  } catch {
    // no storage: the choice lives until reload
    memory = choice;
  }
  emit();
}

export const useEffectsChoice = () =>
  useSyncExternalStore(subscribe, chosen, () => "system" as EffectsChoice);

export const useEffectsLevel = () =>
  useSyncExternalStore(subscribe, effectsLevel, () => "all" as EffectsLevel);

/** Nothing may travel or change its size: the system asks to reduce motion, whatever is chosen here, or the effects
 * are «off». The one reader of that wish: the map, the crystal, the shell and the setup wizard ask it too. */
export const reducedMotion = () => !!reduceQuery()?.matches || chosen() === "off";

export const useReducedMotion = () => useSyncExternalStore(subscribe, reducedMotion, () => false);

/** How the page moves (styles/move.css): «spring» as drawn, «calm» without overshoot, «fade» opacity and colours
 * only, «still» nothing at all (tests). public/boot.js repeats this rule for the first paint. */
export type MoveMode = "spring" | "calm" | "fade" | "still";
export function moveMode(): MoveMode {
  if (read(MOVE_KEY) === "still") return "still";
  if (reducedMotion()) return "fade";
  return chosen() === "calm" ? "calm" : "spring";
}

/** Keeps the mode on <html> true to the setting and the system while the page lives. */
export function watchMove() {
  const root = document.documentElement;
  const apply = () => {
    const mode = moveMode();
    root.dataset.move = mode;
    // the parts of HeroUI take their own reduced path from this attribute
    if (mode === "fade") root.dataset.reduceMotion = "true";
    else delete root.dataset.reduceMotion;
  };
  apply();
  return subscribe(apply);
}

/** Effects drawn as one fixed frame (screenshots): no clock runs. */
export const effectsStill = () => !!read(STILL_KEY);
/** A fixed voice level 0–1 for the still dictation scene (test hook), or null: the microphone decides. */
export const stillVoice = (): number | null => {
  const raw = read(STILL_VOICE_KEY);
  const v = raw === null || raw === "" ? Number.NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
};
/** Where the still save wave is held, 0–1 of its run (test hook: the stored number, else 0.12). */
export const stillWavePoint = () => {
  const v = Number(read(STILL_KEY));
  return v > 0 && v < 1 ? v : 0.12;
};

/** True while the window is shown. Effects unmount their canvases when it is hidden. */
export function useWindowVisible(): boolean {
  return useSyncExternalStore(
    (f) => {
      document.addEventListener("visibilitychange", f);
      return () => document.removeEventListener("visibilitychange", f);
    },
    () => document.visibilityState !== "hidden",
    () => true,
  );
}

let gl2: boolean | null = null;
/** WebGL2 is there and gives a context. Checked once; a test may reset it. */
export function hasWebGL2(): boolean {
  if (gl2 !== null) return gl2;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("webgl2");
    gl2 = !!ctx;
    ctx?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    gl2 = false;
  }
  return gl2;
}
export function resetWebGL2Probe(value: boolean | null = null) {
  gl2 = value;
  fastGl = value;
}

let fastGl: boolean | null = null;
/** WebGL2 drawn by a GPU, not by a software renderer (SwiftShader, llvmpipe, Microsoft Basic Render Driver), where
 * a full-area effect would stall the page. Test hook: amemo.effects.anygl=1 accepts any renderer. */
export function hasFastWebGL2(): boolean {
  if (!hasWebGL2()) return false;
  if (read("amemo.effects.anygl") === "1") return true;
  if (fastGl !== null) return fastGl;
  try {
    const ctx = document.createElement("canvas").getContext("webgl2");
    const info = ctx?.getExtension("WEBGL_debug_renderer_info");
    const renderer = info && ctx ? String(ctx.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    fastGl = !!ctx && !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);
    ctx?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    fastGl = false;
  }
  return fastGl;
}

/** The theme in force on <html> (data-theme), followed live. */
export function useDarkTheme(): boolean {
  return useSyncExternalStore(
    (f) => {
      const mo = new MutationObserver(f);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
      return () => mo.disconnect();
    },
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );
}

let c2d: boolean | null = null;
/** A 2D canvas draws here (the orbs need nothing more). Checked once. */
export function hasCanvas2D(): boolean {
  if (c2d !== null) return c2d;
  try {
    c2d = !!document.createElement("canvas").getContext("2d");
  } catch {
    c2d = false;
  }
  return c2d;
}
export function resetCanvas2DProbe(value: boolean | null = null) {
  c2d = value;
}
