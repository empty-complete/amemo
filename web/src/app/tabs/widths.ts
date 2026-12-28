// How wide the tabs are, in px at the usual size of letters (÷ 16 is rem). A tab is as wide as its name; when the room
// ends, the widest of the quiet ones give first, the open one last: it is the title of what is read.
const MOST = 280;
/** A quiet tab: its cross lies over the end of the name. The open one keeps a place for it. */
const QUIET = { beside: 40, least: 96, squeezed: 112 };
const OPEN = { beside: 65, least: 112, squeezed: 176 };

/** The left tools, drag space, «+» and the margin scale with rem. The three window buttons stay 46 px each. */
export function tabRoom(wide: number, unit: number) {
  return Math.max(0, wide - (260 + 96 + 36 + 8) - (3 * 46) / unit);
}

/** The width a tab wants for a name so wide. */
export const wanted = (name: number, open: boolean) => {
  const { beside, least } = open ? OPEN : QUIET;
  return Math.max(least, Math.min(MOST, name + beside));
};

/** The widths in so much room (the gaps are taken off already); at — the open one. */
export function share(wants: readonly number[], at: number, room: number): number[] {
  let quiet = MOST;
  let open = MOST;
  const now = () => wants.map((width, i) => Math.min(width, i === at ? open : quiet));
  const over = () => now().reduce((sum, width) => sum + width, 0) > room;
  while (quiet > QUIET.squeezed && over()) quiet -= 1;
  while (open > OPEN.squeezed && over()) open -= 1;
  return now();
}
