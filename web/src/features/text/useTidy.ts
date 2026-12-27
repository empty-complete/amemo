// «Поправить оформление» в «⋯» записи: текст правит служба, страница сразу показывает то же самое. Запрос
// уходит после окна отмены, поэтому «Отменить» не оставляет версии.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { langHeaders } from "../../api/client";
import { problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { enqueue } from "../write/submitQueue";
import { WRITTEN } from "../write/useSubmit";
import { tidied } from "./textForm";

export function useTidy() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return useCallback(
    ({ ref, target, revision, payload }: components["schemas"]["RecordView"]) => {
      const next = tidied(payload);
      if (!next) return;
      const id = ref.replace(/^(atm|ent):/, "");
      enqueue({
        label: ref,
        what: t("record.tidied"),
        toast: t("record.tidied"),
        kind: "tidy",
        about: [],
        body: { proposals: [{ target, payload: next, record_id: id, base_revision: revision }], links: [] },
        run: async (keepalive) => {
          const res = await apiFetch(`${location.origin}/api/v1/records/${encodeURIComponent(ref)}/tidy`, {
            method: "POST",
            headers: { "content-type": "application/json", ...langHeaders() },
            body: JSON.stringify({ n: revision }),
            keepalive,
          });
          if (!res.ok) throw await problemFromResponse(res);
        },
        onDone: () => {
          for (const k of WRITTEN) qc.invalidateQueries({ queryKey: [k] });
        },
      });
    },
    [qc, t],
  );
}
