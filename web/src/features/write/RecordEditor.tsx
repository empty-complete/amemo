import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Keyboard, Menu, MenuItem, Popover, Separator, SubmenuTrigger } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { shortcuts } from "../../app/shortcuts";
import { type Lang, type LangString, pickText } from "../../ui/lang";
import { useHeld } from "../../ui/motion/useHeld";
import { MOD } from "../../ui/platform";
import { RegionState } from "../../ui/RegionState";
import { ownDescription, wholePieces, wholeText, withDecision } from "../../ui/textOf";
import type { Arrival } from "../record/arrival";
import { afterTurn, sourceOpened } from "../record/turn";
import { crossRef, PublishOffer } from "../team/PublishOffer";
import { useRemoteOf, writeGate } from "../team/state";
import { useAllowedKinds, useKindsOf } from "../team-work/allowed";
import { type TextStyle, textAttributes } from "../text/textStyle";
import { cardBegan, goesAlone, overShared } from "./afterShared";
import { beginText, cameOf, noLink, takeAway, withAsked, withMade } from "./asked";
import type { BodyEditorApi, Hit, Suggest, VoiceField } from "./BodyEditor";
import {
  draftMark,
  dropDraft,
  hasText,
  holdKey,
  holdSignIn,
  loadDraft,
  NEW,
  newDraftId,
  onTexts,
  saveBeside,
  saveDraft,
  untouched,
  withStart,
} from "./drafts";
import { type Asking, PropertyEditor } from "./fields";
import { HAND } from "./hands";
import { KindPicker } from "./KindPicker";
import { endText, type From, landText, tellHeld } from "./land";
import { fetchMentions, useMentionKind } from "./mentionKind";
import { openText } from "./openText";
import { pack, storedTags, tagsOf } from "./pack";
import { withPasted } from "./pasted";
import {
  type Draft,
  type DraftSource,
  decisionLeft,
  type FieldIssues,
  fieldsOf,
  type Template,
  typedBeside,
  wikiKey,
  withKind,
  withWords,
} from "./proposal";
import { type Parts, RecordForm } from "./RecordForm";
import { SameNameHint } from "./SameNameHint";
import { SourcePicker } from "./SourcePicker";
import { SourcesEditor } from "./SourcesEditor";
import {
  asideOf,
  differs,
  type Lost,
  lostWords,
  onlyPressed,
  type Session,
  type SessionOf,
  savedWords,
  setAside,
  touch,
} from "./session";
import { overlay, storedKeys, useSharedFields, withField } from "./sharedFields";
import { sourceOf, withSource } from "./source";
import { landsTogether, remark } from "./submitQueue";
import { typedFirst } from "./tagPool";
import { settleLinks } from "./ties";
import { longTitle } from "./title";
import { bodyTags } from "./tokens";
import { WRITTEN } from "./useSubmit";
import "./write.css";
import { useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import type { Ended, SharedText } from "../live/collab";
import { same, slotText } from "../live/fields";
import { HeldBy } from "../live/HeldBy";
import { Left } from "../live/Left";
import type { Together } from "../live/Together";
import { NamedText } from "../record/RecordText";

const BodyEditor = lazy(() => import("./BodyEditor"));

/** Kinds of a person's thought: their title reads best as a claim one can agree or argue with. */
const CLAIM_KINDS = new Set(["note", "lesson", "decision"]);

/** Why «Готово» did not write a shared text. moved: another set the same value; full: this device has no place. */
export type NotWritten = "moved" | "old_server" | "failed" | "full";

/** Слова из description под редактором текста: правка их не держит, но видно, что они у записи есть. */
function AsideText({ name, text, textStyle }: { name: string; text: string; textStyle?: TextStyle }) {
  return (
    <section className="prose" {...textAttributes(textStyle)} aria-label={name}>
      <NamedText name={name} text={text} />
    </section>
  );
}

/** How the text of a record ends: a press, leaving its editor in any way, or another deed that has taken it. */
export type Ending = "press" | "leave" | "taken";
/** What the page of a record, stored or new, gives its editor: the text typed there ends by itself (land.ts). */
export interface EditorSession {
  of: SessionOf;
  /** The revision the text began from. */
  start?: From;
  /** Where the caret begins. */
  first?: Arrival;
  /** Others see the crystal, or it is not known yet: a press sends the text, leaving keeps it on this computer. */
  seen: boolean;
  /** The name of a crystal others see, for the toast of a press. */
  name?: string;
  /** The editor puts its end here. */
  end: RefObject<((how: Ending) => boolean) | null>;
  /** The comparison, or the forms that load, stand in the place of the editor: its text is not left. */
  stays: RefObject<boolean>;
  /** Only the tab of the page is behind another one now: the text rests, and the editor opens again with it. */
  rests: RefObject<boolean>;
}

export interface RecordEditorProps {
  initial: Draft;
  /** A correction from Documents is already an edit, even before the first keystroke. */
  sourcesChanged?: boolean;
  session: EditorSession;
  onBodySelection?: (text: string, from: number, to: number, anew: boolean) => void;
  voice?: { onEditor: (field: VoiceField | "none" | null) => void; preview: ReactNode; wait: () => boolean };
  /** What keeps its place under the title: the grey line of the record. */
  under?: ReactNode;
  crystal?: string | null;
  /** Новая запись сменила вид: true — вид открыт своей формой (отклонение), черновик не меняется. */
  onKind?: (code: string, draft: Draft) => boolean;
  labels?: Record<string, string>;
  /** The known labels once their queries have answered (a record's links): saving waits for them. */
  waitLabels?: () => Promise<Record<string, string>>;
  recordId?: string | null;
  base?: Record<string, unknown>;
  draftKey: string;
  /** The text has ended: the page shows what became of it. */
  onQueued: () => void;
  /** The editor is left with nothing to show of it: a shared text, or a new record without a word. */
  onCancel: () => void;
  onConfigure?: () => void;
  issues?: FieldIssues | null;
  /** What the page of a stored record has besides its fields, written in the same session. */
  parts?: (draft: Draft, change: (next: Draft) => void) => Parts;
  /** A typed source with what the page knows of its file; onSource opens it beside the text. */
  sourceView?: (source: DraftSource) => components["schemas"]["SourceView"];
  onSource?: (source: components["schemas"]["SourceView"]) => void;
  /** Write into this crystal, not the chosen one: a record goes where the one it is begun at is (NewRecord). */
  writeTo?: string | null;
  /** «Вместе» (live/Together.tsx): the question, the shared text and its saving; none — the plain editor. */
  together?: Together;
  /** The shared text is over for this person: the whole of it lies in the ordinary draft now. caret: it stood in the
   * text, at that letter of the title, or in neither. */
  onAlone?: (why: Ended, caret: "text" | number | null) => void;
  /** «Готово» of a shared text did not write it; null: that is over. */
  onNotWritten?: (why: NotWritten | null) => void;
  /** The person may not write there any more: the text is typed on and kept, and nothing sends it. */
  lost?: Lost | null;
  /** The text goes into a record of the person's own: nothing is typed meanwhile. */
  taking?: boolean;
  /** The editor puts here whether a save still waits for its answer: the pencil does not close it then. */
  waits?: RefObject<(() => boolean) | null>;
}

/** A card whose bib has a title: a server of 0.1.0a19 names it by its rule, so one typed in its room would not stay. */
const cardTitled = (base: Record<string, unknown> | undefined) => {
  const bib = base?.bib as { title?: unknown } | undefined;
  return base?.kind === "document" && !!bib && typeof bib === "object" && !!bib.title;
};

type Cmd = { key: string; label: string; keys?: string; run: (e: BodyEditorApi) => void };

/** Команды меню по правой кнопке — как в Obsidian: ссылка, «Формат», «Абзац», «Вставить», буфер обмена. */
const FORMAT: Cmd[] = [
  { key: "b", label: "edit.t_bold", keys: shortcuts.bold.keys, run: (e) => e.wrap("**") },
  { key: "i", label: "edit.t_italic", keys: shortcuts.italic.keys, run: (e) => e.wrap("*") },
  { key: "s", label: "edit.t_strike", run: (e) => e.wrap("~~") },
  { key: "hl", label: "edit.t_highlight", run: (e) => e.wrap("==") },
  { key: "code", label: "edit.t_code", run: (e) => e.wrap("`") },
  { key: "math", label: "edit.t_math", run: (e) => e.wrap("$") },
];
const PARAGRAPH: Cmd[] = [
  { key: "h1", label: "edit.t_h1", run: (e) => e.heading(1) },
  { key: "h2", label: "edit.t_h2", run: (e) => e.heading(2) },
  { key: "h3", label: "edit.t_h3", run: (e) => e.heading(3) },
  { key: "list", label: "edit.t_list", run: (e) => e.line("- ") },
  { key: "olist", label: "edit.t_olist", run: (e) => e.line("1. ") },
  { key: "task", label: "edit.t_task", run: (e) => e.line("- [ ] ") },
  { key: "quote", label: "edit.t_quote", run: (e) => e.line("> ") },
];
const INSERT: Cmd[] = [
  { key: "wiki", label: "edit.t_link", keys: shortcuts.link.keys, run: (e) => e.wrap("[[", "]]") },
  { key: "mathblock", label: "edit.t_mathblock", run: (e) => e.insert("\n$$\n\n$$\n") },
  { key: "table", label: "edit.t_table", run: (e) => e.insert("\n| | |\n|---|---|\n| | |\n") },
  { key: "hr", label: "edit.t_hr", run: (e) => e.insert("\n---\n") },
];
const ALL = [...FORMAT, ...PARAGRAPH, ...INSERT];

/** Меню в точке правого щелчка: React Aria Menu с подменю (стрелки, Enter, Esc) у невидимой опоры. */
function FormatMenu({
  at,
  hasSelection,
  onClose,
  onPick,
}: {
  at: { x: number; y: number } | null;
  hasSelection: boolean;
  onClose: () => void;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const { point, selected } = useHeld({ point: at, selected: hasSelection }, !!at);
  const item = (c: Cmd) => (
    <MenuItem key={c.key} id={c.key} textValue={t(c.label)} className="palette__opt ctxmenu__opt">
      <span className="palette__label">{t(c.label).replace(/, .*$/, "")}</span>
      {c.keys && <Keyboard className="palette__meta">{c.keys}</Keyboard>}
    </MenuItem>
  );
  const sub = (id: string, label: string, list: Cmd[]) => (
    <SubmenuTrigger>
      <MenuItem id={id} textValue={label} className="palette__opt ctxmenu__opt">
        <span className="palette__label">{label}</span>
        <span className="palette__meta" aria-hidden="true">
          ›
        </span>
      </MenuItem>
      <Popover className="palette ctxmenu" offset={-4}>
        <Menu aria-label={label} className="palette__list" onAction={(k) => onPick(String(k))}>
          {list.map(item)}
        </Menu>
      </Popover>
    </SubmenuTrigger>
  );
  return (
    <>
      <span
        ref={anchor}
        aria-hidden="true"
        className="ctx__anchor"
        style={{ left: point?.x, top: point?.y }}
      />
      <Popover
        triggerRef={anchor}
        isOpen={!!at}
        onOpenChange={(o) => !o && onClose()}
        placement="bottom start"
        offset={4}
        className="palette ctxmenu"
      >
        <Menu
          aria-label={t("edit.toolbar")}
          autoFocus="first"
          className="palette__list"
          disabledKeys={selected ? [] : ["cut", "copy"]}
          onAction={(k) => onPick(String(k))}
        >
          <MenuItem id="wiki" textValue={t("edit.m_link")} className="palette__opt ctxmenu__opt">
            <span className="palette__label">{t("edit.m_link")}</span>
            <Keyboard className="palette__meta">{shortcuts.link.keys}</Keyboard>
          </MenuItem>
          <Separator className="ctxmenu__sep" />
          {sub("format", t("edit.m_format"), FORMAT)}
          {sub("paragraph", t("edit.m_paragraph"), PARAGRAPH)}
          {sub("insert", t("edit.m_insert"), INSERT)}
          <Separator className="ctxmenu__sep" />
          <MenuItem id="cut" textValue={t("edit.m_cut")} className="palette__opt ctxmenu__opt">
            <span className="palette__label">{t("edit.m_cut")}</span>
            <Keyboard className="palette__meta">{`${MOD}X`}</Keyboard>
          </MenuItem>
          <MenuItem id="copy" textValue={t("edit.m_copy")} className="palette__opt ctxmenu__opt">
            <span className="palette__label">{t("edit.m_copy")}</span>
            <Keyboard className="palette__meta">{`${MOD}C`}</Keyboard>
          </MenuItem>
          <MenuItem id="paste" textValue={t("edit.m_paste")} className="palette__opt ctxmenu__opt">
            <span className="palette__label">{t("edit.m_paste")}</span>
            <Keyboard className="palette__meta">{`${MOD}V`}</Keyboard>
          </MenuItem>
          <MenuItem id="all" textValue={t("edit.m_all")} className="palette__opt ctxmenu__opt">
            <span className="palette__label">{t("edit.m_all")}</span>
            <Keyboard className="palette__meta">{`${MOD}A`}</Keyboard>
          </MenuItem>
        </Menu>
      </Popover>
    </>
  );
}

/** Команда меню над редактором: оформление, вставка, буфер обмена. */
async function runMenu(key: string, e: BodyEditorApi) {
  const cmd = ALL.find((c) => c.key === key);
  if (cmd) return cmd.run(e);
  if (key === "all") return e.selectAll();
  if (key === "copy") {
    await navigator.clipboard?.writeText(e.selection()).catch(() => undefined);
    e.focus();
    return;
  }
  if (key === "paste") {
    const text = await navigator.clipboard?.readText().catch(() => "");
    if (text) e.insert(text, true);
    else e.focus();
  }
}

/** Правка записи (разд. 5.4) — тот же экран, что чтение: заголовок, вид, свойства, тело, источники. */
export function RecordEditor(p: RecordEditorProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  // the crystal is known a moment after the page opens: the fields stay, with what is typed and open in them
  const templates = useQuery({ ...q.templates("atom", p.crystal), placeholderData: keepPreviousData });
  // what @ marks in the text: the kind chosen in Settings (person by default), named in the placeholder
  const [markKind] = useMentionKind();
  const kindNames = useKindVocab(p.crystal);
  // the crystal the record is written to (useSubmit): «Уже есть» looks there; none chosen — everywhere
  const { writeId } = useCrystal();
  const markLabel = pickText(kindNames.data?.find((v) => v.code === markKind)?.label, lang) || markKind;
  const markName = markLabel.charAt(0).toLocaleLowerCase(lang) + markLabel.slice(1);
  const [d, setD] = useState<Draft>(() => {
    // An older draft has no decision of its own. Take the words and their language from the stored record.
    const { initial, base } = p;
    return base && ownDescription(base) && ownDescription(initial) && initial.decided === undefined
      ? withField(initial, "description", base, undefined)
      : initial;
  });
  // the draft as of the last change, also before React renders it: Ctrl+Enter in a field reaches the window listener
  // of the previous render in the same keystroke, after the field has put its value into the draft
  const latest = useRef(d);
  latest.current = d;
  // the baseline is the stored record, not p.initial: a draft restored from localStorage already holds the #tags typed
  // before
  const [openedTags] = useState(() => storedTags(p.recordId ? p.base : undefined));
  const countTags = useCallback(
    (body: string, field: unknown) => {
      const there = new Set(Array.isArray(field) ? field.map((x) => String(x).toLowerCase()) : []);
      for (const x of bodyTags(body)) if (there.has(x.toLowerCase())) openedTags.add(x.toLowerCase());
    },
    [openedTags],
  );
  const [labels, setLabels] = useState<Record<string, string>>(p.labels ?? {});
  // «Исходник» left with typed text opens again as it was
  const left = p.initial.session?.source;
  const [source, setSource] = useState(left !== undefined);
  const [sourceText, setSourceText] = useState(left ?? "");
  const badSource = (e: unknown) => t("edit.source_bad", { error: (e as Error).message.split("\n")[0] });
  const [sourceErr, setSourceErr] = useState<string | null>(() => {
    try {
      if (left !== undefined) withSource(p.initial, left);
      return null;
    } catch (e) {
      return badSource(e);
    }
  });
  /** The source as of the last letter, and as it was made from the text: the same means nothing was typed there. */
  const inSource = useRef<{ text: string; made: string | null }>({ text: left ?? "", made: null });
  const issues = p.issues ?? null;
  const [picking, setPicking] = useState(false);
  const [wide, setWide] = useState<boolean | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cutFailed, setCutFailed] = useState(false);
  const dirty = useRef(!!p.sourcesChanged);
  const editor = useRef<BodyEditorApi>(null);
  // a new record: only the kinds the crystal accepts (team crystals)
  // one begun at another record is written into the crystal of that one: its kinds, not the chosen crystal's
  const chosenKinds = useAllowedKinds();
  const writeKinds = useKindsOf(p.writeTo);
  const allowed = p.writeTo ? writeKinds : chosenKinds;
  // a record begun from a field of this one goes into the crystal of this one
  const homeKinds = useKindsOf(p.crystal);
  const formOf = (kind: string) => templates.data?.find((x) => x.code === kind);
  const tpl = formOf(d.kind);
  // A missing field can also mean the editor is still loading. Only this form knows the difference.
  const joined = !!d.joined || (ownDescription(p.base) && !ownDescription(d));
  const noBody = tpl?.body === "none" && !joined;
  const onEditor = p.voice?.onEditor;
  useEffect(() => {
    if (source || !noBody || !onEditor) return;
    onEditor("none");
    return () => onEditor(null);
  }, [source, noBody, onEditor]);

  // the shared editor only once its room opened and holds what was typed here: until then the ordinary editor stays,
  // and nothing typed is lost to an empty shared text (read-11 live-documents-2)
  const together = p.together;
  const sharedText = (together?.showing && together.shared) || null;
  // A room of 0.1.0a19 may keep a part of the text beside it.
  const held: Record<string, unknown> = sharedText?.fields ?? p.base ?? {};
  const decided = !!p.recordId && ownDescription(d);
  // the ordinary text of before, while a shared one is on the screen. A shared text that leaves an editor that stays
  // open gives it back: left here, the shared one would go into the room a second time (read-15 live-editor-1)
  const [before, setBefore] = useState<string | null>(null);
  // the ordinary draft: beside a shared text it holds what was typed here, not the values the others set there
  const plain = useRef(d);
  if (sharedText && before !== (together?.body ?? "")) setBefore(together?.body ?? "");
  if (!sharedText && before !== null) {
    setBefore(null);
    plain.current = { ...plain.current, body: before };
    setD(plain.current);
  }
  const root = useRef<HTMLDivElement>(null);
  const { lost } = p;
  // the session of the text, and whether this editor has added a letter to it
  const typing = useRef<Session | undefined>(p.initial.session);
  const letters = useRef(!!p.sourcesChanged);
  const keep = (text: Draft, now: Partial<Session> = {}) => {
    const { session, draftKey: key } = p;
    const was = typing.current;
    const there = loadDraft(key);
    // another window typed over this record too: its text goes aside, not away
    const others = !!there && there.session?.id !== was?.id;
    if (others) setAside(key, draftMark(key), "other");
    // of a record that is gone from its server the text itself has to say so
    const gone = lost === "record_closed" || sharedText?.ended === "record_closed";
    typing.current = { ...touch(was, session.of), ...(gone ? { gone } : {}), ...now };
    if (there && !others && there.session?.hand !== was?.hand && there.session?.hand !== HAND) {
      // the text went on in another window at this very letter: what stands here is not to be lost
      const here = { ...text, session: typing.current };
      if (key.startsWith(NEW)) return void saveBeside(key, here);
      return saveDraft(asideOf(key, newDraftId()), { ...here, kept: { as: "other", at: Date.now() } });
    }
    saveDraft(key, { ...text, session: typing.current });
    // the other window had put this one aside; its own text may have gone into the record since
    const laid = asideOf(key, typing.current.id);
    if (loadDraft(laid)?.kept?.as === "other") dropDraft(laid);
  };
  // the ordinary draft in the browser. While the shared text is on the screen it keeps the body of before: the shared
  // text has a copy of its own, and must not go into the room a second time from here (read-13 live-0, live-2)
  const persist = useRef<(was: Draft, next: Draft) => void>(() => {});
  persist.current = (was, next) => {
    plain.current = sharedText ? overlay(plain.current, was, next) : next;
    if (sharedText) return keep({ ...plain.current, body: together?.body ?? "" }, { state: "shared" });
    letters.current = true;
    const { text, made } = inSource.current;
    keep(next, source && text !== made ? { source: text } : {});
  };
  /** After a save or a choice: the draft stays only while something typed here is not written, a value that waits in
   * «Не вошло» and a field that waits for its record too. */
  const settleDraft = (text: SharedText, unwritten: boolean, mark?: string | null) => {
    const waits = unwritten || !!latest.current.asked?.length;
    if (!waits && !Object.keys(text.aside).length) dropDraft(p.draftKey, mark);
    // left meanwhile: the draft may be the one of an editor opened after it
    else if (onScreen.current) keep({ ...plain.current, body: together?.body ?? "" }, { state: "shared" });
  };
  const fields = useSharedFields(sharedText, tpl, latest, (next, chosen) => {
    latest.current = next;
    setD(next);
    if (!sharedText || !chosen.length) return;
    // what was chosen is so in the ordinary draft too
    for (const key of chosen) plain.current = withField(plain.current, key, sharedText.fields, tpl);
    settleDraft(sharedText, dirty.current || sharedText.wrote || goesAlone(latest.current));
  });
  // the words of the room that are not in the live text: of a room of 0.1.0a19, or typed into «Решили» by another after
  // the kind was changed here
  const theirs = sharedText && !ownDescription(d) ? fields.left(d) : undefined;
  const words = theirs ? wholePieces({ body: d.body, description: theirs }, sharedText?.slot) : [];
  const aside = words.find((x) => x.field === "description")?.text;
  /** A field waits while another person is in it, and without a connection. */
  const fieldWaits = (key: string) => fields.shut || !!fields.holder(key);
  // the editor stays open over many saves of a shared text: a #tag of the text that once stood in the field is
  // counted too, or one that somebody takes out would come back with the next «Готово»
  const stamp = sharedText?.stamp ?? 0;
  useEffect(() => {
    if (sharedText && stamp) countTags(latest.current.body, sharedText.fields.tags);
  }, [sharedText, stamp, countTags]);
  // another wrote the text with everything changed here: the ordinary draft says nothing new, and would only ask to
  // be joined at the next opening
  const sentLinks = useRef<Draft["links"]>(undefined);
  /** Links picked in the form go with this person's own save alone: a shared text does not hold them. */
  const linksWait = () => {
    const { links, ties, untied } = latest.current;
    if (typedBeside({ ties, untied })) return true;
    return links !== sentLinks.current && Object.values(links ?? {}).some((refs) => refs.length > 0);
  };
  // the same of the records picked for a [[Name]] of the text: another's save links it by the name alone
  const sentPicks = useRef<Draft["wiki"]>(undefined);
  const picksWait = () => {
    const { wiki, body } = latest.current;
    if (!wiki || wiki === sentPicks.current) return false;
    const text = body.toLowerCase();
    return Object.keys(wiki).some((label) => text.includes(`[[${label}`));
  };
  const writtenAt = sharedText?.saved?.at ?? 0;
  const settled = useRef(() => {});
  settled.current = () => {
    if (!sharedText || saving.current || sharedText.wrote || fields.rest() || linksWait() || picksWait())
      return;
    settleDraft(sharedText, goesAlone(latest.current));
    dirty.current = sharedText.mine; // what is in no record
  };
  useEffect(() => {
    if (writtenAt) settled.current();
  }, [writtenAt]);

  const fieldChanged = fields.changed;
  const change = useCallback(
    (next: Draft, l?: Record<string, string>) => {
      dirty.current = true;
      persist.current(latest.current, next);
      latest.current = next;
      setD(next);
      if (l) setLabels(l);
      fieldChanged();
    },
    [fieldChanged],
  );

  // a record that is not there is begun from the field that needs it, and comes into that field once it is written
  const router = useRouter();
  const writer = useQuery(q.session()).data;
  const { remote } = useRemoteOf(p.crystal);
  // it goes into the crystal of this one, so that has to be known
  const mayBegin =
    !lost &&
    !!writer?.can_write &&
    writer.agent.startsWith("person:") &&
    writeGate(remote).create === null &&
    (!p.recordId || !!p.crystal);
  const setAsked = (asked: NonNullable<Draft["asked"]>) => change(withAsked(latest.current, asked));
  const asking = (at: string): Asking => {
    const others = (key: string) => (latest.current.asked ?? []).filter((a) => a.key !== key);
    return {
      waits: (d.asked ?? []).filter((a) => a.at === at),
      kinds: homeKinds,
      begin: mayBegin
        ? (label, kinds) => {
            const key = beginText(label, kinds, p.crystal);
            setAsked([...others(key), { key, label, at }]);
            openText(router, key);
          }
        : undefined,
      open: ({ key }) => {
        if (!openText(router, key)) setAsked(others(key));
      },
      drop: ({ key }) => setAsked(others(key)),
    };
  };
  /** The written ones come into their fields, as if they were picked there. Not while the field waits for another
   * person, never into a text that went out: it may be a record already, and not into one that is to be joined before
   * a letter is typed in it: leaving would send it. */
  const taking = useRef(false);
  const take = useRef(() => {});
  take.current = () => {
    const s = typing.current;
    const shut = s?.sent || s?.state === "apart" || (s?.state === "shared" && !sharedText);
    if (taking.current || ended.current || !latest.current.asked || shut) return;
    const may = (at: string) => {
      const f = fieldsOf(tpl).find((x) => at === `values.${x.key}`);
      return !f || !storedKeys(f).some(fieldWaits);
    };
    const made = withMade(latest.current, p.session.of.by, may);
    if (!made) return;
    taking.current = true; // the change is told to this very listener
    setLabels((prev) => ({ ...prev, ...made.labels }));
    change(made.draft);
    taking.current = false;
    for (const key of made.taken) takeAway(key);
  };
  useEffect(() => onTexts(() => take.current()), []);
  useEffect(() => take.current()); // one may lie there already, or its field be free only now
  useEffect(() => {
    // the text of one was thrown away meanwhile: nothing comes of it
    const { asked = [] } = latest.current;
    const waits = asked.filter((a) => cameOf(a.key, p.session.of.by)?.is !== "gone");
    if (waits.length === asked.length) return;
    latest.current = withAsked(latest.current, waits);
    setD(latest.current);
  }, [p.session.of.by]);
  /** The text is left without them. */
  const forgo = () => {
    for (const a of latest.current.asked ?? []) remark(noLink(a));
    latest.current = withAsked(latest.current, []);
  };

  // подсказки @, # и [[: выбор запоминает, на какую запись ссылается [[подпись]] (связь при записи), а @объект
  // ещё и кладёт в «О чём», если у вида есть такое поле
  const aboutKey = tpl?.form.find((f) => f.path === "about")?.key;
  const pickRef = useRef<(hit: Hit, via: "[[" | "@") => void>(() => {});
  pickRef.current = (hit, via) => {
    setLabels((prev) => ({ ...prev, [hit.ref]: hit.label }));
    // the pick is kept in the draft itself (Draft.wiki), so it outlives the open editor
    setD((prev) => {
      const key = wikiKey(hit.label);
      const cur = (prev.values[aboutKey ?? ""] as string[] | undefined) ?? [];
      const addAbout = via === "@" && !!aboutKey && !cur.includes(hit.ref);
      if (prev.wiki?.[key] === hit.ref && !addAbout) return prev;
      let next: Draft = { ...prev, wiki: { ...prev.wiki, [key]: hit.ref } };
      if (addAbout && aboutKey) next = { ...next, values: { ...next.values, [aboutKey]: [...cur, hit.ref] } };
      latest.current = next;
      persist.current(prev, next);
      return next;
    });
    if (via === "@") fieldChanged(); // «О чём» goes to the others of a shared text too
  };
  const suggest: Suggest = useMemo(() => {
    // @ предлагает атомы вида, выбранного в настройках (по умолчанию человек), как в быстрой записи: из записей
    // этого вида, а не из общего списка подсказок; [[ — любые записи
    const pick = async (s: string) => {
      const items = (await qc.fetchQuery(q.pick("atom", s))).items ?? [];
      return items.map((h) => ({ ref: h.ref, label: h.label ?? h.ref }));
    };
    return {
      records: (s) => pick(s),
      objects: (s) => fetchMentions(qc, s),
      // # completes from the tag pool: by the beginning, or the newest and then the most frequent tags
      tags: async (s) => {
        const lists = s
          ? [await qc.fetchQuery(q.tags(s))]
          : await Promise.all([qc.fetchQuery(q.tags("", "recent")), qc.fetchQuery(q.tags(""))]);
        return typedFirst([...new Set(lists.flat().map((x) => x.tag))], s);
      },
      onPick: (hit, via) => pickRef.current(hit, via),
    };
  }, [qc]);

  const makeSource = () => {
    const text = sourceOf(latest.current, lang);
    inSource.current = { text, made: text };
    setSourceText(text);
    setSourceErr(null);
  };
  const toSource = () => {
    makeSource();
    if (root.current) sourceOpened(root.current);
    setSource(true);
  };
  const inSourceTyped = () => source && inSource.current.text !== inSource.current.made;
  /** The draft of a new record with the starting text of its kind; what is typed in «Исходник» is a text too. */
  const started = (next: Draft, form: Template) =>
    inSourceTyped() ? next : withStart({ ...next, session: undefined }, form, lang);
  // a text nobody has touched goes on with its kind: another crystal has its own, the kind is edited over this page, the
  // language changes. It is not typed by the person: there is no draft of it and no session
  const begins = p.recordId || !tpl ? null : tpl.body === "none" ? "" : pickText(tpl.start, lang);
  const renew = useRef(() => {});
  renew.current = () => {
    const was = latest.current;
    if (!tpl || ended.current || !untouched(was)) return;
    const next = started(was, tpl);
    if (next.body === was.body && next.start === was.start) return;
    latest.current = next;
    setD(next);
    if (source) makeSource();
  };
  useEffect(() => {
    if (begins !== null) renew.current();
  }, [begins]);
  /** A long piece came from elsewhere: it is the text of the record, but not the person's own word to Catalyst. */
  const notePasted = (piece: string, into: string, cut: string) => {
    const pasted = withPasted(latest.current.pasted, into, piece, cut);
    if (pasted === latest.current.pasted) return;
    latest.current = { ...latest.current, pasted };
    setD(latest.current);
  };
  const typeSource = (text: string) => {
    if (text === inSource.current.text) return; // laid there by makeSource
    inSource.current.text = text;
    setSourceText(text);
    dirty.current = true;
    letters.current = true;
    keep(latest.current, { source: text });
  };
  const fromSource = (): Draft | null => {
    const { text, made } = inSource.current;
    // only looked at: the text stays as it was, to the letter
    if (text === made) {
      setSource(false);
      return latest.current;
    }
    try {
      const next = withSource(d, text, p.base);
      inSource.current = { text, made: text };
      change(next);
      setSource(false);
      return next;
    } catch (e) {
      setSourceErr(badSource(e));
      return null;
    }
  };

  const saving = useRef(false);
  const onScreen = useRef(true);
  const waits = p.waits;
  useEffect(() => {
    onScreen.current = true;
    if (waits) waits.current = () => saving.current;
    return () => {
      onScreen.current = false;
      if (waits) waits.current = null;
    };
  }, [waits]);
  // Save is disabled while the tag pool and the [[labels]] are asked
  const [busy, setBusy] = useState(false);
  const [notWritten, setNotWritten] = useState<NotWritten | null>(null);
  // the editor binds a document once: its key changes with the document, not with each letter
  const shared = useMemo(
    () =>
      sharedText
        ? {
            text: () => sharedText.text.toString(),
            extension: () => sharedText.extension(),
            landed: () => sharedText.landed(),
          }
        : undefined,
    [sharedText],
  );
  // the text of this screen (the #tags and [[links]] of a save) follows the shared one; nothing is written from it
  const follow = useCallback((body: string, mine: boolean) => {
    if (mine) dirty.current = true;
    if (body === latest.current.body) return;
    latest.current = { ...latest.current, body };
    setD(latest.current);
  }, []);
  const sharedDoc = sharedText?.doc; // a new one when the room went on without this text's document
  useEffect(() => {
    if (sharedText && sharedDoc) follow(sharedText.text.toString(), sharedText.mine);
  }, [sharedText, sharedDoc, follow]);
  // a shared text that opens takes over the text and the cursor from here; none on the screen («Исходник»): it waits
  const typed = together?.typed;
  const settle = together?.settle;
  useEffect(() => {
    if (!typed) return;
    typed.current = () => editor.current?.state() ?? null;
    return () => {
      typed.current = null;
    };
  }, [typed]);
  // not at once: the editor may be on its way to the screen inside a step of React
  const ready = useCallback(() => {
    if (settle) setTimeout(settle, 0);
  }, [settle]);
  /** The shared text and every field stand in the record as they are here: there is nothing to write. */
  const idle = () => {
    if (!sharedText?.nothing || source || fields.rest() || linksWait() || picksWait()) return false;
    const now = latest.current;
    return tagsOf(now, openedTags).length === ((now.values.tags as string[] | undefined) ?? []).length;
  };
  // written by another meanwhile, it is no news that this press did not write it
  const stuck = notWritten && !idle() ? notWritten : null;
  const { onNotWritten } = p;
  useEffect(() => {
    onNotWritten?.(stuck);
  }, [stuck, onNotWritten]);
  /** The shared text is written: true, once it is. */
  const save = async (text: SharedText, room: Together): Promise<boolean> => {
    if (idle()) return false;
    const first = source ? fromSource() : latest.current;
    if (!first || saving.current) return false;
    saving.current = true;
    setBusy(true);
    setNotWritten(null);
    const packing = async () => {
      // the labels as known now, not only when the editor opened: a late answer of the links counts
      const late = p.waitLabels ? await p.waitLabels().catch(() => ({})) : {};
      return pack(qc, first, () => latest.current, {
        forms: templates.data,
        recordId: p.recordId,
        base: p.base,
        stored: openedTags,
        labels: { ...labels, ...p.labels, ...late },
      });
    };
    const packed = await packing().finally(() => {
      saving.current = false;
      setBusy(false);
    });
    const { draft, tags, sent } = packed;
    if (tags) {
      // the form stays open beside the shared text: without these tags the next save would take them away again
      latest.current = { ...latest.current, values: { ...latest.current.values, tags } };
      setD(latest.current);
    }
    // frozen in the room and written at once, no undo window («Запись общего текста»). The pencil waits for the answer
    // as in a plain save, and only the draft that was sent goes (read-22 editor-4)
    const mark = draftMark(p.draftKey);
    saving.current = true;
    setBusy(true);
    const going = room.save(fields.own(draft), sent).then((done) => {
      // the shared text goes past the queue of useSubmit: the page reads the record again here (live-moved-4)
      if (done === "saved" || done === "same")
        for (const k of WRITTEN) void qc.invalidateQueries({ queryKey: [k] });
      return done;
    });
    // left meanwhile, the pencil opens the editor only on what this save wrote
    if (p.recordId) landsTogether(p.recordId.replace(/^(atm|ent):/, ""), going);
    const done = await going;
    saving.current = false;
    setBusy(false);
    if (done !== "saved" && done !== "same") {
      setNotWritten(done);
      return false;
    }
    // the others stay in the text (spec «Сейчас», «Общий редактор»)
    dirty.current = text.mine;
    sentLinks.current = draft.links;
    sentPicks.current = draft.wiki;
    if (p.recordId && typedBeside(draft)) {
      // the ones added went with the text; what was done with them meanwhile stays for the next save
      void settleLinks(qc, p.recordId, draft);
      const { ties, untied } = latest.current;
      const next = {
        ...latest.current,
        ties: ties === draft.ties ? undefined : ties,
        untied: untied === draft.untied ? undefined : untied,
      };
      plain.current = overlay(plain.current, latest.current, next);
      latest.current = next;
      setD(next);
    }
    settleDraft(text, linksWait() || goesAlone(latest.current), mark);
    return true;
  };

  const ended = useRef(false);
  /** All of a shared text that is in no record yet, as an ordinary one over the last revision its room stood on: also
   * the values that gave way to those of another. false: there is nothing of this person in it. */
  const takeOut = (text: SharedText, state: "held" | "typing", others?: boolean): boolean => {
    // a field that waits for its record goes on in the ordinary editor, and does not keep a text that is left
    const asks = state === "typing" && !!latest.current.asked?.length;
    const waits = asks || dirty.current || text.wrote || Object.keys(text.aside).length > 0;
    if (!(waits || fields.rest() || linksWait() || goesAlone(latest.current))) {
      forgo();
      dropDraft(p.draftKey);
      return false;
    }
    const { o, beside, slot } = text;
    // the room may hold another language of the text than this screen
    const slotted = (body: string, of: string): Draft => {
      const now = latest.current;
      if (of === (now.slots?.body ?? lang)) return { ...now, body };
      return { ...now, body, slots: { ...now.slots, body: of as Lang } };
    };
    let left = slotted(text.text.toString(), slot);
    const base = cardBegan(left, p.session.start, text.fields) ?? text.base;
    for (const key of Object.keys(text.aside)) left = withField(left, key, text.aside, tpl);
    // «Решили» has no place in this kind: the own words of «Не вошло», or those another typed since, go into the text
    const own = decisionLeft(text.aside.description, left.joined);
    if (!ownDescription(left)) left = withWords(left, { ...fields.left(left), ...own }, slot);
    if (left.joined?.texts) {
      // the texts of a joining are in the room since, with what the others changed in them
      const { body } = fields.own(latest.current);
      const texts = (same(body, text.start.body) ? text.fields.body : body) as LangString | undefined;
      left = { ...left, joined: { ...left.joined, texts: { ...texts, [slot]: left.body } } };
    }
    const over = base?.n ? { id: base.id, n: base.n } : null;
    if (over) left = { ...left, revision: over.n };
    const room = { id: o.room, ...(others ? { others } : {}) };
    keep(left, { state, room, ...(over ? { base: over } : {}) });
    // the text of this screen's own language, typed before the shared one opened: only a save of the room took it
    if (beside && slotText(text.fields, beside.slot) !== beside.text)
      saveDraft(asideOf(p.draftKey, newDraftId()), {
        ...slotted(beside.text, beside.slot),
        revision: left.revision,
        session: typing.current,
        kept: { as: "other", at: Date.now() },
      });
    return true;
  };
  /** A shared text is left: it goes on with those who stay in it. What of it is in no record yet the page shows from
   * here on. */
  const leaveRoom = (text: SharedText) => {
    if (ended.current) return;
    ended.current = true;
    takeOut(
      text,
      "held",
      text.people.some((x) => x.n !== text.you),
    );
    dirty.current = false;
    if (onScreen.current) p.onCancel();
    else tellHeld(p.draftKey);
  };
  // the shared text is over for this person: every letter of it goes on in the ordinary editor. A save that waits for
  // its answer says first what it wrote
  const endedBy = sharedText?.ended ?? null;
  const goAlone = useRef((_: Ended) => {});
  goAlone.current = (why) => {
    if (!sharedText || ended.current || saving.current) return;
    const at = document.activeElement;
    const here = at instanceof HTMLElement && root.current?.contains(at) ? at : null;
    const title = here instanceof HTMLTextAreaElement && here.matches(".title--edit") ? here : null;
    const caret = title ? title.selectionStart : here?.closest(".cm-editor") ? "text" : null;
    here?.blur(); // a half-typed tag becomes a tag
    p.together?.keep(); // with the letters another tab of this browser kept
    takeOut(sharedText, "typing");
    p.onAlone?.(why, caret);
  };
  useEffect(() => {
    if (endedBy && !busy) goAlone.current(endedBy);
  }, [endedBy, busy]);
  /** «Готово» wrote the text: what no save of it takes goes out after it. false: there is none, or it waits here with
   * something that is not written. */
  const landAlone = async (text: SharedText): Promise<boolean> => {
    const left = latest.current;
    const waits = (text.mine && !text.nothing) || fields.rest() || linksWait() || picksWait();
    if (!p.recordId || !goesAlone(left) || waits || Object.keys(text.aside).length) return false;
    saving.current = true;
    setBusy(true);
    const over = await overShared(qc, p.recordId, left, { start: p.session.start, formOf });
    saving.current = false;
    setBusy(false);
    if (!over || ended.current || !onScreen.current) return false;
    ended.current = true;
    dirty.current = false;
    forgo();
    keep(over.draft, { state: "ended", room: undefined, base: over.base });
    p.together?.dropCopy();
    p.onQueued();
    void landText(qc, p.draftKey, { name: p.session.name });
    return true;
  };
  /** «Готово» of a shared text writes it, and leaves it. */
  const finish = async (text: SharedText) => {
    if (saving.current) return;
    const open = text.state !== "closed";
    const writes = open && !idle();
    if (writes && !(p.together && (await save(text, p.together)))) return;
    if (open && (await landAlone(text))) return;
    if (writes && p.session.name) remark(savedWords(d.label, { seen: p.session.name, here: true }));
    // «Не вошло» is still to be chosen above the text
    if (writes && Object.keys(text.aside).length) return;
    if (onScreen.current) leaveNow.current();
  };
  /** The text ends, by any way out of its editor and once. The editor goes first; what the text still needs is asked
   * after it. */
  const end = (how: Ending): boolean => {
    const { session, draftKey: key } = p;
    if (how === "press" && p.voice?.wait()) return true;
    if (sharedText && how !== "taken") {
      if (how === "press") void finish(sharedText);
      else leaveRoom(sharedText);
      return true;
    }
    if (ended.current) return true;
    // a half-typed tag becomes a tag
    const at = document.activeElement;
    if (at instanceof HTMLElement && root.current?.contains(at)) at.blur();
    ended.current = true;
    dirty.current = false;
    if (how === "taken") return true;
    const close = (shown = true) => {
      if (onScreen.current) (shown ? p.onQueued : p.onCancel)();
      return true;
    };
    const fresh = !p.recordId;
    const there = loadDraft(key);
    const { start, name } = session;
    if (!templates.data) {
      // the form never came: what lay here before goes on without it
      if (there?.session?.state === "typing") void endText(qc, key, how, { start, name });
      return close(!fresh);
    }
    if (!letters.current) {
      if (!there && !fresh) return close();
      // only looked at: what lay here before stays as it was
      if (there && how === "leave" && onlyPressed(there)) return close(!fresh);
    }
    let text: Draft = { ...latest.current, session: undefined };
    const { text: typedSource, made } = inSource.current;
    if (source && typedSource !== made) {
      try {
        text = withSource(text, typedSource, p.base);
      } catch {
        keep(text, { state: "refused", why: t("session.why.unread"), source: typedSource });
        return close(!fresh);
      }
    }
    // a new record without a word leaves nothing behind
    if (fresh && !hasText(text)) {
      dropDraft(key);
      return close(false);
    }
    // what went out without an answer may be in the record: then only the service knows what is left to write
    const asBefore = () => !differs(text, p.base ?? {}, formOf, (ref) => ref in (p.labels ?? {}));
    if (!fresh && !there?.session?.sent && asBefore()) {
      if (there && there.session?.id === typing.current?.id) dropDraft(key);
      return close();
    }
    // where one may not write any more nothing is sent, by a press either
    const held = !!lost || (how === "leave" && session.seen);
    const voice = letters.current ? undefined : typing.current?.voice;
    keep(text, { state: held ? "held" : "ended", voice });
    close();
    const known = { start, name, forms: templates.data, labels: { ...labels, ...p.labels } };
    if (!held) void landText(qc, key, { ...known, waitLabels: p.waitLabels });
    else if (!onScreen.current) tellHeld(key, lost && lostWords(lost, name));
    return true;
  };
  const press = () => void end("press");
  const endNow = useRef(end);
  endNow.current = end;
  const { end: ends, stays, rests } = p.session;
  useEffect(() => {
    ends.current = (how) => endNow.current(how);
    return () => {
      ends.current = null;
      // not at once: StrictMode puts the same editor back in this very step
      queueMicrotask(() => {
        if (!onScreen.current && !stays.current && !rests.current) endNow.current("leave");
      });
    };
  }, [ends, stays, rests]);
  // the pencil was pressed on this text in another window: it goes on there, with every letter typed here
  const elsewhere = useRef(() => {});
  elsewhere.current = () => {
    const there = ended.current ? null : loadDraft(p.draftKey)?.session;
    if (!there?.hand || there.hand === HAND || there.id !== typing.current?.id) return;
    ended.current = true;
    dirty.current = false;
    if (onScreen.current) (p.recordId ? p.onQueued : p.onCancel)();
  };
  useEffect(() => onTexts(() => elsewhere.current()), []);

  const leaving = useRef(false);
  const cancel = () => {
    if (leaving.current) return;
    if (!sharedText) return void end("leave");
    // left, its last letters lie on this computer alone: without a place for them the text stays here
    if (!p.together?.keep()) return setNotWritten("full");
    if (!fields.rest()) return void end("leave");
    // a field typed just now goes to the others first
    leaving.current = true;
    void fields.flush().then(() => {
      leaving.current = false;
      if (onScreen.current) endNow.current("leave");
    });
  };
  const leaveNow = useRef(cancel);
  leaveNow.current = cancel;

  // where one may not write any more the rows under the text wait: a half-typed tag becomes a tag first
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (lost && at instanceof HTMLElement && root.current?.contains(at) && at.closest("dd, .v")) at.blur();
  }, [lost]);

  // while its text is unsaved, a lost sign-in does not cover this editor (SignIn)
  useEffect(() => holdSignIn(() => dirty.current), []);
  // it is typed here: «Черновики» does not call the text unsaved meanwhile
  useEffect(() => holdKey(p.draftKey), [p.draftKey]);

  // a value of a thing was pressed in writing: here is its record, and the caret stands in the value
  const first = p.session.first === "value" && !!templates.data;
  useEffect(() => {
    const form = root.current;
    if (!first || !form) return;
    return afterTurn(form, () => {
      const at = form.querySelector<HTMLInputElement>(".rec__value input");
      at?.focus();
      at?.setSelectionRange(at.value.length, at.value.length);
    });
  }, [first]);

  // «Исправить»: straight to what the service did not take
  const faulty = templates.data ? issues : null;
  useEffect(() => {
    const form = root.current;
    if (!faulty || !form) return;
    return afterTurn(form, () => {
      const fields = ["input", "textarea", "button"].map((x) => `[data-invalid] ${x}`);
      const at = form.querySelector<HTMLElement>(['[aria-invalid="true"]', ...fields].join());
      if (at) at.focus();
      else if (faulty.body) editor.current?.focus();
    });
  }, [faulty]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (at?.closest('[role="dialog"], [role="alertdialog"]')) return;
      // Enter and Esc typed in the talk or in a panel are not meant for this text
      const page = root.current?.closest("article") ?? root.current;
      const elsewhere = !!at && !!page && !page.contains(at) && !at.contains(page);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === shortcuts.save.code) {
        if (elsewhere) return;
        e.preventDefault();
        press();
      } else if (mod && e.code === shortcuts.source.code) {
        e.preventDefault();
        // not in a shared text: what is typed in the source would not reach the others
        if (source) fromSource();
        else if (!sharedText) toSource();
      } else if (e.key === "Escape" && !elsewhere && !e.defaultPrevented) {
        // a menu, a list of names or a window that is open takes it for itself
        if (document.querySelector("[data-rac][role=dialog], .palette, .cm-tooltip-autocomplete")) return;
        // one Esc ends one thing: what stands beside the text stays for the next one
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (templates.isPending) return <RegionState state="loading" />;

  const asks = d.wanted?.kinds ?? [];
  const offered = asks.length ? asks.filter((x) => !allowed || allowed.includes(x)) : allowed;
  const kindField = (
    <KindPicker
      crystal={p.crystal}
      value={d.kind}
      field={!!p.recordId}
      onConfigure={p.onConfigure}
      kinds={p.recordId ? undefined : offered}
      onChange={(nt: Template) => {
        if (!p.recordId && p.onKind?.(nt.code, d)) return;
        // общие ключи формы переезжают в новый вид, остальное остаётся в черновике
        const keep = Object.fromEntries(
          Object.entries(d.values).filter(([k]) => fieldsOf(nt).some((f) => f.key === k)),
        );
        const has = (at: string) =>
          at.startsWith("links.") || fieldsOf(nt).some((f) => at === `values.${f.key}`);
        const asked = (d.asked ?? []).filter((a) => has(a.at));
        // what was typed in the other language before the shared text opened takes its part of «Решили» too
        const beside = sharedText?.beside;
        const texts = {
          ...(held.body as LangString | undefined),
          ...(beside && { [beside.slot]: beside.text }),
        };
        // the words the form was counted from: what the room got since is of another, and stays there
        const over = sharedText
          ? { ...held, body: texts, description: fields.left(d, sharedText.start) }
          : held;
        const live = sharedText?.slot as Lang | undefined;
        const kind = withKind(d, nt.code, over, live);
        const next = withAsked({ ...kind, values: keep }, asked);
        // A shared editor follows the room, never the value prop.
        if (sharedText && next.body !== d.body) {
          const why = sharedText.carry(d.body, next.body);
          if (why) return remark(t(`live.why.${why}`));
        }
        const said = next.joined !== d.joined && next.joined?.said.at(-1);
        if (beside && live && said)
          beside.text =
            withDecision({ ...texts, [live]: d.body }, said, live)[beside.slot as Lang] ?? beside.text;
        if (p.recordId) return change(next);
        change(started(next, nt));
        if (source && !inSourceTyped()) makeSource();
      }}
    />
  );
  const typeBody = (v: string) => {
    if (sharedText) return follow(v, sharedText.mine);
    // the starting text of a kind comes back from the editor as it was laid there: nobody has typed it
    if (v !== latest.current.body) change({ ...latest.current, body: v });
  };
  const text =
    !source && noBody ? (
      <p className="muted">{t("edit.no_body")}</p>
    ) : (
      <div className="bodyedit">
        <Suspense fallback={<RegionState state="loading" />}>
          {p.voice?.preview}
          {decided && (
            <div className="prose">
              <h2>{t("teamwork.deviation.failed")}</h2>
            </div>
          )}
          <BodyEditor
            key={sharedText ? `shared-${sharedText.doc.guid}` : "plain"}
            shared={shared}
            ref={editor}
            value={d.body}
            quiet={!p.recordId && d.start !== undefined && untouched(d)}
            textStyle={tpl?.style}
            record={p.recordId ? { id: p.recordId, text: wholeText(p.base, lang) } : undefined}
            onSelection={p.onBodySelection}
            onPasted={notePasted}
            onReady={ready}
            onVoice={p.voice?.onEditor}
            onChange={typeBody}
            label={t("edit.body")}
            placeholder={
              tpl?.body === "required" ? t("edit.body_required") : t("edit.body_ph", { kind: markName })
            }
            suggest={suggest}
            onSubmit={press}
            onMenu={setMenu}
            live
          />
        </Suspense>
        <FormatMenu
          at={menu}
          hasSelection={!!menu && !!editor.current?.selection()}
          onClose={() => setMenu(null)}
          onPick={(k) => {
            // a second key while the menu leaves does nothing
            if (!menu) return;
            setMenu(null);
            if (k === "cut") {
              setCutFailed(false);
              void editor.current?.cut(() => setCutFailed(true));
              requestAnimationFrame(() => editor.current?.focus());
              return;
            }
            // после закрытия меню: фокус и выделение возвращаются в текст
            requestAnimationFrame(() => editor.current && void runMenu(k, editor.current));
          }}
        />
        {cutFailed && (
          <p className="fielderr" role="alert">
            {t("record.copy_failed")}
          </p>
        )}
        {issues?.body && (
          <p className="fielderr" role="alert">
            {issues.body}
          </p>
        )}
        {decided ? (
          <section className="prose" {...textAttributes(tpl?.style)}>
            <h2>{t("teamwork.deviation.decided")}</h2>
            <textarea
              className="fld"
              data-field="description"
              aria-label={t("teamwork.deviation.decided")}
              value={d.decided ?? ""}
              readOnly={fieldWaits("description")}
              onChange={(e) => change({ ...latest.current, decided: e.target.value })}
            />
            <HeldBy person={fields.holder("description")} />
          </section>
        ) : (
          aside && <AsideText name={t("review.field.description")} text={aside} textStyle={tpl?.style} />
        )}
      </div>
    );
  const form = {
    template: tpl,
    draft: d,
    labels,
    onChange: change,
    crystal: p.crystal,
    asking,
    holder: fields.holder,
    shut: fields.shut || (!p.recordId && !!lost),
  };

  // a value of the thing is a record of its own, and a bibliography is one block: the room of a shared text holds neither
  const { blanks, card, ...others } = p.parts?.(d, change) ?? {};
  const read = card && (
    <>
      {others.values}
      {card.read}
    </>
  );
  const parts = sharedText ? { ...others, ...(read && { values: read }) } : { ...others, blanks, card };
  const named = !!sharedText && cardTitled(p.base);

  return (
    <div className="editor" data-lost={lost || undefined} ref={root}>
      {issues?.other.length ? (
        <p className="fielderr" role="alert">
          {issues.other.join(" ")}
        </p>
      ) : null}
      {(() => {
        // a team record that refers to a personal one: offer to publish it instead of only failing
        const cross = crossRef(issues?.other ?? []);
        return cross ? <PublishOffer recordRef={cross} /> : null;
      })()}
      {/* while a shared text is saved nothing can be typed that the frozen version does not hold: the save drops
          the draft (read-9 live-screens-3) */}
      <div className="editor__fields" inert={(busy && !!p.together?.shared) || p.taking || undefined}>
        {/* заголовок переносится, как при чтении; Enter — к тексту, а не новая строка */}
        <textarea
          className="title title--edit"
          data-long={longTitle(d.label)}
          data-field={named ? undefined : "label"}
          rows={1}
          readOnly={named || fieldWaits("label")}
          aria-label={t("edit.title")}
          placeholder={t("edit.title_ph")}
          data-tip={CLAIM_KINDS.has(d.kind) ? t("record.hint.label") : undefined}
          value={d.label}
          aria-invalid={issues?.label ? true : undefined}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              editor.current?.focus();
            }
          }}
          onChange={(e) => change({ ...d, label: e.target.value.replace(/\n+/g, " ") })}
        />
        <HeldBy person={fields.holder("label")} />
        {issues?.label && (
          <p className="fielderr" role="alert">
            {issues.label}
          </p>
        )}
        {p.under}
        {sharedText && <Left shared={sharedText} names={labels} />}
        {!p.recordId && <SameNameHint kind={d.kind} label={d.label} crystal={p.writeTo ?? writeId} />}
        {/* a stored record has its kind under «Все поля» (RecordForm) */}
        {!p.recordId && (
          <div className="editor__kind">
            <span className="muted">{t("record.p_kind")}</span>
            {kindField}
          </div>
        )}

        {source ? (
          <>
            {sourceErr && (
              <p className="fielderr" role="alert">
                {sourceErr}
              </p>
            )}
            <Suspense fallback={<RegionState state="loading" />}>
              <BodyEditor
                value={sourceText}
                quiet
                onVoice={(field) => p.voice?.onEditor(field && { ...field, source: true })}
                onChange={typeSource}
                onPasted={notePasted}
                label={t("record.source_view")}
                placeholder=""
                suggest={suggest}
                onSubmit={press}
              />
            </Suspense>
          </>
        ) : (
          <>
            {p.recordId ? (
              <RecordForm
                {...form}
                issues={issues}
                body={text}
                kind={kindField}
                lost={!!lost}
                parts={parts}
                wide={wide}
                onWide={setWide}
                sourceView={p.sourceView}
                onSource={p.onSource}
                onAddSource={() => setPicking(true)}
              />
            ) : (
              <>
                <PropertyEditor {...form} issues={issues?.fields ?? {}} />
                {text}
                <SourcesEditor
                  sources={d.sources}
                  issues={issues?.sources ?? {}}
                  onChange={(sources) => change({ ...d, sources })}
                  onAdd={() => setPicking(true)}
                />
              </>
            )}
            <SourcePicker
              open={picking}
              onClose={() => setPicking(false)}
              onPick={(s) => change({ ...d, sources: [...d.sources, s] })}
            />
          </>
        )}
      </div>
    </div>
  );
}
