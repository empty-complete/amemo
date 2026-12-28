// A window one types in. Closed with words that are not saved it stays and says what would be lost: [Назад] keeps
// them, [Закрыть] lets them go.
import { Button } from "@heroui/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Window, WindowFoot } from "../../ui/Window";
import "../write/write.css";
import "./catalyst.css";

export function Typed({
  title,
  lost,
  busy,
  onClose,
  children,
  foot,
}: {
  title: string;
  /** What closing would throw away, in words; nothing — the window closes at once. */
  lost?: string | false;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  /** The buttons; close — the way of ×, with the question. */
  foot: (close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [asked, setAsked] = useState(false);
  const asks = asked && !!lost;
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asks) stay.current?.focus();
  }, [asks]);
  const close = () => (lost ? setAsked(!asks) : onClose());
  return (
    <Window title={title} busy={busy} onOpenChange={(open) => !open && close()}>
      <div className="catalyst__form">{children}</div>
      <WindowFoot>
        {asks ? (
          <>
            <span className="catalyst__lost" role="alert">
              {lost}
            </span>
            <Button ref={stay} size="sm" variant="outline" onPress={() => setAsked(false)}>
              {t("nav.back")}
            </Button>
            <Button size="sm" variant="outline" onPress={onClose}>
              {t("window.close")}
            </Button>
          </>
        ) : (
          foot(close)
        )}
      </WindowFoot>
    </Window>
  );
}

/** A text of several lines under its name. */
export function Lines({
  id,
  label,
  hidden,
  value,
  max,
  placeholder,
  invalid,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  /** the title of the window says it already: the name is only for a reader */
  hidden?: boolean;
  value: string;
  max: number;
  placeholder?: string;
  invalid?: boolean;
  onChange: (value: string) => void;
  onBlur?: () => void;
}) {
  return (
    <div className="catalyst__task">
      <label htmlFor={id} className={hidden ? "sr-only" : undefined}>
        {label}
      </label>
      <textarea
        id={id}
        className="fld"
        rows={5}
        value={value}
        maxLength={max}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
    </div>
  );
}
