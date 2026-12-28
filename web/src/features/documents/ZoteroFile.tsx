// The file of a card read from Zotero that amemo has not opened yet (literature 9.3, 9.4): a line of the page with the
// state «В Zotero». «Открыть» reads the files of this card only (POST /zotero/read-file: the step of «Прочитать
// файлы») and opens the first one; then the card has the usual line of a file. While the item lies in Zotero's trash,
// the last moment its file is whole, «Хранить копию» stands beside the line: it reads the file and keeps it.
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl } from "../../api/queries";
import { desktop } from "../../ui/desktop";
import { FileState } from "../source/FileState";
import { ZoteroLink, type ZoteroPlace } from "../zotero/ZoteroLink";
import { AnotherFile } from "./card/AnotherFile";
import "../zotero/i18n/load";
import "./i18n/load";
import "./documents.css";

export function ZoteroFile({
  card,
  place,
  may,
  onRead,
}: {
  /** The id of the card. */
  card: string;
  place: ZoteroPlace | null;
  /** The person may change the card here. */
  may: boolean;
  /** The press ended: the card is asked again. */
  onRead: () => void;
}) {
  const { t } = useTranslation();
  const read = useMutation({
    mutationFn: async ({ keep, tab }: { keep: boolean; tab: Window | null }) => {
      try {
        const file = data(await api.POST("/zotero/read-file", { body: { card } }));
        if (keep) {
          data(
            await api.POST("/objects/{id}/versions/{n}/copy", {
              params: { path: { id: file.object, n: file.version } },
            }),
          );
          return;
        }
        const app = desktop();
        if (app) {
          const ticket = data(
            await api.POST("/documents/{id}/open", {
              params: { path: { id: file.object } },
              body: { version: file.version },
            }),
          );
          await app.core.invoke("open_document", ticket);
        } else if (tab) tab.location.href = contentUrl(file.object, file.version);
      } catch (e) {
        tab?.close();
        throw e;
      }
    },
    onSettled: onRead,
  });
  const { error, isPending } = read;
  return (
    <>
      <p className="rec__from card-line">
        {/* the state and the link say the same word: one link, in the place of the state */}
        {place ? <ZoteroLink place={place} /> : <FileState state="in_zotero" />}
        {place?.trash && <span className="muted">{t("zotero.trash")}</span>}
        {may && (
          <button
            type="button"
            className="smallbtn"
            disabled={isPending}
            onClick={() => read.mutate({ keep: false, tab: desktop() ? null : window.open("", "_blank") })}
          >
            {t("docs.file.do.open")}
          </button>
        )}
        {may && place?.trash && (
          <button
            type="button"
            className="smallbtn"
            disabled={isPending}
            onClick={() => read.mutate({ keep: true, tab: null })}
          >
            {t("docs.file.do.keep")}
          </button>
        )}
        {/* a file that Zotero does not give any more leaves the card with another way to get one */}
        {may && error && <AnotherFile card={card} line />}
      </p>
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
    </>
  );
}
