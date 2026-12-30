// The file is chosen before the window opens. Only new cards are imported.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, errorText, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Group, Row } from "../settings/Row";
import { failed, remark, say } from "../write/submitQueue";
import { askRowsAgain } from "./useDocuments";
import "./i18n/load";

type Preview = components["schemas"]["ImportPreview"];
type Done = components["schemas"]["ImportDone"];

async function send<T>(path: string, file: File): Promise<T> {
  const query = new URLSearchParams({ name: file.name });
  if (path === "/references/import") query.set("new_only", "1");
  const response = await apiFetch(`${location.origin}/api/v1${path}?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  if (!response.ok) throw await problemFromResponse(response);
  return response.json();
}

export const importApi = {
  inspect: (file: File) => send<Preview>("/references/import/inspect", file),
  run: (file: File) => send<Done>("/references/import", file),
  files: async (id: string) =>
    data(await api.POST("/references/import/{id}/files", { params: { path: { id } } })),
  undo: async (id: string) => {
    const response = await apiFetch(`${location.origin}/api/v1/references/import/${id}/undo`, {
      method: "POST",
    });
    if (!response.ok) throw await problemFromResponse(response);
    return (await response.json()) as { undone: number; skipped: number };
  },
};

export default function Import({ initial: file, onClose }: { initial: File; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const inspect = useQuery({
    queryKey: ["import-preview", file.name, file.size, file.lastModified],
    queryFn: () => importApi.inspect(file),
    retry: false,
    gcTime: 0,
  });
  const run = useMutation({
    mutationFn: () => importApi.run(file),
    onSuccess: async (done) => {
      const expected = inspect.data?.files_found ?? 0;
      if (done.added && done.files && expected) {
        try {
          const result = await importApi.files(done.id);
          if (result.linked < expected)
            failed(t("docs.import.linked", { linked: result.linked, total: expected }));
        } catch (e) {
          failed(errorText(e, t("region.offline")));
        }
      }
      onClose();
      void askRowsAgain(client);
      if (done.added)
        say(done.id, t("docs.page.added", { count: done.added }), t("write.undo"), async () => {
          try {
            const back = await importApi.undo(done.id);
            if (back.skipped) remark(t("docs.import.kept", { count: back.skipped }));
            await askRowsAgain(client);
          } catch (e) {
            failed(errorText(e, t("region.offline")));
          }
        });
      if (done.unread_count > (inspect.data?.unread_count ?? 0))
        failed(`${t("docs.import.missed")}: ${done.unread_count}`);
    },
  });
  const preview = inspect.data;
  const wrong = inspect.error instanceof ApiError && inspect.error.code === "import_format";
  const error = wrong ? run.error : (inspect.error ?? run.error);
  const none = wrong || preview?.entries === 0;
  return (
    <Window
      className="modal docs-transfer"
      title={t("docs.import.title")}
      busy={run.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      <Group dense>
        <Row label={t("docs.file.title")} value={file.name} fault={none && t("docs.import.bad")} />
        {preview && !none && (
          <>
            {preview.files_found ? (
              <Row
                label={t("docs.import.records")}
                value={t("docs.import.with_files", { works: preview.new, count: preview.files_found })}
              />
            ) : (
              <Row label={t("docs.import.fresh")} value={preview.new || t("docs.care.no")} />
            )}
            {preview.known > 0 && (
              <Row label={t("docs.page.known")} value={preview.known} info={t("docs.import.stay")} />
            )}
            {preview.unread_count > 0 && (
              <Row
                label={t("docs.import.missed")}
                value={preview.unread_count}
                info={t("docs.import.lines", { lines: preview.unread.map((u) => u.line).join(", ") })}
              />
            )}
          </>
        )}
      </Group>
      {inspect.isPending && <RegionState state="loading" />}
      {error && <Fault role="alert">{errorText(error, t("region.offline"))}</Fault>}
      <WindowFoot>
        {!none && preview && preview.new > 0 ? (
          <Button size="sm" isPending={run.isPending} onPress={() => run.mutate()}>
            {t("docs.import.do.add", { count: preview.new })}
          </Button>
        ) : (
          <Button size="sm" onPress={onClose}>
            {t("docs.page.done")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
}
