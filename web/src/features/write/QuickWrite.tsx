import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { primaryModifier } from "../../app/keys";
import { newNoteFolder } from "../../app/shell/folderTree";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { langOf, pickText, textLang } from "../../ui/lang";
import { MOD } from "../../ui/platform";
import { useCrystal } from "../crystals/choice";
import { AddFiles, CaptureFiles } from "./CaptureFiles";
import { CaptureHighlight, type Mark, type MarkState } from "./CaptureHighlight";
import {
  type CaptureFile,
  clearCaptureFiles,
  dropCaptureFile,
  readCaptureFile,
  stageCaptureFile,
} from "./captureFileStore";
import { completeSource, submitCapture, uploadCaptureFile } from "./captureSubmission";
import { useMentionKind } from "./mentionKind";
import {
  type DeviceState,
  dropHeld,
  forgetOnDevice,
  type HeldDraft,
  newQuickDraft,
  publicDraftText,
  publicText,
  type QuickDraft,
  readHeld,
  readQuickDrafts,
  saveOnDevice,
  storeQuickDraft,
} from "./quickDrafts";
import { type Option, useDebounced, useSuggest } from "./Suggest";
import { titleOf } from "./title";
import { bracketLabel, parseTokens, removeTokens, type Token, TRIGGERS, typingAt } from "./tokens";
import { useAutoGrow } from "./useAutoGrow";
import "./write.css";

const DEVICE_DELAY_MS = 250;
type Picked = NonNullable<QuickDraft["picked"]>[number];
type Hit = { ref: string; label?: string | null };
const sameLabel = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
const pickedFor = (picked: readonly Picked[] | undefined, t: Token) =>
  t.trigger === "tag"
    ? undefined
    : picked?.find((p) => p.trigger === t.trigger && sameLabel(bracketLabel(p.label), t.value));

/** What a token stands for: a tag, the record it names (found), no such record (missing), or not known yet. */
function resolveToken(
  t: Token,
  picked: readonly Picked[] | undefined,
  ofKind: readonly Hit[] | undefined,
  linkHits: (label: string) => readonly Hit[] | undefined,
): { state: MarkState; ref?: string } {
  if (t.trigger === "tag") return { state: "tag" };
  const cached = pickedFor(picked, t);
  if (cached) return { state: t.trigger, ref: cached.ref };
  const hits = t.trigger === "mention" ? ofKind : linkHits(t.value);
  if (!hits) return { state: "pending" };
  const hit = hits.find((h) => sameLabel(bracketLabel(h.label ?? ""), t.value));
  return hit ? { state: t.trigger, ref: hit.ref } : { state: "missing" };
}
const sessionScope = (session: { base: unknown; agent: unknown }) =>
  JSON.stringify([session.base, session.agent]);

function inCaptureScope(draft: QuickDraft, scope: string | undefined, sheet: boolean) {
  if (draft.homeScope) return draft.homeScope === scope;
  return sheet && !draft.files?.length; // Plain legacy sheet drafts have no vault binding.
}

export interface CaptureCommands {
  open: () => void;
}

export function QuickWrite({
  ref,
  about,
  focusSearch,
  home,
}: {
  ref?: Ref<CaptureCommands>;
  home?: {
    scope: string;
    belowComposer?: (text: string) => ReactNode;
    onSaved: (ref: string) => void;
    dictation: (
      onTranscript: (text: string) => void,
      disabled: boolean,
      onBusyChange: (busy: boolean) => void,
    ) => ReactNode;
  };
  about: string | null;
  focusSearch: () => void;
}) {
  const { t, i18n } = useTranslation();
  // where the note goes: the chosen crystal, or the main one with «Все кристаллы»; read at save time
  const { id: crystalId, crystal: target } = useCrystal();
  const crystalNow = useRef(crystalId);
  crystalNow.current = crystalId;
  const qc = useQueryClient();
  const session = useQuery({ ...q.session(), enabled: false });
  const scope = home?.scope ?? (session.data ? sessionScope(session.data) : undefined);
  const newDraft = () => ({ ...newQuickDraft(about, langOf(i18n.language)), homeScope: home?.scope });
  const [draft, setDraft] = useState<QuickDraft | null>(() => {
    if (!home) return null;
    try {
      const current = sessionStorage.getItem(`amemo.home:${home.scope}`);
      return (
        readQuickDrafts().find(
          (d) => d.homeScope === home.scope && d.id === current && d.delivery !== "published",
        ) ?? newDraft()
      );
    } catch {
      return newDraft();
    }
  });
  const [others, setOthers] = useState<QuickDraft[]>([]);
  const [held, setHeld] = useState<HeldDraft[]>([]);
  const [storageError, setStorageError] = useState<"read" | "write" | null>(null);
  const [serviceError, setServiceError] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [dictating, setDictating] = useState(false);
  const staging = useRef(false);
  const [addingFiles, setAddingFiles] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(new Set<string>());
  // Durable copy on the device (amemo/drafts.py): writes and deletions run one after another, so a late answer
  // never brings back an older text or a forgotten draft.
  const [device, setDevice] = useState<{ id: string; text: string; state: DeviceState } | null>(null);
  const deviceChain = useRef<Promise<unknown>>(Promise.resolve());
  const onDevice = useRef(new Set<string>());
  // the generation (updated) of each draft's last confirmed device save: a deletion names exactly that one
  const generation = useRef(new Map<string, string>());
  const generationKey = (id: string) => `amemo.device-generation:${id}`;
  function deviceGeneration(id: string) {
    try {
      return generation.current.get(id) ?? sessionStorage.getItem(generationKey(id));
    } catch {
      return generation.current.get(id);
    }
  }
  const pendingSave = useRef<{ draft: QuickDraft; timer: ReturnType<typeof setTimeout> } | null>(null);
  // The thought's language is its own (its letters), never the interface's; the interface at opening is kept
  // with the draft for a text without letters.
  const slotOfDraft = (d: QuickDraft, text = d.text) => textLang(text, d.lang ?? i18n.language);

  function writeDevice(d: QuickDraft): Promise<boolean> {
    if (pendingSave.current?.draft.id === d.id) {
      clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    setDevice({ id: d.id, text: d.text, state: "saving" });
    // Requested, not confirmed: a deletion queued while this write runs must still follow it.
    onDevice.current.add(d.id);
    const run = deviceChain.current.then(async () => {
      try {
        const updated = await saveOnDevice(d, slotOfDraft(d), crystalNow.current);
        generation.current.set(d.id, updated);
        try {
          sessionStorage.setItem(generationKey(d.id), updated);
        } catch {
          /* still available until reload */
        }
        setDevice((s) =>
          s?.id === d.id && s.text === d.text && s.state === "saving" ? { ...s, state: "device" } : s,
        );
        return true;
      } catch {
        setDevice((s) => (s?.id === d.id && s.text === d.text ? { ...s, state: "failed" } : s));
        return false;
      }
    });
    deviceChain.current = run;
    return run;
  }
  function forgetDevice(id: string) {
    if (pendingSave.current?.draft.id === id) {
      clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    if (!onDevice.current.delete(id) && !deviceGeneration(id)) return;
    deviceChain.current = deviceChain.current.then(async () => {
      const saved = deviceGeneration(id);
      if (!saved) return;
      try {
        await forgetOnDevice(id, saved);
        if (generation.current.get(id) === saved) generation.current.delete(id);
        if (sessionStorage.getItem(generationKey(id)) === saved) sessionStorage.removeItem(generationKey(id));
      } catch {
        /* Keep the generation for another attempt on explicit save. */
      }
    });
  }
  function flushDevice() {
    const pending = pendingSave.current;
    if (pending) void writeDevice(pending.draft);
  }
  function scheduleDevice(d: QuickDraft) {
    const local = d.files?.length || d.privateRemoved || !d.text.trim() || publicText(d.text) !== d.text;
    if (local) {
      setDevice(null);
      forgetDevice(d.id);
      return;
    }
    if (pendingSave.current) {
      clearTimeout(pendingSave.current.timer);
      if (pendingSave.current.draft.id !== d.id) void writeDevice(pendingSave.current.draft);
    }
    setDevice({ id: d.id, text: d.text, state: "saving" });
    pendingSave.current = { draft: d, timer: setTimeout(() => void writeDevice(d), DEVICE_DELAY_MS) };
  }
  // Leaving the page or unmounting the sheet still writes the last keystrokes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: flush on unmount only.
  useEffect(() => () => flushDevice(), []);

  const returnTo = useRef<HTMLElement | null>(null);
  const showing = !!draft;
  useEffect(() => {
    if (showing || !returnTo.current) return;
    const origin = returnTo.current;
    returnTo.current = null;
    const frame = requestAnimationFrame(() => origin.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [showing]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  function persist(d: QuickDraft) {
    try {
      storeQuickDraft(d);
      if (home) {
        try {
          sessionStorage.setItem(`amemo.home:${home.scope}`, d.id);
        } catch {
          /* The full draft is in local storage. */
        }
      }
      setStorageError(null);
      return true;
    } catch {
      setStorageError("write");
      return false;
    }
  }
  function show(next: QuickDraft) {
    if (draft && storageError === "write" && !persist(draft)) return;
    flushDevice();
    try {
      const all = readQuickDrafts();
      if (!home && all.some((saved) => saved.homeScope)) void qc.fetchQuery(q.session()).catch(() => {});
      setOthers(
        all.filter((d) => d.id !== next.id && inCaptureScope(d, scope, !home) && !sending.current.has(d.id)),
      );
      setStorageError(null);
    } catch {
      setOthers([]);
      setStorageError("read");
    }
    if (!draft) void readHeld().then(setHeld, () => setHeld([]));
    if (!draft && document.activeElement instanceof HTMLElement) returnTo.current = document.activeElement;
    setDraft(next);
    setServiceError(null);
    setNotice("");
    requestAnimationFrame(() => field.current?.focus());
  }
  const inSheet = !home;
  const draftId = draft?.id;
  useEffect(() => {
    if (!draftId) return;
    try {
      setOthers(readQuickDrafts().filter((d) => d.id !== draftId && inCaptureScope(d, scope, inSheet)));
    } catch {
      setStorageError("read");
    }
  }, [inSheet, scope, draftId]);
  const foreignDraft = !!draft?.homeScope && draft.homeScope !== scope;
  useEffect(() => {
    if (foreignDraft) setDraft(null);
  }, [foreignDraft]);
  useImperativeHandle(ref, () => ({ open: () => show(newQuickDraft(about, langOf(i18n.language))) }));

  function close() {
    if (draft && storageError === "write" && !persist(draft)) return false;
    flushDevice();
    setDraft(null);
    return true;
  }
  function edit(text: string, picked = draft?.picked) {
    if (!draft) return;
    // a picked record is remembered only while its token is still in the text
    const inText = picked?.length ? parseTokens(text) : [];
    const kept = picked?.filter((p) => inText.some((tk) => pickedFor([p], tk)));
    const next = {
      ...draft,
      text,
      picked: kept?.length ? kept : undefined,
      delivery: undefined,
      privateRemoved: text ? draft.privateRemoved : undefined,
    };
    setDraft(next);
    setServiceError(null);
    persist(next);
    scheduleDevice(next);
  }
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  function changeFiles(current: QuickDraft, files: CaptureFile[]) {
    const next = { ...current, files, delivery: undefined };
    if (!persist(next)) return false;
    latestDraft.current = next;
    setDraft(next);
    setServiceError(null);
    scheduleDevice(next);
    return true;
  }
  async function addFiles(selected: File[]) {
    if (!draft || staging.current || sending.current.has(draft.id)) return;
    if (selected.some((file) => file.size > 4 * 1024 ** 3)) {
      setServiceError({ id: draft.id, message: t("captureFiles.tooLarge") });
      return;
    }
    staging.current = true;
    setAddingFiles(true);
    if (pendingSave.current?.draft.id === draft.id) {
      clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    const epoch = auth.generation();
    const added: CaptureFile[] = [];
    let committed = false;
    try {
      let ownerScope = home?.scope;
      if (!ownerScope) {
        const owner = await qc.fetchQuery(q.session());
        if (!owner.can_write) throw new Error("Read-only login");
        ownerScope = sessionScope(owner);
      }
      if (epoch !== auth.generation() || (draft.homeScope && draft.homeScope !== ownerScope)) return;
      for (const file of selected) added.push(await stageCaptureFile(draft.id, file));
      const current = latestDraft.current;
      if (current?.id === draft.id && epoch === auth.generation())
        committed = changeFiles({ ...current, homeScope: ownerScope }, [...(current.files ?? []), ...added]);
    } catch {
      setServiceError({ id: draft.id, message: t("captureFiles.stageFailed") });
    } finally {
      if (!committed) {
        void clearCaptureFiles(draft.id, added).catch(() => {});
        if (latestDraft.current?.id === draft.id) scheduleDevice(latestDraft.current);
      }
      staging.current = false;
      setAddingFiles(false);
    }
  }
  function transcribe(text: string) {
    const current = latestDraft.current;
    if (!text.trim() || !current || current.id !== draft?.id || sending.current.has(current.id)) return;
    const fieldText = current.text;
    const start = field.current?.selectionStart ?? fieldText.length;
    const end = field.current?.selectionEnd ?? start;
    const before = fieldText.slice(0, start);
    const after = fieldText.slice(end);
    const inserted =
      (before && !/\s$/u.test(before) ? " " : "") + text + (after && !/^\s/u.test(after) ? " " : "");
    const next = { ...current, text: before + inserted + after, delivery: undefined };
    setDraft(next);
    setServiceError(null);
    persist(next);
    scheduleDevice(next);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(start + inserted.length, start + inserted.length);
    });
  }
  const visible = publicDraftText(draft);
  const privateDraft = !!draft && visible !== draft.text;
  const files = draft?.files ?? [];
  const fileOnly = Boolean(draft && !draft.text.trim() && !privateDraft && files.length);
  const ready = Boolean((visible.trim() || fileOnly) && (privateDraft || files.every(completeSource)));

  // Tokens in the text (tokens.ts), as in TaskNotes: #tag, @name (an atom of the kind chosen in Settings) and
  // +[[Label]] / [[Label|shown]] (a link) stay in the text, are highlighted once recognised and become tags, about
  // references and see_also links on save. Only public text is parsed or searched.
  const [markKind] = useMentionKind();
  const ofKind = useQuery({ ...q.ofKind(markKind), enabled: showing });
  // the line under the field names what @ marks by the kind chosen in Settings (person by default)
  const kinds = useQuery({ ...q.vocab("kind"), enabled: showing });
  const hintId = useId();
  useAutoGrow(field, draft?.text, home ? 1 : 4, 12);
  const markName = pickText(kinds.data?.find((v) => v.code === markKind)?.label, i18n.language) || markKind;
  const [caret, setCaret] = useState(0);
  const typed = draft?.text ?? "";
  const parsable = !!draft && !draft.privateRemoved;
  const tokens = useMemo(() => (parsable ? parseTokens(typed) : []), [parsable, typed]);
  const typing = parsable ? typingAt(typed, caret) : null;
  const query = useDebounced(typing ? `${typing.trigger}:${typing.query}` : "");
  const words = query.slice(query.indexOf(":") + 1);
  const fresh =
    !!typing &&
    query === `${typing.trigger}:${typing.query}` &&
    typing.query.length >= TRIGGERS[typing.trigger].minQuery;
  const source = typing && TRIGGERS[typing.trigger].source;
  const recordHits = useQuery({
    ...q.pick("atom", words),
    enabled: fresh && source === "records",
  });
  const tagHits = useQuery({ ...q.tags(words), enabled: fresh && source === "tags" });
  const needle = words.toLocaleLowerCase();
  const options: Option[] = !fresh
    ? []
    : source === "tags"
      ? (tagHits.data ?? []).map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }))
      : source === "kind"
        ? (ofKind.data ?? [])
            .filter((h) => h.label.toLocaleLowerCase().includes(needle))
            .sort(
              (x, y) =>
                Number(y.label.toLocaleLowerCase().startsWith(needle)) -
                  Number(x.label.toLocaleLowerCase().startsWith(needle)) || x.label.localeCompare(y.label),
            )
            .slice(0, 8)
            .map((h) => ({ id: h.ref, label: h.label }))
        : (recordHits.data?.items ?? []).map((h) => ({ id: h.ref, label: h.label ?? h.ref }));
  const suggest = useSuggest(options, (o) => {
    const current = latestDraft.current;
    if (!typing || !current) return;
    const { trigger } = typing;
    const label = trigger === "tag" ? o.id : o.label;
    // a closing ]] already after the caret is replaced with the pick
    const closed = typing.typed.includes("[[") && current.text.slice(caret, caret + 2) === "]]";
    const rest = current.text.slice(closed ? caret + 2 : caret);
    let insert = TRIGGERS[trigger].insert(label, typing.typed);
    if (/^\s/u.test(rest)) insert = insert.trimEnd();
    const picked =
      trigger === "tag"
        ? current.picked
        : [
            ...(current.picked ?? []).filter((p) => !(p.trigger === trigger && sameLabel(p.label, o.label))),
            { ref: o.id, label: o.label, trigger },
          ];
    const text = current.text.slice(0, typing.from) + insert + rest;
    edit(text, picked);
    const at = typing.from + insert.length;
    setCaret(at);
    // a key typed before the next frame already moved the caret: leave it there
    requestAnimationFrame(() => {
      if (field.current?.value === text) field.current.setSelectionRange(at, at);
    });
  });
  // A typed link label not picked from the list resolves to the record with exactly that label.
  const settled = useDebounced(tokens, 400);
  const linkLabels = useMemo(
    () => [
      ...new Set(
        settled
          .filter((tk) => tk.trigger === "link" && !pickedFor(draft?.picked, tk))
          .map((tk) => tk.value.toLocaleLowerCase()),
      ),
    ],
    [settled, draft?.picked],
  );
  const linkQueries = useQueries({ queries: linkLabels.map((label) => q.pick("atom", label)) });
  const linkHits = (label: string) => linkQueries[linkLabels.indexOf(label.toLocaleLowerCase())]?.data?.items;
  const resolved = tokens.map((tk) => ({
    token: tk,
    ...resolveToken(tk, draft?.picked, ofKind.data, linkHits),
  }));
  // the token being typed is not judged while its list is open
  const settledTokens = resolved.filter((r) => !(suggest.open && typing && r.token.start === typing.from));
  const marks: Mark[] = settledTokens.map((r) => ({
    start: r.token.start,
    end: r.token.end,
    state: r.state,
  }));
  const chips = (() => {
    const seen = new Map<string, { key: string; state: MarkState; text: string; tokens: Token[] }>();
    for (const r of settledTokens) {
      if (r.state === "pending") continue;
      const key = `${r.state}:${r.ref ?? r.token.value.toLocaleLowerCase()}`;
      const shown = r.token.shown ?? r.token.value;
      const text =
        r.state === "tag"
          ? `#${r.token.value}`
          : r.state === "missing"
            ? t("quick.not_found", { what: shown })
            : r.state === "mention"
              ? t("quick.about", { what: shown })
              : t("quick.link", { what: shown });
      const chip = seen.get(key) ?? { key, state: r.state, text, tokens: [] };
      chip.tokens.push(r.token);
      seen.set(key, chip);
    }
    return [...seen.values()];
  })();
  /** At save: every token resolved against fresh lists (a link label the list has not looked up yet is fetched). */
  async function structured(d: QuickDraft) {
    const all = d.privateRemoved ? [] : parseTokens(d.text);
    const kindList = await qc.fetchQuery(q.ofKind(markKind)).catch(() => []);
    const lookups = new Map<string, readonly Hit[]>();
    for (const tk of all) {
      if (tk.trigger !== "link" || pickedFor(d.picked, tk)) continue;
      const label = tk.value.toLocaleLowerCase();
      if (!lookups.has(label))
        lookups.set(label, (await qc.fetchQuery(q.pick("atom", tk.value)).catch(() => null))?.items ?? []);
    }
    const tags: string[] = [];
    const about: string[] = [];
    const links: string[] = [];
    for (const tk of all) {
      const r = resolveToken(tk, d.picked, kindList, (label) => lookups.get(label.toLocaleLowerCase()));
      if (r.state === "tag" && !tags.some((x) => sameLabel(x, tk.value))) tags.push(tk.value);
      if (r.state === "mention" && r.ref && !about.includes(r.ref)) about.push(r.ref);
      if (r.state === "link" && r.ref && !links.includes(r.ref)) links.push(r.ref);
    }
    return { tags, about, links };
  }
  async function submit(copy: "ordinary" | "public") {
    if (
      !draft ||
      dictating ||
      !ready ||
      staging.current ||
      sending.current.has(draft.id) ||
      draft.delivery === "published"
    )
      return;
    if (privateDraft && copy !== "public") return;
    let current = { ...draft };
    const epoch = auth.generation();
    const checkSession = () => {
      const known = qc.getQueryData(q.session().queryKey);
      if (
        epoch !== auth.generation() ||
        (files.length && known && (!known.can_write || current.homeScope !== sessionScope(known)))
      )
        throw new ApiError(403, t("captureFiles.scopeChanged"));
    };
    if (!persist(draft)) return;
    sending.current.add(current.id);
    setDraft({ ...draft });
    // Phase durations (ms) go to the service with the submit: its slow-request log names the slow step.
    const deviceStart = performance.now();
    if (files.length) {
      forgetDevice(draft.id);
      await deviceChain.current;
    } else if (!privateDraft) await writeDevice(draft);
    const device = performance.now() - deviceStart;
    setServiceError(null);
    const folder = newNoteFolder();
    // One text in one slot: the title is made from the same thought by the mechanical rules (title.ts), in the
    // thought's language; a text with no words left falls back to the first file's name or the link's domain.
    const body = fileOnly ? (files[0]?.name ?? "") : visible;
    const slot = slotOfDraft(current, body);
    const label = { [slot]: titleOf(body.trim(), files[0]?.name) };
    // the page's context first, then the records named with @; #tags; +[[links]] as see_also from the new note
    const found = fileOnly ? { tags: [], about: [], links: [] } : await structured(current);
    const about = [...new Set([current.about, ...found.about].filter((ref): ref is string => !!ref))];
    const links = found.links.map((dst) => ({ rel: "see_also", src: "@n0", dst }));
    const payload = {
      ref: "@n0",
      kind: "note",
      basis: "author",
      label,
      summary_plain: label,
      body: { [slot]: body },
      ...(about.length ? { about } : {}),
      ...(found.tags.length ? { tags: found.tags } : {}),
    };
    let confirmed = false;
    let submitted = false;
    let fileError = "";
    try {
      // Share the shell's handshake so the browser receives its cookie before this POST.
      const sessionStart = performance.now();
      await qc.fetchQuery(files.length ? { ...q.session(), staleTime: 0 } : q.session());
      const session = performance.now() - sessionStart;
      checkSession();
      if (!privateDraft) {
        for (const [index, entry] of files.entries()) {
          if (entry.uploaded) continue;
          fileError = t("captureFiles.unavailable", { name: entry.name });
          const file = await readCaptureFile(current.id, entry);
          fileError = t("captureFiles.uploadFailed", { name: entry.name });
          const uploaded = await uploadCaptureFile(file, entry, checkSession);
          checkSession();
          const manifest = [...(current.files ?? [])];
          manifest[index] = { ...entry, uploaded };
          current = { ...current, files: manifest };
          if (!persist(current)) return;
          const savedProgress = current;
          setDraft((d) => (d?.id === savedProgress.id ? savedProgress : d));
        }
      }
      fileError = "";
      current = { ...current, delivery: "unconfirmed" };
      if (!persist(current)) return;
      setDraft((d) => (d?.id === current.id ? current : d));
      submitted = true;
      // The key makes a retry after a lost response, or the service's own replay of the device copy, land once.
      const result = await submitCapture(
        current.id,
        visible,
        payload,
        privateDraft ? [] : (current.files ?? []),
        checkSession,
        { device, session },
        links,
        crystalNow.current,
      );
      const made = (result.records[0] as { ref?: string } | undefined)?.ref;
      if (!made) throw new Error("Missing record in the submission response");
      confirmed = true;
      home?.onSaved(made);
      const privateRemoved = result.warnings?.some((w) => w.code === "private_removed");
      const keepOriginal = privateDraft || privateRemoved;
      storeQuickDraft({
        ...current,
        text: keepOriginal ? current.text : "",
        files: keepOriginal ? current.files : undefined,
        delivery: "published",
        privateRemoved,
      });
      if (!keepOriginal && current.files) void clearCaptureFiles(current.id, current.files).catch(() => {});
      forgetDevice(current.id);
      if (current.recover) {
        const file = current.recover;
        void dropHeld(file).then(
          () => setHeld((all) => all.filter((h) => h.file !== file)),
          () => undefined,
        );
      }
      setDevice((s) => (s?.id === current.id ? null : s));
      const next = home ? newDraft() : null;
      setDraft((d) => (d?.id === current.id ? next : d));
      if (home) {
        requestAnimationFrame(() => field.current?.focus());
      }
      setNotice(keepOriginal ? t("quick.public_saved") : home ? "" : t("quick.saved"));
      if (folder) await api.POST("/records/move", { body: { refs: [made], folder } });
    } catch (error) {
      if (confirmed) {
        setDraft((d) => (d?.id === current.id ? { ...current, delivery: "published" } : d));
        setNotice(t("quick.saved_followup"));
      } else {
        if (submitted && error instanceof ApiError && error.status >= 400 && error.status < 500) {
          if (error.issues.some((issue) => issue.code === "basis_author_model")) {
            void qc.invalidateQueries({ queryKey: q.session().queryKey, refetchType: "none" });
          }
          // A rejected retry cannot resolve an earlier attempt with a lost response.
          const editable = { ...current, delivery: draft.delivery };
          persist(editable);
          setDraft((d) => (d?.id === current.id ? editable : d));
        }
        setServiceError({
          id: current.id,
          message: errorText(error, fileError || (submitted ? "" : t("quick.session_failed"))),
        });
      }
    } finally {
      sending.current.delete(current.id);
      if (confirmed) void qc.invalidateQueries();
    }
  }
  const busy = !!draft && sending.current.has(draft.id);
  const locked = busy || addingFiles || dictating || draft?.delivery === "published";
  const failure = draft && serviceError?.id === draft.id ? serviceError : null;
  const keyboardSubmit = !!draft && !privateDraft && !draft.delivery && !locked;
  function onKey(e: KeyboardEvent) {
    // The full editor also listens on window. Keep sheet keystrokes inside its dialog.
    if (!home) e.stopPropagation();
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    // An open suggestion list owns Enter, Tab, the arrows and Escape: Enter picks, it never submits.
    if (!locked && e.target === field.current && suggest.onKey(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && !home) {
      e.preventDefault();
      if (!e.repeat) close();
    } else if (primaryModifier(e.nativeEvent)) {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat && keyboardSubmit) void submit("ordinary");
      } else if (e.code === "KeyK") {
        e.preventDefault();
        if (!e.repeat && (home || close())) {
          returnTo.current = null;
          requestAnimationFrame(focusSearch);
        }
      }
    }
  }
  const form = draft && !foreignDraft && (
    <form
      className={home ? "thought-composer" : undefined}
      onKeyDown={onKey}
      onSubmit={(e) => e.preventDefault()}
    >
      <div className="suggest__wrap quick__textwrap">
        <div className="quick__field">
          <CaptureHighlight text={draft.text} marks={marks} field={field} />
          <textarea
            ref={field}
            className="quick__text"
            data-home-input={home ? "" : undefined}
            aria-label={t("quick.text")}
            placeholder={t(home ? "capture.placeholder" : "quick.text")}
            aria-describedby={chips.length || locked ? undefined : hintId}
            rows={1}
            value={draft.text}
            readOnly={busy || addingFiles}
            onChange={(e) => {
              edit(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              suggest.reopen();
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            {...suggest.fieldProps}
          />
        </div>
        {!locked && suggest.list}
      </div>
      {chips.length > 0 && (
        <ul className="quick__found" aria-label={t("quick.found")}>
          <li className="quick__found-head" aria-hidden="true">
            {t("quick.found")}
          </li>
          {chips.map((chip) => (
            <li key={chip.key} className="pill quick__chip" data-state={chip.state} title={chip.text}>
              <span className="pill__t">{chip.text}</span>
              <button
                type="button"
                aria-label={t("edit.remove", { what: chip.text })}
                disabled={locked}
                onClick={() => {
                  edit(removeTokens(draft.text, chip.tokens));
                  field.current?.focus();
                }}
              >
                <Icon name="cross" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <CaptureFiles
        files={files}
        privateDraft={privateDraft}
        disabled={locked}
        onEdit={(id, patch) =>
          changeFiles(
            draft,
            files.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
          )
        }
        onRemove={(id) => {
          if (
            changeFiles(
              draft,
              files.filter((entry) => entry.id !== id),
            )
          )
            void dropCaptureFile(draft.id, id).catch(() => {});
        }}
      />
      {device?.id === draft.id && device.state === "failed" && (
        <p role="alert">
          {t("quick.device_failed")}{" "}
          <button type="button" onClick={() => void writeDevice(draft)}>
            {t("quick.retry_device")}
          </button>
        </p>
      )}
      {storageError && (
        <p role="alert">
          {t(storageError === "read" ? "quick.storage_read_error" : "quick.storage_error")}{" "}
          <button
            type="button"
            onClick={() => {
              if (storageError === "read") show(draft);
              else if (persist(draft)) field.current?.focus();
            }}
          >
            {t("quick.retry")}
          </button>
        </p>
      )}
      {!busy && (failure || draft.delivery === "unconfirmed") && (
        <p role="alert">
          {failure?.message} {draft.delivery === "unconfirmed" && t("quick.unconfirmed")}
        </p>
      )}
      {privateDraft && (
        <p>
          {t(
            draft.delivery === "published"
              ? "quick.public_saved"
              : draft.privateRemoved
                ? "quick.private_local_only"
                : "quick.private_hint",
          )}
        </p>
      )}
      <div className="quick__foot">
        <div className="capture-tools">
          <AddFiles
            disabled={locked || (!home && session.data?.can_write === false)}
            onAdd={(selected) => void addFiles(selected)}
          />
          {home ? (
            home.dictation(transcribe, busy || addingFiles, setDictating)
          ) : (
            <button type="button" className="navlink navbtn" onClick={close}>
              {t(privateDraft ? "quick.keep_local" : "window.close")}
            </button>
          )}
          <InfoTip id={hintId} place={home ? "below" : "above"}>
            {t("quick.hint", {
              kind: markName.charAt(0).toLocaleLowerCase(i18n.language) + markName.slice(1),
            })}
          </InfoTip>
        </div>
        {/* the device status sits in the footer row: it appears and goes without moving anything */}
        <span role="status" className="quick__saved">
          {device?.id === draft.id && device.state !== "failed"
            ? t(device.state === "saving" ? "quick.device_saving" : "quick.device_saved")
            : ""}
        </span>
        {target && (
          <span className="crystal-target">
            <CrystalLabel name={target.name} title={t("crystals.target", { name: target.name })} />
          </span>
        )}
        {(!home || Boolean(draft.text.trim()) || files.length > 0) && (
          <button
            type="button"
            className={home ? "pillbtn thought-submit" : "pillbtn"}
            disabled={!ready || locked}
            aria-keyshortcuts={keyboardSubmit ? "Control+Enter Meta+Enter" : undefined}
            onClick={() => void submit(privateDraft ? "public" : "ordinary")}
          >
            {t(
              busy
                ? "quick.sending"
                : privateDraft
                  ? "quick.send_public"
                  : failure || draft.delivery === "unconfirmed"
                    ? "quick.retry"
                    : home
                      ? "capture.save"
                      : "quick.done",
            )}

            {!home && keyboardSubmit && (
              // biome-ignore lint/a11y/noAriaHiddenOnFocusable: kbd is static. The button exposes its shortcut.
              <kbd aria-hidden="true">{MOD}Enter</kbd>
            )}
          </button>
        )}
      </div>
      {home && draft.delivery === "published" && (
        <button type="button" className="navlink" onClick={() => show(newDraft())}>
          {t("nav.write")}
        </button>
      )}
      {others.length > 0 && (
        <details key={draft.id}>
          <summary>{t("quick.drafts")}</summary>
          {others.map((d) => (
            <button
              key={d.id}
              type="button"
              className="navlink navbtn"
              disabled={locked}
              onClick={() => show(d)}
            >
              {publicDraftText(d).trim().split("\n")[0]?.slice(0, 60) ||
                (!d.privateRemoved && publicText(d.text) === d.text && d.files?.[0]?.name) ||
                t("quick.private_draft")}
            </button>
          ))}
        </details>
      )}
      {held.length > 0 && (
        <details key={`held-${draft.id}`}>
          <summary>{t("quick.held")}</summary>
          <p>{t("quick.held_hint")}</p>
          {held.map((h) => (
            <p key={h.file}>
              <button
                type="button"
                className="navlink navbtn"
                onClick={() => {
                  // its own key is taken: the thought goes again as a new draft
                  const next = { ...newQuickDraft(about), text: h.text, recover: h.file };
                  persist(next);
                  show(next);
                  scheduleDevice(next);
                }}
              >
                {h.text.trim().split("\n")[0]?.slice(0, 60)}
              </button>{" "}
              <button
                type="button"
                className="navlink navbtn"
                onClick={() =>
                  void dropHeld(h.file).then(
                    () => setHeld((all) => all.filter((x) => x.file !== h.file)),
                    () => undefined,
                  )
                }
              >
                {t("quick.discard")}
              </button>
            </p>
          ))}
        </details>
      )}
    </form>
  );
  if (home)
    return (
      <>
        {form}
        {notice && <p role="status">{notice}</p>}
        {home.belowComposer?.(privateDraft ? "" : visible)}
      </>
    );
  return (
    <>
      {notice && (
        <div role="status" className="undo-stack">
          <span className="undo">{notice}</span>
        </div>
      )}
      <ModalOverlay
        isOpen={!!draft && !foreignDraft}
        onOpenChange={(open) => !open && close()}
        isDismissable
        isKeyboardDismissDisabled
        className="modal-overlay"
      >
        <Modal className="quick">
          <Dialog aria-label={t("quick.title")} className="quick__in">
            {form}
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
