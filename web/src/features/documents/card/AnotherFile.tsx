// «Ещё файл» for a card without a file, and beside «Это другой файл» of «Указать» (literature 6.5, 6.10).
// The file comes through POST /documents/add by ticket, path or bytes, then joins the card through
// POST /documents/{card}/files. Nothing is copied.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText, LocalError } from "../../../api/errors";
import type { operations } from "../../../api/schema";
import { FileButton } from "../../../ui/FileButton";
import { Icon } from "../../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../../ui/pickFiles";
import { landOwnSaves } from "../../write/afterOwnSaves";
import { addBytes } from "../addBytes";
import { QuotesFound } from "../QuotesFound";
import "../i18n/load";
import "../documents.css";

type Chosen = { ticket: string } | { paths: string[] };
type Joined = operations["documentFile"]["responses"][200]["content"]["application/json"];
export type Attachment = Joined & { name: string };

// Only the name can be cut. Leave the closing quote and the counts outside its box.
const SLOT = "\n";

export function AttachmentResult({ result }: { result: Attachment }) {
  const { t } = useTranslation();
  if (result.added) {
    const text = result.quotes
      ? t("docs.find.added_quotes", { file: SLOT, ...result.quotes })
      : t("docs.find.added", { file: SLOT });
    const [before, after] = text.split(SLOT);
    return (
      <span className="file-block__added" role="status">
        <Icon name="file" size={14} />
        {before}
        <bdi data-tip="">{result.name}</bdi>
        {after}
      </span>
    );
  }
  if (result.quotes) return <QuotesFound quotes={result.quotes} />;
  return <p role="status">{t("docs.added", { count: 0 })}</p>;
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
      return { ...joined, name: file.name };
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
