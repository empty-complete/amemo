// The save wave (frame D-03): when a thought is saved from the capture field, a `distortion-waves` wave goes out
// from the save button over the work area. The record is already saved when this runs; the wave only pictures it.
// Not under «calm» or «off», not without WebGL2 on a GPU, not in a hidden window. Any failure is swallowed: the receipt
// line under the field shows the save as before.
import { effectsLevel, effectsStill, hasFastWebGL2, hasWebGL2, stillWavePoint } from "./effects";

type Controller = { destroy: () => void };
let running: Controller | null = null;

export interface WaveRun {
  /** Resolves true when a wave was started, false when the static path stays. */
  started: Promise<boolean>;
}

/** The wave alone, short and quiet: no sparks, no hairline left on the edges; on a dark page a dimmer rim. */
export function waveStyle(dark: boolean) {
  return {
    particleCount: 0,
    particleLife: 0,
    gatherDots: 0,
    hairlineOpacity: 0,
    hairlineLinger: 0,
    hairlineFade: 0,
    travel: 2.2,
    rimFade: 1.6,
    ...(dark ? { strength: 0.16, rimStrength: 0.1 } : { strength: 0.4, rimStrength: 0.4 }),
  };
}

export function canWave(): boolean {
  return (
    effectsLevel() === "all" &&
    typeof document !== "undefined" &&
    document.visibilityState !== "hidden" &&
    // one still frame (screenshots) is cheap anywhere; a running wave needs a GPU
    (effectsStill() ? hasWebGL2() : hasFastWebGL2())
  );
}

/** Starts the wave over `root` from `from` (a viewport rectangle, taken before the button went away). */
export function playSaveWave(root: HTMLElement, content: HTMLElement, from: DOMRect): WaveRun {
  if (!canWave()) return { started: Promise.resolve(false) };
  // whatever the library does or throws, its canvas leaves the work area
  const sweep = () => {
    for (const canvas of root.querySelectorAll(":scope > canvas[data-dw-skip]")) canvas.remove();
  };
  const started = import("./lazy/WaveLive")
    .then(({ WaveController }) => {
      running?.destroy();
      const box = root.getBoundingClientRect();
      const source = { x: from.left - box.left, y: from.top - box.top, w: from.width, h: from.height };
      let wave: InstanceType<typeof WaveController> | null = null;
      let done = false;
      let guard = 0;
      const end = () => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        // let the last frame land before the canvas goes
        window.setTimeout(() => {
          try {
            wave?.destroy();
          } catch {
            // the sweep below removes the canvas
          }
          sweep();
        }, 34);
        if (running === handle) running = null;
      };
      const handle: Controller = { destroy: end };
      running = handle;
      const still = effectsStill();
      // a wave never outlives three seconds, whatever happens to its clock; a still frame stays for the shot
      if (!still) guard = window.setTimeout(end, 3000);
      try {
        wave = new WaveController(root, content);
        wave.update({
          type: "center",
          palette: "mono",
          capture: false,
          live: false,
          prewarm: false,
          reducedMotion: "never",
          source,
          scrub: still ? stillWavePoint() : null,
          waveStyle: waveStyle(document.documentElement.dataset.theme === "dark"),
          onFinish: end,
        });
        if (!still) wave.play({ source });
      } catch {
        end();
        return false;
      }
      return true;
    })
    .catch(() => {
      sweep();
      return false;
    });
  return { started };
}

/** Drops a running wave at once (route change, unmount). */
export function stopSaveWave() {
  running?.destroy();
}
