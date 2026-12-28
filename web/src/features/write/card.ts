// The bibliography typed on the page of a document (documents/card/CardFields.tsx): it lies in the draft of the record
// as the whole block, and goes out with the text. The origins of its fields and the label are made by the service.

export type Bib = Record<string, unknown>;
/** bib and bib_en of the record as they were typed. */
export interface TypedCard {
  bib: Bib;
  en: Bib;
}

/** The titles of an old document without a bibliography for its first one, from both slots of its label: the Russian one
 * as the title, the English one as bib_en, so the service names the card in both languages again (cards-zotero-6). */
function firstTitles(label: unknown): { bib: Bib; en: Bib } {
  const slots = label && typeof label === "object" ? (label as Record<string, unknown>) : {};
  const said = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const [ru, en] = [said(slots.ru), said(slots.en)];
  const title = ru || en;
  return {
    bib: { type: "document", ...(title ? { title, language: ru ? "ru" : "en" } : {}) },
    en: ru && en ? { title: en } : {},
  };
}

/** What a document says of itself: its own bibliography, or that of an old record without one. */
export const cardOf = (payload: Record<string, unknown>): TypedCard => {
  if (!payload.bib || typeof payload.bib !== "object") return firstTitles(payload.label);
  return { bib: payload.bib as Bib, en: (payload.bib_en as Bib | null | undefined) ?? {} };
};

/** The typed block into the body. The first one of a document takes the title the page has now. */
export function putCard(payload: Record<string, unknown>, card: TypedCard) {
  const first = payload.bib ? null : firstTitles(payload.label);
  const en = { ...card.en, ...first?.en };
  payload.bib = first ? { ...first.bib, ...card.bib, title: first.bib.title } : card.bib;
  if (Object.keys(en).length) payload.bib_en = en;
  else delete payload.bib_en;
}
