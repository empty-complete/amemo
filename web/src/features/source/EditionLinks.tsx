import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import { desktop } from "../../ui/desktop";
import { FileLink } from "../../ui/FileLink";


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
  return (
    <>
      {desktop() && identity.data?.owner ? (
        <button type="button" onClick={() => open.mutate()}>
          {t("source.open_file")}
        </button>
      ) : (
        <FileLink href={contentUrl(id, version)} target="_blank" rel="noreferrer">
          {t("source.open_file")}
        </FileLink>
      )}
      <FileLink href={contentUrl(id, version)} download={name ?? true}>
        {t("documents.save")}
      </FileLink>
      {open.error && <p role="alert">{errorText(open.error, t("chat.offline"))}</p>}
    </>
  );
}
