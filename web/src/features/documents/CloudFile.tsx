// The sender or an administrator can remove the cloud file. Only a member can delete their own stored copy.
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
  const kept = settle.variables && settle.data?.removed === 0;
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
          <Button size="sm" variant="outline" onPress={() => setAsking(true)}>
            {t("docs_cloud.do.take_back")}
          </Button>
        )}
      </div>
      {asking && (
        <p className="cloud-file__ask">
          <span>{t("docs_cloud.copies")}</span>
          <span className="file-block__do">
            <Button size="sm" variant="outline" onPress={() => setAsking(false)}>
              {t("documents.cancel")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              isDisabled={takeBack.isPending}
              onPress={() => takeBack.mutate()}
            >
              {t("docs_cloud.do.take_back")}
            </Button>
          </span>
        </p>
      )}
      {owner && kept && (
        <p className="cloud-file__taken" role="status">
          {t("docs_cloud.kept")}
        </p>
      )}
      {cloud.taken > 0 && owner && !kept && (
        <p className="cloud-file__taken" role="status">
          <span>{t("docs_cloud.taken")}</span>
          <span className="file-block__do">
            <Button
              size="sm"
              variant="outline"
              isDisabled={settle.isPending}
              onPress={() => settle.mutate(false)}
            >
              {t("docs_cloud.do.keep")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              isDisabled={settle.isPending}
              onPress={() => settle.mutate(true)}
            >
              {t("docs_cloud.do.remove")}
            </Button>
          </span>
        </p>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </div>
  );
}
