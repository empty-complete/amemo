// The file of a card read from Zotero that amemo has not opened yet (literature 9.3, 9.4): the block «Файл» with the
// state «В Zotero». «Открыть» reads the files of this card only (POST /zotero/read-file: the step of «Прочитать
// файлы») and opens the first one; then the card has the usual block «Файл». While the item lies in Zotero's trash,
// the last moment its file is whole, «Хранить копию» stands beside the line: it reads the file and keeps it.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl } from "../../api/queries";
import { desktop } from "../../ui/desktop";
import { Icon } from "../../ui/icons";
import { FileState } from "../source/FileState";
import { ZoteroLink, type ZoteroPlace } from "../zotero/ZoteroLink";
import { AnotherFile } from "./card/AnotherFile";
import "../zotero/i18n/load";
import "./i18n/load";
import "./documents.css";

export function ZoteroFile({
  card,
  place,
  owner,
  link,
  onRead,
}: {
  /** The id of the card. */
  card: string;
  place: ZoteroPlace | null;
  owner: boolean;
  /** The DOI or address of the work. */
  link: string | null;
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
  return (
    <section className="widget file-block" aria-label={t("docs.file.title")}>
      <h2>{t("docs.file.title")}</h2>
      <p className="file-block__info">
        {/* the state and the link say the same word: one link, in the place of the state */}
        {place ? (
          <ZoteroLink place={place} className="file-state file-state-in_zotero" />
        ) : (
          <FileState state="in_zotero" />
        )}
      </p>
      {owner && (
        <div className="file-block__do">
          <Button
            size="sm"
            variant="secondary"
            isDisabled={read.isPending}
            onPress={() => read.mutate({ keep: false, tab: desktop() ? null : window.open("", "_blank") })}
          >
            {t("docs.file.do.open")}
          </Button>
          {/* a file that Zotero no longer gives leaves the card with another way to get one */}
          <AnotherFile card={card} />
        </div>
      )}
      {link && (
        <a className="file-block__link" href={link} target="_blank" rel="noreferrer noopener">
          {link}
        </a>
      )}
      {place?.trash && (
        <p className="file-block__trash">
          {t("zotero.trash")}
          {owner && (
            <Button
              size="sm"
              variant="ghost"
              isDisabled={read.isPending}
              onPress={() => read.mutate({ keep: true, tab: null })}
            >
              <Icon name="archive" />
              {t("docs.file.do.keep")}
            </Button>
          )}
        </p>
      )}
      {read.error && <p role="alert">{errorText(read.error, t("chat.offline"))}</p>}
    </section>
  );
}
