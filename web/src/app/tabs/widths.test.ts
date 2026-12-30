import { share, tabRoom, wanted } from "./widths";

const long = Array(12).fill(280) as number[];

test("at every font size the three window controls keep their physical width", () => {
  for (const unit of [0.75, 1, 1.25]) {
    const room = tabRoom(1280 / unit, unit);
    expect((room + 260 + 96 + 36 + 8) * unit + 138).toBeCloseTo(1280);
  }
});

test("a tab is as wide as its name, the open one keeps a place for its cross", () => {
  expect(wanted(100, false)).toBe(140);
  expect(wanted(100, true)).toBe(165);
  expect([wanted(10, false), wanted(10, true)]).toEqual([96, 112]);
  expect([wanted(900, false), wanted(900, true)]).toEqual([280, 280]);
});

test("when the room ends the widest quiet tabs give first, the open one last and never under 176", () => {
  // enough room: nobody gives
  expect(share([280, 120, 200], 0, 600)).toEqual([280, 120, 200]);
  // the short name keeps its width
  expect(share([280, 120, 200, 260], 0, 700)).toEqual([280, 120, 150, 150]);
  expect(share([280, 280, 280], 1, 460)).toEqual([112, 236, 112]);
  expect(share(long, 3, 700)).toEqual(long.map((_, i) => (i === 3 ? 176 : 112)));
  // a short tab is never made wider
  expect(share([96, 176, 96], 1, 10)).toEqual([96, 176, 96]);
});
