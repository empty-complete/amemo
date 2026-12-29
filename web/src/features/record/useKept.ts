// A shared text left on this computer (live/kept.ts), read on the page as any typed text is: it lies at the place of the
// typed ones (write/session.ts) too, with the room it was left in. The pencil goes back into that room with it; by any
// other deed the text goes on alone, and the copy of the room is not needed any more.
import { useEffect, useRef } from "react";
import { oneText } from "../../ui/textOf";
import type { Kept } from "../live/kept";
import type { Together } from "../live/Together";
import { loadDraft, newDraftId, saveDraft } from "../write/drafts";
import { type Draft, fromPayload, type Template } from "../write/proposal";
import { asideOf, type SessionOf, touch } from "../write/session";

export interface KeptPlace {
  together: Together;
  /** The place of this person's text over the record. */
  key: string;
  target: "atom" | "entity";
  /** null: the forms have not come yet. */
  formOf: ((kind: string) => Template | undefined) | null;
  editing: boolean;
  /** The typed text as it lies at its place (drafts.draftMark). */
  mark: string | null;
  typist: (base: { id: string; n: number } | null) => SessionOf;
  /** The open editor begins anew, with what lies at its place now. */
  reopen: () => void;
}

/** The copy as a typed text. What was typed beside the shared text (the picks, the links, the values, the bibliography,
 * the fields that wait for their records) is in no copy of it: it lies in the draft that stood there. */
export function textOfCopy(
  copy: Kept,
  beside: Draft | null,
  { target, formOf, typist }: Pick<KeptPlace, "target" | "formOf" | "typist">,
): Draft {
  const slot = copy.slot ? ({ body: copy.slot } as Draft["slots"]) : undefined;
  const form = formOf?.(String(copy.payload.kind ?? copy.payload.entity_class ?? "note"));
  // a bibliography is joined with another's from the revision it was typed over
  const began = beside?.card && beside.session?.base;
  const base = began || (copy.base?.n ? { id: copy.base.id, n: copy.base.n } : null);
  const words = oneText(copy.payload);
  const copied = Object.fromEntries(
    ["label", "summary_plain", "body", "description"].filter((k) => words[k]).map((k) => [k, words[k]]),
  ) as Draft["copied"];
  return {
    ...fromPayload(copy.payload, form, target, undefined, slot),
    copied,
    wiki: beside?.wiki,
    links: beside?.links,
    ties: beside?.ties,
    untied: beside?.untied,
    facts: beside?.facts,
    card: beside?.card,
    asked: beside?.asked,
    revision: base?.n,
    session: { ...touch(undefined, typist(base), "held"), room: { id: copy.room } },
  };
}

export function useKept(place: KeptPlace) {
  const { together, key, editing } = place;
  const { unsaved, failed, shared } = together;
  const ready = !!place.formOf;
  const read = useRef<Kept | null>(null);
  const look = useRef(() => {});
  look.current = () => {
    if (!unsaved || shared) return;
    const there = loadDraft(key);
    const s = there?.session;
    /** A whole text lies there, not only what stands beside a shared one; its — it is the one of the copy. */
    const alone = !!there && s?.state !== "shared";
    const its = alone && s?.room?.id === unsaved.room;
    const aside = () => {
      const kept = { as: "other", at: Date.now() } as const;
      saveDraft(asideOf(key, newDraftId()), { ...textOfCopy(unsaved, null, place), kept });
      together.drop();
    };
    if (editing) {
      if (together.goOn && !failed && (its || !alone)) return together.goOn();
      if (its) return together.drop(); // the editor has that text
      if (alone) return aside();
      saveDraft(key, textOfCopy(unsaved, there, place));
      together.drop();
      return place.reopen();
    }
    if (alone && !its) return aside();
    // read once: sent, or put away since, it does not come back
    if (its ? s?.state !== "held" : read.current === unsaved) return together.drop();
    if (!its) saveDraft(key, textOfCopy(unsaved, there, place));
    read.current = unsaved;
  };
  const waits = !!unsaved && !shared && ready;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of them may be what the copy waits for
  useEffect(() => {
    if (waits) look.current();
  }, [waits, unsaved, failed, editing, place.mark]);
}
