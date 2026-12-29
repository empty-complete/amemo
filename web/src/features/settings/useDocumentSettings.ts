// Папка документов, распознавание сканов и поиск по смыслу — один ответ службы (/settings/documents). Рисуют его два
// места: «Документы» и «Общие»; ключ запроса общий, поэтому перемена в одном сразу видна в другом. Пишутся те же ключи
// amemo.toml, что у мастера и команд; заданное окружением службы не меняется и так и подписано.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type DocumentView = components["schemas"]["DocumentSettings"];
type Change = {
  docs?: string | null;
  semantic?: boolean;
  ocr?: DocumentView["ocr"]["mode"];
  ocr_languages?: string[];
};

const KEY = ["settings-documents"];

export function useDocumentSettings() {
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: KEY,
    queryFn: async () => data(await api.GET("/settings/documents")),
    // пока модель считает вектора, строка поиска обновляется сама; пока качается модель — полоса раз в секунду
    refetchInterval: (query) => {
      const s = query.state.data?.search;
      if (s?.download && ["downloading", "preparing"].includes(s.download.state)) return 1_000;
      return s?.state === "loading" ? 5_000 : false;
    },
  });
  const save = useDocumentSave();
  // «Скачать» модель поиска (G25b): только по нажатию; служба качает в фоне и отдаёт, сколько уже скачано
  const download = useMutation({
    mutationFn: async () => data(await api.POST("/settings/documents/model")),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  return { view, save, download };
}

/** Папка, выключатель и языки не ждут друг друга. В позднем ответе соседние настройки могут устареть. */
export function useDocumentSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Change) => data(await api.PUT("/settings/documents", { body: body as never })),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
