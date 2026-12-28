// Until Enter, the order and the proposed text live only here. Dictation writes through the open editor.
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../../api/errors";
import { bindVoice } from "../../../app/keys";
import { keeperOf, useConnections } from "../../chat/api";
import { CATALYST, useRights } from "../../rights/rights";
import { settingsWindow } from "../../settings/store";
import { hasSpeech } from "../../speech/api";
import { useDictation } from "../../speech/DictationButton";
import type { VoiceField } from "../../write/BodyEditor";
import { loadDraft } from "../../write/drafts";
import { privateMarker } from "../../write/quickDrafts";
import { failed, notice } from "../../write/submitQueue";
import type { Rights } from "../rights";
import { Preview } from "./Preview";
import { Strip } from "./Strip";
import {
  ask,
  current,
  dictated,
  inEditor,
  lockOf,
  type Proposal,
  proposal,
  reading,
  type Target,
  type Writing,
} from "./text";

type Turn = {
  source: Target;
  mode: "insert" | "change";
  draft: boolean;
  opening?: boolean;
  words?: string;
  confirm?: boolean;
  done?: boolean;
  busy?: boolean;
  offer?: Proposal;
  error?: string;
};

const privateText = (source: Target) => privateMarker(source.title) || privateMarker(source.text);

export function useVoice(writing: Writing, rights: Rights, out: boolean, past = false) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { view, page, editing, tpl } = writing;
  const [editor, setEditor] = useState<VoiceField | "none" | null>(null);
  const field = editor === "none" ? null : editor;
  const [turn, setTurn] = useState<Turn | null>(null);
  const [, look] = useReducer((n: number) => n + 1, 0);
  const running = useRef<AbortController | null>(null);
  const saveAfterInsert = useRef(false);
  const walk = useRef<((by: number) => void) | null>(null);
  const marked = useRef<Target | null | undefined>(undefined);
  const enabled = hasSpeech(rights.session);
  const writable = rights.writes && !out && !writing.joining;
  const textless = writing.writing ? editor === "none" : !writing.waiting.draft && tpl?.body === "none";
  const { query } = useConnections();
  const access = useRights(CATALYST).query;
  const mode = access.data?.crystals.find((c) => c.id === view.crystal?.id)?.effective;
  const model = !!keeperOf(query.data)?.available && !!mode && mode !== "deny";
  const canChange =
    !!turn && (!turn.draft || turn.source.editor) && !field?.source && model && !privateText(turn.source);
  const resume = () => {
    if (turn || !field || lockOf(field)) return false;
    setTurn({ source: inEditor(writing, field), draft: true, mode: "insert" });
    return true;
  };
  const speech = useDictation({
    resumeKey: enabled ? writing.editKey : undefined,
    disabled: !!turn?.words,
    record: {
      insert: turn?.mode === "insert",
      resume: field && writable && writing.writing ? resume : undefined,
      off: () => {
        setTurn(null);
        notice(t("voice.off"), { word: t("voice.enable"), press: () => settingsWindow.open("speech") });
      },
    },
    onTranscript: (words, sent) => {
      // The time limit and a broken stream also end recording. Neither gives permission to ask the model.
      setTurn((now) => now && { ...now, words: words.trim(), confirm: !sent && now.mode === "change" });
    },
  });
  const warning = speech.notice === "speech_recording_failed" ? t("voice.broken") : undefined;
  // Pressing the menu button can collapse a selection before its row gets the press.
  useLayoutEffect(() => {
    const el = page.current;
    if (!el || !enabled || editing || turn) return;
    const remember = (e: PointerEvent) => {
      marked.current = undefined;
      if (!(e.target instanceof Element) || !e.target.closest('.rec__tools [aria-haspopup="menu"]')) return;
      if (document.getSelection()?.isCollapsed === false) marked.current = reading(writing, lang);
    };
    el.addEventListener("pointerdown", remember, true);
    return () => el.removeEventListener("pointerdown", remember, true);
  });
  const start = (picked?: Target | null) => {
    if (turn || !enabled || past || writing.joining) return;
    if (!writable) return failed(t("error.code.record_read_only"));
    if (speech.resumePending()) {
      if (!editing && !writing.opening) writing.openEditor();
      else if (textless) failed(t("edit.no_body"));
      return;
    }
    if (textless) return failed(t("edit.no_body"));
    let source = picked;
    if (editing && field) {
      // Form values have their own parsers. Show where the dictation will go before recording.
      if (page.current?.querySelector(".editor input:focus, .editor textarea:focus")) {
        field.view.dispatch({ selection: { anchor: field.view.state.doc.length }, scrollIntoView: true });
        field.view.focus();
      }
      source = inEditor(writing, field);
    } else if (source === undefined) source = reading(writing, lang);
    marked.current = undefined;
    if (!source) return failed(t("voice.unclear"));
    const draft = !writing.idle();
    const insert =
      editing ||
      loadDraft(writing.editKey)?.session?.source !== undefined ||
      privateText(source) ||
      (!model && !query.isLoading && !access.isLoading);
    setTurn({ source, draft, mode: insert ? "insert" : "change" });
    void speech.begin();
  };
  const close = () => {
    running.current?.abort();
    running.current = null;
    speech.cancel();
    setTurn(null);
    if (turn?.opening && writing.opening && !editing) writing.toggle();
    if (field) requestAnimationFrame(() => field.view.dom.isConnected && field.view.focus());
  };
  const moved = (reason = "session.moved") => {
    if (turn?.mode === "insert") speech.keepSound();
    close();
    failed(t(reason));
  };
  // the page went, or an old version took the place of the text the order is about
  const gone = () => {
    if (turn?.mode === "insert") speech.keepSound();
    close();
  };
  const readOnly = () => {
    if (turn?.mode === "insert") {
      if (!turn.words) speech.keepSound();
      else if (field?.view.dom.isConnected && !writing.sharedUndo && !lockOf(field)) {
        const { changes, anchor } = dictated(field, turn.source, turn.words);
        field.apply(changes, anchor);
      } else if (!writing.keepDictation(turn.words)) speech.keepSound();
    }
    close();
    failed(t("error.code.record_read_only"));
  };
  const apply = (editor: VoiceField, changes: Proposal["changes"], anchor?: number) => {
    const undo = writing.sharedUndo;
    undo?.stopCapturing();
    editor.apply(changes, anchor);
    undo?.stopCapturing();
    close();
  };
  const accept = () => {
    if (!turn?.offer || !walk.current) return;
    const { source, offer } = turn;
    if (!writable) return readOnly();
    if (!current(writing, field, source, lang)) return moved();
    if (source.editor && field) return apply(field, offer.changes);
    close();
    writing.saveVoice(offer.result);
  };
  // The button and the editor shortcut both reach RecordEditor.end. End only after the field has
  // handed the new text to the draft, including the shared editor's own change handler.
  const wait = () => {
    if (turn?.mode !== "insert" || textless) return false;
    if (speech.notice && !turn.words) {
      speech.keepSound();
      close();
      return false;
    }
    if (!turn.done) setTurn((now) => now && { ...now, done: true });
    return true;
  };

  // A draft or a pending save may need the editor before the order can go out. Let the microphone run
  // meanwhile. Pick up its actual text once, including a draft begun over an earlier version.
  useEffect(() => {
    if (!turn) {
      if (saveAfterInsert.current) {
        saveAfterInsert.current = false;
        if (writable && writing.writing) writing.toggle();
      }
      return;
    }
    const { source, draft, words, opening, busy, error, offer } = turn;
    if (!enabled) return close();
    if (past) return gone();
    if (!writable) return readOnly();
    if (textless && writing.writing) return moved("edit.no_body");
    if (turn.mode === "change" && field?.source) return moved();
    if (turn.done && speech.phase === "recording") return speech.stop(true);
    if (source.editor && !editing) return moved();
    // The shared editor takes the ordinary one's place. Its caret is already mapped into the room.
    if (source.editor && !field?.view.dom.isConnected) return;
    const lock = source.editor && field && lockOf(field);
    if (lock) {
      // The end of a save draws the editor again, not this strip.
      const watch = new MutationObserver(() => look());
      watch.observe(lock, { attributeFilter: ["inert"] });
      return () => watch.disconnect();
    }
    if (error || (speech.phase !== "recording" && !words)) return;
    if (draft && !source.editor) {
      if (!field?.view.dom.isConnected) {
        if (opening && !writing.opening && !editing) return moved();
        if (!opening && !editing && !writing.opening) {
          setTurn({ ...turn, opening: true });
          writing.openEditor();
        }
        return;
      }
      const next = inEditor(writing, field);
      const selected = source.text.slice(source.from, source.to);
      const marked = selected && selected === next.text.slice(source.from, source.to);
      if (turn.mode === "change" && selected && source.text !== next.text) return moved();
      const from = marked ? source.from : next.text.length;
      const to = marked ? source.to : next.text.length;
      field.view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
      field.view.focus();
      setTurn({ ...turn, source: { ...next, from, to }, opening: false });
      return;
    }
    if (turn.mode === "insert") {
      if (!source.editor) return setTurn({ ...turn, draft: true });
      if (!words || !field) return;
      const { changes, anchor } = dictated(field, source, words);
      if (warning) failed(warning);
      else saveAfterInsert.current = !!turn.done;
      return apply(field, changes, anchor);
    }
    if (!current(writing, field, source, lang)) return moved();
    if (busy || offer || turn.confirm) return;
    if (!canChange) {
      if (query.isLoading || access.isLoading) return;
      if (words) return setTurn({ ...turn, error: t("voice.failed") });
      setTurn({ ...turn, mode: "insert", draft: true });
      return;
    }
    if (!words) return;
    if (privateMarker(words)) return setTurn({ ...turn, error: t("error.code.private_text") });
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setTurn({ ...turn, busy: true });
    const finish = (answer: Pick<Turn, "offer" | "error">) => {
      if (controller.signal.aborted) return;
      running.current = null;
      setTurn({ ...turn, ...answer });
    };
    void ask(view.ref, source, words, lang, controller.signal).then(
      (answer) => {
        const change = proposal(source, answer);
        finish(change ? { offer: change } : { error: t("voice.unclear") });
      },
      (error: unknown) => {
        const known = error instanceof ApiError && error.code && i18n.exists(`error.code.${error.code}`);
        finish({ error: known ? errorText(error, t("voice.failed")) : t("voice.failed") });
      },
    );
  });

  const listening = speech.phase === "recording";
  const toggle = () => {
    if (!turn || !listening || !canChange) return;
    setTurn({ ...turn, mode: turn.mode === "change" ? "insert" : "change" });
  };
  const retry = () => {
    if (!turn) return;
    if (speech.phase === "failed") return speech.retry();
    setTurn({ source: turn.source, mode: turn.mode, draft: turn.draft });
    void speech.begin();
  };
  const error = turn?.error || (!turn?.words && speech.notice && t(`speech.errors.${speech.notice}`));
  const enter = () => {
    if (turn?.offer) return accept();
    if (error) return retry();
    if (turn?.confirm) return setTurn({ ...turn, confirm: false });
    speech.stop(true);
  };
  useLayoutEffect(() => {
    if (!enabled) return;
    return bindVoice({
      start,
      press: (key) => {
        if (!turn) return;
        const at = document.activeElement;
        if (at && at !== document.body && !page.current?.contains(at)) return;
        if (key === "Escape") return close;
        if (key === "Enter") {
          if (at instanceof HTMLButtonElement && at.matches(".voice button:not([aria-pressed])"))
            return () => at.click();
          return enter;
        }
        if (key === "Tab" && listening && canChange) return toggle;
        if (turn.offer && key === "ArrowDown") return () => walk.current?.(1);
        if (turn.offer && key === "ArrowUp") return () => walk.current?.(-1);
      },
    });
  });
  useLayoutEffect(() => {
    if (!turn) return;
    window.addEventListener("pagehide", gone);
    return () => window.removeEventListener("pagehide", gone);
  });
  useLayoutEffect(() => () => running.current?.abort(), []);

  const preview = turn?.offer && (
    <Preview view={view} source={turn.source} offer={turn.offer} style={tpl?.style} walk={walk} />
  );
  const strip = enabled && (turn || (field && writable)) && (
    <Strip
      speech={speech}
      start={() => start()}
      mode={turn?.mode}
      canChange={canChange}
      toggle={toggle}
      busy={turn?.busy}
      order={turn?.confirm ? turn.words : undefined}
      warning={warning}
      offer={turn?.offer}
      error={error || undefined}
      enter={enter}
      close={close}
    />
  );
  return {
    say: enabled && writable && !past && !textless ? () => start(marked.current) : undefined,
    editor: { onEditor: setEditor, preview, wait },
    preview,
    strip,
  };
}
