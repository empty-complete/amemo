// Поле вопроса: одна строка, растёт до шести. После диктовки и набора вопрос остаётся в том же черновике.
import { type Ref, useImperativeHandle, useRef } from "react";
import { useTranslation } from "react-i18next";
import { FieldRow } from "../field/FieldRow";
import { sends, useEnterKey } from "../field/keys";
import { useFieldSpeech } from "../field/useFieldSpeech";
import { useAutoGrow } from "../write/useAutoGrow";

export type ComposerHandle = { focus: () => void };

export function Composer({
  value,
  resumeKey,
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
  const ready = canSend && !sending && !!value.trim() && value.length <= 4000;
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
      <textarea
        ref={field}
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
      <FieldRow speech={speech} label={t("chat.send")} ready={ready} sending={sending} />
    </form>
  );
}
