// The fields of the form beside a shared text (spec «Сейчас», «Общий редактор»): the title, the tags, the properties
// and the sources are edited by one person at a time. A field this person is in is held for them; what they typed goes
// to the others after a short pause and when they leave it; what another set comes into the form where nothing was
// changed here. A value both changed is never written over: the room keeps the other's, the own one waits in «Не
// вошло» (collab.ts).
import { type RefObject, useCallback, useEffect, useRef } from "react";
import { isDay } from "../../ui/day";
import type { Lang, LangString } from "../../ui/lang";
import { ownDescription } from "../../ui/textOf";
import type { RoomPerson, SharedText } from "../live/collab";
import { fieldPlan, inRoom, same, withoutSlot } from "../live/fields";
import {
  type Draft,
  decisionLeft,
  draftTexts,
  type FormField,
  fieldsOf,
  fromPayload,
  isEmpty,
  type Joined,
  putDecided,
  storedValues,
  type Template,
  toProposal,
  withoutCopy,
} from "./proposal";

const PUT = 800; // ms: the others see a typed value after this pause
const LAST = 3000; // ms: leaving waits for the values on their way no longer
const IDLE = 60_000; // ms: a field without a change for so long is let go: one who went away locks nothing

type Payload = Record<string, unknown>;

/** The fields of the stored record a field of the form writes into (FormField.path): the room holds and sets those. */
export function storedKeys(f: FormField): string[] {
  if (f.path.startsWith("content.values")) return ["content"];
  if (f.path.startsWith("qualifiers")) return ["qualifiers"];
  return f.type === "period" ? ["valid_from", "valid_to"] : [f.path];
}

/** What this person changed in the form, over the fields it was filled from (from). A field the form only spells
 * another way is not a change. gone: emptied fields whose value from has no longer (toProposal). A typed bibliography
 * is none of them: it goes by itself after the text (afterShared.ts). */
export function ownFields(
  draft: Draft,
  t: Template | undefined,
  from: Payload,
  gone?: ReadonlySet<string>,
  slot?: string,
): Payload {
  const d = withoutCopy(draft);
  const start = d.joined && slot ? decisionMoved(d, from, slot) : from;
  const made = (x: Draft) => toProposal(x, t, { recordId: "form", base: start, gone }).proposal.payload;
  const [typed, untouched] = [
    made({ ...d, card: undefined }),
    made(fromPayload(start, t, d.target, undefined, d.slots)),
  ];
  const out = { ...start };
  for (const key of new Set([...Object.keys(typed), ...Object.keys(untouched)])) {
    // «Решили» goes by the kind of the form, which the room may not have yet (putDecided)
    if (key === "body" || key === "description" || same(typed[key], untouched[key])) continue;
    if (typed[key] === undefined) delete out[key];
    else out[key] = typed[key];
  }
  putDecided(out, d);
  return out;
}

/** The fields without the words of «Решили» that a change of the kind moved into the texts (Draft.joined); what
 * another typed there stays. The live text took its own already, the text in the other language goes with the fields. */
function decisionMoved(d: Draft, from: Payload, slot: string): Payload {
  const { description, ...rest } = from;
  const left = decisionLeft(description, d.joined);
  const out = left ? { ...rest, description: left } : rest;
  return ownDescription(from) ? withoutSlot({ ...out, body: draftTexts(d, from, slot as Lang) }, slot) : out;
}

/** The draft over a room that has none of its moved words any more (gone): the same words there are typed anew. */
const anew = (d: Draft, gone: Joined | undefined): Draft =>
  d.joined && d.joined === gone ? { ...d, joined: { ...d.joined, was: [] } } : d;

/** What goes to the others by itself: all but a day typed halfway, or one there is not. The save of another would be
 * refused for it, so it stays here with its mark, and goes with the own save alone. */
function forOthers(mine: Payload, start: Payload): Payload {
  const out = { ...mine };
  for (const key of ["valid_from", "valid_to"]) {
    const day = out[key];
    if (typeof day === "string" && day && !isDay(day)) out[key] = start[key];
  }
  return out;
}

/** The draft with one field of the record as it stands in payload; the rest is as it was typed. */
export function withField(d: Draft, key: string, payload: Payload, t: Template | undefined): Draft {
  const record = key === "description" ? { ...payload, kind: d.kind } : payload;
  const from = fromPayload(record, t, d.target, undefined, d.slots);
  const values = { ...d.values };
  // null, not absent: an absent value of the form keeps the one it was opened with (toProposal)
  for (const f of fieldsOf(t)) if (storedKeys(f).includes(key)) values[f.key] = from.values[f.key] ?? null;
  const next: Draft = { ...d, values };
  if (key === "kind") next.kind = from.kind;
  if (key === "basis") next.basis = from.basis;
  if (key === "label") {
    next.label = from.label;
    next.echo = from.echo;
    next.slots = { ...d.slots, label: from.slots?.label };
  }
  if (key === "summary_plain") {
    next.summary = from.summary;
    next.echo = from.echo;
    next.slots = { ...d.slots, summary_plain: from.slots?.summary_plain };
  }
  if (key === "description" && from.decided !== undefined) {
    next.decided = from.decided;
    next.slots = { ...d.slots, description: from.slots?.description };
  }
  if (key === "qualifiers") {
    // a property added here and still empty is nowhere else
    const there = new Set(from.extra.map((x) => x.property));
    next.extra = [...from.extra, ...d.extra.filter((x) => !x.value.trim() && !there.has(x.property))];
    next.removed = undefined;
  }
  if (key === "sources") {
    // the stored source has no name of its document: the one on the screen stays
    const known = new Map(d.sources.map((x) => [x.object, x]));
    next.sources = from.sources.map((x) => {
      const was = known.get(x.object);
      if (!was) return x;
      return {
        ...x,
        object_name: x.object_name ?? was.object_name,
        edition_label: x.edition_label ?? was.edition_label,
        media_type: x.media_type ?? was.media_type,
      };
    });
  }
  return next;
}

/** One change of the form (was → next) laid over another draft: the ordinary draft beside a shared text keeps what was
 * typed here, not the values the others set, and its own text. */
export function overlay(plain: Draft, was: Draft, next: Draft): Draft {
  const over = <T extends object>(base: T, a: T, b: T): T => ({
    ...base,
    ...Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== a[k as keyof T])),
  });
  return {
    ...over(plain, was, next),
    values: over(plain.values, was.values, next.values),
    body: plain.body,
  };
}

export interface SharedFields {
  /** The other person who is in that field now. */
  holder: (key: string) => RoomPerson | null;
  /** No connection: only the text can be typed, the fields wait. */
  shut: boolean;
  /** The form was changed here. */
  changed: () => void;
  /** The fields as a save sends them. */
  own: (d: Draft) => Payload;
  /** The words in «Решили» of the room that this form did not move into the text: another typed them. from: the same
   * of other fields. */
  left: (d: Draft, from?: Payload) => LangString | undefined;
  /** Something changed here is not in the shared text. */
  rest: () => boolean;
  /** Sends it before this person leaves; false: something of it stays here only. */
  flush: () => Promise<boolean>;
}

/** latest — the draft on the screen; show — puts another one there, with the fields a press in «Не вошло» decided. */
export function useSharedFields(
  shared: SharedText | null,
  template: Template | undefined,
  latest: RefObject<Draft>,
  show: (next: Draft, chosen: string[]) => void,
): SharedFields {
  const now = useRef({ shared, template, show });
  now.current = { shared, template, show };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const here = useRef<string | null>(null); // the field with the focus
  const tried = useRef("");
  // fields emptied here, with the stored values of the property before and after. The start of the form goes on to
  // what was sent, and there the next value of the property would look like one this person takes away too (read-25)
  const emptied = useRef(new Map<string, { from: unknown[]; to: unknown[] }>());
  const letGo = useRef<Joined | undefined>(undefined); // the moved «Решили» the room has no longer (anew)

  const count = useCallback((d: Draft, start: Payload) => {
    const { template: t } = now.current;
    const gone = fieldsOf(t).filter((f) => {
      const out = emptied.current.get(f.key);
      return out && same(out.to, storedValues(f, start));
    });
    const keys = new Set(gone.map((f) => f.key));
    return ownFields(anew(d, letGo.current), t, start, keys, now.current.shared?.slot);
  }, []);

  const own = useCallback(
    (d: Draft) => {
      const start = now.current.shared?.start ?? {};
      const mine = count(d, start);
      for (const f of fieldsOf(now.current.template)) {
        const [from, to] = [storedValues(f, start), storedValues(f, mine)];
        const out = emptied.current.get(f.key);
        if (out && !same(out.from, from) && !same(out.to, from)) emptied.current.delete(f.key);
        if (isEmpty(f, d.values[f.key]) && to.length && !same(from, to))
          emptied.current.set(f.key, { from, to });
      }
      return mine;
    },
    [count],
  );

  /** The values of the others go into the form where nothing was changed here. */
  const pull = useCallback(() => {
    const text = now.current.shared;
    if (!text?.opened) return;
    const { joined } = latest.current;
    const decision = text.fields.description;
    if (joined && !text.going.has("description") && same(decisionLeft(decision, joined), decision)) {
      // another took the moved words out of the room, or put others in their place: nothing is left to take out here
      if (letGo.current !== joined && !ownDescription(latest.current))
        text.start.description = structuredClone(decision);
      letGo.current = joined;
    }
    // a value that gave way, as the form has it now: counted over the start of before, which knows what was typed
    const late: Payload = {};
    for (const key of text.taken.keys()) {
      if (!(key in text.aside)) continue;
      late[key] = count(latest.current, { ...text.start, [key]: text.before[key] })[key];
    }
    const typed = own(latest.current);
    const chosen: string[] = [];
    let next = latest.current;
    for (const key of new Set([
      ...Object.keys(text.fields),
      ...Object.keys(text.start),
      ...text.taken.keys(),
    ])) {
      if (key === "body") continue; // not in the form
      if (text.going.has(key)) continue; // an own set waits for its answer: push() looks again after it
      const there = text.fields[key];
      if (text.taken.has(key)) {
        const mine = late[key];
        if (!(key in text.aside)) chosen.push(key);
        else if (!same(mine, there) && !same(mine, text.taken.get(key))) {
          // typed on while the value before was on its way: the last one is the one that waits
          const last = fieldPlan({ [key]: mine }, { [key]: text.before[key] }, { [key]: there });
          text.aside[key] = structuredClone(last.mine[key] ?? last.set[key] ?? mine ?? null);
        }
        text.taken.delete(key);
      } else if (same(there, text.start[key])) continue;
      else if (same(typed[key], there)) {
        // the form has what the room has: nothing of it is a change of this person any longer
        text.start[key] = structuredClone(there);
        continue;
      } else if (!inRoom(key)) continue;
      else if (!same(typed[key], text.start[key])) {
        // changed here: the form waits only while the room lacks something of it, or has another value
        const rest = fieldPlan({ [key]: typed[key] }, { [key]: text.start[key] }, { [key]: there });
        if (key in rest.set || rest.clash.includes(key)) continue;
      }
      next = withField(next, key, text.fields, now.current.template);
      for (const f of fieldsOf(now.current.template))
        if (storedKeys(f).includes(key)) emptied.current.delete(f.key);
      text.start[key] = structuredClone(there);
    }
    if (next !== latest.current) now.current.show(next, chosen);
  }, [latest, count, own]);

  /** What was changed here goes to the others. */
  const push = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const text = now.current.shared;
    if (text?.state !== "open") return;
    const mine = forOthers(own(latest.current), text.start);
    if (!text.unsent(mine).length) return;
    await text.putFields(mine, { live: true });
    if (now.current.shared === text) pull();
  }, [latest, own, pull]);

  /** This person is in the field (here) and holds it, until nothing changes for a while. */
  const stay = useCallback(() => {
    if (idle.current) clearTimeout(idle.current);
    idle.current = null;
    now.current.shared?.into(here.current);
    if (here.current === null || !now.current.shared) return;
    idle.current = setTimeout(() => {
      void push();
      now.current.shared?.into(null);
    }, IDLE);
  }, [push]);

  const changed = useCallback(() => {
    if (!now.current.shared) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void push(), PUT);
    stay();
  }, [push, stay]);

  // every event of the room about fields; and what was changed here before the text opened, without a connection, or
  // while another was in the field goes once now, and again only when something of it has changed
  const stamp = shared?.stamp ?? 0;
  const open = shared?.state === "open";
  useEffect(() => {
    if (!shared?.opened || !stamp) return;
    pull();
    const mine = forOthers(own(latest.current), shared.start);
    const rest = open ? shared.unsent(mine).map((key) => [key, mine[key], shared.fields[key]]) : [];
    const what = rest.length ? JSON.stringify(rest) : "";
    if (what && what !== tried.current && !timer.current) void push();
    tried.current = what;
  }, [shared, stamp, open, latest, own, pull, push]);

  useEffect(() => {
    if (!shared) return;
    const field = (x: EventTarget | null) =>
      x instanceof Element
        ? (x.closest<HTMLElement>(".editor__fields [data-field]")?.dataset.field ?? null)
        : null;
    const enter = (e: FocusEvent) => {
      here.current = field(e.target);
      stay();
    };
    const leave = (e: FocusEvent) => {
      if (here.current === null || field(e.relatedTarget) === here.current) return;
      here.current = null;
      void push(); // first the value, then the hold is let go
      stay();
    };
    here.current = field(document.activeElement);
    stay();
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", leave);
    return () => {
      document.removeEventListener("focusin", enter);
      document.removeEventListener("focusout", leave);
      here.current = null;
      for (const x of [timer, idle]) {
        if (x.current) clearTimeout(x.current);
        x.current = null;
      }
    };
  }, [shared, push, stay]);

  const rest = () => !!shared?.missing(own(latest.current)).length;
  const flush = async () => {
    await Promise.race([push(), new Promise((done) => setTimeout(done, LAST))]);
    return shared?.state === "open" && !rest();
  };

  return {
    holder: (key) => shared?.holder(key) ?? null,
    shut: !!shared?.opened && !open,
    changed,
    own,
    left: (d, from = shared?.fields) => decisionLeft(from?.description, anew(d, letGo.current).joined),
    rest,
    flush,
  };
}
