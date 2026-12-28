// Положения даёт общий редактор. При обычной правке код Yjs не загружается.
import { type EditorState, Facet, type Transaction } from "@codemirror/state";
import type { MarkdownBlock } from "../record/markdownRenderer";

type Span = { from: number; to: number };
export const remoteRanges = Facet.define<(tr?: Transaction) => Span[]>();

/** Весь блок с чьим-либо курсором или выделением остаётся исходником, включая знаки Markdown. */
export function sharedLines(state: EditorState, blocks: MarkdownBlock[], tr?: Transaction) {
  const others = state.facet(remoteRanges)[0];
  if (!others) return;
  const lines = new Set<number>();
  const at = (line: number) => blocks.find((b) => b.first <= line && b.last >= line);
  for (const { from, to } of [...state.selection.ranges, ...others(tr)]) {
    const a = state.doc.lineAt(from).number;
    const b = state.doc.lineAt(to).number;
    const first = at(a)?.first ?? a;
    const last = at(b)?.last ?? b;
    for (let n = first; n <= last; n++) lines.add(n);
  }
  return lines;
}
