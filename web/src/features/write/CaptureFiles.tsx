import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { MovingRows } from "../../ui/motion/RowsMove";
import { Select } from "../../ui/Select";
import type { CaptureFile } from "./captureFileStore";
import { pdfSource } from "./captureSubmission";
import "./captureFiles.css";

export function AddFiles({
  disabled,
  onAdd,
  label,
}: {
  disabled: boolean;
  onAdd: (files: File[]) => void;
  label?: string;
}) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton
        className="capture-add"
        icon="plus"
        label={label ?? t("captureFiles.add")}
        placement="top"
        isDisabled={disabled}
        onPress={() => picker.current?.click()}
      />
      <input
        type="file"
        multiple
        hidden
        disabled={disabled}
        ref={picker}
        aria-label={label ?? t("captureFiles.add")}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (files.length) onAdd(files);
        }}
      />
    </>
  );
}

type FileEdit = { [K in "role" | "page" | "quote"]?: CaptureFile[K] };

export function CaptureFiles({
  files,
  disabled,
  onEdit,
  onRemove,
}: {
  files: CaptureFile[];
  disabled: boolean;
  onEdit: (id: string, patch: FileEdit) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (!files.length) return null;
  return (
    <MovingRows className="capture-files" order={files.map((file) => file.id).join(" ")}>
      {files.map((file) => (
        <li key={file.id}>
          <div className="capture-file-row">
            <Icon name="file" />
            <span className="capture-file-name" data-tip="">
              {file.name}
            </span>
            <Select
              label={t("captureFiles.role", { name: file.name })}
              disabled={disabled}
              value={file.role}
              onChange={(v) => onEdit(file.id, { role: v === "source" ? "source" : "attachment" })}
            >
              <option value="attachment">{t("captureFiles.attachment")}</option>
              <option value="source">{t("captureFiles.source")}</option>
            </Select>
            <button
              type="button"
              disabled={disabled}
              aria-label={t("captureFiles.remove", { name: file.name })}
              onClick={() => onRemove(file.id)}
            >
              <Icon name="cross" />
            </button>
          </div>
          {file.role === "source" && (
            <div className="capture-source-fields">
              {pdfSource(file) && (
                <label>
                  {t("captureFiles.page")}
                  <input
                    className="fld"
                    type="number"
                    min="1"
                    step="1"
                    required
                    disabled={disabled}
                    value={file.page ?? "1"}
                    onChange={(e) => onEdit(file.id, { page: e.target.value })}
                  />
                </label>
              )}
              <label>
                {t("captureFiles.quote")}
                <input
                  className="fld"
                  type="text"
                  disabled={disabled}
                  placeholder={t(pdfSource(file) ? "captureFiles.pdfQuote" : "captureFiles.optionalQuote")}
                  value={file.quote ?? ""}
                  onChange={(e) => onEdit(file.id, { quote: e.target.value })}
                />
              </label>
            </div>
          )}
        </li>
      ))}
    </MovingRows>
  );
}
