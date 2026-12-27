// What a Pass Card holds: a name and three lines. Light on purpose: the windows that ask for the words stand here
// without the drawing of the card.
export type CardLine = "name" | "about" | "site" | "link";

export const LINE_MAX = 80;
export const ABOUT_MAX = 500;
/** «Чем занимаетесь» of 0.1.0a19 («О себе») has up to 500 letters and several lines: a field of one line would lose
 * them. */
export const isLong = (about: string) => about.length > LINE_MAX || about.includes("\n");
