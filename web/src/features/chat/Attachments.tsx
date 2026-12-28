import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileLink } from "../../ui/FileLink";
import { formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import type { Chip, Receipt } from "./files";
import "./attachments.css";
import "./file-i18n/FileTexts";

function Picture({ file, name }: { file: File; name: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <img src={url} alt={name} />;
}

function fileType(file: Chip) {
  if (file.kind === "image") return "IMG";
  if (file.type === "application/pdf") return "PDF";
  if (file.type === "text/plain") return "TXT";
  const ext = file.name?.split(".").at(-1);
  return ext && /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toUpperCase() : "";
}

export function Attachments({
  files,
  remove,
  uploading,
}: {
  files?: Chip[];
  remove?: (id: string) => void;
  uploading?: number;
}) {
  const { t, i18n } = useTranslation();
  if (!files?.length) return null;
  return (
    <ul className="chat-files">
      {files.map((file, index) => {
        const image = file.kind === "image";
        const name = file.pasted || !file.name ? t("chat.file.picture") : file.name;
        const label = name.replace(/(?!^)\.[^.]+$/, "");
        const short = label.length > 23 ? `${label.slice(0, 12)}…${label.slice(-9)}` : label;
        const hint = file.missing
          ? t("chat.file.file_gone")
          : [name, formatSize(file.size, i18n.language)].filter(Boolean).join(" · ");
        const content = (
          <>
            <span className="chat-file__type">{fileType(file)}</span>
            <bdi>{short}</bdi>
          </>
        );
        return (
          <li
            className="chat-file"
            key={file.id}
            data-tip={hint}
            data-error={file.problem || undefined}
            data-missing={file.missing || undefined}
            aria-busy={file.checking || uploading === index || undefined}
          >
            {image && !file.blob ? (
              <span className="muted">{t("chat.file.picture")}</span>
            ) : image && file.blob && !file.problem ? (
              <Picture file={file.blob} name={name} />
            ) : file.blob || file.missing ? (
              content
            ) : (
              <FileLink href={`/api/v1/chat/files/${file.id}`} target="_blank" rel="noreferrer">
                {content}
              </FileLink>
            )}
            {file.problem && (
              <span role="alert">{t(`chat.file.${file.problem}`, { size: image ? 5 : 20 })}</span>
            )}
            {remove && (
              <button
                type="button"
                aria-label={t("captureFiles.remove", { name })}
                onClick={() => remove(file.id)}
              >
                <Icon name="cross" size={12} />
              </button>
            )}
            {uploading === index && <progress aria-label={name} />}
          </li>
        );
      })}
    </ul>
  );
}

export function PagesRead({ files }: { files?: Receipt[] }) {
  const { t } = useTranslation();
  const read = files?.reduce((n, file) => n + (file.read ?? 0), 0) ?? 0;
  const total = files?.reduce((n, file) => n + (file.total ?? 0), 0) ?? 0;
  return read < total ? <p className="muted">{t("dialogue.pages_read", { read, total })}</p> : null;
}
