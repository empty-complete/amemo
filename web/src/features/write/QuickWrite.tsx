import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { api } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { primaryModifier } from "../../app/keys";
import { newNoteFolder } from "../../app/shell/folderTree";
import { familyFrom } from "../../ui/families";
import { Icon } from "../../ui/icons";
import { langOf, textLang } from "../../ui/lang";
import { MOD } from "../../ui/platform";
import { AddFiles, CaptureFiles } from "./CaptureFiles";
import {
  type CaptureFile,
  clearCaptureFiles,
  dropCaptureFile,
  readCaptureFile,
  stageCaptureFile,
} from "./captureFileStore";
import { completeSource, submitCapture, uploadCaptureFile } from "./captureSubmission";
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
import { type Option, tokenBefore, useDebounced, useSuggest } from "./Suggest";
import { titleOf } from "./title";
import "./write.css";

const DEVICE_DELAY_MS = 250;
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
        const updated = await saveOnDevice(d, slotOfDraft(d));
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
  function edit(text: string, objects = draft?.objects) {
    if (!draft) return;
    const next = {
      ...draft,
      text,
      objects: objects?.length ? objects : undefined,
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

  // Suggestions while typing: @ an object (an atom of the object family) becomes an «О чём» pill, # a tag, [[ a
  // link. Only public text is ever searched: a word inside a private span sends no query.
  const [caret, setCaret] = useState(0);
  const typed = draft?.text ?? "";
  const token = draft ? tokenBefore(typed, caret) : null;
  const publicToken =
    token &&
    !draft?.privateRemoved &&
    publicText(typed.slice(0, caret)).endsWith(typed.slice(token.from, caret))
      ? token
      : null;
  const query = useDebounced(publicToken ? `${publicToken.kind}${publicToken.query}` : "");
  const words = query.replace(/^(@|#|\[\[)/, "");
  const kinds = useQuery({ ...q.vocab("kind"), enabled: showing });
  const isObject = (kind?: string) => !!kinds.data && familyFrom(kinds.data, kind ?? "") === "object";
  const recordHits = useQuery({
    ...q.pick("atom", words),
    enabled: query.startsWith("@") || (query.startsWith("[[") && words.length > 0),
  });
  const tagHits = useQuery({ ...q.tags(words), enabled: query.startsWith("#") });
  const picked = draft?.objects ?? [];
  const options: Option[] =
    !publicToken || query !== `${publicToken.kind}${publicToken.query}`
      ? []
      : publicToken.kind === "@"
        ? (recordHits.data?.items ?? [])
            .filter((h) => isObject(h.kind) && !picked.some((p) => p.ref === h.ref))
            .map((h) => ({ id: h.ref, label: h.label ?? h.ref }))
        : publicToken.kind === "#"
          ? (tagHits.data ?? []).map((x) => ({ id: x.tag, label: `#${x.tag}`, meta: String(x.count) }))
          : (recordHits.data?.items ?? []).map((h) => ({ id: h.ref, label: h.label ?? h.ref }));
  const suggest = useSuggest(options, (o) => {
    const current = latestDraft.current;
    if (!publicToken || !current) return;
    const insert = publicToken.kind === "@" ? "" : publicToken.kind === "#" ? `#${o.id} ` : `[[${o.label}]] `;
    const objects =
      publicToken.kind === "@"
        ? [...(current.objects ?? []), { ref: o.id, label: o.label }]
        : current.objects;
    edit(current.text.slice(0, publicToken.from) + insert + current.text.slice(caret), objects);
    const at = publicToken.from + insert.length;
    setCaret(at);
    requestAnimationFrame(() => field.current?.setSelectionRange(at, at));
  });
  // A plain @word left in the text still names an object when the search's first object for it is one.
  const settled = useDebounced(visible, 400);
  const mentionWords = useMemo(
    () => [...new Set([...settled.matchAll(/(?:^|\s)@([\p{L}\p{N}._-]+)/gu)].map((m) => m[1] ?? ""))],
    [settled],
  );
  const mentionHits = useQueries({
    queries: mentionWords.map((w) => ({ ...q.pick("atom", w), enabled: !!kinds.data })),
  });
  const mentioned = mentionHits.flatMap((hit) => {
    const first = hit.data?.items.find((h) => isObject(h.kind));
    return first ? [first.ref] : [];
  });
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
    // One text in one slot: the title is the first line of the same thought, in the thought's language.
    const body = fileOnly ? (files[0]?.name ?? "") : visible;
    const slot = slotOfDraft(current, body);
    const label = { [slot]: titleOf(body.trim()) };
    // the page's context first, then the objects picked with @, then plain @words the search resolved to objects
    const about = [
      ...new Set(
        [current.about, ...(current.objects ?? []).map((o) => o.ref), ...mentioned].filter(
          (ref): ref is string => !!ref,
        ),
      ),
    ];
    const payload = {
      ref: "@n0",
      kind: "note",
      basis: "author",
      label,
      summary_plain: label,
      body: { [slot]: body },
      ...(about.length ? { about } : {}),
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
      {picked.length > 0 && (
        <div className="quick__objects">
          {picked.map((o) => (
            <span key={o.ref} className="pill obj quick__about" title={o.label}>
              <span className="pill__t">{t("quick.about", { what: o.label })}</span>
              <button
                type="button"
                aria-label={t("edit.remove", { what: o.label })}
                disabled={locked}
                onClick={() =>
                  edit(
                    draft.text,
                    picked.filter((x) => x.ref !== o.ref),
                  )
                }
              >
                <Icon name="cross" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="suggest__wrap quick__textwrap">
        <textarea
          ref={field}
          className="quick__text"
          data-home-input={home ? "" : undefined}
          aria-label={t("quick.text")}
          placeholder={t(home ? "capture.placeholder" : "quick.text")}
          rows={home ? 3 : 4}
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
        {!locked && suggest.list}
      </div>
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
      {device?.id === draft.id &&
        (device.state === "failed" ? (
          <p role="alert">
            {t("quick.device_failed")}{" "}
            <button type="button" onClick={() => void writeDevice(draft)}>
              {t("quick.retry_device")}
            </button>
          </p>
        ) : (
          <p role="status" className="quick__saved">
            {t(device.state === "saving" ? "quick.device_saving" : "quick.device_saved")}
          </p>
        ))}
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
        </div>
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
