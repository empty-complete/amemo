// Поле вопроса: одна строка, растёт до шести. После диктовки и набора вопрос остаётся в том же черновике.
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FieldRow } from "../field/FieldRow";
import { pastedFiles, sends, useEnterKey } from "../field/keys";
import { useFieldSpeech } from "../field/useFieldSpeech";
import { AddFiles } from "../write/CaptureFiles";
import { useAutoGrow } from "../write/useAutoGrow";
import { Attachments } from "./Attachments";
import type { ChatFiles, Chip } from "./files";

export type ComposerHandle = { focus: () => void };

export function Composer({
  value,
  resumeKey,
  files,
  chips,
  onChange,
  onSend,
  onCaret,
  onPick,
  canSend,
  sending,
  ref,
}: {
  value: string;
  resumeKey: string;
  files?: ChatFiles;
  chips?: Chip[];
  onChange: (text: string) => void;
  onSend: () => void;
  onCaret: (offset: number) => void;
  onPick?: () => void;
  canSend: boolean;
  sending: boolean;
  ref?: Ref<ComposerHandle>;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);
  useAutoGrow(field, value, 1, 6);
  const enterKeyHint = useEnterKey();
  const blocked = chips?.some((chip) => chip.problem || chip.checking);
  const ready = canSend && !blocked && !sending && !!value.trim() && value.length <= 4000;
  const [drop, setDrop] = useState(false);
  const add = files?.add;
  useEffect(() => {
    const panel = field.current?.closest<HTMLElement>(".agent-chat");
    if (!panel || !add) return;
    function over(e: globalThis.DragEvent) {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (!sending) setDrop(true);
    }
    function leave(e: globalThis.DragEvent) {
      if (!(e.relatedTarget instanceof Node && panel?.contains(e.relatedTarget))) setDrop(false);
    }
    function take(e: globalThis.DragEvent) {
      setDrop(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (!sending) add?.(Array.from(e.dataTransfer.files));
    }
    panel.addEventListener("dragover", over);
    panel.addEventListener("dragleave", leave);
    panel.addEventListener("drop", take);
    return () => {
      panel.removeEventListener("dragover", over);
      panel.removeEventListener("dragleave", leave);
      panel.removeEventListener("drop", take);
    };
  }, [add, sending]);
  const speech = useFieldSpeech(field, value, onChange, () => ready && onSend(), resumeKey);
  return (
    <form
      className="field-card chat-compose"
      onSubmit={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        const typing = e.target === field.current;
        if (e.key === "Escape") {
          if (typing && onPick) onCaret(0);
          else if (!speech.escape()) return;
        } else if (typing && e.key === "Enter" && !e.shiftKey && onPick) {
          if (!e.repeat) onPick();
        } else if (typing && sends(e.nativeEvent, enterKeyHint)) {
          if (!e.repeat) speech.send();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {drop && <span className="chat-drop">{t("chat.file.drop")}</span>}
      <Attachments files={chips} remove={files?.remove} />
      <textarea
        ref={field}
        onPaste={(e) => {
          const pasted = pastedFiles(e.clipboardData);
          if (!add || !pasted.length) return;
          e.preventDefault();
          if (!sending) add(pasted, true);
        }}
        rows={1}
        aria-label={t("chat.question")}
        placeholder={t("chat.question")}
        value={value}
        readOnly={sending || speech.phase === "transcribing"}
        enterKeyHint={enterKeyHint}
        onChange={(e) => {
          onChange(e.target.value);
          onCaret(e.target.selectionStart);
        }}
        onSelect={(e) => onCaret(e.currentTarget.selectionStart)}
      />
      {value.length > 4000 && <p role="alert">{t("chat.tooLong")}</p>}
      <FieldRow
        add={add && <AddFiles label={t("chat.file.attach")} disabled={sending} onAdd={add} />}
        speech={speech}
        label={t("chat.send")}
        ready={ready}
        sending={sending}
      />
    </form>
  );
}
