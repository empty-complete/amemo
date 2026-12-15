// The dictation scene's spectrum: thin vertical bars, fed by the microphone, travel from both edges of the card
// toward its centre, where a dark core draws them in. Near the core the bars bend, shorten, crowd together and fade
// into it; the louder the voice, the stronger the pull. Plain 2D canvas, one frame per animation frame.

export interface SpectrumInput {
  /** Voice level 0–1, read once per frame. */
  level: () => number;
  /** Band energies 0–1, low to high. */
  bands: () => ArrayLike<number>;
}

export interface SpectrumLook {
  /** Bar colour (the text colour). */
  ink: string;
  /** Core colour. */
  core: string;
  /** Draw the core and the pull; false: a plain level line («calm»). */
  pull: boolean;
}

export interface Geometry {
  width: number;
  height: number;
  /** Centre of the core, CSS px. */
  cx: number;
  cy: number;
  /** Core radius. */
  r: number;
  /** Centre of the microphone button, kept clear of bars. */
  mic?: { x: number; y: number };
  /** Height of the text line at the bottom, where the bars fade out. */
  foot: number;
}

const SPACING = 5; // px between bars
const SPEED = 96; // px a second toward the centre
const BAR = 1.6; // bar width

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** One side's travelling bars: index 0 is the newest, at the card's edge. */
export class Lane {
  values: number[] = [];
  phase = 0;
  constructor(private readonly count: number) {
    this.values = new Array(count).fill(0);
  }
  /** Moves the bars by `dt` seconds; a new bar of height `next()` enters at the edge each SPACING. */
  step(dt: number, next: () => number) {
    this.phase += SPEED * dt;
    while (this.phase >= SPACING) {
      this.phase -= SPACING;
      this.values.unshift(next());
      this.values.length = this.count;
    }
  }
}

/** The value a new bar takes: the level, shaped by one band so neighbours differ like a recorded waveform. */
export function barValue(level: number, band: number, seed: number) {
  const v = level * (0.55 + 0.45 * band) * (0.82 + 0.18 * Math.sin(seed * 12.9898));
  return Math.min(1, v * 1.35);
}

/**
 * Draws one frame. `loud` is the smoothed level (drives the pull); `t` the time in seconds (drives the breath in
 * silence). Exported for a deterministic still frame.
 */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  g: Geometry,
  lanes: [Lane, Lane],
  loud: number,
  t: number,
  look: SpectrumLook,
) {
  const { width, height, cx, cy, r } = g;
  ctx.clearRect(0, 0, width, height);
  const maxH = Math.min(2 * (cy - 7), r * 3.2);
  const reach = r * 3.8; // where the pull begins, from the centre
  ctx.lineCap = "round";
  ctx.strokeStyle = look.ink;

  if (!look.pull) {
    // «calm»: a plain level line either side of the ring, no bars, no pull
    const half = (width / 2 - r * 1.25 - 28) * (0.15 + 0.85 * Math.min(1, loud * 1.4)); // clear of the card's edges
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - r * 1.25 - half, cy);
    ctx.lineTo(cx - r * 1.25, cy);
    ctx.moveTo(cx + r * 1.25, cy);
    ctx.lineTo(cx + r * 1.25 + half, cy);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }

  const pull = 0.55 + 1.1 * Math.min(1, loud * 1.3);
  for (const [side, lane] of [
    [-1, lanes[0]],
    [1, lanes[1]],
  ] as const) {
    const edge = side < 0 ? cx : width - cx;
    lane.values.forEach((value, i) => {
      const d = edge - (i * SPACING + lane.phase); // distance from the centre
      if (d < r * 0.6) return;
      // breath: in silence the bars stay as dots that swell and settle slowly, never still
      const breath = 0.5 + 0.5 * Math.sin(t * 1.3 - d * 0.045);
      let h = Math.max(2 + 1.6 * breath, value * maxH);
      // the pull: inside `reach` the bars crowd toward the core, shorten, bend and fade into it
      const e = smooth(reach, r, d);
      const dd = d - e * e * (d - r) * 0.7 * pull;
      if (dd <= r * 0.82) return;
      h *= 1 - 0.78 * e;
      const fade = smooth(r * 0.82, r * 1.45, dd);
      // the ends lean toward the core, never past its edge
      const bend = Math.min(e * h * 0.8 * pull, dd - r * 0.9);
      const x = cx + side * dd;
      const ends = smooth(0, 36, Math.min(x, width - x)); // soft at the card's edges
      ctx.globalAlpha = (0.32 + 0.5 * Math.min(1, value * 1.6 + 0.15)) * fade * ends;
      ctx.lineWidth = BAR * (1 - 0.45 * e);
      ctx.beginPath();
      ctx.moveTo(x - side * bend, cy - h / 2);
      ctx.quadraticCurveTo(x + side * bend * 0.35, cy, x - side * bend, cy + h / 2);
      ctx.stroke();
    });
  }
  ctx.globalAlpha = 1;

  // the bars give way to the text line at the bottom and to the microphone in the corner
  ctx.globalCompositeOperation = "destination-out";
  const foot = ctx.createLinearGradient(0, height - g.foot - 14, 0, height - g.foot + 6);
  foot.addColorStop(0, "rgba(0,0,0,0)");
  foot.addColorStop(1, "rgba(0,0,0,1)");
  ctx.fillStyle = foot;
  ctx.fillRect(0, height - g.foot - 14, width, g.foot + 14);
  if (g.mic) {
    const m = ctx.createRadialGradient(g.mic.x, g.mic.y, 16, g.mic.x, g.mic.y, 34);
    m.addColorStop(0, "rgba(0,0,0,1)");
    m.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = m;
    ctx.fillRect(g.mic.x - 34, g.mic.y - 34, 68, 68);
  }
  ctx.globalCompositeOperation = "source-over";

  // the core: dark, soft-edged, a little larger when the voice is loud
  const core = r * (0.96 + 0.06 * Math.min(1, loud));
  const grad = ctx.createRadialGradient(cx, cy, core * 0.2, cx, cy, core * 1.16);
  grad.addColorStop(0, look.core);
  grad.addColorStop(0.78, look.core);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, core * 1.16, 0, Math.PI * 2);
  ctx.fill();
}

/** A deterministic history, shaped like speech: groups of tall bars with quiet dots between (still frames). */
export function stillLanes(count: number, level: number): [Lane, Lane] {
  const make = (shift: number) => {
    const lane = new Lane(count);
    // counted from the centre, so a word is always just reaching the core, whatever the card's width
    lane.values = lane.values.map((_, i) => {
      const k = count - i + shift;
      const word = Math.max(0, Math.sin(k * 0.42) * Math.sin(k * 0.13 + 1));
      return word > 0.18 ? barValue(level * (0.6 + 0.4 * word), Math.abs(Math.sin(k * 1.7)), k) : 0;
    });
    lane.phase = 2;
    return lane;
  };
  return [make(0), make(9)];
}

/** Bars per side for a card of this width. */
export const laneCount = (width: number) => Math.ceil(width / 2 / SPACING) + 2;
