// The save wave (frame D-03): when a thought is saved on the home page, a soft wave leaves the text field by its own
// outline and runs out over the work area. The record is already saved when this runs; the wave only pictures it.
// Not under «calm» or «off», not without WebGL2 on a GPU, not in a hidden window. Any failure is swallowed: the receipt
// line under the field shows the save as before.
import { effectsLevel, effectsStill, hasFastWebGL2, hasWebGL2, stillWavePoint } from "./effects";
import { FieldWave } from "./fieldWave";

/** The whole run, ms. The front leaves at the first frame and slows down on its way out. */
const RUN = 1600;
/** The field at the start of a wave: pressed in a little, a little out, at rest. */
const GIVE: Keyframe[] = [{ scale: "0.993" }, { scale: "1.003", offset: 0.45 }, { scale: "1" }];

let wave: FieldWave | null = null;
let frame = 0;

export function canWave(): boolean {
  return (
    effectsLevel() === "all" &&
    typeof document !== "undefined" &&
    document.visibilityState !== "hidden" &&
    // one still frame (screenshots) is cheap anywhere; a running wave needs a GPU
    (effectsStill() ? hasWebGL2() : hasFastWebGL2())
  );
}

function ready(): FieldWave | null {
  if (wave && !wave.lost) return wave;
  wave?.free();
  wave = null;
  try {
    wave = new FieldWave();
  } catch {
    // no context or no shader here: the static path stays
  }
  return wave;
}

/** Compiles the shader ahead of time, so the first wave leaves with the press and not a moment later. */
export function warmSaveWave() {
  if (canWave()) ready();
}

/** Sends the wave out from `field` over `root`. The field is measured now, before it is emptied and gets shorter.
 * False when no wave runs: the static path stays. */
export function playSaveWave(root: HTMLElement, field: HTMLElement): boolean {
  if (!canWave()) return false;
  const live = ready();
  if (!live) return false;
  cancelAnimationFrame(frame);
  try {
    live.aim(root, field, document.documentElement.dataset.theme === "dark");
    if (effectsStill()) {
      live.draw(stillWavePoint());
      return true;
    }
    let start = 0;
    const step = (now: number) => {
      start ||= now;
      const at = (now - start) / RUN;
      if (at >= 1 || live.lost) return live.leave();
      live.draw(at);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // the field gives a little and comes back as the wave leaves it
    field.animate(GIVE, { duration: 460, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" });
    return true;
  } catch {
    cancelAnimationFrame(frame);
    live.leave();
    return false;
  }
}

/** Drops the wave and its context at once (route change, unmount). */
export function stopSaveWave() {
  cancelAnimationFrame(frame);
  wave?.free();
  wave = null;
}
