// The chosen rows of «Документы» for «Список» and «Экспорт» (literature 8.1 and 8.4): the cards, and the names of the
// rows that have none and so are in no list — a file without a card, an older document or an edition without fields.
import type { DocumentRowData } from "./useDocuments";

export function chosenCards(rows: DocumentRowData[]) {
  return {
    refs: [...new Set(rows.flatMap((r) => (r.card && r.type ? [`atm:${r.card}`] : [])))],
    left: rows.filter((r) => !r.card || !r.type).map((r) => r.label),
  };
}
