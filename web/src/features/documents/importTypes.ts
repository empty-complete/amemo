// The file kinds «Импорт» takes (literature 8.2, lit-27): kept apart from the window, so the page can route a dropped
// list file to «Импорт» without loading the window's chunk.
export const IMPORT_TYPES = [".bib", ".ris", ".json"];
export const isListFile = (name: string) => IMPORT_TYPES.some((ext) => name.toLowerCase().endsWith(ext));
