// An order is about the text at the press. Offsets in CodeMirror and /spoken count UTF-16 units.
import { api, data } from "../../../api/client";
import type { operations } from "../../../api/schema";
import { langOf } from "../../../ui/lang";
import { ownDescription, textOf } from "../../../ui/textOf";
import { renderedRange } from "../../chat/context";
import type { VoiceField } from "../../write/BodyEditor";
import { fromPayload } from "../../write/proposal";
import type { useWriting } from "../useWriting";

export type Writing = ReturnType<typeof useWriting>;
type Answer = operations["spokenChange"]["responses"][200]["content"]["application/json"];
export type Target = {
  title: string;
  text: string;
  from: number;
  to: number;
  editor: boolean;
  revision: number;
};

/** A selection that cannot be placed is never an instruction about the entire record. */
export function reading(writing: Writing, lang: string): Target | null {
  const { page, view, tpl } = writing;
  const { label: title, body: text } = fromPayload(view.payload as never, tpl, view.target, lang);
  const target = { title, text, from: text.length, to: text.length, editor: false, revision: view.revision };
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !page.current?.contains(selection.anchorNode)) return target;
  const body = page.current.querySelector<HTMLElement>(".rec__text > .prose:not(.rec__lead)");
  const apart = ownDescription(view.payload);
  const root = apart ? body?.querySelector<HTMLElement>(".prose[data-body]") : body;
  const shown = apart ? text : textOf(view.payload, lang);
  if (!root || !text.endsWith(shown)) return null;
  const range = renderedRange(root, shown, selection);
  if (!range) return null;
  const skip = text.length - shown.length;
  const from = skip + Array.from(shown).slice(0, range.start).join("").length;
  return { ...target, from, to: from + range.quote.length };
}

export function inEditor(writing: Writing, field: VoiceField): Target {
  const title = writing.page.current?.querySelector<HTMLTextAreaElement>(".title--edit")?.value ?? "";
  const { doc, selection } = field.view.state;
  const { from, to } = selection.main;
  return { title, text: doc.toString(), from, to, editor: true, revision: writing.view.revision };
}

/** The editor is locked while its shared text is being saved. A menu or a window over the page locks nothing. */
export const lockOf = (field: VoiceField) => field.view.dom.closest(".editor__fields[inert]");

/** A change that came while the microphone or the model was working must never be written over. */
export function current(writing: Writing, field: VoiceField | null, source: Target, lang: string) {
  if (source.editor) {
    if (!writing.writing || !field?.view.dom.isConnected || field.source) return false;
    const now = inEditor(writing, field);
    return now.text === source.text && now.title === source.title && !lockOf(field);
  }
  if (!writing.idle() || writing.view.revision !== source.revision) return false;
  const { view, tpl } = writing;
  const now = fromPayload(view.payload as never, tpl, view.target, lang);
  return now.body === source.text && now.label === source.title;
}

export async function ask(ref: string, source: Target, order: string, lang: string, signal: AbortSignal) {
  const { title, text, from, to } = source;
  const selection = from === to ? null : [from, to];
  return data(
    await api.POST("/records/{ref}/spoken", {
      params: { path: { ref } },
      body: { title, text, order, selection, language: langOf(lang) },
      signal,
    }),
  );
}

/** The service checked all the edits. Lay them out against the original, never against one another. */
export function proposal({ text, from, to }: Target, { edits, numbers, negations }: Answer) {
  const start = from === to ? 0 : from;
  const end = from === to ? text.length : to;
  let at = 0;
  let result = "";
  const changes = [];
  for (const { before, after } of edits) {
    const left = before ? text.indexOf(before) : end;
    const right = left + before.length;
    if (left < start || left < at || right > end || (before && text.indexOf(before, left + 1) >= 0))
      return null;
    result += text.slice(at, left) + after;
    changes.push({ from: left, to: right, insert: after });
    at = right;
  }
  result += text.slice(at);
  return result.trim() && result !== text ? { changes, result, numbers, negations } : null;
}

export type Proposal = NonNullable<ReturnType<typeof proposal>>;

/** Only the words still selected from the start may be replaced. Otherwise insert at the live caret. */
export function dictated(field: VoiceField, source: Target, words: string) {
  const { doc, selection } = field.view.state;
  const text = doc.toString();
  const { from: start, to: end, head } = selection.main;
  const same = text.slice(start, end) === source.text.slice(source.from, source.to);
  const from = same ? start : head;
  const to = same ? end : head;
  const before = text.slice(0, from);
  const after = text.slice(to);
  const left = before && !/[\s([{«“]$/u.test(before) && !/^[.,!?;:]/u.test(words) ? " " : "";
  const right = after && !/^[\s.,!?;:)\]}»”]/u.test(after) ? " " : "";
  const insert = left + words + right;
  return { changes: [{ from, to, insert }], anchor: from + insert.length };
}
