// The app's file button in place of <input type="file">, whose button the browser names in its own language
// («Choose File»). React Aria FileTrigger: our button, our words; the chosen file's name beside it.
import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { FileTrigger } from "react-aria-components";
import { Icon } from "./icons";
import "./ui.css";

export function FileButton({
  children,
  accept,
  multiple,
  disabled,
  chosen,
  onFiles,
  variant = "outline",
}: {
  /** The words on the button («Выбрать файл»). */
  children: ReactNode;
  /** File types, as the accept attribute: [".zip", ".md"]. */
  accept?: string[];
  multiple?: boolean;
  disabled?: boolean;
  /** The name of the file already chosen, shown beside the button. */
  chosen?: string | null;
  onFiles: (files: File[]) => void;
  variant?: "outline" | "secondary" | "primary";
}) {
  return (
    <span className="uifile">
      <FileTrigger
        acceptedFileTypes={accept}
        allowsMultiple={multiple}
        onSelect={(list) => {
          if (list?.length) onFiles([...list]);
        }}
      >
        <Button size="sm" variant={variant} isDisabled={disabled}>
          <Icon name="upload" size={14} />
          {children}
        </Button>
      </FileTrigger>
      {chosen && <span className="uifile__name">{chosen}</span>}
    </span>
  );
}
