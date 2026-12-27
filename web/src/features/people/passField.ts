// The portrait of a Pass Card: a smooth field of waves lifts and presses the plastic, and a colour shows on
// every height that is no longer flat. The id gives all of it (the waves, the row of colours, how much each level
// takes), so an id looks the same on every computer and no picture is ever loaded. Only numbers here: no
// canvas, no clock, no library. One frame of the card is 136 × 160 heights of 20 waves and 201 × 237 dots: about
// five million additions and products.

/** Lengths are units of the card, 300 × 476; the portrait has its centre at (79, 167) and is 108 × 128. */
export type Shape = {
  /** css pixels of the canvas */
  width: number;
  height: number;
  /** where its corner lies on the card */
  left: number;
  top: number;
  /** units of the card in one css pixel: 1 on the card, more in a list */
  unit: number;
  /** heights and dots in one css pixel */
  cells: number;
  density: number;
  /** paints the plastic as well: the small portrait has no card under it */
  solid?: boolean;
};
export const ON_CARD: Shape = {
  width: 134,
  height: 158,
  left: 12,
  top: 88,
  unit: 1,
  cells: 1,
  density: 1.5,
};
export const IN_LIST: Shape = {
  width: 32,
  height: 32,
  left: 23,
  top: 111,
  unit: 3.5,
  cells: 2,
  density: 2,
  solid: true,
};

/** What an id gives. draft: no checked key behind it, so the relief has no colour. */
export type Field = {
  draft: boolean;
  row: number;
  turn: number;
  /** heights between the seven levels: below the first three and above the last three a colour shows */
  cuts: Float32Array;
  /** seven colours of the levels in each theme, 0–255 */
  light: Float32Array;
  dark: Float32Array;
  /** of each wave: turns across, turns down, phase, speed */
  waves: Float32Array;
};

type Rgb = readonly [number, number, number];
type Draw = () => number;

const WAVES = 20;
/** The waves come back to their places after this many seconds. */
const LOOP = 18;
const TURN = 6.283;
/** One scale of hills: noise 0.2 as the owner fixed it. */
const SCALE = (TURN * (1.3 + 0.2 * 0.2 * 6.5 + 0.2 * 1.6)) / 97;
const RELIEF = 3.2;
/** Heights near the flat plastic stay bare for every id: a level at zero would colour the edge of the portrait. */
const FREE = [0.15, 0.3, 0.45];
const PLASTIC: Record<"light" | "dark", readonly [Rgb, Rgb]> = {
  light: [
    [243, 242, 236],
    [224, 222, 214],
  ],
  dark: [
    [58, 58, 61],
    [41, 41, 44],
  ],
};
/** A dark ground, neon in the middle, acid on the tops; the id takes one row and turns its hues a little. */
const ROWS = [
  "0b0221 2b0a9e 5a14ff c10fff ff1fae ff7550 fff23d",
  "05010f 1c08b0 0050ff 00a8ff 00ffd5 7dff2e f4ff1a",
  "10002b 4400c2 9b00ff ff00cc ff4d8d 45eeff e2ffff",
  "07040d 2d006e 7800ff ff00e1 ff2a5f b4ff00 f3ff9c",
  "020b14 003a5c 0077ff 5b2bff ff12b8 ff8a1f fff75e",
  "0d0014 5c0046 d4006e ff2d2d ff8b00 ffe800 7dfff0",
  "000d12 004d4a 00a86b 00ff85 c6ff00 ff3df2 ffe3fb",
  "09001c 3a00a8 0047ff 00d9ff ff2bd6 ff9de6 f8ff52",
];

const at = (list: Float32Array, i: number) => list[i] as number;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (from: number, to: number, v: number) => {
  const x = clamp((v - from) / (to - from));
  return x * x * (3 - 2 * x);
};

/** sfc32: 128 bits of state, so two ids meet in one portrait only when their first 16 bytes are the same. */
export function sfc32(seed: readonly [number, number, number, number]): Draw {
  let [a, b, c, d] = seed;
  return () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/** The 32 bytes of an id (a SHA-256 already, so nothing is hashed again); null when it is not an id. */
function bytesOf(id: unknown): Uint8Array | null {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const raw = atob(`${id.replace(/-/g, "+").replace(/_/g, "/")}=`);
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}

/** Four words of the id from this byte on, and the first draws thrown away. */
function drawFrom(bytes: Uint8Array, from: number): Draw {
  const words = new DataView(bytes.buffer, bytes.byteOffset);
  const next = sfc32([
    words.getUint32(from),
    words.getUint32(from + 4),
    words.getUint32(from + 8),
    words.getUint32(from + 12),
  ]);
  for (let i = 0; i < 15; i++) next();
  return next;
}

/** The relief of a card nobody has signed yet: the same one for everybody. */
function drawPlain(): Draw {
  let h = 2166136261;
  for (const ch of "pkamemo") h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const next = () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
  for (let i = 0; i < 9; i++) next();
  return next;
}

const toLinear = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => {
  const x = clamp(v);
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
};
const hex = (s: string): Rgb => [
  Number.parseInt(s.slice(0, 2), 16),
  Number.parseInt(s.slice(2, 4), 16),
  Number.parseInt(s.slice(4, 6), 16),
];

/** sRGB to OKLCH and back: the hue turns while the lightness stays. */
function toOklch(c: Rgb): Rgb {
  const r = toLinear(c[0]);
  const g = toLinear(c[1]);
  const b = toLinear(c[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(x, y), Math.atan2(y, x)];
}
function fromOklch([light, chroma, hue]: Rgb): Rgb {
  const x = chroma * Math.cos(hue);
  const y = chroma * Math.sin(hue);
  const l = (light + 0.3963377774 * x + 0.2158037573 * y) ** 3;
  const m = (light - 0.1055613458 * x - 0.0638541728 * y) ** 3;
  const s = (light - 0.0894841775 * x - 1.291485548 * y) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const luminance = (c: Rgb) => 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** On graphite the ring round a valley gets lighter until it stands out by 3 : 1; the hue stays. */
function ringOnDark(c: Rgb): Rgb {
  const [start, chroma, hue] = toOklch(c);
  let light = start;
  let out = c;
  while (contrast(out, PLASTIC.dark[0]) < 3 && light < 0.9) {
    light += 0.01;
    out = fromOklch([light, chroma, hue]);
  }
  return out;
}

/** The height below which this share of the map lies (the map is close to a normal one). */
function heightOf(share: number): number {
  let low = -4;
  let high = 4;
  for (let i = 0; i < 30; i++) {
    const z = (low + high) / 2;
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const poly =
      t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    const tail = 0.39894228 * Math.exp((-z * z) / 2) * poly;
    if ((z > 0 ? 1 - tail : tail) < share) low = z;
    else high = z;
  }
  return low;
}

/** The order of the draws is part of the look of an id: row, turn, seven masses, then five for every wave. */
function make(next: Draw, draft: boolean): Field {
  const row = Math.floor(next() * ROWS.length);
  const turn = (next() - 0.5) * 0.62;
  const light = (ROWS[row] as string).split(" ").map((s, i): Rgb => {
    if (i === 0) return hex(s);
    const [l, c, h] = toOklch(hex(s));
    return fromOklch([l, c, h + turn]);
  });
  const dark = light.map((c, i) => (i === 2 ? ringOnDark(c) : c));
  const mass = light.map((_, i) => (0.5 + next()) * Math.exp(-(((i - 3) / 2.5) ** 2)) * (i === 3 ? 0.72 : 1));
  const all = mass.reduce((x, y) => x + y);
  let sum = 0;
  const cuts = mass.slice(0, 6).map((m, i) => {
    sum += m;
    const cut = heightOf(sum / all);
    return i < 3 ? Math.min(cut, -(FREE[2 - i] as number)) : Math.max(cut, FREE[i - 3] as number);
  });
  const waves = Array.from({ length: WAVES }, (_, i) => {
    const angle = ((i + next()) / WAVES) * 6.2832;
    const size = 0.62 + next() * 0.6;
    const phase = next() * TURN;
    const way = next() < 0.5 ? -1 : 1;
    return [size * Math.cos(angle), size * Math.sin(angle), phase, way * (next() < 0.6 ? 1 : 2)];
  });
  return {
    draft,
    row,
    turn,
    cuts: Float32Array.from(cuts),
    light: Float32Array.from(light.flat()),
    dark: Float32Array.from(dark.flat()),
    waves: Float32Array.from(waves.flat()),
  };
}

export const DRAFT: Field = make(drawPlain(), true);

/** The field of an id; without one, or with something else, the relief without a colour. */
export function fieldOf(id: string | null | undefined): Field {
  const bytes = bytesOf(id);
  return bytes ? make(drawFrom(bytes, 0), false) : DRAFT;
}

/** The stripes under the lines, a path in a box 260 × 36: from the other half of the id. */
export function stripesOf(id: string | null | undefined): string {
  const bytes = bytesOf(id);
  if (!bytes) return "";
  const next = drawFrom(bytes, 16);
  let path = "";
  for (let x = 0; x < 257; ) {
    const wide = 1 + Math.floor(next() * 3.4);
    path += `M${x} 0h${Math.min(wide, 260 - x)}v36H${x}z`;
    x += wide + 1 + Math.floor(next() * 3);
  }
  return path;
}

export const DOTS = { across: 104, down: 38 };
/** The dots on the back, a path in a box 104 × 38: the first bits of the signature itself; "" without one. */
export function dotsOf(sig: string | null | undefined): string {
  if (!sig || !/^[A-Za-z0-9_-]+$/.test(sig) || sig.length * 6 < DOTS.across * DOTS.down) return "";
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bit = (n: number) => (letters.indexOf(sig[Math.floor(n / 6)] as string) >> (5 - (n % 6))) & 1;
  let path = "";
  for (let y = 0; y < DOTS.down; y++)
    for (let x = 0; x < DOTS.across; x++) {
      const start = x;
      while (x < DOTS.across && bit(y * DOTS.across + x)) x++;
      if (x > start) path += `M${start} ${y}h${x - start}v1H${start}z`;
    }
  return path;
}

export type Frame = {
  /** seconds; the waves come round after 18 */
  time: number;
  from: Field;
  to: Field;
  /** 0–1: how far `from` has become `to`, waves first, then the colours */
  growth: number;
  /** how high the field stands over the plastic, 1 at rest */
  rise: number;
  /** the finger on the plastic: its place on the card and its weight, 0–1 */
  press?: { x: number; y: number; weight: number };
  dark: boolean;
};
/** The picture that stands: the same moment for every still portrait. */
export const still = (field: Field, dark: boolean): Frame => ({
  time: 3,
  from: field,
  to: field,
  growth: 1,
  rise: 1,
  dark,
});

export type Relief = {
  /** the size of the picture in dots */
  wide: number;
  tall: number;
  /** writes one frame, four bytes a dot */
  paint: (frame: Frame, dots: Uint8ClampedArray) => void;
};

export function relief(shape: Shape): Relief {
  const { width, height, left, top, unit, cells, density, solid = false } = shape;
  const wide = Math.round(width * density);
  const tall = Math.round(height * density);
  const cols = Math.ceil(width * cells) + 2;
  const rows = Math.ceil(height * cells) + 2;
  const onCardX = (col: number) => left + (col / cells) * unit;
  const onCardY = (row: number) => top + (row / cells) * unit;

  const heights = new Float32Array(cols * rows);
  // the portrait has no frame: its field dies away towards the edge
  const mask = new Float32Array(cols * rows);
  for (let y = 0, o = 0; y < rows; y++)
    for (let x = 0; x < cols; x++, o++) {
      const across = Math.abs((onCardX(x) - 79) / 54) ** 2.7;
      const down = Math.abs((onCardY(y) - 167) / 64) ** 2.7;
      mask[o] = 1 - smooth(0.6, 1.13, (across + down) ** (1 / 2.7));
    }

  const cosX = new Float32Array(cols * WAVES);
  const sinX = new Float32Array(cols * WAVES);
  const cosY = new Float32Array(WAVES);
  const sinY = new Float32Array(WAVES);
  /** Lays the waves of a field over the map; more: on top of those that lie there. */
  function lay({ waves }: Field, time: number, gain: number, more: boolean) {
    const clock = (time * TURN) / LOOP;
    const high = Math.sqrt(2 / WAVES) * gain;
    for (let x = 0; x < cols; x++)
      for (let q = 0; q < WAVES; q++) {
        const f = at(waves, q * 4) * SCALE * onCardX(x);
        cosX[x * WAVES + q] = Math.cos(f) * high;
        sinX[x * WAVES + q] = Math.sin(f) * high;
      }
    for (let y = 0, o = 0; y < rows; y++) {
      for (let q = 0; q < WAVES; q++) {
        const w = q * 4;
        const f = at(waves, w + 1) * SCALE * onCardY(y) + at(waves, w + 2) + at(waves, w + 3) * clock;
        cosY[q] = Math.cos(f);
        sinY[q] = Math.sin(f);
      }
      for (let x = 0; x < cols; x++, o++) {
        if (at(mask, o) === 0) {
          heights[o] = 0;
          continue;
        }
        let sum = 0;
        for (let q = 0, c = x * WAVES; q < WAVES; q++, c++)
          sum += at(cosX, c) * at(cosY, q) - at(sinX, c) * at(sinY, q);
        heights[o] = more ? at(heights, o) + sum : sum;
      }
    }
  }

  function paint(frame: Frame, dots: Uint8ClampedArray) {
    const { time, from, to, growth, rise, press, dark } = frame;
    const blend = smooth(0.08, 0.72, growth);
    const even = 1 / Math.hypot(1 - blend, blend);
    if (blend < 1) lay(from, time, (1 - blend) * even, false);
    if (blend > 0) lay(to, time, blend * even, blend < 1);

    const field = growth < 0.4 ? from : to;
    const inked = growth < 0.4 ? 1 - smooth(0, 0.4, growth) : smooth(0.4, 1, growth);
    const ink = field.draft ? 0 : inked;
    // bare plastic gives way under the finger more than the coloured one
    const push = (press?.weight ?? 0) > 0.01 ? (press?.weight ?? 0) * (0.5 + 0.8 * (1 - ink)) : 0;
    const pushX = press?.x ?? 0;
    const pushY = press?.y ?? 0;
    for (let y = 0, o = 0; y < rows; y++)
      for (let x = 0; x < cols; x++, o++) {
        const edge = at(mask, o);
        if (edge === 0) continue;
        let h = at(heights, o) * rise;
        if (push) h += push * Math.exp(-((onCardX(x) - pushX) ** 2 + (onCardY(y) - pushY) ** 2) / 800);
        heights[o] = h * edge;
      }

    // the colours come from the tops and the bottoms: without ink no height reaches them
    const lift = ink ? 3.4 * (1 - ink) : Number.POSITIVE_INFINITY;
    const cuts = field.cuts.map((v, i) => (i < 3 ? v - lift : v + lift));
    const colours = dark ? field.dark : field.light;
    const [near, far] = dark ? PLASTIC.dark : PLASTIC.light;
    const shade = dark ? 0.62 : 1;
    const bright = dark ? 0.95 : 0.075;
    const dim = dark ? 0.4 : 0.34;
    for (let j = 0, k = 0; j < tall; j++) {
      const v = (j / density) * cells;
      const row = Math.floor(v);
      const fy = v - row;
      // the plastic of the whole card runs from its corner to (90, 476)
      const down = (top + (j / density) * unit) * 476;
      for (let i = 0; i < wide; i++, k += 4) {
        const u = (i / density) * cells;
        const col = Math.floor(u);
        const fx = u - col;
        const o = row * cols + col;
        const a = at(heights, o);
        const b = at(heights, o + 1);
        const c = at(heights, o + cols);
        const d = at(heights, o + cols + 1);
        const h = (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
        if (h === 0 && !solid) {
          dots[k + 3] = 0;
          continue;
        }
        const deep = clamp(((left + (i / density) * unit) * 90 + down) / (90 * 90 + 476 * 476));
        let red = near[0] + (far[0] - near[0]) * deep;
        let green = near[1] + (far[1] - near[1]) * deep;
        let blue = near[2] + (far[2] - near[2]) * deep;
        if (h !== 0) {
          // light from above and a little from the left; e below: distance to a level in css pixels
          const gx = ((b - a) * (1 - fy) + (d - c) * fy) * cells;
          const gy = ((c - a) * (1 - fx) + (d - b) * fx) * cells;
          const steep = Math.sqrt(gx * gx + gy * gy) + 1e-4;
          const lit = gx * 0.543 + gy * 0.84;
          const side = lit / steep;
          if (h > at(cuts, 3) - steep * 9)
            for (let l = 3; l < 6; l++) {
              const e = (h - at(cuts, l)) / steep;
              if (e < -9) break;
              if (e < 0.4) {
                const f = 1 - 0.34 * shade * Math.exp(-Math.max(-e * unit, 0) / 3.2) * (0.5 + 0.5 * side);
                red *= f;
                green *= f;
                blue *= f;
              }
              const over = clamp(e * density + 0.5);
              if (over > 0) {
                const z = (l + 1) * 3;
                red += (at(colours, z) - red) * over;
                green += (at(colours, z + 1) - green) * over;
                blue += (at(colours, z + 2) - blue) * over;
                if (e < 3 && side < 0) {
                  const f = -side * 46 * Math.exp((-e * e) / 1.7);
                  red += f;
                  green += f;
                  blue += f;
                }
              }
            }
          if (h < at(cuts, 2) + steep)
            for (let l = 2; l >= 0; l--) {
              const e = (at(cuts, l) - h) / steep;
              const over = clamp(e * density + 0.5);
              if (over <= 0) break;
              const z = l * 3;
              red += (at(colours, z) - red) * over;
              green += (at(colours, z + 1) - green) * over;
              blue += (at(colours, z + 2) - blue) * over;
              if (e < 10) {
                const f = 1 - 0.32 * shade * Math.exp(-Math.max(e * unit, 0) / 3.4) * (0.5 - 0.5 * side);
                red *= f;
                green *= f;
                blue *= f;
              }
            }
          const slope = lit / unit;
          const tilt = -slope * 7.5;
          const s = tilt / Math.sqrt(1 + tilt * tilt);
          const plain = 1 + s * (s > 0 ? bright : dim);
          const full = 1 + Math.min(0.24, Math.max(-0.22, -slope * RELIEF));
          const f = full * ink + plain * (1 - ink);
          red *= f;
          green *= f;
          blue *= f;
        }
        dots[k] = red;
        dots[k + 1] = green;
        dots[k + 2] = blue;
        dots[k + 3] = 255;
      }
    }
  }
  return { wide, tall, paint };
}
