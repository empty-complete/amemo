import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import { FileLink } from "../../ui/FileLink";
import { IconButton } from "../../ui/IconButton";

type Bridge = { core: { invoke: (op: string, args: Record<string, string>) => Promise<unknown> } };
function desktop(): Bridge | undefined {
  return (window as unknown as { __TAURI__?: Bridge }).__TAURI__;
}

export function EditionLinks({ id, version, name }: { id: string; version: number; name?: string | null }) {
  const { t } = useTranslation();
  const identity = useQuery(q.session());
  const open = useMutation({
    mutationFn: async () => {
      const ticket = data(
        await api.POST("/documents/{id}/open", { params: { path: { id } }, body: { version } }),
      );
      await desktop()?.core.invoke("open_document", ticket);
    },
  });
  // «Показать в папке»: путь знает только служба — приложение получает по билету файл, который она нашла
  const reveal = useMutation({
    mutationFn: async () => {
      const { ticket } = data(
        await api.POST("/documents/{id}/reveal", { params: { path: { id } }, body: { version } }),
      );
      await desktop()?.core.invoke("show_document", { ticket });
    },
  });
  const inApp = Boolean(desktop() && identity.data?.owner);
  return (
    <>
      {inApp ? (
        <>
          <button type="button" onClick={() => open.mutate()}>
            {t("source.open_file")}
          </button>
          <IconButton icon="folder" label={t("source.show_in_folder")} onPress={() => reveal.mutate()} />
        </>
      ) : (
        <FileLink href={contentUrl(id, version)} target="_blank" rel="noreferrer">
          {t("source.open_file")}
        </FileLink>
      )}
      <FileLink href={contentUrl(id, version)} download={name ?? true}>
        {t("documents.save")}
      </FileLink>
      {(open.error ?? reveal.error) && (
        <p role="alert">{errorText(open.error ?? reveal.error, t("chat.offline"))}</p>
      )}
    </>
  );
}
