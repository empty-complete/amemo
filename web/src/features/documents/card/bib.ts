// The block bib of a document card (literature, design 5.2–5.5): which of the seventeen types it is, the fields the
// form shows at once and under «Ещё поля», how a date and a list of names are edited as text, and the link that opens
// the work when its file is not here (DOI or address; nothing is asked before the press, П6.32).

export type Bib = Record<string, unknown>;
export type Name = { family?: string; given?: string; literal?: string };
export type CardType = {
  code: string;
  csl: string;
  genre: string | null;
  name: { ru: string; en: string };
  fields: string[];
};

/** The fields of a list of names (CSL name variables). */
export const NAMES = new Set(["author", "editor", "translator"]);
/** The fields of a date (CSL date variables). */
export const DATES = new Set(["issued", "accessed", "submitted"]);
/** Every field the form knows, in its order; a field of the card outside the list comes last under its own name. */
export const ALL = [
  "author",
  "editor",
  "translator",
  "title",
  "title-short",
  "container-title",
  "collection-title",
  "volume",
  "issue",
  "page",
  "number-of-pages",
  "number-of-volumes",
  "edition",
  "issued",
  "submitted",
  "publisher",
  "publisher-place",
  "number",
  "authority",
  "genre",
  "status",
  "event-title",
  "event-place",
  "DOI",
  "ISBN",
  "ISSN",
  "URL",
  "accessed",
  "abstract",
  "note",
  "keyword",
];
/** The fields that go to a cloud crystal (cards.WIRE_FIELDS and an open URL); the rest stays at home (design 10.3). */
export const WIRE = new Set([
  "type",
  "title",
  "title-short",
  "author",
  "editor",
  "translator",
  "container-title",
  "collection-title",
  "volume",
  "issue",
  "page",
  "number-of-pages",
  "number-of-volumes",
  "edition",
  "issued",
  "publisher",
  "publisher-place",
  "number",
  "authority",
  "genre",
  "status",
  "event-title",
  "event-place",
  "DOI",
  "ISBN",
  "ISSN",
  "language",
  "URL",
]);
/** The fields «Латиницей» prints from the Latin form of a card (bib_en), in the order of the form. */
const LATIN = [
  "author",
  "editor",
  "translator",
  "title",
  "title-short",
  "container-title",
  "collection-title",
  "edition",
  "publisher",
  "publisher-place",
  "number",
  "authority",
  "genre",
  "event-title",
  "event-place",
];
/** Kept by the form but never shown as a field: the type is the list «Тип», the label is «Метка» below the form. */
const OWN = new Set(["type", "language", "citation-key"]);
const DATE = /^(\d{1,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/;

/** The code of the type of a card: its CSL type, and for a thesis its genre; another CSL type is its own code. */
export function typeOf(bib: Bib, types: CardType[]): string {
  const csl = typeof bib.type === "string" && bib.type ? bib.type : "document";
  const same = types.filter((t) => t.csl === csl);
  if (!same.length) return csl;
  const genre = typeof bib.genre === "string" ? bib.genre.trim().toLowerCase() : "";
  const found = same.find((t) => t.genre && t.genre === genre) ?? same.find((t) => !t.genre) ?? same[0];
  return found?.code ?? csl;
}

/** The body after the person chose a type: the CSL type and, for a type with a genre, that genre. */
export function withType(bib: Bib, code: string, types: CardType[]): Bib {
  const type = types.find((t) => t.code === code);
  if (!type) return bib;
  const next: Bib = { ...bib, type: type.csl };
  const genres = new Set(types.map((t) => t.genre).filter(Boolean));
  if (type.genre) next.genre = type.genre;
  else if (typeof next.genre === "string" && genres.has(next.genre)) delete next.genre;
  return next;
}

/** The fields shown at once (the type's own, then language) and the rest under «Ещё поля». */
export function fieldsOf(bib: Bib, code: string, types: CardType[]): { first: string[]; more: string[] } {
  const own = types.find((t) => t.code === code)?.fields ??
    types.find((t) => t.code === "document")?.fields ?? ["title"];
  const first = [...own, "language"];
  const extra = Object.keys(bib).filter((k) => !OWN.has(k) && !ALL.includes(k));
  const more = [...ALL, ...extra].filter((k) => !first.includes(k));
  return { first, more };
}

/** The fields of the Latin form (bib_en) the form offers: the authors and the title of a card that is not in English,
 * and every other one the card already has, so a wrong answer of a registry can be corrected. */
export function latinFields(bib: Bib, en: Bib): string[] {
  const language = plainText(bib.language).trim().toLowerCase();
  const other = language ? !language.startsWith("en") : /[а-яё]/i.test(plainText(bib.title));
  return LATIN.filter((f) => f in en || (other && (f === "author" || f === "title")));
}

/** The key of a field's name: some fields read otherwise for some types (design 5.3). */
export function fieldKey(field: string, code: string): string {
  if (field === "container-title")
    return code === "article" ? "journal" : code === "webpage" ? "site" : field;
  if (field === "issued" && (code === "patent" || code === "webpage" || code === "letter")) return "date";
  if (field === "publisher") {
    if (code === "patent") return "applicant";
    if (!["book", "chapter", "paper", "standard", "law", "article"].includes(code)) return "organisation";
  }
  if (field === "number" && (code === "standard" || code === "law")) return "designation";
  if (field === "genre" && (code === "thesis" || code === "thesis_abstract")) return "degree";
  return field;
}

/** A date as the person types it: «2020», «2020-05», «2020-05-12»; otherwise the text as it is. */
export function dateText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "object") {
    const v = value as { "date-parts"?: unknown[][]; raw?: unknown; literal?: unknown };
    const parts = v["date-parts"]?.[0];
    if (Array.isArray(parts) && parts.length)
      return parts.map((p, i) => (i ? String(p).padStart(2, "0") : String(p))).join("-");
    if (v.raw != null) return String(v.raw);
    if (v.literal != null) return String(v.literal);
  }
  return "";
}

export function dateValue(text: string): unknown {
  const s = text.trim();
  if (!s) return undefined;
  const m = s.match(DATE);
  if (!m) return { raw: s };
  return { "date-parts": [m.slice(1).filter(Boolean).map(Number)] };
}

export function names(value: unknown): Name[] {
  if (!Array.isArray(value)) return [];
  return value.filter((n): n is Name => !!n && typeof n === "object");
}

export function nameText(n: Name): string {
  if (n.literal) return n.literal;
  return [n.family, n.given].filter(Boolean).join(" ");
}

/** A plain value as text. */
export function plainText(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(String).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The language of a work to read: «ru», «ru-RU» or «rus» by its name in the language of the screen; words the person
 * typed and a code Intl does not know stay as they are. The form edits the code itself. */
export function languageName(value: unknown, ui: string): string {
  const text = plainText(value);
  const tag = text.trim().replaceAll("_", "-");
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(tag)) return text;
  try {
    const name = new Intl.DisplayNames([ui], { type: "language" }).of(tag);
    if (name && name.toLowerCase() !== tag.toLowerCase())
      return name.charAt(0).toLocaleUpperCase(ui) + name.slice(1);
  } catch {
    // not a code: as it was typed
  }
  return text;
}

/** The year of the card or "" (the mark «Неполная: нет года»). */
export function yearOf(bib: Bib): string {
  return dateText(bib.issued).slice(0, 4).trim();
}

/** Only the file name is known: no field of the work beside type, language and genre. The label (citation-key) is
 * not a field of the work: the service gives one to every card. */
export function nameOnly(bib: Bib): boolean {
  return !Object.entries(bib).some(
    ([k, v]) =>
      !["type", "language", "genre", "citation-key"].includes(k) &&
      v != null &&
      v !== "" &&
      !(Array.isArray(v) && !v.length),
  );
}

/** A short reference to read in the header: authors, title, where, year, pages. The styles of lit-23 replace it. */
export function referenceText(bib: Bib): string {
  const who = names(bib.author).length ? names(bib.author) : names(bib.editor);
  const authors = who
    .map(
      (n) => n.literal ?? [n.family, n.given ? `${n.given.trim().charAt(0)}.` : ""].filter(Boolean).join(" "),
    )
    .filter(Boolean)
    .join(", ");
  const parts = [
    authors,
    [bib.number, bib.title].map(plainText).filter(Boolean).join(" "),
    plainText(bib["container-title"]),
    [plainText(bib.publisher), yearOf(bib)].filter(Boolean).join(", "),
    plainText(bib.page),
  ];
  // a part that ends with its own full stop (an initial: «Smith A.») does not get a second one
  return parts
    .map((p) => p.trim().replace(/\.+$/, ""))
    .filter(Boolean)
    .join(". ");
}

/** The address that opens the work in a browser: the DOI at doi.org, else an http(s) address of the card. */
export function openLink(bib: Bib): string | null {
  const doi = plainText(bib.DOI)
    .trim()
    .replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, "");
  if (/^10\.\S+\/\S+$/.test(doi)) return `https://doi.org/${doi}`;
  const url = plainText(bib.URL).trim();
  try {
    const u = new URL(url);
    if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password) return u.href;
  } catch {
    // not an address
  }
  return null;
}

/** The value of one field after the person typed `text` into it; undefined drops the field. */
export function parseField(field: string, text: string, before: unknown): unknown {
  if (DATES.has(field)) return dateValue(text);
  const s = text.trim();
  if (!s) return undefined;
  if (typeof before === "number" && String(before) === s) return before;
  if (field === "keyword" && Array.isArray(before))
    return s
      .split(",")
      .map((w) => w.trim())
      .filter(Boolean);
  return s;
}

/** The body with one field set (undefined removes it). */
export function setField(bib: Bib, field: string, value: unknown): Bib {
  const next = { ...bib };
  if (value === undefined || (Array.isArray(value) && !value.length)) delete next[field];
  else next[field] = value;
  return next;
}
