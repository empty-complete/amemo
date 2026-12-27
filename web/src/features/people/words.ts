// What a Pass Card holds: a name and three lines. Light on purpose: the windows that ask for the words stand here
// without the drawing of the card.
export type CardLine = "name" | "about" | "site" | "link";

export const LINE_MAX = 80;
export const ABOUT_MAX = 500;
/** An older «О себе» has up to 500 letters and several lines: no field of one line may take it, or it would lose them. */
export const isLong = (about: string) => about.length > LINE_MAX || about.includes("\n");
