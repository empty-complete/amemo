// Поле вопроса: растёт с текстом до предела и дальше прокручивается, без ручки размера. Enter отправляет,
// Shift+Enter — новая строка; во время ответа поле не блокируется (фокус остаётся), отправка — нет.
import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";

const MAX_HEIGHT = 160;

export type ComposerHandle = { focus: () => void };

export function Composer({
  value,
  onChange,
  onSend,
  onCaret,
  canSend,
  ref,
}: {
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onCaret?: (offset: number) => void;
  /** можно ли отправить сейчас: агент доступен и не отвечает */
  canSend: boolean;
  ref?: Ref<ComposerHandle>;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);
  // высота по тексту: пересчёт при каждом изменении значения
  // biome-ignore lint/correctness/useExhaustiveDependencies: value — повод пересчитать высоту, не вход эффекта
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [value]);
  const ready = canSend && value.trim() !== "";
  return (
    <form
      className="chat-compose"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSend();
      }}
    >
      <textarea
        ref={field}
        rows={1}
        aria-label={t("chat.question")}
        placeholder={t("chat.question")}
        value={value}
        maxLength={4000}
        onChange={(e) => {
          onChange(e.target.value);
          onCaret?.(e.target.selectionStart);
        }}
        onSelect={(e) => onCaret?.(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.nativeEvent.keyCode !== 229
          ) {
            e.preventDefault();
            if (ready) onSend();
          }
        }}
      />
      <IconButton
        icon="sendUp"
        label={t("chat.send")}
        type="submit"
        isDisabled={!ready}
        placement="top"
      />
    </form>
  );
}
