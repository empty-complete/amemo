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
  /** The microphone button's centre and radius: no bar reaches it. */
  mic?: { x: number; y: number; r: number } | null;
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
  const maxH = Math.max(8, 2 * (cy - 12));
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

  // the pull: 0.3 in silence (the core still draws a little), 1 for a loud voice
  const pull = 0.3 + 0.7 * Math.min(1, Math.max(0, loud) * 1.25);
  const half = Math.max(cx, width - cx);
  // where the pull begins: the louder the voice, the further out it reaches
  const reach = r + (half - r) * (0.28 + 0.5 * pull);
  // the bar height left free at the core's edge: the bars squeeze into a funnel
  const throat = r * (2 - 0.5 * pull);
  for (const [side, lane] of [
    [-1, lanes[0]],
    [1, lanes[1]],
  ] as const) {
    const edge = side < 0 ? cx : width - cx;
    lane.values.forEach((value, i) => {
      const d = edge - (i * SPACING + lane.phase); // distance from the centre
      if (d < r) return;
      // breath: in silence the bars stay as dots that swell and settle slowly, never still
      const breath = 0.5 + 0.5 * Math.sin(t * 1.3 - d * 0.045);
      let h = Math.max(2 + 1.6 * breath, value * maxH);
      const e = smooth(reach, r, d); // 0 out of reach, 1 at the core's edge
      // the bars crowd together toward the core
      const dd = r + (d - r) * (1 - 0.62 * pull * e);
      // shorter as they near the core: the funnel, then the squeeze
      const room = throat + (maxH - throat) * (1 - e) ** 1.6;
      h = Math.min(h, room) * (1 - 0.25 * e * pull);
      // and they fade into it
      const fade = smooth(r * 1.02, r * (1.2 + 0.15 * pull), dd);
      // the middle of a bar is drawn ahead of its ends, toward the core; never past the core's edge
      // only real bars bend; the quiet dots stay dots (no chevrons next to the core)
      const bend = Math.max(0, Math.min(e * e * pull * Math.max(0, h - 10) * 0.85, dd - r));
      const x = cx + side * dd;
      const ends = smooth(0, 36, Math.min(x, width - x)); // soft at the card's edges
      const lit = 1 + 0.6 * e * pull; // a little brighter just before the core takes them
      ctx.globalAlpha = Math.min(1, (0.3 + 0.5 * Math.min(1, value * 1.6 + 0.15)) * lit) * fade * ends;
      ctx.lineWidth = BAR * (1 - 0.35 * e);
      ctx.beginPath();
      ctx.moveTo(x, cy - h / 2);
      ctx.quadraticCurveTo(x - side * 2 * bend, cy, x, cy + h / 2);
      ctx.stroke();
    });
  }
  ctx.globalAlpha = 1;

  // the bars give way to the text line at the bottom and to the microphone in the corner
  ctx.globalCompositeOperation = "destination-out";
  const foot = ctx.createLinearGradient(0, height - g.foot - 10, 0, height - g.foot + 4);
  foot.addColorStop(0, "rgba(0,0,0,0)");
  foot.addColorStop(1, "rgba(0,0,0,1)");
  ctx.fillStyle = foot;
  ctx.fillRect(0, height - g.foot - 10, width, g.foot + 10);
  if (g.mic) {
    // a clear zone: nothing within 10 px of the button, a soft fade 14 px further out
    const inner = g.mic.r + 10;
    const outer = inner + 14;
    const m = ctx.createRadialGradient(g.mic.x, g.mic.y, inner, g.mic.x, g.mic.y, outer);
    m.addColorStop(0, "rgba(0,0,0,1)");
    m.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = m;
    ctx.fillRect(g.mic.x - outer, g.mic.y - outer, outer * 2, outer * 2);
  }
  ctx.globalCompositeOperation = "source-over";

  // a faint glow of the ink round the core, stronger with the voice: it outlines the dark core on a dark card
  const glow = 0.35 + 0.65 * Math.min(1, Math.max(0, loud) * 1.25);
  ctx.lineWidth = r * 0.1;
  for (let k = 0; k < 6; k++) {
    ctx.globalAlpha = 0.13 * glow * (1 - k / 6);
    ctx.beginPath();
    ctx.arc(cx, cy, r * (1.04 + k * 0.1), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // the core: dark, with a soft edge
  const grad = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r * 1.08);
  grad.addColorStop(0, look.core);
  grad.addColorStop(0.86, look.core);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.08, 0, Math.PI * 2);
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
