// The page of a kind apart from its drawing: what is typed over the stored kind, its copy in the browser until the
// service has it, and the requests, one after another. A page that was left goes on here until the last of them has
// answered.
import type { QueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { ApiError, errorText, problemTitle } from "../../api/errors";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { i18n } from "../../app/i18n";
import { LANGS, type Lang, type LangString, langOf, langString, pickText, slotOf } from "../../ui/lang";
import type { FormField, Template } from "../write/proposal";
import { sentence } from "./shown";
import { slug } from "./slug";
import "./i18n/load";

type Draft = components["schemas"]["TemplateDraft"];
/** A line the stored kind does not have. field: the whole line, when it stood in the kind before. */
type Added = { id: string; name: string; code?: string; field?: FormField; gone?: boolean };
/** What is typed and not saved yet. A stored line is known by its path. */
interface Typed {
  /** the language it is written in: that of the interface */
  lang: Lang;
  /** the state of the kind it was typed over */
  stamp?: string;
  name?: string;
  text?: string;
  /** the language of the text the field took from the kind or sent to it: an emptied field takes out that one alone */
  from?: Lang;
  names: Record<string, string>;
  gone: string[];
  added: Added[];
  /** of a new kind: the code and the name it was sent under, when no answer came */
  sent?: { code: string; name: string };
}
type Said = { at: string; words: string };
export type InUse = { records: number; away: number };

export interface Sheet {
  /** «new» until the service has the kind */
  code: string;
  /** the stored kind; undefined — there is none yet */
  view?: Template;
  typed: Typed;
  /** the text as it stands in the editor */
  text: string;
  /** what is said under a field: at is NAME, TEXT, TOP or the id of a line */
  said?: Said;
  /** «Удалить» was pressed: the question, or the records that hold the kind */
  asks?: "sure" | InUse;
  /** The id of a line by its path. A new line keeps its id, and so its field and the cursor, when it is stored. */
  ids: Readonly<Record<string, string>>;
}
/** fixed — a line the kind came with: it is only read. */
export type Line = { id: string; name: string; path?: string; fixed?: boolean; gone?: boolean };

/** at — the field that was left. held — the line that has the focus now: it is not taken away under the hand. leave —
 * the page is left. */
type Save = { at?: string; held?: string; leave?: boolean; again?: boolean };

export interface OpenKind {
  watch: (changed: () => void) => () => void;
  read: () => Sheet;
  /** the kind as the service has it now */
  meet: (view: Template) => void;
  /** the page is on the screen; what it gives back is called when the page is left */
  hold: () => () => void;
  call: (name: string) => void;
  write: (text: string) => void;
  add: () => string;
  rename: (line: Line, name: string) => void;
  take: (line: Line) => void;
  bring: (line: Line) => void;
  /** a field was left (all of them without an id): an empty name of the kind gives way to the stored one, a line
   * without a name goes */
  tidy: (id?: string) => void;
  save: (how?: Save) => Promise<void>;
  ask: () => Promise<void>;
  calm: () => void;
  /** true — the kind is gone */
  remove: () => Promise<boolean>;
}

export const NAME = "name";
export const TEXT = "text";
export const TOP = "top";
const PREFIX = "amemo.kind:";
/** Characters of the text in one language, as in amemo/mine.py. */
const LONGEST = 20_000;
const MARK = /<\s*\/?\s*private\s*>/i;
/** «О чём», «Теги» and «Коды» are in every record, whatever its kind. */
const USUAL = new Set(["about", "tags", "codes"]);
/** Never a code of a kind: the address of the page of a new one, and the old address of the own ones. */
const KEPT = ["new", "mine"];

const pathOf = (code: string) => `qualifiers[property=${code}]`;
const codeIn = (path: string) => path.match(/^(?:qualifiers|content\.values)\[property=([^\]]+)\]$/)?.[1];
const same = (a: string | undefined, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();
/** The text as the service keeps it. */
const kept = (text: string) => text.replace(/^\s*\n/, "").trimEnd();
const filled = (text: string | undefined): text is string => !!text && kept(text) !== "";
const blank = (): Typed => ({ lang: langOf(i18n.language), names: {}, gone: [], added: [] });
/** Nothing is typed. An emptied field is something only over a stored kind: there it takes something out. */
const empty = ({ name, text, names, gone, added }: Typed, view: Template | undefined) =>
  (view ? name === undefined && text === undefined : !filled(name) && !filled(text)) &&
  !Object.keys(names).length &&
  !gone.length &&
  !added.length;
const saysNot = (e: unknown) =>
  e instanceof ApiError && e.issues.length
    ? e.issues.map(issueText).join("; ")
    : errorText(e, i18n.t("region.offline"));

export const nameOf = (view: Template | undefined, lang: Lang) => sentence(pickText(view?.label, lang), lang);
export const startOf = (view: Template | undefined, lang: Lang) => pickText(view?.start, lang);
/** The lines of a kind but for those every record has. */
export const formOf = (view: Template | undefined) => (view?.form ?? []).filter((f) => !USUAL.has(f.path));

type Stored = { path: string; name: string; field?: FormField };
/** The lines a person may change: all of an own kind; of a kind out of the box those the person added. */
function storedOf(view: Template | undefined, lang: Lang): Stored[] {
  if (view?.editable)
    return formOf(view).map((field) => ({ path: field.path, name: pickText(field.label, lang), field }));
  return (view?.added ?? []).map((x) => ({ path: pathOf(x.property), name: pickText(x.label, lang) }));
}

/** The lines of the page: those of the kind, then the new ones. */
export function linesOf({ view, typed, ids }: Sheet): Line[] {
  const { lang, names, gone, added } = typed;
  const fixed = view?.editable ? [] : formOf(view);
  return [
    ...fixed.map((f) => ({ id: f.path, name: pickText(f.label, lang), fixed: true })),
    ...storedOf(view, lang).map(({ path, name }) => ({
      id: ids[path] ?? path,
      path,
      name: names[path] ?? name,
      gone: gone.includes(path),
    })),
    ...added.map(({ id, name, gone: out }) => ({ id, name, gone: out })),
  ];
}

/** What of the typed is not in the stored kind. asked — a save whose answer has not come: the service may have it
 * already, so an old value put back over it is something typed as well. */
function rest(typed: Typed, view: Template | undefined, asked?: Typed): Typed {
  const { lang, name, text, from } = typed;
  const stored = new Map(storedOf(view, lang).map((x) => [x.path, x.name]));
  const names = Object.entries(typed.names).filter(
    ([path, x]) => asked?.names[path] !== undefined || stored.get(path) !== x,
  );
  // an emptied field is done when the text it had is not in the kind any more
  const there = filled(text) ? kept(text) === startOf(view, lang) : !(from && view?.start?.[from]);
  return {
    ...typed,
    name: asked?.name === undefined && name === nameOf(view, lang) ? undefined : name,
    text: asked?.text === undefined && there ? undefined : text,
    names: Object.fromEntries(names),
  };
}

/** The field of the text holds what is typed, else the stored text. White space at the ends alone is not worth another
 * text under the cursor. */
function inField(typed: Typed, text: string, view: Template | undefined): Pick<Sheet, "typed" | "text"> {
  if (typed.text !== undefined) return { typed, text: typed.text };
  const start = startOf(view, typed.lang);
  const from = slotOf(view?.start, typed.lang) ?? undefined;
  return { typed: { ...typed, from }, text: kept(text) === start ? text : start };
}

/** A code for a name: two to sixty-four signs, a number at its end when it is taken. */
function freeCode(name: string, taken: (code: string) => boolean): string {
  const base = slug(name).slice(0, 56).replace(/_+$/, "");
  if (base.length > 1 && !taken(base)) return base;
  let n = 2;
  while (taken(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

const named = (f: FormField, name: string | undefined, lang: Lang): FormField =>
  name && name !== pickText(f.label, lang) ? { ...f, label: { ...f.label, ...langString(name, lang) } } : f;

/** The copy in the browser: what was typed and has not reached the service. */
function draftOf(code: string): Typed | null {
  try {
    const draft = JSON.parse(localStorage.getItem(PREFIX + code) ?? "null") as Partial<Typed> | null;
    return draft && { ...blank(), ...draft };
  } catch {
    return null;
  }
}

/** Pages on the screen, and those left whose requests still run: a page opened again goes on with its own. */
const pages = new Map<string, OpenKind>();

/** The page of a kind; view — the kind as the service has it, undefined for a new one. */
export function openKind(code: string, qc: QueryClient, view?: Template): OpenKind {
  const page = pages.get(code) ?? makePage(code, qc);
  if (view) page.meet(view);
  return page;
}

function makePage(first: string, qc: QueryClient): OpenKind {
  const draft = draftOf(first);
  let sheet: Sheet = { code: first, typed: draft ?? blank(), text: draft?.text ?? "", ids: {} };
  const watchers = new Set<() => void>();
  let holders = 0;
  /** the kind is deleted: nothing of this page is written any more */
  let over = false;
  /** the field that was changed last */
  let last = NAME;
  /** what the last save took along, until it is known what the service has */
  let asked: Typed | undefined;
  let running: Promise<void> | undefined;
  let next: Save | undefined;

  const set = (patch: Partial<Sheet>) => {
    sheet = { ...sheet, ...patch };
    for (const changed of watchers) changed();
  };
  const say = (at: string, words: string) => set({ said: { at, words } });
  const library = () =>
    qc.fetchQuery({ ...q.templates("atom", undefined, "library"), staleTime: 0, retry: false });

  const forget = () => {
    try {
      localStorage.removeItem(PREFIX + sheet.code);
    } catch {
      // no storage in this window: there is no copy
    }
  };
  /** The copy in the browser: written at every letter, gone when the service has everything. */
  const keep = () => {
    const { code, typed, view } = sheet;
    if (over) return;
    if (empty(typed, view)) return forget();
    try {
      localStorage.setItem(PREFIX + code, JSON.stringify({ ...typed, stamp: view?.stamp }));
    } catch {
      // no storage in this window: the typed words stay on the page
    }
  };
  /** Something for the next request, not for the eyes. */
  const note = (patch: Partial<Typed>) => {
    set({ typed: { ...sheet.typed, ...patch } });
    keep();
  };
  const change = (at: string, patch: Partial<Typed>) => {
    last = at;
    const typed = rest({ ...sheet.typed, ...patch }, sheet.view, asked);
    set({ ...inField(typed, sheet.text, sheet.view), said: sheet.said?.at === at ? undefined : sheet.said });
    keep();
  };

  /** Another state of the kind comes under what is typed: a field that was not touched takes the stored value. */
  const lay = (view: Template) => {
    const { typed, text, view: before } = sheet;
    const { lang } = typed;
    const was = new Map(storedOf(before, lang).map((x) => [x.path, x]));
    const now = new Set(storedOf(view, lang).map((x) => x.path));
    const ids = { ...sheet.ids };
    const names: Record<string, string> = {};
    const gone = typed.gone.filter((path) => now.has(path));
    const added: Added[] = [];
    for (const [path, name] of Object.entries(typed.names)) {
      if (now.has(path)) names[path] = name.trim();
      // the line is not there any more: the name typed for it makes a new one
      else if (!typed.gone.includes(path))
        added.push({ id: ids[path] ?? path, name, code: codeIn(path), field: was.get(path)?.field });
    }
    for (const line of typed.added) {
      const path = line.field?.path ?? (line.code && pathOf(line.code));
      if (!path || !now.has(path)) {
        added.push(line);
        continue;
      }
      // the service has it already: only its answer was lost
      ids[path] = line.id;
      if (line.gone) gone.push(path);
      else names[path] = line.name.trim();
    }
    const left = rest({ ...typed, name: typed.name?.trim(), names, gone, added }, view);
    asked = undefined;
    set({ view, ids, ...inField(left, text, view) });
    keep();
  };
  const meet = (view: Template) => {
    const { view: before, typed } = sheet;
    if (running || over || (before && view.stamp !== undefined && before.stamp === view.stamp)) return;
    // what is typed goes on over the state it was begun on; the next save finds out about the other one
    if (before && !empty(typed, before)) return;
    const stale = !before && !empty(typed, view) && typed.stamp !== view.stamp;
    lay(view);
    if (!stale || empty(sheet.typed, view)) return;
    const { name, text, names, gone, added } = sheet.typed;
    const path = Object.keys(names)[0] ?? gone[0];
    const line = path === undefined ? added[0]?.id : (sheet.ids[path] ?? path);
    say(text !== undefined ? TEXT : name !== undefined ? NAME : (line ?? NAME), i18n.t("kindpage.other"));
  };

  /** What is to be sent now; undefined — nothing. */
  const plan = ({ held, leave }: Save) => {
    const { view, typed, ids } = sheet;
    if (over) return undefined;
    const gone = typed.gone.filter((path) => (ids[path] ?? path) !== held);
    const added = typed.added
      .filter((x) => !x.gone && x.name.trim())
      .map((x): Added => ({ ...x, name: x.name.trim() }));
    const names = new Map<string, string>();
    for (const [path, name] of Object.entries(typed.names))
      if (name.trim() && !typed.gone.includes(path)) names.set(path, name.trim());
    const name = typed.name?.trim() || undefined;
    const text = view || filled(typed.text) ? typed.text : undefined;
    const some = name || text !== undefined || added.length || names.size;
    // a line that was taken away waits for another change, or for the end of the page
    if (!some && !(leave && gone.length)) return undefined;
    // a new kind waits for its name, or for the end of the page
    if (!view && !name && !leave) return undefined;
    return { name, text, names, gone, added, typed };
  };
  type Plan = NonNullable<ReturnType<typeof plan>>;

  /** What the service would refuse; it is said under the field, and nothing is sent. */
  const wrong = ({ name, text, names, added }: Plan): Said | undefined => {
    const marked = i18n.t("kindpage.marked");
    if (name && MARK.test(name)) return { at: NAME, words: marked };
    const lines = added.map((x) => ({ at: x.id, name: x.name }));
    for (const [path, x] of names) lines.push({ at: sheet.ids[path] ?? path, name: x });
    const line = lines.find((x) => MARK.test(x.name));
    if (line) return { at: line.at, words: marked };
    if (text && MARK.test(text)) return { at: TEXT, words: marked };
    // the service counts a character once, whatever its length here
    if (text && kept(text).length > LONGEST && [...kept(text)].length > LONGEST)
      return { at: TEXT, words: i18n.t("kindpage.long") };
    return undefined;
  };
  const taken = (kinds: Template[], name: string) =>
    kinds.some((x) => x.code !== sheet.code && LANGS.some((l) => same(x.label[l], name)));

  /** Codes for new lines. They are kept with the typed before they are sent: a lost answer adds no line twice. */
  const nameCodes = async (what: Plan) => {
    const bare = what.added.filter((x) => !x.code && !x.field);
    if (!bare.length) return;
    const known = await qc.fetchQuery(q.vocab("property")).catch(() => []);
    const { view, typed } = sheet;
    const codes = new Set<string | undefined>([
      ...(view?.form ?? []).map((f) => codeIn(f.path)),
      ...(view?.added ?? []).map((x) => x.property),
      ...typed.added.map((x) => x.code),
    ]);
    for (const line of bare) {
      const word = known.find((x) => same(x.label[typed.lang], line.name))?.code ?? "";
      const fits = /^[a-z][a-z0-9_]{1,63}$/.test(word) && !codes.has(word);
      line.code = fits ? word : freeCode(line.name, (code) => codes.has(code));
      codes.add(line.code);
    }
    const made = new Map(bare.map((x) => [x.id, x.code]));
    note({ added: sheet.typed.added.map((x) => ({ ...x, code: made.get(x.id) ?? x.code })) });
  };

  const send = async (code: string, what: Plan): Promise<Template> => {
    const { view } = sheet;
    const { lang } = what.typed;
    const { gone, names } = what;
    const text = what.text === undefined ? undefined : kept(what.text);
    const texts: LangString = { ...view?.start };
    // an emptied field takes out its own text: the one in the other language stays and comes into the field
    if (text) {
      texts[lang] = text;
      note({ from: lang });
    } else if (what.typed.from) delete texts[what.typed.from];
    const start = text === undefined ? {} : { start: texts };
    if (view && !view.editable) {
      const added = (view.added ?? [])
        .filter((x) => !gone.includes(pathOf(x.property)))
        .map((x) => {
          const name = names.get(pathOf(x.property));
          return name ? { ...x, label: { ...x.label, ...langString(name, lang) } } : x;
        });
      for (const x of what.added)
        added.push({ property: x.code ?? slug(x.name), label: langString(x.name, lang) });
      const body = { ...start, added, stamp: view.stamp ?? "" };
      return data(await api.PUT("/templates/{code}/page", { params: { path: { code } }, body }));
    }
    const form = (view?.form ?? [])
      .filter((f) => !gone.includes(f.path))
      .map((f) => named(f, names.get(f.path), lang));
    for (const { name, field, code: key = slug(name) } of what.added) {
      const line: FormField = { key, path: pathOf(key), type: "text", label: langString(name, lang) };
      form.push(field ? named(field, name, lang) : line);
    }
    const label: LangString = { ...view?.label, ...(what.name ? langString(what.name, lang) : {}) };
    // what the page does not show goes back as it was read
    const body = {
      label,
      target: view?.target ?? "atom",
      family: view?.family ?? "work",
      description: view?.description ?? undefined,
      form,
      body: view?.body ?? "wanted",
      widgets: view?.widgets ?? ["sources", "links", "around"],
      ...start,
      stamp: view?.stamp,
    } satisfies Draft;
    return data(await api.PUT("/packs/mine/templates/{code}", { params: { path: { code } }, body }));
  };

  /** A new kind under a free code of its name. */
  const create = async (what: Plan, name: string, kinds: Template[]): Promise<Template> => {
    const codes = new Set([...KEPT, ...kinds.map((x) => x.code)]);
    for (;;) {
      const code = freeCode(name, (x) => codes.has(x));
      note({ sent: { code, name } });
      try {
        return await send(code, what);
      } catch (e) {
        // without an answer the kind may be there all the same
        if (!(e instanceof ApiError) || !e.status) throw e;
        note({ sent: undefined });
        // one of the crystals has a kind with this code
        if (e.code !== "template_exists") throw e;
        codes.add(code);
      }
    }
  };
  const letGo = () => {
    if (pages.get(sheet.code) === page) pages.delete(sheet.code);
  };
  const moveTo = (code: string) => {
    forget();
    letGo();
    set({ code, typed: { ...sheet.typed, sent: undefined } });
    pages.set(code, page);
  };

  /** The answer of the service comes under what was typed after the request had gone. */
  const settle = (what: Plan, answer: Template) => {
    const { typed, text, view } = sheet;
    const sent = what.typed;
    const ids = { ...sheet.ids };
    const names: Record<string, string> = {};
    for (const [path, name] of Object.entries(typed.names))
      if (!what.gone.includes(path) && sent.names[path] !== name) names[path] = name;
    const gone = typed.gone.filter((path) => !what.gone.includes(path));
    const added = typed.added.filter((x) => !what.added.some((y) => y.id === x.id));
    // brought back while the request was on its way: the line goes in again as it was
    for (const { path, name, field } of storedOf(view, typed.lang))
      if (what.gone.includes(path) && !typed.gone.includes(path))
        added.push({ id: ids[path] ?? path, name: typed.names[path] ?? name, code: codeIn(path), field });
    for (const line of what.added) {
      const path = line.field?.path ?? pathOf(line.code ?? slug(line.name));
      const now = typed.added.find((x) => x.id === line.id);
      ids[path] = line.id;
      if (!now || now.gone) gone.push(path);
      else if (now.name !== sent.added.find((x) => x.id === line.id)?.name) names[path] = now.name;
    }
    const left: Typed = {
      ...typed,
      name: typed.name === sent.name ? undefined : typed.name,
      text: typed.text === sent.text ? undefined : typed.text,
      names,
      gone,
      added,
    };
    asked = undefined;
    set({ view: answer, ids, ...inField(rest(left, answer), text, answer), said: undefined });
    keep();
  };
  /** The lists on the screen know it at once, and every other list of kinds is read anew. */
  const listed = (change: (kinds: Template[]) => Template[]) => {
    const { queryKey } = q.templates("atom", undefined, "library");
    qc.setQueryData(queryKey, (kinds) => kinds && change(kinds));
    for (const key of ["templates", "vocab"]) void qc.invalidateQueries({ queryKey: [key] });
  };

  const step = async (how: Save) => {
    const what = plan(how);
    if (!what) return;
    const at = how.at ?? last;
    const bad = wrong(what);
    if (bad) return say(bad.at, bad.words);
    asked = what.typed;
    try {
      const { name } = what;
      const kinds = name || !sheet.view ? await library() : [];
      const { lang, sent } = what.typed;
      const made = kinds.find((x) => x.code === sent?.code && x.editable);
      if (sent && made && same(made.label[lang], sent.name)) {
        // an earlier request was taken, only its answer never came; another name typed since renames this kind
        moveTo(made.code);
        lay(made);
        set({ said: undefined });
        next ??= how;
        return;
      }
      if (name && taken(kinds, name)) return say(NAME, i18n.t("kindpage.exists", { name }));
      if (!name && !sheet.view) {
        const word = i18n.t("kindpage.new");
        let free = word;
        for (let n = 2; taken(kinds, free); n += 1) free = `${word} ${n}`;
        what.name = free;
        what.typed = { ...what.typed, name: free };
        note({ name: free });
      }
      await nameCodes(what);
      const fresh = !sheet.view;
      const answer = fresh && what.name ? await create(what, what.name, kinds) : await send(sheet.code, what);
      if (fresh) moveTo(answer.code);
      settle(what, answer);
      listed((all) => [
        ...all.filter((x) => x.code !== answer.code),
        { ...all.find((x) => x.code === answer.code), ...answer },
      ]);
    } catch (e) {
      await failed(e, at, how);
    }
  };
  const failed = async (e: unknown, at: string, how: Save) => {
    let why = e;
    if (e instanceof ApiError && e.code === "kind_changed") {
      try {
        const view = (await library()).find((x) => x.code === sheet.code);
        if (view) {
          lay(view);
          if (empty(sheet.typed, view)) return set({ said: undefined });
          // nobody is there to leave the field once more
          if (how.leave && !how.again) next ??= { ...how, again: true };
          return say(at, i18n.t("kindpage.other"));
        }
        why = new ApiError(404, problemTitle("not_found", 404), undefined, "not_found");
      } catch (again) {
        why = again;
      }
    }
    say(at, i18n.t("kindpage.failed", { why: saysNot(why) }));
  };
  const run = async () => {
    while (next) {
      const how = next;
      next = undefined;
      await step(how);
    }
    running = undefined;
    if (!holders) letGo();
  };
  const save = async (how: Save = {}) => {
    if (!running && !plan(how)) return;
    next = { ...how, leave: how.leave || next?.leave };
    running ??= run();
    await running;
  };

  const tidy = (id?: string) => {
    const { typed, view } = sheet;
    const left = (line: string) => id === undefined || line === id;
    const names: Record<string, string> = {};
    const gone = [...typed.gone];
    for (const [path, name] of Object.entries(typed.names)) {
      if (name.trim() || !left(sheet.ids[path] ?? path)) names[path] = name;
      else if (!gone.includes(path)) gone.push(path);
    }
    // a new line that was taken away can be brought back as long as the page stands
    const stays = (x: Added) => !left(x.id) || (!!x.name.trim() && (id !== undefined || !x.gone));
    const name = typed.name?.trim() ? typed.name : undefined;
    set({ typed: rest({ ...typed, name, names, gone, added: typed.added.filter(stays) }, view, asked) });
    keep();
  };

  const weigh = async (refused?: unknown) => {
    try {
      const view = (await library()).find((x) => x.code === sheet.code);
      const { records = 0, away = 0 } = view ?? {};
      if (records || away) set({ asks: { records, away } });
      else if (refused) say(TOP, saysNot(refused));
      else set({ asks: "sure" });
    } catch (e) {
      say(TOP, saysNot(e));
    }
  };

  const page: OpenKind = {
    watch: (changed) => {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
    read: () => sheet,
    meet,
    hold: () => {
      holders += 1;
      pages.set(sheet.code, page);
      return () => {
        holders -= 1;
        tidy();
        void save({ leave: true });
        if (!running && !holders) letGo();
      };
    },
    call: (name) => change(NAME, { name }),
    write: (text) => {
      // the editor took a stored text over
      if (text === sheet.text) return;
      sheet = { ...sheet, text };
      change(TEXT, { text });
    },
    add: () => {
      const id = crypto.randomUUID();
      change(id, { added: [...sheet.typed.added, { id, name: "" }] });
      return id;
    },
    rename: ({ id, path }, name) => {
      const { names, added } = sheet.typed;
      if (path) change(id, { names: { ...names, [path]: name } });
      else change(id, { added: added.map((x) => (x.id === id ? { ...x, name } : x)) });
    },
    take: ({ id, path, name }) => {
      const { names, gone, added } = sheet.typed;
      if (path) {
        // brought back, a line has a name again
        const others = Object.entries(names).filter(([x, word]) => x !== path || word.trim());
        change(id, { gone: [...gone, path], names: Object.fromEntries(others) });
      } else if (!name.trim()) change(id, { added: added.filter((x) => x.id !== id) });
      else change(id, { added: added.map((x) => (x.id === id ? { ...x, gone: true } : x)) });
    },
    bring: ({ id, path }) => {
      const { gone, added } = sheet.typed;
      if (path) change(id, { gone: gone.filter((x) => x !== path) });
      else change(id, { added: added.map((x) => (x.id === id ? { ...x, gone: false } : x)) });
    },
    tidy,
    save,
    ask: async () => {
      set({ asks: undefined, said: undefined });
      await running;
      await weigh();
    },
    calm: () => set({ asks: undefined }),
    remove: async () => {
      set({ asks: undefined });
      try {
        await api.DELETE("/packs/mine/templates/{code}", { params: { path: { code: sheet.code } } });
      } catch (e) {
        if (e instanceof ApiError && e.code === "template_in_use") await weigh(e);
        else say(TOP, saysNot(e));
        return false;
      }
      over = true;
      forget();
      listed((all) => all.filter((x) => x.code !== sheet.code));
      return true;
    },
  };
  return page;
}
