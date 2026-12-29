// «Ещё файл» for a card without a file, and beside «Это другой файл.» of «Указать» (literature 6.5, 6.10). The file
// comes as by «Добавить» (POST /documents/add: a ticket of the native dialog in the app, the bytes in a browser) and
// then joins the card (POST /documents/{card}/files). Nothing is copied.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText, LocalError } from "../../../api/errors";
import { FileButton } from "../../../ui/FileButton";
import { Icon } from "../../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../../ui/pickFiles";
import { landOwnSaves } from "../../write/afterOwnSaves";
import { addBytes } from "../addBytes";
import { QuotesFound } from "../QuotesFound";
import "../i18n/load";

type Chosen = { ticket: string } | { paths: string[] };

export function AnotherFile({
  card,
  known,
  line = false,
}: {
  card: string;
  known?: Chosen;
  /** In a line of the page: «Выбрать», a word without a frame. */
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
      return data(await api.POST("/documents/{id}/files", { params: { path: { id: card } }, body }));
    },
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
  if (add.data?.quotes) return <QuotesFound quotes={add.data.quotes} />;
  if (add.data) return <p role="status">{t("docs.added", { count: add.data.added ? 1 : 0 })}</p>;
  return (
    <>
      {known && <p role="alert">{t("docs.file.other")}</p>}
      {line ? (
        inDesktop() ? (
          <button
            type="button"
            className="smallbtn"
            onClick={() => void press()}
            disabled={add.isPending || oldApp}
          >
            {t("docs.do.choose")}
          </button>
        ) : (
          <FileButton
            plain="smallbtn"
            onFiles={([file]) => file && add.mutate(file)}
            disabled={add.isPending}
          >
            {t("docs.do.choose")}
          </FileButton>
        )
      ) : given || inDesktop() ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void press()}
          isDisabled={add.isPending || oldApp}
        >
          <Icon name="plus" />
          {t("docs.file.do.another_file")}
        </Button>
      ) : (
        <FileButton
          variant="secondary"
          onFiles={([file]) => file && add.mutate(file)}
          disabled={add.isPending}
        >
          {t("docs.file.do.another_file")}
        </FileButton>
      )}
      {oldApp && <p role="status">{t("docs.old_app")}</p>}
      {add.error && <p role="alert">{errorText(add.error, t("chat.offline"))}</p>}
    </>
  );
}
