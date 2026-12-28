// The app's file button in place of <input type="file">, whose button the browser names in its own language
// («Choose File»). Our button, our words; a hidden file input under it keeps the name (label) for tests and
// readers; the chosen file's name stands beside the button.
import { Button } from "@heroui/react";
import { type ReactNode, useRef } from "react";
import { Icon } from "./icons";
import "./ui.css";

export function FileButton({
  children,
  label,
  accept,
  multiple,
  disabled,
  chosen,
  onFiles,
  variant = "outline",
  plain,
}: {
  /** The words on the button («Выбрать файл»). */
  children: ReactNode;
  /** The name of the hidden file input, when it differs from the words on the button. */
  label?: string;
  /** File types, as the accept attribute: [".zip", ".md"]. */
  accept?: string[];
  multiple?: boolean;
  disabled?: boolean;
  /** The name of the file already chosen, shown beside the button. */
  chosen?: string | null;
  onFiles: (files: File[]) => void;
  variant?: "outline" | "secondary" | "primary";
  /** Inside a line of text: the class of its button, which has no frame. */
  plain?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className="uifile">
      {plain ? (
        <button type="button" className={plain} disabled={disabled} onClick={() => input.current?.click()}>
          {children}
        </button>
      ) : (
        <Button size="sm" variant={variant} isDisabled={disabled} onPress={() => input.current?.click()}>
          <Icon name="upload" size={14} />
          {children}
        </Button>
      )}
      <input
        ref={input}
        type="file"
        hidden
        tabIndex={-1}
        aria-label={label ?? (typeof children === "string" ? children : undefined)}
        accept={accept?.join(",")}
        multiple={multiple}
        disabled={disabled}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          // the same file may be chosen again after «Другой файл»
          e.currentTarget.value = "";
          if (files.length) onFiles(files);
        }}
      />
      {chosen && (
        <span className="uifile__name" data-tip="">
          {chosen}
        </span>
      )}
    </span>
  );
}
