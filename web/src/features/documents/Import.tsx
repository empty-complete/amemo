// «Импорт» (literature 8.2, lit-27): a .bib, .ris or .json file becomes cards. The person picks the file (or drops it
// on «Документы»); the service finds the format and the encoding and shows a preview: «Новых 37», «Уже есть 5» (a zero
// is not said), the first three entries as read, the lines it could not read. Nothing is written before «Добавить 37»;
// a file of known works only fills the empty fields of their cards: «Дополнить 5». «Отменить» takes the whole import
// back. The window is its own lazy chunk.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { errorText, problemFromResponse } from "../../api/errors";
import type { components } from "../../api/schema";
import { FileButton } from "../../ui/FileButton";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { IMPORT_TYPES } from "./importTypes";
import "./i18n/load";

type Preview = components["schemas"]["ImportPreview"];
type Done = components["schemas"]["ImportDone"];

const ENCODINGS = ["UTF-8", "UTF-16", "Windows-1251", "Windows-1252"] as const;

async function send<T>(path: string, file: File, encoding?: string): Promise<T> {
  const query = new URLSearchParams({ name: file.name });
  if (encoding) query.set("encoding", encoding);
  const response = await apiFetch(`${location.origin}/api/v1${path}?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  if (!response.ok) throw await problemFromResponse(response);
  return response.json();
}

export const importApi = {
  inspect: (file: File, encoding?: string) => send<Preview>("/references/import/inspect", file, encoding),
  run: (file: File, encoding?: string) => send<Done>("/references/import", file, encoding),
  link: async (id: string) => {
    const response = await apiFetch(`${location.origin}/api/v1/references/import/${id}/files`, {
      method: "POST",
    });
    if (!response.ok) throw await problemFromResponse(response);
    return (await response.json()) as { linked: number; missing: number; count: number };
  },
  undo: async (id: string) => {
    const response = await apiFetch(`${location.origin}/api/v1/references/import/${id}/undo`, {
      method: "POST",
    });
    if (!response.ok) throw await problemFromResponse(response);
    return (await response.json()) as { undone: number; skipped: number };
  },
};

function Lines({ unread, count }: { unread: { line: number }[]; count: number }) {
  const { t } = useTranslation();
  if (!count) return null;
  return (
    <div className="docs-import__unread" role="alert">
      <span>{t("docs.import.unread", { count })}</span>
      <span className="muted">{unread.map((u) => t("docs.import.line", { line: u.line })).join(", ")}</span>
    </div>
  );
}

export default function Import({ initial, onClose }: { initial?: File | null; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [file, setFile] = useState<File | null>(initial ?? null);
  const [encoding, setEncoding] = useState<string | undefined>(undefined);
  const inspect = useMutation({
    mutationFn: (args: { file: File; encoding?: string }) => importApi.inspect(args.file, args.encoding),
  });
  const run = useMutation({
    mutationFn: () => importApi.run(file as File, encoding),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  // the paths the list names are read only by this press («Привязать файлы»), never before
  const link = useMutation({ mutationFn: (id: string) => importApi.link(id) });
  const undo = useMutation({
    mutationFn: (id: string) => importApi.undo(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["documents"] }),
  });
  // a new file or a new encoding: the preview again, the result of an earlier import is gone
  // biome-ignore lint/correctness/useExhaustiveDependencies: the mutations are stable; only the file and encoding count
  useEffect(() => {
    if (!file) return;
    run.reset();
    link.reset();
    undo.reset();
    inspect.mutate({ file, encoding });
  }, [file, encoding]);
  const preview = inspect.data;
  const done = run.data;
  // the menu «Кодировка» stands only where the letters can be wrong: a line was not read, or the service judged by the
  // bytes which of the two Windows sets it is. UTF-8 and UTF-16 are found for certain. Once changed, it stays
  const doubt =
    !!preview && (encoding != null || preview.unread_count > 0 || /^Windows/.test(preview.encoding));
  const error = inspect.error ?? run.error ?? link.error ?? undo.error;
  return (
    <Window
      title={t("docs.import.do.import")}
      // the import runs on in the service: the window stays until it answers (read-8 import-second-4)
      busy={run.isPending}
      onOpenChange={(open) => !open && onClose()}
    >
      <FileButton
        accept={IMPORT_TYPES}
        chosen={file?.name}
        disabled={run.isPending}
        onFiles={(files) => {
          setEncoding(undefined);
          setFile(files[0] ?? null);
        }}
      >
        {t("docs.do.choose")}
      </FileButton>
      {preview && !done && (
        <>
          <p className="docs-import__counts">
            {preview.new > 0 && <span>{t("docs.import.new", { count: preview.new })}</span>}
            {preview.known > 0 && <span>{t("docs.import.known", { count: preview.known })}</span>}
            {preview.entries === 0 && <span>{t("docs.import.none")}</span>}
          </p>
          {preview.first.length > 0 && (
            <ol className="docs-import__first">
              {preview.first.map((e) => (
                <li key={e.line}>
                  <span className="docs-import__title">{e.title || "—"}</span>
                  <span className="muted">
                    {[e.authors.join(", "), e.year ?? ""].filter(Boolean).join(" · ")}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {preview.files > 0 && (
            <p>{t("docs.import.files", { found: preview.files_found, count: preview.files })}</p>
          )}
          <Lines unread={preview.unread} count={preview.unread_count} />
          {doubt && (
            <div className="docs-import__encoding">
              <span>{t("docs.import.encoding")}</span>
              <Select
                label={t("docs.import.encoding")}
                look="pill"
                disabled={run.isPending}
                value={encoding ?? preview.encoding}
                onChange={(v) => setEncoding(v)}
              >
                {ENCODINGS.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </>
      )}
      {done && (
        <>
          <p role="status" className="docs-import__counts">
            {done.added > 0 && <span>{t("docs.import.added", { count: done.added })}</span>}
            {done.known > 0 && <span>{t("docs.import.known", { count: done.known })}</span>}
            {done.proposals > 0 && <span>{t("docs.import.proposals", { count: done.proposals })}</span>}
          </p>
          <Lines unread={done.unread} count={done.unread_count} />
          {link.data && (
            <p role="status">{t("docs.import.files", { found: link.data.linked, count: link.data.count })}</p>
          )}
          {undo.data && (
            <p role="status">
              {undo.data.skipped > 0
                ? t("docs.import.kept", { count: undo.data.skipped })
                : t("docs.import.undone")}
            </p>
          )}
        </>
      )}
      {(inspect.isPending || run.isPending || link.isPending) && <RegionState state="loading" />}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      {preview && !done && preview.entries > 0 && (
        <WindowFoot>
          <Button size="sm" isDisabled={run.isPending} onPress={() => run.mutate()}>
            {preview.new > 0
              ? t("docs.import.do.add", { count: preview.new })
              : t("docs.import.do.fill", { count: preview.known })}
          </Button>
        </WindowFoot>
      )}
      {done && !undo.data && (done.added > 0 || done.known > 0) && (
        <WindowFoot>
          <Button size="sm" variant="ghost" isDisabled={undo.isPending} onPress={() => undo.mutate(done.id)}>
            {t("docs.import.do.undo")}
          </Button>
          {done.files > 0 && !link.data && (
            <Button size="sm" isDisabled={link.isPending} onPress={() => link.mutate(done.id)}>
              {t("docs.import.do.link")}
            </Button>
          )}
        </WindowFoot>
      )}
    </Window>
  );
}
