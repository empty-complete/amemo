import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { failed } from "../write/submitQueue";

const read = ["record", "records", "records-about", "folders", "changes", "tags", "search", "crystals"];

/** A record left the lists or came back: everything that counts or shows it is asked again. */
const refresh = (qc: QueryClient) =>
  Promise.all([...read, "links", "review-items"].map((key) => qc.invalidateQueries({ queryKey: [key] })));

/** «Убрать запись» and «Вернуть»: at once, and the grey line of the page is the answer. */
export function useAway(ref: string) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (back: boolean) => {
    setBusy(true);
    try {
      const body = { refs: [ref] };
      const { skipped } = back
        ? data(await api.POST("/records/back", { body }))
        : data(await api.POST("/records/away", { body }));
      // any other refusal says itself by what the page shows after it
      if (skipped[0]?.why === "busy") failed(t("page.try_again"));
      await refresh(qc);
    } catch (e) {
      failed(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  };
  return { busy, put: () => void run(false), bring: () => void run(true) };
}
