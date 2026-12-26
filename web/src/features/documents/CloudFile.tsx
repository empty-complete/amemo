// A file of a cloud crystal in the block «Файл» (lit-31, literature 10.7): who sent it («От: Анна»), «Открыть» that
// brings the bytes into the view cache (checked against the digest first; not a copy), «Забрать файл» for the sender
// and an administrator with the line «У участников могли остаться копии.» before the press, and «Автор забрал файл:
// N» with «Убрать» and «Оставить» for a member who keeps a copy. A copy of a member goes only by their own press.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl } from "../../api/queries";
import type { components } from "../../api/schema";
import { desktop } from "../../ui/desktop";
import { Icon } from "../../ui/icons";
import "./i18n/load";

type ObjectView = components["schemas"]["ObjectView"];

export function CloudFile({ o, owner }: { o: ObjectView; owner: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const cloud = o.cloud;
  const last = o.versions.at(-1);
  const fresh = () => {
    void client.invalidateQueries({ queryKey: ["object", o.id] });
    void client.invalidateQueries({ queryKey: ["documents"] });
  };
  const view = useMutation({
    mutationFn: async ({ n, tab }: { n: number; tab: Window | null }) => {
      try {
        data(await api.POST("/objects/{id}/versions/{n}/view", { params: { path: { id: o.id, n } } }));
      } catch (e) {
        tab?.close();
        throw e;
      }
      const app = desktop();
      if (app) {
        const ticket = data(
          await api.POST("/documents/{id}/open", { params: { path: { id: o.id } }, body: { version: n } }),
        );
        await app.core.invoke("open_document", ticket);
      } else if (tab) tab.location.href = contentUrl(o.id, n);
    },
    onSuccess: fresh,
  });
  const takeBack = useMutation({
    mutationFn: async () => {
      if (!cloud?.crystal_id || !last?.digest) return;
      data(
        await api.DELETE("/crystals/{id}/files/{digest}", {
          params: { path: { id: cloud.crystal_id, digest: last.digest } },
        }),
      );
    },
    onSuccess: () => {
      setAsking(false);
      fresh();
    },
  });
  const settle = useMutation({
    mutationFn: async (remove: boolean) =>
      data(await api.POST("/objects/{id}/taken", { params: { path: { id: o.id } }, body: { remove } })),
    onSuccess: fresh,
  });
  if (!cloud || !last) return null;
  const err = view.error ?? takeBack.error ?? settle.error;
  const away = last.state === "in_cloud" && !cloud.cached;
  return (
    <div className="cloud-file" data-testid="cloud-file">
      {cloud.sender && !cloud.mine && (
        <p className="cloud-file__from">{t("docs_cloud.from", { name: cloud.sender })}</p>
      )}
      <div className="file-block__do">
        {away && owner && (
          <Button
            size="sm"
            variant="secondary"
            isDisabled={view.isPending}
            onPress={() => view.mutate({ n: last.n, tab: desktop() ? null : window.open("", "_blank") })}
          >
            <Icon name="cloud" />
            {t("docs.file.do.open")}
          </Button>
        )}
        {cloud.may_take_back && owner && !asking && (
          <Button size="sm" variant="ghost" onPress={() => setAsking(true)}>
            {t("docs_cloud.do.take_back")}
          </Button>
        )}
      </div>
      {asking && (
        <p className="cloud-file__ask">
          <span>{t("docs_cloud.copies")}</span>
          <Button
            size="sm"
            variant="danger"
            isDisabled={takeBack.isPending}
            onPress={() => takeBack.mutate()}
          >
            {t("docs_cloud.do.take_back")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setAsking(false)}>
            {t("documents.cancel")}
          </Button>
        </p>
      )}
      {cloud.taken > 0 && owner && (
        <p className="cloud-file__taken" role="status">
          <span>{t("docs_cloud.taken", { count: cloud.taken })}</span>
          <Button size="sm" variant="ghost" isDisabled={settle.isPending} onPress={() => settle.mutate(true)}>
            {t("docs_cloud.do.remove")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={settle.isPending}
            onPress={() => settle.mutate(false)}
          >
            {t("docs_cloud.do.keep")}
          </Button>
        </p>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </div>
  );
}
