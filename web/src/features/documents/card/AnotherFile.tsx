// «Ещё файл» for a card without a file, and beside «Это другой файл» of «Указать» (literature 6.5, 6.10).
// The file comes through POST /documents/add by ticket, path or bytes, then joins the card through
// POST /documents/{card}/files. Nothing is copied.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText, LocalError } from "../../../api/errors";
import { q } from "../../../api/queries";
import type { operations } from "../../../api/schema";
import { FileButton } from "../../../ui/FileButton";
import { Icon } from "../../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../../ui/pickFiles";
import { landOwnSaves } from "../../write/afterOwnSaves";
import { addBytes } from "../addBytes";
import "../i18n/load";
import "../documents.css";

type Chosen = { ticket: string } | { paths: string[] };
type Joined = operations["documentFile"]["responses"][200]["content"]["application/json"];
export type Attachment = Joined & { card: string; object: string; version: number; name: string };

// Only the name can be cut. Leave the closing quote and the counts outside its box.
const SLOT = "\n";
const basename = (value?: string) => value?.split(/[\\/]/).at(-1)?.normalize();
const objectId = (value: string) => value.replace(/^obj:/, "");

function NamedFile({ text, name, icon }: { text: string; name: string; icon?: boolean }) {
  const [before, after] = text.split(SLOT);
  return (
    <span className="file-block__named">
      {icon && <Icon name="file" size={14} />}
      {before}
      <bdi data-tip="">{name}</bdi>
      {after}
    </span>
  );
}

export function AttachmentResult({ result, missing }: { result: Attachment; missing?: string }) {
  const { t } = useTranslation();
  // An object with several cards has no active record query. Follow the card we actually wrote, even then.
  const record = useQuery({ ...q.record(`atm:${result.card}`), enabled: !!missing, retry: false });
  const selected = objectId(result.object);
  const own = record.isSuccess
    ? record.data.sources.filter((s) => !s.quote && objectId(s.object) === selected)
    : [];
  // An existing attachment is recognized by object. The record may still name an earlier version.
  const exact = own.filter((s) => s.object_version === result.version);
  const matches = result.added || exact.length ? exact : own;
  const source = matches.length === 1 ? matches[0] : undefined;
  const title =
    source && "edition_label" in source && typeof source.edition_label === "string"
      ? source.edition_label
      : source?.object_name;
  const saved = basename(title);
  const chosen = basename(result.name) || t("docs.file.title");
  const other = missing && objectId(missing) !== selected;
  const different = source && source.object_version !== result.version;
  const text = different
    ? t(other ? "docs.find.other_version" : "docs.find.selected_version", {
        file: SLOT,
        version: result.version,
      })
    : result.added
      ? t(other ? "docs.find.other" : "docs.find.added", { file: SLOT })
      : t(other ? "docs.find.already_other" : "docs.find.already", { file: SLOT });
  const inCard = different
    ? t("docs.find.recorded_version", { file: SLOT, version: source.object_version })
    : t("docs.find.in_card", { file: SLOT });
  return (
    <span className="file-block__added" role="status">
      <span className="file-block__result">
        <NamedFile icon text={result.quotes ? `${text}.` : text} name={chosen} />
        {result.quotes && <span> {t("docs.find.quotes", { ...result.quotes })}</span>}
      </span>
      {saved && (different || saved !== chosen) && <NamedFile text={inCard} name={saved} />}
      {different && !saved && (
        <span>{t("docs.find.recorded_number", { version: source.object_version })}</span>
      )}
    </span>
  );
}

export function AnotherFile({
  card,
  known,
  onChoose,
  onAdded,
  line = false,
}: {
  card: string;
  known?: Chosen;
  onChoose?: () => void;
  onAdded?: (result: Attachment) => void;
  /** In a line of the page: «Выбрать». */
  line?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // the file «Указать» has just met joins at once; when that fails, the next press asks for a file again
  const [given, setGiven] = useState(known);
  const [oldApp, setOldApp] = useState(false);
  const add = useMutation({
    mutationFn: async (from: Chosen | File) => {
      const { added } =
        from instanceof File
          ? await addBytes(from, "picker")
          : data(await api.POST("/documents/add", { body: from }));
      const [file] = added;
      if (!file) throw new LocalError(t("error.code.not_readable"));
      const body = { object: file.id, version: file.version };
      await landOwnSaves(`atm:${card}`);
      const joined = data(await api.POST("/documents/{id}/files", { params: { path: { id: card } }, body }));
      // The open object is still the missing file, even after the card is read again.
      return { ...joined, card, ...body, name: file.name };
    },
    onSuccess: (result) => onAdded?.(result),
    onError: () => setGiven(undefined),
    // the card has a new revision, and the spare card of the file may have joined it
    onSettled: () => {
      for (const key of ["record", "object", "document-card", "documents", "card-records", "around"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const press = async () => {
    if (given) return add.mutate(given);
    try {
      const ticket = await pickFiles("file");
      if (ticket) add.mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  if (add.data) return <AttachmentResult result={add.data} />;
  const label = t(line ? "docs.do.choose" : "docs.file.do.another_file");
  const button =
    given || inDesktop() ? (
      <button
        type="button"
        className="smallbtn"
        onClick={() => void press()}
        disabled={add.isPending || oldApp}
      >
        {label}
      </button>
    ) : (
      <FileButton plain="smallbtn" onFiles={([file]) => file && add.mutate(file)} disabled={add.isPending}>
        {label}
      </FileButton>
    );
  return (
    <>
      {known && <span role="alert">{t("docs.file.other")}</span>}
      {onChoose && (
        <button type="button" className="smallbtn" disabled={add.isPending} onClick={onChoose}>
          {t("docs.file.choose")}
        </button>
      )}
      {button}
      {oldApp && <p role="status">{t("docs.old_app")}</p>}
      {add.error && <p role="alert">{errorText(add.error, t("chat.offline"))}</p>}
    </>
  );
}
