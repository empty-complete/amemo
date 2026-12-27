// «Экспорт» (literature 8.1, lit-26): the person picks a program, amemo picks the format and shows it as a small tail.
// «LaTeX · .bib» is chosen at first; the last choice is remembered. «С путями» only for .bib and .ris (CSL-JSON has no
// field for a path). «Сохранить» gives the file at once. «Папка» remembers it in a folder the person chose: the app's
// folder dialog, or the field «Путь» in a browser; amemo names the file. A remembered file is written only by
// «Обновить»; one changed elsewhere asks «Заменить» or «Сохранить рядом». What is not in the file just written is
// named: «Не вошли: …», and with paths «Без пути: 3».
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { namesText } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../ui/pickFiles";
import { Radios } from "../../ui/Radios";
import { keep, recall, recalled } from "../../ui/remember";
import "./i18n/load";

type Remembered = components["schemas"]["ExportFileRemembered"];
type Written = Pick<Remembered, "missing" | "left" | "no_path">;
export type ExportSource = { refs: string[] } | { folder: string } | { tag: string } | { all: true };

/** The four programs of 8.1 and the format each one takes. */
export const PROGRAMS = { latex: "bibtex", zotero: "csl", ris: "ris", pandoc: "csl" } as const;
type Program = keyof typeof PROGRAMS;
const NAMES = Object.keys(PROGRAMS) as Program[];

export const exportApi = {
  file: async (source: ExportSource, format: string, paths: boolean) =>
    data(await api.POST("/references/export", { body: { source, format: format as "bibtex", paths } })),
  files: async () => data(await api.GET("/references/files")).items,
  remember: async (body: {
    source: ExportSource;
    format: string;
    paths: boolean;
    ticket?: string;
    path?: string;
  }) => data(await api.POST("/references/files", { body: { ...body, format: body.format as "bibtex" } })),
  refresh: async (id: string, how?: "replace" | "beside") =>
    data(
      await api.POST("/references/files/{id}/refresh", {
        params: { path: { id } },
        body: how ? { how } : {},
      }),
    ),
  forget: async (id: string) => {
    await api.DELETE("/references/files/{id}", { params: { path: { id } } });
  },
};

function download(text: string, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** What is not in the file: left — chosen rows without a card; the rest is the answer of the service. */
function LeftOut({ got, left = [] }: { got: Written; left?: string[] }) {
  const { t } = useTranslation();
  const names = [...left, ...(got.missing ?? []).map((key) => `@${key}`), ...(got.left ?? [])];
  if (!names.length && !got.no_path) return null;
  return (
    <div role="status" className="docs-export__left">
      {names.length > 0 && (
        <p>
          <Icon name="warn" />
          <span>{t("docs.export.left", { names: namesText(names) })}</span>
        </p>
      )}
      {!!got.no_path && (
        <p>
          <Icon name="warn" />
          <span>{t("docs.export.no_path", { count: got.no_path })}</span>
        </p>
      )}
    </div>
  );
}

function FileRow({ file }: { file: Remembered }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [changed, setChanged] = useState(false);
  const refresh = useMutation({
    mutationFn: (how?: "replace" | "beside") => exportApi.refresh(file.id, how),
    onSuccess: () => {
      setChanged(false);
      void client.invalidateQueries({ queryKey: ["export-files"] });
    },
    onError: (e) => setChanged(e instanceof ApiError && e.code === "export_changed"),
  });
  const forget = useMutation({
    mutationFn: () => exportApi.forget(file.id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["export-files"] }),
  });
  return (
    <li className="docs-export__file">
      <span className="docs-export__name" title={`${file.folder}/${file.name}`}>
        {file.name}
      </span>
      <Button
        size="sm"
        variant="outline"
        isDisabled={refresh.isPending}
        onPress={() => refresh.mutate(undefined)}
      >
        <Icon name="refresh" />
        {t("docs.export.do.refresh")}
      </Button>
      <IconButton
        icon="trash"
        label={`${t("docs.do.remove")}: ${file.name}`}
        isDisabled={forget.isPending}
        onPress={() => forget.mutate()}
      />
      {changed && (
        <p className="docs-export__changed" role="alert">
          {t("docs.export.changed")}
          <Button size="sm" variant="outline" onPress={() => refresh.mutate("replace")}>
            {t("docs.export.do.replace")}
          </Button>
          <Button size="sm" variant="outline" onPress={() => refresh.mutate("beside")}>
            {t("docs.export.do.beside")}
          </Button>
        </p>
      )}
      {refresh.error && !changed && <p role="alert">{errorText(refresh.error, t("chat.offline"))}</p>}
      {refresh.data && <LeftOut got={refresh.data} />}
    </li>
  );
}

export default function Export({
  source,
  left = [],
  onClose,
}: {
  source: ExportSource;
  /** Names of the chosen rows that have no card (chosen.ts). */
  left?: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const app = inDesktop();
  const [program, setProgram] = useState<Program>(() => recall("export-program", NAMES, "latex"));
  const [paths, setPaths] = useState(false);
  const [path, setPath] = useState(() => recalled("docs-folder"));
  const [oldApp, setOldApp] = useState(false);
  // the answer of the last «Сохранить» or «В папку»
  const [written, setWritten] = useState<Written | null>(null);
  const format = PROGRAMS[program];
  const withPaths = paths && format !== "csl";
  const files = useQuery({ queryKey: ["export-files"], queryFn: exportApi.files });
  const save = useMutation({
    mutationFn: () => exportApi.file(source, format, withPaths),
    onMutate: () => setWritten(null),
    onSuccess: (got) => {
      download(got.text, got.name, got.mime);
      setWritten(got);
    },
  });
  const remember = useMutation({
    mutationFn: (where: { ticket: string } | { path: string }) =>
      exportApi.remember({ source, format, paths: withPaths, ...where }),
    onMutate: () => setWritten(null),
    onSuccess: (got) => {
      setWritten(got);
      void client.invalidateQueries({ queryKey: ["export-files"] });
    },
  });
  const folder = async () => {
    try {
      const ticket = await pickFiles("folder");
      if (ticket) remember.mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  const typed = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) remember.mutate({ path: path.trim() });
  };
  const error = save.error ?? remember.error;
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal docs-export">
        <Dialog className="modal__in" aria-label={t("docs.export.do.export")}>
          <div className="modal__bar">
            <Heading slot="title">{t("docs.export.do.export")}</Heading>
            <IconButton icon="cross" label={t("window.close")} onPress={onClose} />
          </div>
          <Radios
            label={t("docs.export.do.export")}
            value={program}
            onChange={(v) => {
              setProgram(v as Program);
              keep("export-program", v);
            }}
            options={NAMES.map((name) => ({ value: name, label: t(`docs.export.${name}`) }))}
          />
          {format !== "csl" && (
            <Check checked={paths} onChange={setPaths}>
              {t("docs.export.paths")}
            </Check>
          )}
          <div className="docs-export__acts">
            <Button size="sm" isDisabled={save.isPending} onPress={() => save.mutate()}>
              <Icon name="download" />
              {t("docs.export.do.save")}
            </Button>
            {app && (
              <Button
                size="sm"
                variant="secondary"
                isDisabled={remember.isPending || oldApp}
                onPress={() => void folder()}
              >
                <Icon name="folder" />
                {t("docs.export.do.folder")}
              </Button>
            )}
          </div>
          {!app && (
            <form className="docs-add__path" onSubmit={typed}>
              <label>
                <span>{t("docs.path")}</span>
                <input
                  type="text"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="C:\Docs\…"
                />
              </label>
              <Button
                size="sm"
                variant="secondary"
                type="submit"
                isDisabled={remember.isPending || !path.trim()}
              >
                <Icon name="folder" />
                {t("docs.export.do.folder")}
              </Button>
            </form>
          )}
          <p role="status" aria-live="polite">
            {oldApp && t("docs.old_app")}
          </p>
          {written && <LeftOut got={written} left={left} />}
          {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
          {!!files.data?.length && (
            <ul className="docs-export__files">
              {files.data.map((file) => (
                <FileRow key={file.id} file={file} />
              ))}
            </ul>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
