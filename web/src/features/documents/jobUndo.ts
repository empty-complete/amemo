import type { QueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { failed, remark, say } from "../write/submitQueue";
import { askRowsAgain } from "./useDocuments";

export function reportAdded(count: number, ids: string[], t: TFunction, client: QueryClient) {
  if (!count) return;
  const text = t("docs.page.added", { count });
  if (!ids.length) return remark(text);
  say("add", text, t("write.undo"), async () => {
    try {
      data(await api.POST("/documents/remove", { body: { ids } }));
      await askRowsAgain(client);
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    }
  });
}

export function jobUndo(id: string, text: string, t: TFunction, client: QueryClient) {
  say(id, text, t("write.undo"), async () => {
    try {
      data(await api.POST("/documents/jobs/{id}/undo", { params: { path: { id } } }));
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      await askRowsAgain(client);
    }
  });
}
