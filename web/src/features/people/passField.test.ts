import { describe, expect, it } from "vitest";
import {
  contrast,
  DRAFT,
  dotsOf,
  type Field,
  fieldOf,
  IN_LIST,
  ON_CARD,
  relief,
  sfc32,
  still,
  stripesOf,
} from "./passField";

const ANNA = "UdHpxOQjVGOYqCspVShRsP00DkAlaoiDmmeZrKs4SZM";
const BORIS = "H3YBM9knk9qkKm9egAPZB5VOVkOIUKTp4TvakOiGW7w";
const base64url = (bytes: number[]) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const bytesOf = (id: string) =>
  [...atob(`${id.replace(/-/g, "+").replace(/_/g, "/")}=`)].map((ch) => ch.charCodeAt(0));
/** An id for the tests: 32 bytes that differ from one number to the next. */
const idOf = (n: number) =>
  base64url(Array.from({ length: 32 }, (_, i) => (n * 37 + i * 101 + n * i * 7) % 256));

function picture(field: Field, shape = ON_CARD, dark = false): Uint8ClampedArray {
  const { wide, tall, paint } = relief(shape);
  const dots = new Uint8ClampedArray(wide * tall * 4);
  paint(still(field, dark), dots);
  return dots;
}
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
/** The widest gap between the channels of one dot: plastic stays under it, a colour is far above. */
function boldest(dots: Uint8ClampedArray): number {
  let most = 0;
  for (let k = 0; k < dots.length; k += 4) {
    if (!dots[k + 3]) continue;
    const [r, g, b] = [dots[k] ?? 0, dots[k + 1] ?? 0, dots[k + 2] ?? 0];
    most = Math.max(most, Math.max(r, g, b) - Math.min(r, g, b));
  }
  return most;
}

/** The part of a normal map that lies below this height. */
function below(height: number): number {
  const step = height / 2000;
  let sum = 0;
  for (let x = step / 2; Math.abs(x) < Math.abs(height); x += step) sum += Math.exp((-x * x) / 2) * step;
  return 0.5 + sum / Math.sqrt(2 * Math.PI);
}
/** The same generator written again on whole numbers of any length: a slip in one of the two shows. */
function reference(id: string): () => number {
  const all = (1n << 32n) - 1n;
  const seed = bytesOf(id);
  const word = (at: number) => seed.slice(at, at + 4).reduce((n, b) => n * 256n + BigInt(b), 0n);
  let [a, b, c, d] = [word(0), word(4), word(8), word(12)];
  const next = () => {
    const t = (a + b + d) & all;
    d = (d + 1n) & all;
    a = b ^ (b >> 9n);
    b = (c * 9n) & all;
    c = (((c << 21n) | (c >> 11n)) + t) & all;
    return Number(t) / 2 ** 32;
  };
  for (let i = 0; i < 15; i++) next();
  return next;
}

describe("the portrait of an id", () => {
  it("draws sfc32 by the book: from a state of zeros come 0, 1, 2, 12, 18874399", () => {
    const next = sfc32([0, 0, 0, 0]);
    expect(Array.from({ length: 5 }, () => next() * 2 ** 32)).toEqual([0, 1, 2, 12, 18874399]);
  });

  it("takes the row, the turn, the levels and the waves from the first 16 bytes, always in one order", () => {
    for (const id of [ANNA, BORIS]) {
      const next = reference(id);
      const field = fieldOf(id);
      expect(field.row).toBe(Math.floor(next() * 8));
      expect(field.turn).toBeCloseTo((next() - 0.5) * 0.62, 12);
      const mass = Array.from(
        { length: 7 },
        (_, i) => (0.5 + next()) * Math.exp(-(((i - 3) / 2.5) ** 2)) * (i === 3 ? 0.72 : 1),
      );
      // every level takes its share of the map; the outer ones are never moved to keep the plastic bare
      const share = (n: number) => mass.slice(0, n).reduce((x, y) => x + y) / mass.reduce((x, y) => x + y);
      expect(below(field.cuts[0] ?? 0)).toBeCloseTo(share(1), 3);
      expect(below(field.cuts[5] ?? 0)).toBeCloseTo(share(6), 3);
      for (let i = 0; i < 20; i++) {
        const angle = ((i + next()) / 20) * 6.2832;
        const size = 0.62 + next() * 0.6;
        const wave = [size * Math.cos(angle), size * Math.sin(angle), next() * 6.283];
        const way = next() < 0.5 ? -1 : 1;
        wave.push(way * (next() < 0.6 ? 1 : 2));
        wave.forEach((v, n) => {
          expect(field.waves[i * 4 + n]).toBeCloseTo(v, 5);
        });
      }
    }
  });

  it("is the same for the same id and another one for another id", () => {
    expect(same(picture(fieldOf(ANNA)), picture(fieldOf(ANNA)))).toBe(true);
    expect(same(picture(fieldOf(ANNA)), picture(fieldOf(BORIS)))).toBe(false);
    expect(same(picture(fieldOf(ANNA), IN_LIST), picture(fieldOf(BORIS), IN_LIST))).toBe(false);
  });

  it("has no colour until there is an id, and no frame round it", () => {
    for (const none of [null, undefined, "", "K7QF-2MXD", 7 as unknown as string])
      expect(fieldOf(none)).toBe(DRAFT);
    expect(boldest(picture(DRAFT))).toBeLessThan(14);
    expect(boldest(picture(DRAFT, ON_CARD, true))).toBeLessThan(14);
    expect(boldest(picture(fieldOf(ANNA)))).toBeGreaterThan(100);
    // outside of the portrait the plastic of the card shows through; the small one has its own
    expect(picture(fieldOf(ANNA))[3]).toBe(0);
    expect(picture(fieldOf(ANNA), IN_LIST)[3]).toBe(255);
  });

  it("leaves the flat plastic bare for every id, and its ring is seen on graphite", () => {
    for (let n = 0; n < 60; n++) {
      const { cuts, dark } = fieldOf(idOf(n));
      expect(cuts[2]).toBeLessThanOrEqual(-0.149);
      expect(cuts[3]).toBeGreaterThanOrEqual(0.149);
      for (let i = 1; i < 6; i++) expect(cuts[i]).toBeGreaterThan(cuts[i - 1] ?? 0);
      expect(contrast([dark[6] ?? 0, dark[7] ?? 0, dark[8] ?? 0], [58, 58, 61])).toBeGreaterThan(2.99);
    }
  });

  it("gives way under the finger before the signature", () => {
    const { wide, tall, paint } = relief(ON_CARD);
    const flat = new Uint8ClampedArray(wide * tall * 4);
    const pressed = new Uint8ClampedArray(wide * tall * 4);
    paint(still(DRAFT, false), flat);
    paint({ ...still(DRAFT, false), press: { x: 79, y: 167, weight: 1 } }, pressed);
    expect(same(pressed, flat)).toBe(false);
    expect(boldest(pressed)).toBeLessThan(14);
  });
});

describe("the marks of an id and of a signature", () => {
  it("draws the stripes from the other half of the id", () => {
    const bytes = bytesOf(ANNA);
    const twin = base64url([...bytes.slice(0, 16), ...bytesOf(BORIS).slice(16)]);
    expect(stripesOf(ANNA)).toBe(stripesOf(ANNA));
    expect(stripesOf(twin)).toBe(stripesOf(BORIS));
    expect(stripesOf(twin)).not.toBe(stripesOf(ANNA));
    expect(stripesOf(null)).toBe("");
  });

  it("draws the dots from the bits of the signature and nothing without one", () => {
    // 4 is 111000 in base64url: three dots, three gaps
    expect(dotsOf("4".repeat(700)).startsWith("M0 0h3v1H0zM6 0h3v1H6z")).toBe(true);
    expect(dotsOf("A".repeat(700))).toBe("");
    expect(dotsOf("4444")).toBe("");
    expect(dotsOf(null)).toBe("");
  });
});
