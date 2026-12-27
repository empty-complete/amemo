// The line at the top of «Документы» when a program asks for a file outside the documents folder (lit-16,
// literature 6.12): «Claude Code просит: paper.pdf» with «Добавить» and «Нет». The full path is shown under the
// name; nothing is read before «Добавить», and the added document gets «Для агентов».
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { Icon } from "../../../ui/icons";
import type { TopProps } from "../DocumentsPage";
import "../i18n/load";

export function Top(_: TopProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const asked = useQuery({
    queryKey: ["documents", "requests"],
    queryFn: async () => data(await api.GET("/documents/requests")),
  });
  const done = () => void client.invalidateQueries({ queryKey: ["documents"] });
  const add = useMutation({
    mutationFn: async (id: string) =>
      data(await api.POST("/documents/requests/{id}/accept", { params: { path: { id } } })),
    onSuccess: done,
  });
  const no = useMutation({
    mutationFn: async (id: string) =>
      data(await api.POST("/documents/requests/{id}/decline", { params: { path: { id } } })),
    onSuccess: done,
  });
  const items = asked.data?.items ?? [];
  if (!items.length) return null;
  const err = add.error ?? no.error;
  return (
    <section className="docs-top docs-request" aria-label={t("docs.request.title")}>
      {items.map((it) => (
        <div key={it.id} className="docs-request__item">
          <p>
            <strong>
              {it.client
                ? t("docs.request.named", { client: it.client, name: it.name })
                : t("docs.request.unnamed", { name: it.name })}
            </strong>
            <br />
            <span className="muted docs-request__path">{it.path}</span>
          </p>
          <div className="docs-held__do">
            <Button
              size="sm"
              variant="secondary"
              onPress={() => add.mutate(it.id)}
              isDisabled={add.isPending}
            >
              <Icon name="plus" />
              {t("docs.request.do.add")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => no.mutate(it.id)} isDisabled={no.isPending}>
              {t("docs.request.do.no")}
            </Button>
          </div>
        </div>
      ))}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
