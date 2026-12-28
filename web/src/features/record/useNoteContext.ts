// What Catalyst sees of an open record: its text as a whole, or the words the person has picked in it.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { type Lang, type LangString, pickText, slotOf } from "../../ui/lang";
import {
  ownDescription,
  placeOf,
  type TextField,
  type TextPlace,
  textPieces,
  wholePieces,
  wholeText,
} from "../../ui/textOf";
import {
  type Entry,
  moveSelected,
  ownerKey,
  type Source,
  selectionRange,
  showContext,
} from "../chat/context";

type Payload = { [field in Source["field"]]?: LangString };

/** Characters of an open record that go to Catalyst: as much as a selection by hand may hold (the service keeps the
 * same limit for a whole record). */
const WHOLE_RECORD = 4000;

export function useNoteContext(
  view: components["schemas"]["RecordView"],
  {
    lang,
    editing,
    over,
  }: {
    lang: string;
    editing: boolean;
    /** The page shows a typed text that is not stored: no quote points into a revision that does not hold it. */
    over: boolean;
  },
) {
  const session = useQuery(q.session()).data;
  const p = view.payload as Payload;
  const scope = ownerKey(session?.base, session?.agent);
  const label = pickText(p.label, lang);
  // what stands for the whole record in the chat: its text, a piece for each field that holds a part of it, else its
  // summary, else its title (as orchestrator.whole of the service)
  const whole = useMemo(() => {
    const text: { field: Source["field"]; slot: Lang | null; text: string }[] = wholePieces(p, lang);
    const other = (["summary_plain", "label"] as const).find((x) => pickText(p[x], lang));
    return text.length || !other
      ? text
      : [{ field: other, slot: slotOf(p[other], lang), text: pickText(p[other], lang) }];
  }, [p, lang]);
  const [picked, setPicked] = useState<{ key: string; entry: Entry } | null>(null);
  const key = JSON.stringify([view.ref, view.revision, editing, whole, scope]);
  const uuid = view.ref.replace(/^(atm|ent):/, "");
  const source = useMemo(
    () =>
      view.crystal
        ? { atom: uuid, crystal: view.crystal.id, number: view.revision, revision: view.revision_id }
        : null,
    [uuid, view.crystal, view.revision, view.revision_id],
  );
  const pick = useCallback(
    (place: TextPlace | null, unsaved: string, anew = true) => {
      const entry: Entry | null = unsaved
        ? { kind: "draft", atom: uuid, quote: unsaved }
        : place && source
          ? { kind: "source", source: { ...source, ...place }, title: label || undefined }
          : null;
      setPicked((was) => {
        // a letter of another person selects nothing: what was dropped stays so, and what went with a question too
        if (!entry || (!anew && !was)) return null;
        if (!anew && was) moveSelected(was.entry, entry);
        return { key, entry };
      });
    },
    [key, uuid, source, label],
  );
  // once the selection is dropped, its words go with no question. A press into the field of the talk or on a question
  // offered there drops it too, but that is how one asks about them
  const holds = !!picked;
  useEffect(() => {
    if (!holds) return;
    const drop = () => {
      if (document.getSelection()?.isCollapsed === false) return;
      if (!document.activeElement?.closest(".chat-compose, .asks")) setPicked(null);
    };
    document.addEventListener("selectionchange", drop);
    return () => document.removeEventListener("selectionchange", drop);
  }, [holds]);
  // field: the words stand under a name of their own; else they are the text of the record, from its body and its
  // description. What is in no single field of the saved revision goes as a quote without a place
  const onSelection = useCallback(
    (range: ReturnType<typeof selectionRange>, ambiguous: string, field?: TextField) => {
      const pieces = field
        ? [{ field, slot: slotOf(p[field], lang), skip: 0, text: pickText(p[field], lang) }]
        : textPieces(p, lang);
      const place = range && !over ? placeOf(pieces, range) : null;
      pick(place, ambiguous || (place ? "" : (range?.quote ?? "")));
    },
    [pick, over, p, lang],
  );
  /** Words picked in the open editor. anew: the person selected, the text did not only change around them. */
  const onTyped = (value: string, from: number, to: number, anew: boolean) => {
    const range = selectionRange(value, from, to);
    // the text field holds the whole text; one with a description of its own, the body alone
    const stored = ownDescription(p) ? { ...p, description: null } : p;
    const same = value === wholeText(stored, lang);
    const place = range && same ? placeOf(wholePieces(stored, lang), range) : null;
    pick(place, place ? "" : (range?.quote ?? ""), anew);
  };
  const entries = useMemo<Entry[]>(() => {
    if (!session?.owner || !source) return [];
    if (picked?.key === key) return [picked.entry];
    const start = (text: string) => Array.from(text).slice(0, WHOLE_RECORD).join("");
    if (over) {
      const quote = start(whole.map((x) => x.text).join("\n\n"));
      return quote ? [{ kind: "draft", atom: uuid, passive: true, quote }] : [];
    }
    return whole.flatMap(({ field, slot, text }): Entry[] => {
      const quote = start(text);
      const place = { start: 0, end: Array.from(quote).length, quote };
      return slot
        ? [
            {
              kind: "source",
              wholeAtom: true,
              passive: true,
              title: label || undefined,
              source: { ...source, field, language: slot, ...place },
            },
          ]
        : [];
    });
  }, [session?.owner, uuid, source, picked, key, whole, over, label]);
  useEffect(() => showContext(scope, entries), [scope, entries]);
  return { scope, entries, onSelection, onTyped };
}
