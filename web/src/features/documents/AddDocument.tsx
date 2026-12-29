// A system dialog returns a single-use ticket. A browser can choose bytes or enter a folder path.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Leaving } from "../../ui/Leaving";
import { inDesktop, pickFiles } from "../../ui/pickFiles";
import { keep, recalled } from "../../ui/remember";
import { Window, WindowFoot } from "../../ui/Window";
import { recordPath } from "../record/ref";
import { Fault, Row } from "../settings/Row";
import { failed, remark } from "../write/submitQueue";
import { addAll, newDocuments } from "./addBytes";
import { DocumentMenu } from "./DocumentMenu";
import { IMPORT_TYPES } from "./importTypes";
import { reportAdded } from "./jobUndo";
import { askRowsAgain } from "./useDocuments";
import "./i18n/load";

type Body =
  | { ticket: string }
  | { paths: string[] }
  | { identifier: string; details?: Record<string, unknown> };

/** The folder of a path, with its separator, as the person typed it (C:\Docs\a.pdf → C:\Docs\). */
export const folderOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut + 1) : "";
};

type Props = {
  onImport: (file: File) => void;
  onFolder: (job: string) => void;
};

export function AddDocument({ onImport, onFolder }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const files = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<"folder" | "link">();
  const [path, setPath] = useState("");
  const refresh = () => void askRowsAgain(client);
  const preview = useMutation({
    mutationFn: async (identifier: string) =>
      data(await api.POST("/documents/add", { body: { identifier, preview: true } })).preview,
  });
  const add = useMutation({
    mutationFn: async (body: Body) => data(await api.POST("/documents/add", { body })),
    onSuccess: (got, body) => {
      if ("paths" in body && body.paths[0])
        keep("docs-folder", got.job ? body.paths[0] : folderOf(body.paths[0]));
      if (got.job) {
        onFolder(got.job);
        void client.invalidateQueries({ queryKey: ["doc-jobs"] });
      }
      const count = got.added.length + (got.cards?.length ?? 0);
      reportAdded(count, newDocuments(got.added), t, client);
      for (const r of got.refused)
        failed(`${r.name}: ${t(`error.code.${r.code}`, { defaultValue: r.code })}`);
      for (const r of got.added) if (r.changing) remark(`${r.name}: ${t("source.state.changing")}`);
      setDialog(undefined);
      refresh();
    },
    onError: (e) => {
      if (!dialog) failed(errorText(e, t("region.offline")));
    },
  });
  const chosen = useMutation({
    mutationFn: (files: File[]) => addAll(files, "picker"),
    onSuccess: (got) => {
      reportAdded(got.added, got.created, t, client);
      if (got.cut) remark(t("error.partly"));
      for (const r of got.refused) failed(`${r.name}: ${errorText(r.error, t("region.offline"))}`);
    },
    onSettled: refresh,
  });
  const open = (kind: "link" | "folder") => {
    preview.reset();
    add.reset();
    setPath(kind === "folder" ? recalled("docs-folder") : "");
    setDialog(kind);
  };
  const pick = async (kind: "files" | "folder") => {
    if (!inDesktop()) return kind === "folder" ? open(kind) : files.current?.click();
    try {
      const ticket = await pickFiles(kind);
      if (ticket) add.mutate({ ticket });
    } catch (e) {
      failed(errorText(e, t("docs.old_app")));
    }
  };
  const link = dialog === "link";
  const answer = preview.data;
  const code = preview.error instanceof ApiError ? preview.error.code : null;
  const invalid = code === "identifier_invalid";
  const offline = code === "lookup_offline" || (preview.error instanceof ApiError && !preview.error.status);
  const send = () => {
    const value = path.trim();
    if (!value) return;
    if (!link) add.mutate({ paths: [value] });
    else if (answer?.bib) add.mutate({ identifier: value, details: answer.bib });
    else preview.mutate(value);
  };
  return (
    <>
      <DocumentMenu
        primary
        label={t("docs.do.add")}
        deeds={[
          { id: "files", label: t("docs.page.files"), run: () => void pick("files") },
          { id: "folder", label: t("docs.page.folder"), run: () => void pick("folder") },
          { id: "link", label: t("docs.page.link"), run: () => open("link") },
          { id: "import", label: t("docs.page.import"), run: () => list.current?.click() },
        ]}
      />
      <input
        ref={files}
        type="file"
        hidden
        multiple
        aria-label={t("docs.page.files")}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length) chosen.mutate(picked);
          e.target.value = "";
        }}
      />
      <input
        ref={list}
        type="file"
        hidden
        accept={IMPORT_TYPES.join(",")}
        aria-label={t("docs.page.import")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onImport(file);
          e.target.value = "";
        }}
      />
      <Leaving>
        {dialog && (
          <Window title={t("docs.page.title")} onOpenChange={(open) => !open && setDialog(undefined)}>
            <Row
              label={t(link ? "docs.page.id" : "docs.path")}
              info={link && t("docs.page.id_info")}
              fault={
                invalid ? t("docs.page.invalid") : add.error && errorText(add.error, t("region.offline"))
              }
            >
              <input
                className="fld"
                aria-label={t(link ? "docs.page.id" : "docs.path")}
                placeholder={link ? "10.5555/…" : undefined}
                value={path}
                disabled={preview.isPending || add.isPending}
                onChange={(e) => {
                  setPath(e.target.value);
                  preview.reset();
                  add.reset();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !answer?.known) send();
                }}
              />
            </Row>
            {answer?.known && <p>{t("docs.page.known")}</p>}
            {answer?.line && <p>{answer.line}</p>}
            {answer?.bib?.status === "retracted" && <Fault>{t("docs.page.retracted")}</Fault>}
            {preview.isSuccess && !answer?.line && (
              <Row label={t("docs.page.nothing")} hint={t("docs.page.verify")} />
            )}
            {preview.error &&
              !invalid &&
              (offline ? (
                <Row label={t("docs.page.offline")} hint={t("docs.page.network")} />
              ) : (
                <Fault role="alert">
                  {code === "lookup_busy"
                    ? t("docs.page.busy")
                    : errorText(preview.error, t("docs.page.read_failed"))}
                </Fault>
              ))}
            <WindowFoot>
              {answer?.known ? (
                <Link {...recordPath(`atm:${answer.known}`)}>{t("docs.file.do.open")}</Link>
              ) : (
                <Button
                  size="sm"
                  isDisabled={!path.trim()}
                  isPending={preview.isPending || add.isPending}
                  onPress={send}
                >
                  {!link || answer?.bib
                    ? t("docs.do.add")
                    : preview.error && !invalid
                      ? t("docs.page.retry")
                      : t("docs.file.do.find")}
                </Button>
              )}
            </WindowFoot>
          </Window>
        )}
      </Leaving>
    </>
  );
}
