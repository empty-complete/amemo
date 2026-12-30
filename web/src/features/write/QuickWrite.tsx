import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, errorText, LocalError } from "../../api/errors";
import { q } from "../../api/queries";
import { dup } from "../../api/queries/duplicates";
import { useOutdated } from "../../api/renew";
import { primaryModifier } from "../../app/keys";
import { newNoteFolder } from "../../app/shell/folderTree";
import { Cure } from "../../ui/Cure";
import { crystalSignals } from "../../ui/crystal/signals";
import { FirstLine, twins } from "../../ui/FirstLine";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { langOf, textLang } from "../../ui/lang";
import { Window } from "../../ui/Window";
import { CrystalTarget } from "../crystals/CrystalTarget";
import { useTarget } from "../crystals/choice";
import { FieldRow } from "../field/FieldRow";
import { pastedFiles, sends, useEnterKey } from "../field/keys";
import { useFieldSpeech } from "../field/useFieldSpeech";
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
import { mentionMatches, useMentionKind } from "./mentionKind";
import { captureNames, lostConnection, noteBatch, useOutboxCounts } from "./outbox";
import { withPasted } from "./pasted";
import {
  captureScope,
  continuedId,
  type DeviceState,
  dropHeld,
  dropQuickDraft,
  forgetOnDevice,
  generationKey,
  holdOpen,
  holdSent,
  isSent,
  type Named,
  newQuickDraft,
  onTaken,
  publicDraftText,
  publicText,
  type QuickDraft,
  readQuickDrafts,
  saveOnDevice,
  storeQuickDraft,
} from "./quickDrafts";
import { beyondPage, pickedFor, resolveToken, sameLabel } from "./resolve";
import { type Option, useDebounced, useSuggest } from "./Suggest";
import { noAnswer, notFiled, remark } from "./submitQueue";
import { useTagPool } from "./tagPool";
import { parseTokens, removeTokens, type Token, TRIGGERS, typingAt } from "./tokens";
import { useAutoGrow } from "./useAutoGrow";
import "./write.css";

const DEVICE_DELAY_MS = 250;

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
    onSaved: (ref: string, title: string, undo?: () => Promise<void>) => void;
  };
  about: string | null;
  /** Ctrl+K in the field of the home page; the sheet is a window, over it no search opens. */
  focusSearch?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { id: crystalId } = useTarget();
  const crystalNow = useRef(crystalId);
  crystalNow.current = crystalId;
  const qc = useQueryClient();
  const session = useQuery({ ...q.session(), enabled: false });
  const scope = home?.scope ?? (session.data ? captureScope(session.data) : undefined);
  const newDraft = () => ({ ...newQuickDraft(about, langOf(i18n.language)), homeScope: scope });
  const [draft, setDraft] = useState<QuickDraft | null>(() => {
    if (!home) return null;
    try {
      const current = sessionStorage.getItem(`amemo.home:${home.scope}`);
      // a draft continued from the drafts list opens even when its public copy is already saved
      const continued = continuedId(home.scope);
      return (
        readQuickDrafts().find(
          (d) =>
            !isSent(d.id) &&
            !d.away &&
            d.delivery !== "queued" &&
            d.homeScope === home.scope &&
            (d.id === continued || (d.id === current && !d.refused && d.delivery !== "published")),
        ) ?? newDraft()
      );
    } catch {
      return newDraft();
    }
  });
  const [storageError, setStorageError] = useState<"read" | "write" | null>(null);
  const [serviceError, setServiceError] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState("");
  const enterKeyHint = useEnterKey();
  const staging = useRef(false);
  const [addingFiles, setAddingFiles] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const wantsFocus = useRef(false);
  const sending = useRef(new Set<string>());
  // Durable copy on the device (amemo/drafts.py): writes and deletions run one after another, so a late answer
  // never brings back an older text or a forgotten draft.
  const [device, setDevice] = useState<{ id: string; text: string; state: DeviceState } | null>(null);
  const deviceChain = useRef<Promise<unknown>>(Promise.resolve());
  const onDevice = useRef(new Set<string>());
  // the generation (updated) of each draft's last confirmed device save: a deletion names exactly that one
  const generation = useRef(new Map<string, string>());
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

  /** The copy waiting for its moment is not written any more: another write or a deletion comes instead. */
  function unschedule(id: string) {
    if (pendingSave.current?.draft.id !== id) return;
    clearTimeout(pendingSave.current.timer);
    pendingSave.current = null;
  }
  function skipDevice(id: string) {
    // A delayed write can outlive the session that scheduled it.
    const login = qc.getQueryData(q.session().queryKey);
    if (login?.local !== false && !login?.off?.includes("drafts")) return false;
    unschedule(id);
    setDevice(null);
    return true;
  }
  /** `saved`: the records of a thought the person has saved; without it a copy of what is being typed, a draft. */
  function writeDevice(d: QuickDraft, saved?: Named, crystal = crystalNow.current): Promise<boolean> {
    if (skipDevice(d.id)) return Promise.resolve(false);
    unschedule(d.id);
    setDevice({ id: d.id, text: d.text, state: "saving" });
    // Requested, not confirmed: a deletion queued while this write runs must still follow it.
    onDevice.current.add(d.id);
    const run = deviceChain.current.then(async () => {
      try {
        const updated = await saveOnDevice(d, slotOfDraft(d), crystal, saved);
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
    unschedule(id);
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
    if (skipDevice(d.id)) return;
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
  const { queued, refused } = useOutboxCounts(showing ? scope : undefined);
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

  function persist(d: QuickDraft, select = true) {
    try {
      storeQuickDraft(d);
      if (home && select) {
        try {
          sessionStorage.setItem(`amemo.home:${home.scope}`, d.id);
          sessionStorage.removeItem(`amemo.continue:${home.scope}`);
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
    if (speech.active || staging.current) return;
    if (draft && storageError === "write" && !persist(draft)) return;
    flushDevice();
    setStorageError(null);
    if (!draft && document.activeElement instanceof HTMLElement) returnTo.current = document.activeElement;
    setDraft(next);
    setServiceError(null);
    setNotice("");
    wantsFocus.current = true;
  }
  // with the render that draws the field: on a busy computer the next frame comes before it
  useEffect(() => {
    if (!wantsFocus.current || !field.current) return;
    wantsFocus.current = false;
    field.current.focus();
  });
  const draftId = draft?.id;
  // the draft being typed stays out of the drafts list
  useEffect(() => (draftId ? holdOpen(draftId) : undefined), [draftId]);
  // two windows do not write into one draft: from the first letter of the other one, what is here is a draft of its own.
  // Files lie under the id of their draft, and stay with it
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new listener for each draft
  useEffect(() => {
    if (!draftId) return;
    return onTaken(draftId, () => {
      if (sending.current.has(draftId)) return;
      unschedule(draftId);
      const { id } = newQuickDraft(null);
      const its = { id, delivery: undefined, recover: undefined };
      setDraft((d) => (d?.id === draftId && !d.files?.length ? { ...d, ...its } : d));
    });
  }, [draftId]);
  const foreignDraft = !!draft?.homeScope && draft.homeScope !== scope;
  useEffect(() => {
    if (foreignDraft) setDraft(null);
  }, [foreignDraft]);
  useImperativeHandle(ref, () => ({ open: () => show(newDraft()) }));

  function close() {
    if (speech.active || staging.current) return;
    if (draft && storageError === "write" && !persist(draft)) return;
    flushDevice();
    setDraft(null);
  }
  // what the field takes in with its next change came from the clipboard or was dropped there
  const pasting = useRef("");
  // the last words that were cut out of a draft: pasted into it again, they are only moved
  const cut = useRef({ id: "", words: "" });
  function edit(text: string, picked = draft?.picked) {
    if (!draft) return;
    const moved = cut.current.id === draft.id ? cut.current.words : "";
    const pasted = pasting.current
      ? withPasted(draft.pasted, draft.text, pasting.current, moved)
      : draft.pasted;
    pasting.current = "";
    // a picked record is remembered only while its token is still in the text
    const inText = picked?.length ? parseTokens(text) : [];
    const kept = picked?.filter((p) => inText.some((tk) => pickedFor([p], tk)));
    const next = {
      ...draft,
      text,
      picked: kept?.length ? kept : undefined,
      pasted: text ? pasted : undefined,
      delivery: undefined,
      refused: undefined,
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
    const next = { ...current, files, delivery: undefined, refused: undefined };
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
    unschedule(draft.id);
    const epoch = auth.generation();
    const added: CaptureFile[] = [];
    let committed = false;
    try {
      let ownerScope = scope;
      if (!ownerScope) {
        const owner = await qc.fetchQuery(q.session());
        if (!owner.can_write) throw new Error("Read-only login");
        ownerScope = captureScope(owner);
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
  useAutoGrow(field, draft?.text, home ? 1 : 4, 12);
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
  const records = (recordHits.data?.items ?? []).map((h) => ({ ref: h.ref, label: h.label ?? h.ref }));
  const same = twins(records.map((h) => h.label));
  const tagPool = useTagPool(words, fresh && source === "tags", crystalId);
  const options: Option[] = !fresh
    ? []
    : source === "tags"
      ? tagPool.map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }))
      : source === "kind"
        ? mentionMatches(ofKind.data ?? [], words).map((h) => ({ id: h.ref, label: h.label }))
        : records.map((h) => ({
            id: h.ref,
            label: h.label,
            line: same.has(h.label) && <FirstLine recordRef={h.ref} />,
          }));
  const suggest = useSuggest(options, typing?.from ?? null, (o) => {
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
  // An @name a full page of its kind does not have is asked from the service before it counts as missing.
  const marked = ofKind.data;
  const olderNames = useMemo(
    () => [
      ...new Set(
        settled
          .filter(
            (tk) =>
              tk.trigger === "mention" &&
              !!marked &&
              !pickedFor(draft?.picked, tk) &&
              beyondPage(marked, tk.value),
          )
          .map((tk) => tk.value.toLocaleLowerCase()),
      ),
    ],
    [settled, draft?.picked, marked],
  );
  const olderQueries = useQueries({ queries: olderNames.map((name) => dup.candidates(markKind, name)) });
  const mentionHits = (label: string) =>
    marked && beyondPage(marked, label)
      ? olderQueries[olderNames.indexOf(label.toLocaleLowerCase())]?.data?.items
      : marked;
  const resolved = tokens.map((tk) => ({
    token: tk,
    ...resolveToken(tk, draft?.picked, mentionHits, linkHits),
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
  /** Again after a failed write, as it was meant: a thought already sent is not a text being typed. */
  async function retryDevice(d: QuickDraft) {
    try {
      const saved = d.delivery === "unconfirmed" ? await captureNames(d, markKind, qc) : undefined;
      await writeDevice(d, saved);
    } catch {
      // Keep the failed copy and its Retry button until the names can be resolved.
    }
  }
  async function submit() {
    if (
      !draft ||
      speech.active ||
      !ready ||
      staging.current ||
      sending.current.has(draft.id) ||
      draft.delivery === "published"
    )
      return;
    let current = { ...draft, lang: draft.lang ?? langOf(i18n.language), refused: undefined };
    const folder = newNoteFolder();
    const crystal = crystalId;
    const epoch = auth.generation();
    let owner = scope;
    function queueCopy(found?: Awaited<ReturnType<typeof captureNames>>) {
      if (!owner || auth.generation() !== epoch) return false;
      const outbox = { crystal, folder, markKind, found, generation: deviceGeneration(current.id) };
      return persist({ ...current, homeScope: owner, delivery: "queued", outbox }, false);
    }
    function enqueue(found?: Awaited<ReturnType<typeof captureNames>>, queued = false) {
      if (!queued && !queueCopy(found)) return false;
      if (home) {
        try {
          const key = `amemo.home:${home.scope}`;
          if (sessionStorage.getItem(key) === current.id) sessionStorage.removeItem(key);
        } catch {
          // A queued thought never reopens as the current draft.
        }
      }
      const next = newDraft();
      setDraft((d) => (d?.id === current.id ? next : d));
      requestAnimationFrame(() => field.current?.focus());
      return true;
    }
    const checkSession = () => {
      const known = qc.getQueryData(q.session().queryKey);
      if (epoch !== auth.generation() || !known?.can_write || captureScope(known) !== owner)
        throw new ApiError(403, t("captureFiles.scopeChanged"));
    };
    if (!persist(draft)) return;
    if (owner && !navigator.onLine && !session.data?.local) {
      unschedule(current.id);
      enqueue();
      return;
    }
    // When the page reopens before a reply, the next thought must get its own draft and storage slot.
    const release = holdSent(current.id);
    sending.current.add(current.id);
    setDraft({ ...draft });
    unschedule(current.id);
    setServiceError(null);
    let found: Awaited<ReturnType<typeof captureNames>> | undefined;
    let confirmed = false;
    let submitted = false;
    let fileError = "";
    try {
      // Share the shell's handshake so the browser receives its cookie before this POST.
      const sessionStart = performance.now();
      const options = q.session();
      const login = await qc.fetchQuery({
        ...options,
        staleTime: files.length ? 0 : options.staleTime,
        networkMode: "always",
      });
      owner ??= captureScope(login);
      const session = performance.now() - sessionStart;
      checkSession();
      // The copy on the device names the same records as the submission.
      found = await captureNames(current, markKind, qc);
      checkSession();
      const deviceStart = performance.now();
      if (files.length) {
        forgetDevice(draft.id);
        await deviceChain.current;
      } else if (!privateDraft) await writeDevice(draft, found, crystal);
      const device = performance.now() - deviceStart;
      checkSession();
      const { payload, links } = noteBatch(current, found);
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
          if (!persist(current, false)) return;
          const savedProgress = current;
          setDraft((d) => (d?.id === savedProgress.id ? savedProgress : d));
        }
      }
      fileError = "";
      // Save the replay before the POST. A reload can interrupt it even before fetch reports a lost reply.
      current = { ...current, delivery: "unconfirmed" };
      if (!queueCopy(found)) return;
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
        crystal,
        current.pasted,
      );
      const record = result.records[0] as { ref?: string; created?: boolean } | undefined;
      const made = record?.ref;
      if (!made) throw new Error("Missing record in the submission response");
      confirmed = true;
      // the Catalyst figure gives its short «готово» move: the record is remembered
      crystalSignals.done();
      const privateRemoved = result.warnings?.some((w) => w.code === "private_removed");
      const keepOriginal = privateDraft || privateRemoved;
      if (home) {
        const undo = async () => {
          checkSession();
          // A fresh key: saving it again must not replay the record just retired.
          const back: QuickDraft = {
            ...newDraft(),
            about: current.about,
            text: current.text,
            picked: current.picked,
            pasted: current.pasted,
            lang: current.lang,
            files: current.files?.filter((file) => file.uploaded),
            privateRemoved,
          };
          // A full device stops Undo before the request. A lost reply leaves a copy in Drafts.
          const stamp = storeQuickDraft(back);
          const held = holdOpen(back.id);
          const ours = () => readQuickDrafts().some((d) => d.id === back.id && d.updated === stamp);
          try {
            const params = { path: { id: result.changeset_id } };
            const out = data(await api.POST("/changesets/{id}/revert", { params, body: {} }));
            void qc.invalidateQueries();
            if (!out.retired.includes(made) && !out.declined.includes(made))
              throw new LocalError(t("error.code.changed_since"));
          } catch (error) {
            const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
            if ((error instanceof LocalError || (refused && !noAnswer(error))) && ours())
              dropQuickDraft(back.id);
            throw error;
          } finally {
            held();
          }
          if (auth.generation() !== epoch || !ours()) return;
          const now = latestDraft.current;
          if (!field.current || now?.text || now?.files?.length || staging.current || dictating.current) {
            // A newer thought stays in its field; the previous one returns to Drafts.
            remark(t("drafts.back"));
            return;
          }
          setDraft(back);
          setNotice("");
          setServiceError(null);
          persist(back);
          scheduleDevice(back);
          field.current.focus();
        };
        // A replay that added attachments to an earlier creation only owns its last edit.
        const title = privateRemoved ? "" : Object.values(payload.label)[0];
        home.onSaved(made, title || t("thoughtSuggestions.untitled"), record?.created ? undo : undefined);
      }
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
          () => qc.invalidateQueries({ queryKey: ["drafts"] }),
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
      if (folder)
        await api.POST("/records/move", { body: { refs: [made], folder, create: false } }).catch(notFiled);
    } catch (error) {
      if (confirmed) {
        setDraft((d) => (d?.id === current.id ? { ...current, delivery: "published" } : d));
        setNotice(t("quick.saved_followup"));
      } else {
        const resolved = submitted || deviceGeneration(current.id) ? found : undefined;
        if (lostConnection(error) && enqueue(resolved, submitted)) return;
        if (submitted && error instanceof ApiError && error.status >= 400) {
          if (error.issues.some((issue) => issue.code === "basis_author_model")) {
            void qc.invalidateQueries({ queryKey: q.session().queryKey, refetchType: "none" });
          }
          // A rejected retry cannot resolve an earlier attempt with a lost response.
          const editable = { ...current, delivery: draft.delivery };
          persist(editable, false);
          setDraft((d) => (d?.id === current.id ? editable : d));
          // the thought is not saved: its copy on the device is a draft again
          if (!editable.delivery) scheduleDevice(editable);
        }
        setServiceError({
          id: current.id,
          message: errorText(error, fileError || (submitted ? "" : t("quick.session_failed"))),
        });
      }
    } finally {
      release();
      sending.current.delete(current.id);
      if (confirmed) void qc.invalidateQueries();
      // an unconfirmed send may still have landed: its #tags must reach the tag pool
      else if (submitted) void qc.invalidateQueries({ queryKey: ["tags"] });
    }
  }
  const resumeKey = JSON.stringify(["note", scope, !!home, auth.generation()]);
  const speech = useFieldSpeech(field, typed, edit, () => void submit(), resumeKey);
  const dictating = useRef(false);
  dictating.current = speech.active;
  const busy = !!draft && sending.current.has(draft.id);
  const disabled = addingFiles || draft?.delivery === "published";
  const locked = busy || disabled || speech.active;
  const noFiles = locked || session.data?.can_write === false || !!session.data?.off?.includes("upload");
  const failure = draft && serviceError?.id === draft.id ? serviceError : null;
  // the sheet covers the banner of the shell: a window out of date says it here too
  const outdated = useOutdated();
  const unsaved = t(outdated ? "error.code.session_old" : "quick.device_failed");

  function onKey(e: KeyboardEvent) {
    // The full editor also listens on window. Keep sheet keystrokes inside its dialog.
    if (!home) e.stopPropagation();
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    // An open suggestion list owns Enter, Tab, the arrows and Escape: Enter picks, it never submits.
    if (!locked && e.target === field.current && suggest.onKey(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && (speech.active || !home)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && !speech.escape() && !home) close();
    } else if ((e.target === field.current || e.ctrlKey || e.metaKey) && sends(e.nativeEvent, enterKeyHint)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) speech.send();
    } else if (primaryModifier(e.nativeEvent) && e.code === "KeyK") {
      e.preventDefault();
      if (home && focusSearch && !e.repeat) requestAnimationFrame(focusSearch);
    }
  }

  const form = draft && !foreignDraft && (
    <form
      className={home ? "field-card thought-composer" : "field-card"}
      onKeyDown={onKey}
      onSubmit={(e) => e.preventDefault()}
    >
      {!home && (
        <IconButton
          className="quick__close"
          icon="cross"
          label={t("window.close")}
          isDisabled={speech.active || addingFiles}
          onPress={close}
        />
      )}
      <div className="suggest__wrap quick__textwrap">
        <div className="quick__field">
          <CaptureHighlight text={draft.text} marks={marks} field={field} />
          <textarea
            ref={field}
            className="quick__text"
            data-home-input={home ? "" : undefined}
            aria-label={t("quick.text")}
            placeholder={t(speech.recording ? "speech.now" : home ? "capture.placeholder" : "quick.text")}
            enterKeyHint={enterKeyHint}
            rows={1}
            value={draft.text}
            readOnly={busy || addingFiles || speech.phase === "transcribing"}
            onCut={(e) => {
              const { value, selectionStart, selectionEnd } = e.currentTarget;
              const words = value.slice(selectionStart, selectionEnd);
              if (words) cut.current = { id: draft.id, words };
            }}
            onPaste={(e) => {
              const files = noFiles ? [] : pastedFiles(e.clipboardData);
              if (!files.length) {
                pasting.current = e.clipboardData.getData("text/plain");
                return;
              }
              e.preventDefault();
              void addFiles(files);
            }}
            onDrop={(e) => {
              pasting.current = e.dataTransfer.getData("text/plain");
            }}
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
            <li key={chip.key} className="pill quick__chip" data-state={chip.state} data-tip="">
              <span className="pill__t" data-name>
                {chip.text}
              </span>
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
      {storageError ? (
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
      ) : device?.id === draft.id && device.state === "failed" && !busy ? (
        <p role="alert">
          {unsaved} <Cure text={unsaved} retry={() => void retryDevice(draft)} />
        </p>
      ) : !busy && (failure || draft.delivery === "unconfirmed") ? (
        <p role="alert">{failure?.message || t("quick.unconfirmed")}</p>
      ) : privateDraft ? (
        <p className="shows" role="status">
          {t(
            draft.delivery === "published"
              ? "quick.public_saved"
              : draft.privateRemoved
                ? "quick.private_local_only"
                : files.length
                  ? "quick.private_files"
                  : "quick.private_hint",
          )}
        </p>
      ) : refused ? (
        <p role="alert">
          {t("quick.refused", { count: refused })}{" "}
          <Link to="/drafts" onClick={() => !home && close()}>
            {t("quick.open")}
          </Link>
        </p>
      ) : queued ? (
        <p className="shows" role="status">
          {t("quick.queued", { count: queued })}
        </p>
      ) : null}
      <FieldRow
        add={<AddFiles disabled={noFiles} onAdd={(selected) => void addFiles(selected)} />}
        target={<CrystalTarget cloud={!!session.data?.role} />}
        speech={speech}
        label={t("capture.save")}
        ready={ready}
        sending={busy}
        disabled={disabled}
      />
      {home && draft.delivery === "published" && (
        <button type="button" className="navlink" onClick={() => show(newDraft())}>
          {t("nav.write")}
        </button>
      )}
    </form>
  );
  if (home)
    return (
      <>
        {form}
        {notice && (
          <p className="shows" role="status">
            {notice}
          </p>
        )}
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
      <Window
        isOpen={!!draft && !foreignDraft}
        onOpenChange={(open) => !open && close()}
        isDismissable
        isKeyboardDismissDisabled
        className="quick"
      >
        <Dialog aria-label={t("quick.title")} className="quick__in">
          {form}
        </Dialog>
      </Window>
    </>
  );
}
