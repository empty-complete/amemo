import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileLink } from "../../ui/FileLink";
import { Icon } from "../../ui/icons";
import { RowsMove } from "../../ui/motion/RowsMove";
import type { Chip } from "../chat/files";

function Picture({ file, name, className }: { file: File; name: string; className: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return <img className={className} src={url} alt={name} />;
}

function kindOf(file: Chip) {
  if (file.kind === "image") return "IMG";
  if (file.type === "application/pdf") return "PDF";
  if (file.type === "text/plain") return "TXT";
  const end = file.name?.split(".").at(-1);
  return end && /^[a-z0-9]{1,5}$/i.test(end) ? end.toUpperCase() : "";
}

const useName = () => {
  const { t } = useTranslation();
  return (file: Chip) => (file.pasted || !file.name ? t("chat.file.picture") : file.name);
};

/** The files that wait in the field, one under another. One that cannot go says why and stays behind. */
export function FieldFiles({ files, remove }: { files: readonly Chip[]; remove: (id: string) => void }) {
  const { t } = useTranslation();
  const nameOf = useName();
  const list = useRef<HTMLUListElement>(null);
  if (!files.length) return null;
  return (
    <ul ref={list} className="tfiles">
      <RowsMove list={list} order={files.map((file) => file.id).join(" ")} />
      {files.map((file) => {
        const name = nameOf(file);
        const image = file.kind === "image";
        const why = file.problem && t(`chat.file.${file.problem}`, { size: image ? 5 : 20 });
        return (
          <li
            key={file.id}
            className="tfile"
            data-bad={!!file.problem || undefined}
            aria-busy={file.checking || undefined}
          >
            {image && file.blob ? (
              <Picture className="tfile__pic" file={file.blob} name="" />
            ) : (
              <span className="tfile__kind">{kindOf(file)}</span>
            )}
            <span className="tfile__words">
              <bdi data-tip="">{name}</bdi>
              {why && <small role="alert">{why}</small>}
            </span>
            <button type="button" aria-label={t("talk.remove", { name })} onClick={() => remove(file.id)}>
              <Icon name="close" size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The files a question went with. A picture is kept by nobody: it is seen while this window lives. */
export function SentFiles({ files }: { files: readonly Chip[] }) {
  const { t } = useTranslation();
  const nameOf = useName();
  const lost = (file: Chip) => file.missing || (file.kind === "image" && !file.blob);
  const kept = files.filter((file) => !lost(file));
  const gone = files.filter(lost);
  const pictures = kept.filter((file) => file.kind === "image");
  const texts = kept.filter((file) => file.kind !== "image");
  return (
    <>
      {pictures.map(
        (file) =>
          file.blob && <Picture key={file.id} className="tbub__pic" file={file.blob} name={nameOf(file)} />,
      )}
      {texts.length > 0 && (
        <ul className="tbub__files">
          {texts.map((file) => {
            const words = (
              <>
                <span className="tfile__kind">{kindOf(file)}</span>
                <bdi>{nameOf(file)}</bdi>
              </>
            );
            return (
              <li key={file.id} className="tfile">
                {file.blob ? (
                  words
                ) : (
                  <FileLink href={`/api/v1/chat/files/${file.id}`} target="_blank" rel="noreferrer">
                    {words}
                  </FileLink>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {gone.map((file) => (
        <p key={file.id} className="tbub__lost">
          {file.kind === "image" ? t("talk.lost_picture") : t("chat.file.file_gone")}
        </p>
      ))}
    </>
  );
}
