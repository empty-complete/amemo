import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import type { CaptureFile } from "./captureFileStore";
import { pdfSource } from "./captureSubmission";
import "./captureFiles.css";

export function AddFiles({ disabled, onAdd }: { disabled: boolean; onAdd: (files: File[]) => void }) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="capture-add"
        title={t("captureFiles.add")}
        aria-label={t("captureFiles.add")}
        disabled={disabled}
        onClick={() => picker.current?.click()}
      >
        <Icon name="plus" />
      </button>
      <input
        type="file"
        multiple
        hidden
        disabled={disabled}
        ref={picker}
        aria-label={t("captureFiles.add")}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (files.length) onAdd(files);
        }}
      />
    </>
  );
}

export function CaptureFiles({
  files,
  disabled,
  privateDraft,
  onEdit,
  onRemove,
}: {
  files: CaptureFile[];
  disabled: boolean;
  privateDraft: boolean;
  onEdit: (id: string, patch: Partial<Pick<CaptureFile, "role" | "page" | "quote">>) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (!files.length) return null;
  return (
    <>
      <ul className="capture-files">
        {files.map((file) => (
          <li key={file.id}>
            <div className="capture-file-row">
              <Icon name="file" />
              <span className="capture-file-name" title={file.name}>
                {file.name}
              </span>
              <select
                aria-label={t("captureFiles.role", { name: file.name })}
                disabled={disabled}
                value={file.role}
                onChange={(e) =>
                  onEdit(file.id, { role: e.target.value === "source" ? "source" : "attachment" })
                }
              >
                <option value="attachment">{t("captureFiles.attachment")}</option>
                <option value="source">{t("captureFiles.source")}</option>
              </select>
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
                    type="text"
                    disabled={disabled}
                    required={pdfSource(file)}
                    placeholder={t(pdfSource(file) ? "captureFiles.pdfQuote" : "captureFiles.optionalQuote")}
                    value={file.quote ?? ""}
                    onChange={(e) => onEdit(file.id, { quote: e.target.value })}
                  />
                </label>
              </div>
            )}
          </li>
        ))}
      </ul>
      {privateDraft && <p className="muted">{t("captureFiles.private")}</p>}
    </>
  );
}
