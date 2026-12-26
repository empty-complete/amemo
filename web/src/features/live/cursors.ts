// The colours of people in a shared text (spec «Сейчас», «Общий редактор»): the server gives each person a number
// 0–7 in the room; the same number is the same colour on every screen. Both themes: the cursor line and the name
// use the strong colour, a selection the light one.
export const COLORS: readonly { color: string; light: string }[] = [
  { color: "#2f6fdd", light: "#2f6fdd33" },
  { color: "#c2410c", light: "#c2410c33" },
  { color: "#15803d", light: "#15803d33" },
  { color: "#9333ea", light: "#9333ea33" },
  { color: "#b45309", light: "#b4530933" },
  { color: "#0e7490", light: "#0e749033" },
  { color: "#be185d", light: "#be185d33" },
  { color: "#4d7c0f", light: "#4d7c0f33" },
];

/** The awareness user of y-codemirror.next: the name shown at the cursor and its colours. */
export function userOf(name: string | null | undefined, color: number | null | undefined, someone: string) {
  const c = COLORS[(((color ?? 0) % COLORS.length) + COLORS.length) % COLORS.length] ?? COLORS[0];
  return { name: name?.trim() || someone, color: c?.color ?? "#2f6fdd", colorLight: c?.light ?? "#2f6fdd33" };
}
