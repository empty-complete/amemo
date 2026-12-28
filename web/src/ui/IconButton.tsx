// Кнопка-значок с подсказкой (спецификация макета: IconButton 32×32 и Tooltip). Подсказка — тот же текст, что
// и aria-label; всплывает при наведении и при фокусе с клавиатуры, под кнопкой.
import { type ReactNode, type Ref, useEffect, useState } from "react";
import { Button, type ButtonProps, Tooltip, type TooltipProps, TooltipTrigger } from "react-aria-components";
import { flushSync } from "react-dom";
import { Icon, type IconName } from "./icons";
import "./ui.css";

export function IconButton({
  icon,
  label,
  className,
  placement = "bottom",
  tipOnFocus,
  children,
  ...rest
}: {
  icon: IconName;
  /** Имя кнопки для чтеца и текст подсказки. */
  label: string;
  className?: string;
  placement?: TooltipProps["placement"];
  /** The tooltip only on keyboard focus, never on hover: for buttons beside a field whose Escape must reach it (an
   * open tooltip takes the first Escape for itself). */
  tipOnFocus?: boolean;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
} & Omit<ButtonProps, "className" | "children" | "aria-label">) {
  return (
    <Tip text={label} placement={placement} onFocusOnly={tipOnFocus}>
      <Button {...rest} aria-label={label} className={className ? `iconbtn ${className}` : "iconbtn"}>
        <Icon name={icon} />
        {children}
      </Button>
    </Tip>
  );
}

/** A key ends the hint and goes on: the library keeps the Esc that closes one to itself, and a window under a resting
 * pointer, or the text in writing, would need a second one. */
export function useHintState() {
  const [isOpen, onOpenChange] = useState(false);
  useEffect(() => {
    if (!isOpen) return;
    const off = () => flushSync(() => onOpenChange(false));
    window.addEventListener("keydown", off, true);
    return () => window.removeEventListener("keydown", off, true);
  }, [isOpen]);
  return { isOpen, onOpenChange };
}

/** Подсказка над любым элементом React Aria (кнопка, переключатель): тёмная плашка, текст в одну строку. */
export function Tip({
  text,
  placement = "bottom",
  isDisabled,
  onFocusOnly,
  children,
}: {
  text: string;
  placement?: TooltipProps["placement"];
  isDisabled?: boolean;
  onFocusOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <TooltipTrigger
      {...useHintState()}
      delay={400}
      closeDelay={0}
      isDisabled={isDisabled}
      trigger={onFocusOnly ? "focus" : undefined}
    >
      {children}
      <Tooltip className="icontip" placement={placement} offset={6} containerPadding={8}>
        {text}
      </Tooltip>
    </TooltipTrigger>
  );
}
