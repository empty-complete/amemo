import { Button } from "@heroui/react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, type RefObject, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Dialog,
  Heading,
  Keyboard,
  Menu,
  MenuItem,
  Popover,
  Separator,
  SubmenuTrigger,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { langString, pickText } from "../../ui/lang";
import { useHeld } from "../../ui/motion/useHeld";
import { MOD } from "../../ui/platform";
import { RegionState } from "../../ui/RegionState";
import { namedLinks, wikiTitles } from "../../ui/textMarks";
import { ownDescription, wholePieces } from "../../ui/textOf";
import { Window } from "../../ui/Window";
import { documentToRecord, KNOWN, recordToDocument } from "../record/doc";
import { crossRef, PublishOffer } from "../team/PublishOffer";
import { useAllowedKinds, useKindsOf } from "../team-work/allowed";
import { AsideText } from "../team-work/RecordParts";
import type { BodyEditorApi, Hit, Suggest } from "./BodyEditor";
import { draftMark, dropDraft, holdSignIn, saveDraft } from "./drafts";
import { PropertyEditor } from "./fields";
import { KindPicker } from "./KindPicker";
import { fetchMentions, useMentionKind } from "./mentionKind";
import {
  type Draft,
  type FieldIssues,
  issuesToFields,
  type Proposal,
  storedBodies,
  type Template,
  toProposal,
  wikiKey,
} from "./proposal";
import { SameNameHint } from "./SameNameHint";
import { SourcePicker } from "./SourcePicker";
import { SourcesEditor } from "./SourcesEditor";
import { overlay, useSharedFields, withField } from "./sharedFields";
import { landsTogether } from "./submitQueue";
import { poolSpelling, typedFirst } from "./tagPool";
import { bodyTags } from "./tokens";
import { useSubmit, WRITTEN } from "./useSubmit";
import "./write.css";
import { useCrystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import type { SharedText } from "../live/collab";
import { type OwnTextNow, partAside } from "../live/fields";
import { HeldBy } from "../live/HeldBy";
import { type OwnAction, QuestionBar, type Together, TogetherBar } from "../live/Together";

const BodyEditor = lazy(() => import("./BodyEditor"));

/** Kinds of a person's thought: their title reads best as a claim one can agree or argue with. */
const CLAIM_KINDS = new Set(["note", "lesson", "decision"]);

/** References in an «About» value: plain refs or {ref} objects. */
const refsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((v) => (typeof v === "string" ? v : (v as { ref?: unknown } | null)?.ref))
        .filter((r): r is string => typeof r === "string")
    : [];

/** What a save goes out with after another may have written: the joined text and the revision it goes over. */
export type CaughtUp = Partial<Pick<Proposal, "payload" | "base_revision">>;

export interface RecordEditorProps {
  initial: Draft;
  onBodySelection?: (text: string, from: number, to: number) => void;
  crystal?: string | null;
  /** Новая запись сменила вид: true — вид открыт своей формой (отклонение), черновик не меняется. */
  onKind?: (code: string, draft: Draft) => boolean;
  labels?: Record<string, string>;
  /** The known labels once their queries have answered (a record's links): saving waits for them. */
  waitLabels?: () => Promise<Record<string, string>>;
  recordId?: string | null;
  base?: Record<string, unknown>;
  draftKey: string;
  /** Пакет ушёл в очередь (окно отмены); ref появится в onDone. A shared text does not go there: its save leaves the
   * editor open. */
  onQueued: () => void;
  onCancel: () => void;
  onConfigure?: () => void;
  issues?: FieldIssues | null;
  /** The text comes back from a refused save: it is in no record, and «Отмена» asks from the start. */
  refused?: boolean;
  /** Отказ проверки после окна отмены — вернуть человека в правку с замечаниями. newer: под тем же ключом черновика
   * лежит уже другой, более новый текст. */
  onRejected?: (d: Draft, issues: FieldIssues, newer: boolean) => void;
  /** Связи, которые добавить к новой записи (например, «Записать своё рядом» → see_also). */
  extraLinks?: { src: string; dst: string; rel: string }[];
  /** Write into this crystal, not the chosen one: a decision goes where its question is. */
  writeTo?: string | null;
  /** Папка новой записи («» — корень); без неё — из настроек. */
  folder?: string;
  /** «Вместе» (live/Together.tsx): the question, the shared text and its saving; none — the plain editor. */
  together?: Together;
  /** «Своя версия» from a shared text that is over here: makes an own record of the text on the screen. text gives it
   * as it stands when it is sent: the person may type on while the question about a chat waits. */
  own?: Omit<OwnAction, "make"> & { make: (text: OwnTextNow) => void };
  /** Another may have written the stored record since the text here began: the text joined with theirs and the revision
   * it is joined with, {} to send it as it is, null when the person has to choose (nothing is sent then). */
  catchUp?: (payload: Record<string, unknown>, draft: Draft) => Promise<CaughtUp | null>;
  /** The editor puts here whether «Записать» still waits for an answer: the pencil does not close it then. */
  waits?: RefObject<(() => boolean) | null>;
}

/** A card whose bib has a title: the service names it by its rule, so a title typed here would not stay. */
const cardTitled = (base: Record<string, unknown> | undefined) => {
  const bib = base?.bib as { title?: unknown } | undefined;
  return base?.kind === "document" && !!bib && typeof bib === "object" && !!bib.title;
};

/** The own properties the source view can show: one text each, under a name that is no key of the source itself. */
const inSource = (extra: Draft["extra"]) => {
  const alone = (name: string) => extra.filter((x) => x.property === name).length === 1;
  return extra.filter((x) => x.value.trim() && !KNOWN.has(x.property) && alone(x.property));
};

type Cmd = { key: string; label: string; keys?: string; run: (e: BodyEditorApi) => void };

/** Команды меню по правой кнопке — как в Obsidian: ссылка, «Формат», «Абзац», «Вставить», буфер обмена. */
const FORMAT: Cmd[] = [
  { key: "b", label: "edit.t_bold", keys: "B", run: (e) => e.wrap("**") },
  { key: "i", label: "edit.t_italic", keys: "I", run: (e) => e.wrap("*") },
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
  { key: "wiki", label: "edit.t_link", keys: "K", run: (e) => e.wrap("[[", "]]") },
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
      {c.keys && <Keyboard className="palette__meta">{`${MOD}${c.keys}`}</Keyboard>}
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
            <Keyboard className="palette__meta">{`${MOD}K`}</Keyboard>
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
    if (text) e.insert(text);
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
  // the crystal the record is written to (useSubmit: the switcher's): «Уже есть» looks there; none chosen — everywhere
  const { writeId } = useCrystal();
  const markLabel = pickText(kindNames.data?.find((v) => v.code === markKind)?.label, lang) || markKind;
  const markName = markLabel.charAt(0).toLocaleLowerCase(lang) + markLabel.slice(1);
  const [d, setD] = useState<Draft>(p.initial);
  // the draft as of the last change, also before React renders it: Ctrl+Enter in a field reaches the window listener
  // of the previous render in the same keystroke, after the field has put its value into the draft
  const latest = useRef(d);
  latest.current = d;
  // #tags of the stored body (every language slot): only tags new to it join the field at save, so a record saved
  // untouched stays as it was and a tag removed from the field does not come back from old text. The baseline is the
  // stored record, not p.initial: a draft restored from localStorage already holds the #tags typed before
  const [openedTags] = useState(
    () =>
      new Set(
        storedBodies(p.recordId ? p.base : undefined)
          .flatMap(bodyTags)
          .map((x) => x.toLowerCase()),
      ),
  );
  const countTags = useCallback(
    (body: string, field: unknown) => {
      const there = new Set(Array.isArray(field) ? field.map((x) => String(x).toLowerCase()) : []);
      for (const x of bodyTags(body)) if (there.has(x.toLowerCase())) openedTags.add(x.toLowerCase());
    },
    [openedTags],
  );
  const [labels, setLabels] = useState<Record<string, string>>(p.labels ?? {});
  const [source, setSource] = useState(false);
  const [sourceText, setSourceText] = useState("");
  const [sourceErr, setSourceErr] = useState<string | null>(null);
  const issues = p.issues ?? null;
  const [asking, setAsking] = useState(false);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cutFailed, setCutFailed] = useState(false);
  const dirty = useRef(!!p.refused);
  const editor = useRef<BodyEditorApi>(null);
  const submit = useSubmit();
  // a new record: only the kinds the crystal accepts (team crystals)
  // a decision for a question is written into the question's crystal: its kinds, not the switcher's
  const chosenKinds = useAllowedKinds();
  const writeKinds = useKindsOf(p.writeTo);
  const allowed = p.writeTo ? writeKinds : chosenKinds;
  const tpl = templates.data?.find((x) => x.code === d.kind);

  // the shared editor only once its room opened and holds what was typed here: until then the ordinary editor stays,
  // and nothing typed is lost to an empty shared text (read-11 live-documents-2)
  const together = p.together;
  const sharedText = (together?.showing && together.shared) || null;
  // what the text field does not hold is read under it: what a deviation decided, and the words a room of 0.1.0a19
  // keeps in description beside its text
  const held: Record<string, unknown> = sharedText?.fields ?? p.base ?? {};
  const decided = ownDescription(held);
  const apart = decided || (!!sharedText && partAside(held));
  const inSlot = sharedText?.slot ?? d.slots?.body ?? lang;
  const words = apart ? wholePieces({ ...held, body: d.body }, inSlot) : [];
  const aside = words.find((x) => x.field === "description")?.text;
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
  // the ordinary draft in the browser. While the shared text is on the screen it keeps the body of before: the shared
  // text has a copy of its own, and must not go into the room a second time from here (read-13 live-0, live-2)
  const persist = useRef<(was: Draft, next: Draft) => void>(() => {});
  persist.current = (was, next) => {
    plain.current = sharedText ? overlay(plain.current, was, next) : next;
    saveDraft(p.draftKey, sharedText ? { ...plain.current, body: together?.body ?? "" } : next);
  };
  /** After a save or a choice: the draft stays only while something typed here is not written, a value that waits in
   * «Не вошло» too. */
  const settleDraft = (text: SharedText, unwritten: boolean, mark?: string | null) => {
    if (!unwritten && !Object.keys(text.aside).length) dropDraft(p.draftKey, mark);
    // left meanwhile: the draft may be the one of an editor opened after it
    else if (onScreen.current) saveDraft(p.draftKey, { ...plain.current, body: together?.body ?? "" });
  };
  const fields = useSharedFields(sharedText, tpl, latest, (next, chosen) => {
    latest.current = next;
    setD(next);
    if (!sharedText || !chosen.length) return;
    // what was chosen is so in the ordinary draft too
    for (const key of chosen) plain.current = withField(plain.current, key, sharedText.fields, tpl);
    settleDraft(sharedText, dirty.current || sharedText.wrote);
  });
  /** A field waits while another person is in it, and without a connection. */
  const fieldWaits = (key: string) => fields.shut || !!fields.holder(key);
  // the editor stays open over many saves of a shared text: a #tag of the text that once stood in the field is
  // counted too, or one that somebody takes out would come back with the next «Записать»
  const stamp = sharedText?.stamp ?? 0;
  useEffect(() => {
    if (sharedText && stamp) countTags(latest.current.body, sharedText.fields.tags);
  }, [sharedText, stamp, countTags]);
  // another wrote the text with everything changed here: the ordinary draft says nothing new, and would only ask to
  // be compared at the next opening
  const sentLinks = useRef<Draft["links"]>(undefined);
  /** Links picked in the form go with this person's own save alone: a shared text does not hold them. */
  const linksWait = () => {
    const { links } = latest.current;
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
    settleDraft(sharedText, false);
    dirty.current = sharedText.mine; // «Выйти» asks only about what is in no record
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

  /** [[подписи]] текста без известной ссылки — по точному названию записи или объекта в базе (как в Obsidian). */
  const resolveWiki = async (
    body: string,
    known: Record<string, string>,
    picked?: Record<string, string>,
  ) => {
    const out = { ...known };
    const have = new Set([...Object.values(out).map((l) => l.toLowerCase()), ...Object.keys(picked ?? {})]);
    for (const to of new Set(namedLinks(body)))
      for (const label of wikiTitles(to)) {
        if (have.has(label.toLowerCase())) break;
        const items = (await qc.fetchQuery(q.pick("atom", label)).catch(() => ({ items: [] }))).items ?? [];
        const hit = items.find((h) => (h.label ?? "").trim().toLowerCase() === label.toLowerCase());
        if (!hit) continue;
        if (hit.ref !== p.recordId) out[hit.ref] = hit.label ?? label;
        break;
      }
    return out;
  };

  const toSource = () => {
    setSourceText(
      recordToDocument(
        {
          kind: d.kind,
          label: langString(d.label, lang),
          tags: (d.values.tags as string[]) ?? [],
          basis: d.basis,
          qualifiers: inSource(d.extra).map((x) => ({
            property: x.property,
            label: langString(x.label, lang),
            value_text: x.value,
          })),
        },
        ((d.values.about as string[]) ?? []).map((r) => ({ ref: r, label: labels[r] ?? r })),
        d.sources as never,
        lang,
        d,
      ),
    );
    setSourceErr(null);
    setSource(true);
  };
  const fromSource = (): Draft | null => {
    try {
      const r = documentToRecord(sourceText, !!d.summary.trim());
      // a property the source does not show stays as it is: its absence there says nothing
      const shown = inSource(d.extra);
      const gone = shown.filter((x) => !(x.property in r.qualifiers));
      const extra = d.extra
        .filter((x) => !gone.includes(x))
        .map((x) => (shown.includes(x) ? { ...x, value: r.qualifiers[x.property] ?? "" } : x));
      for (const [property, value] of Object.entries(r.qualifiers))
        if (!shown.some((x) => x.property === property)) extra.push({ property, label: property, value });
      const next: Draft = {
        ...d,
        kind: r.kind,
        label: r.label,
        summary: r.summary_plain,
        body: r.body,
        extra,
        removed: [...(d.removed ?? []), ...gone.map((x) => x.property)],
        values: { ...d.values, tags: r.tags },
        sources:
          r.quote && d.sources[0] ? [{ ...d.sources[0], quote: r.quote }, ...d.sources.slice(1)] : d.sources,
      };
      change(next);
      setSource(false);
      return next;
    } catch (e) {
      setSourceErr(t("edit.source_bad", { error: (e as Error).message.split("\n")[0] }));
      return null;
    }
  };

  const saving = useRef(false);
  // «Выйти без записи» while «Записать» still waits for an answer: nothing is sent (read-20 live-3). An editor left in
  // another way sends its text, but the screen is no longer its own (read-21 live-4)
  const dropped = useRef(false);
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
  // the text is compared with a revision another wrote: what is typed now would not be in the result
  const [joining, setJoining] = useState(false);
  const [sharedNote, setSharedNote] = useState<string | null>(null);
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
  /** The tags of the field and the #tags newly written in the text; one the field has, case aside, is there once. */
  const tagsOf = (now: Draft): string[] => {
    const field = (now.values.tags as string[] | undefined) ?? [];
    const inField = new Set(field.map((x) => x.toLowerCase()));
    const added = bodyTags(now.body).filter(
      (x) => !openedTags.has(x.toLowerCase()) && !inField.has(x.toLowerCase()),
    );
    return [...field, ...added];
  };
  /** The shared text and every field stand in the record as they are here: «Записать» has nothing to write. */
  const idle = () => {
    if (!sharedText?.nothing || source || fields.rest() || linksWait() || picksWait()) return false;
    const now = latest.current;
    return tagsOf(now).length === ((now.values.tags as string[] | undefined) ?? []).length;
  };
  const own = p.own;
  const ownText: OwnTextNow = async () => {
    const now = latest.current;
    const typedTags = tagsOf(now);
    const tags = await poolSpelling(qc, typedTags).catch(() => typedTags);
    return together?.ownText(fields.own({ ...now, values: { ...now.values, tags } })) ?? null;
  };
  const save = async () => {
    if (idle()) return;
    // Ctrl+Enter in a shared text: the person goes on typing where they were
    const inText = !!document.activeElement?.closest(".bodyedit");
    // из исходника записывается сразу, а не только переводится обратно в правку (раньше нужно было два нажатия)
    let draft: Draft | null = source ? fromSource() : latest.current;
    if (!draft || saving.current) return;
    saving.current = true;
    setBusy(true);
    // #tags newly written in the body join the tags, each in the spelling the pool has, as in the capture field; text typed
    // while the pool answers is not lost: the lookups run again on the newer draft (answers are cached by then)
    // the labels as known now, not only when the editor opened: a late answer of the links counts
    let given: Record<string, string> = p.labels ?? {};
    if (p.waitLabels) given = { ...given, ...(await p.waitLabels().catch(() => ({}))) };
    const start = { ...labels, ...given };
    let known: Record<string, string> = start;
    let tags: string[] | undefined;
    try {
      for (let round = 0; round < 5; round++) {
        const now: Draft = draft;
        const typedTags = tagsOf(now);
        [known, tags] = await Promise.all([
          resolveWiki(now.body, start, now.wiki),
          typedTags.length ? poolSpelling(qc, typedTags) : undefined,
        ]);
        draft = now;
        if (latest.current === now || round === 4) break;
        draft = latest.current;
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
    if (dropped.current) return;
    if (tags) {
      draft = { ...draft, values: { ...draft.values, tags } };
      if (sharedText) {
        // the form stays open beside the shared text: without these tags the next save would take them away again
        latest.current = { ...latest.current, values: { ...latest.current.values, tags } };
        setD(latest.current);
      }
    }
    // the record picked for this [[label]] first (Draft.wiki), then the known labels and the lookup by name
    const picked = draft.wiki ?? {};
    const resolve = (to: string) => {
      const refs = wikiTitles(to).map((title) => {
        const key = wikiKey(title);
        return picked[key] ?? Object.entries(known).find(([, l]) => wikiKey(l) === key)?.[0];
      });
      return refs.find(Boolean);
    };
    const { proposal, links } = toProposal(draft, tpl, { recordId: p.recordId, base: p.base, resolve });
    const about = (draft.values.about as string[]) ?? [];
    // a [[…]] target already named in «About» (picked via @) is not linked a second time with see_also
    const named = new Set([...about, ...refsOf((proposal.payload as { about?: unknown }).about)]);
    const sent = [...links, ...(p.extraLinks ?? [])].filter(
      (l) => !(l.rel === "see_also" && named.has(l.dst)),
    );
    if (p.together?.shared) {
      // its room has not opened, or not yet taken the text typed here: the room's text would be written without it
      if (!p.together.showing) return setSharedNote(t("live.not_saved"));
      // a shared text: frozen in the room and written at once, no undo window («Запись общего текста»). The pencil
      // waits for the answer as in a plain save, and only the draft that was sent goes (read-22 editor-4)
      const mark = draftMark(p.draftKey);
      saving.current = true;
      setBusy(true);
      const text = p.together.shared;
      const going = p.together.save(fields.own(draft), sent).then((done) => {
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
      if (done === "saved" || done === "same") {
        // everyone stays in the text (spec «Сейчас», «Общий редактор»); «Выйти» closes it
        dirty.current = text.mine;
        sentLinks.current = draft.links;
        sentPicks.current = draft.wiki;
        settleDraft(text, false, mark);
        setSharedNote(null);
        if (inText) requestAnimationFrame(() => editor.current?.focus());
      } else setSharedNote(done === "moved" ? t("live.new_edit_any") : t("live.not_saved"));
      return;
    }
    let going = proposal;
    if (p.recordId && p.catchUp) {
      saving.current = true;
      setBusy(true);
      setJoining(true);
      const joined = await p.catchUp(proposal.payload, draft);
      saving.current = false;
      setBusy(false);
      setJoining(false);
      if (!joined || dropped.current) return; // null: the merge step is on the screen, with this draft
      going = { ...proposal, ...joined };
    }
    const mark = draftMark(p.draftKey);
    submit(
      { proposals: [going], links: sent, ...(p.writeTo ? { crystal: p.writeTo } : {}) },
      {
        label: draft.label,
        what: (pickText(tpl?.label, lang) || draft.kind).toLowerCase(),
        kind: draft.kind,
        about,
        family: tpl?.family === "source" ? "source" : "work",
        folder: p.folder,
        onDone: () => dropDraft(p.draftKey, mark),
        onIssues: (list, message) => {
          const f = issuesToFields(list, tpl);
          if (!list.length) f.other.push(message);
          const now = draftMark(p.draftKey);
          p.onRejected?.(draft, f, now !== null && now !== mark);
        },
      },
    );
    dirty.current = false;
    if (onScreen.current) p.onQueued();
  };

  const leaving = useRef(false);
  const leave = () => {
    // «Записать» still waits: nothing is sent of a plain text, and a shared one is written by its room
    if (saving.current) dropped.current = true;
    p.onCancel();
  };
  const cancel = () => {
    if (leaving.current) return;
    // the text goes on with the others who stay in it: only the last one is asked
    const others =
      sharedText?.state === "open" && sharedText.people.some((person) => person.n !== sharedText.you);
    const waits = !!sharedText && Object.keys(sharedText.aside).length > 0; // «Не вошло»: written nowhere
    if (!others && (dirty.current || sharedText?.wrote || waits)) return setAsking(true);
    if (!others || !(fields.rest() || linksWait())) return leave();
    // a field typed just now goes to the others first; what cannot go there is asked about
    leaving.current = true;
    void fields.flush().then((sent) => {
      leaving.current = false;
      if (!onScreen.current) return;
      if (sent && !linksWait()) leave();
      else setAsking(true);
    });
  };

  // while its text is unsaved, a lost sign-in does not cover this editor (SignIn)
  useEffect(() => holdSignIn(() => dirty.current), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[role="dialog"], [role="alertdialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "Enter") {
        e.preventDefault();
        void save();
      } else if (mod && e.code === "Backslash") {
        e.preventDefault();
        if (source) fromSource();
        else if (!sharedText) toSource();
      } else if (e.key === "Escape" && !document.querySelector("[data-rac][role=dialog], .palette")) {
        cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (templates.isPending) return <RegionState state="loading" />;

  return (
    <div className="editor">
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
          the draft (read-9 live-screens-3); «Выйти» stays */}
      <div
        className="editor__fields"
        inert={(busy && !!p.together?.shared) || joining || own?.busy || undefined}
      >
        {/* заголовок переносится, как при чтении; Enter — к тексту, а не новая строка */}
        <textarea
          className="title title--edit"
          data-field={cardTitled(p.base) ? undefined : "label"}
          rows={1}
          // the title of a card follows its bibliography: it is changed in the card form below (cards-zotero-5)
          readOnly={cardTitled(p.base) || fieldWaits("label")}
          aria-label={t("edit.title")}
          placeholder={t("edit.title_ph")}
          title={CLAIM_KINDS.has(d.kind) ? t("record.hint.label") : undefined}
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
        {!p.recordId && <SameNameHint kind={d.kind} label={d.label} crystal={p.writeTo ?? writeId} />}
        <div className="editor__kind">
          <span className="muted">{t("record.p_kind")}</span>
          <KindPicker
            crystal={p.crystal}
            value={d.kind}
            onConfigure={p.onConfigure}
            kinds={p.recordId ? undefined : allowed}
            onChange={(nt: Template) => {
              if (!p.recordId && p.onKind?.(nt.code, d)) return;
              // общие ключи формы переезжают в новый вид, остальное остаётся в черновике
              const keep = Object.fromEntries(
                Object.entries(d.values).filter(([k]) => nt.form.some((f) => f.key === k)),
              );
              change({ ...d, kind: nt.code, values: keep });
            }}
          />
          {/* not in a shared text: what is typed there would not reach the others */}
          {!sharedText && (
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={source}
              onPress={() => (source ? fromSource() : toSource())}
            >
              <Icon name="code" />
              {t("record.mode_source")}
            </Button>
          )}
        </div>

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
                onChange={setSourceText}
                label={t("record.source_view")}
                placeholder=""
                suggest={suggest}
                onSubmit={save}
              />
            </Suspense>
          </>
        ) : (
          <>
            <PropertyEditor
              template={tpl}
              draft={d}
              labels={labels}
              issues={issues?.fields ?? {}}
              onChange={change}
              crystal={p.crystal}
              holder={fields.holder}
              shut={fields.shut}
            />
            {tpl?.body === "none" ? (
              <p className="muted">{t("edit.no_body")}</p>
            ) : (
              <div className="bodyedit">
                <Suspense fallback={<RegionState state="loading" />}>
                  {p.together && (
                    <TogetherBar
                      together={p.together}
                      names={labels}
                      own={own && { ...own, make: () => own.make(ownText) }}
                    />
                  )}
                  {sharedNote && !idle() && <p className="muted">{sharedNote}</p>}
                  <BodyEditor
                    key={sharedText ? `shared-${sharedText.doc.guid}` : "plain"}
                    shared={shared}
                    ref={editor}
                    value={d.body}
                    onSelection={p.onBodySelection}
                    onReady={ready}
                    onChange={(v) =>
                      sharedText ? follow(v, sharedText.mine) : change({ ...latest.current, body: v })
                    }
                    label={t("edit.body")}
                    placeholder={
                      tpl?.body === "required"
                        ? t("edit.body_required")
                        : t("edit.body_ph", { kind: markName })
                    }
                    suggest={suggest}
                    onSubmit={save}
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
                {aside && (
                  <AsideText
                    name={t(decided ? "teamwork.deviation.decided" : "review.field.description")}
                    text={aside}
                  />
                )}
              </div>
            )}
            <HeldBy person={fields.holder("sources")} />
            <div data-field="sources" inert={fieldWaits("sources") || undefined}>
              <SourcesEditor
                sources={d.sources}
                issues={issues?.sources ?? {}}
                onChange={(s) => change({ ...d, sources: s })}
                onAdd={() => setPicking(true)}
              />
            </div>
            <SourcePicker
              open={picking}
              onClose={() => setPicking(false)}
              onPick={(s) => change({ ...d, sources: [...d.sources, s] })}
            />
          </>
        )}
      </div>

      {/* in view while a stored record is open, with the question of another above «Записать» */}
      <div className={p.recordId ? "editor__foot editor__foot--stick" : "editor__foot"}>
        {p.together && !source && tpl?.body !== "none" && <QuestionBar together={p.together} />}
        {/* a shared text that is over here cannot be written: the bar above offers «Своя версия» */}
        <Button
          className="pillbtn"
          onPress={save}
          isDisabled={busy || sharedText?.state === "closed" || idle()}
        >
          {t("edit.save")}
        </Button>
        <Button variant="ghost" onPress={cancel}>
          {sharedText ? t("live.leave") : t("edit.cancel")}
        </Button>
        <span className="editor__keys">
          <kbd>{MOD}Enter</kbd> {t("edit.k_save")}{" "}
          <kbd>
            {MOD}
            {"\\"}
          </kbd>{" "}
          {t("edit.k_source")} <kbd>Esc</kbd> {t("edit.k_leave")}
        </span>
      </div>

      <Window isOpen={asking} onOpenChange={setAsking} isDismissable>
        <Dialog role="alertdialog" className="modal__in">
          <Heading slot="title">{t("edit.leave_title")}</Heading>
          <p>{t("edit.leave_text")}</p>
          <div className="editor__foot">
            <Button className="pillbtn" onPress={() => setAsking(false)}>
              {t("edit.leave_stay")}
            </Button>
            <Button
              variant="ghost"
              onPress={() => {
                setAsking(false);
                dropped.current = true;
                dropDraft(p.draftKey);
                if (sharedText) p.together?.dropCopy();
                p.onCancel();
              }}
            >
              {t("edit.leave_drop")}
            </Button>
          </div>
        </Dialog>
      </Window>
    </div>
  );
}
