// «Добавить» on the page «Документы» (literature spec, section 6.2). In the desktop app: the native dialog of files,
// the page sends only the id of its ticket; an app that does not know the dialog shows «Обновите приложение.» and no
// path field, only the field «DOI, ISBN» of a card without a file. In a browser without the app: the field «Путь»
// (Windows and WSL forms), the last folder remembered. Nothing is copied: the service records where the file lies.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { FileButton } from "../../ui/FileButton";
import { Icon } from "../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../ui/pickFiles";
import { keep, recalled } from "../../ui/remember";
import { addAll } from "./addBytes";
import { askRowsAgain } from "./useDocuments";
import "./i18n/load";

type Body = { ticket: string } | { paths: string[] } | { identifier: string };

/** A DOI, an ISBN, an arXiv id or an address typed into the field instead of a path (lit-17a): a card without a file,
 * nothing goes to the network. A path starts with a drive, a slash or a backslash. The field of the app takes only
 * these, so there the service itself says whether it knows the text. */
export const isIdentifier = (text: string) =>
  /^(https?:\/\/|doi:|10\.\d{4,}\/|arxiv:|\d{4}\.\d{4,5}(v\d+)?$|(97[89][-\s]?)?\d[-\d\s]{8,15}[\dXx]$)/i.test(
    text.trim(),
  );

/** The folder of a path, with its separator, as the person typed it (C:\Docs\a.pdf → C:\Docs\). */
export const folderOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut + 1) : "";
};

export function AddDocument() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const app = inDesktop();
  const [path, setPath] = useState(() => (app ? "" : recalled("docs-folder")));
  const [oldApp, setOldApp] = useState(false);
  const add = useMutation({
    mutationFn: async (body: Body) => data(await api.POST("/documents/add", { body })),
    onSuccess: (got, body) => {
      if ("paths" in body && body.paths[0])
        keep("docs-folder", got.job ? body.paths[0] : folderOf(body.paths[0]));
      if (app && "identifier" in body) setPath(""); // «Добавить» opens the dialog again
      void askRowsAgain(client);
      if (got.job) void client.invalidateQueries({ queryKey: ["doc-jobs"] });
    },
  });
  const press = async (kind: "files" | "folder") => {
    if (!app) return;
    try {
      const ticket = await pickFiles(kind);
      if (ticket) add.mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const typed = path.trim();
    if (!typed) void press("files");
    else add.mutate(app || isIdentifier(typed) ? { identifier: typed } : { paths: [typed] });
  };
  // «Выбрать» in a browser: the system's file chooser gives bytes, not a path (lit-8)
  const chosen = useMutation({
    mutationFn: (files: File[]) => addAll(files, "picker"),
    onSettled: () => void askRowsAgain(client),
  });
  const result = add.data;
  // one count: files added by path or the dialog, cards made from an identifier, files chosen in the browser
  const added = (result?.added.length ?? 0) + (result?.cards?.length ?? 0) + (chosen.data?.added ?? 0);
  return (
    <div className="docs-add">
      {app ? (
        <form className="docs-add__path" onSubmit={submit}>
          <input
            className="fld"
            type="text"
            aria-label={t("docs.identifier")}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            placeholder={t("docs.identifier")}
          />
          <Button size="sm" type="submit" isDisabled={add.isPending || (oldApp && !path.trim())}>
            <Icon name="plus" />
            {t("docs.do.add")}
          </Button>
          {/* a folder with its subfolders: one job with a count, «Стоп» and «Продолжить» (lit-7) */}
          <Button
            size="sm"
            variant="secondary"
            onPress={() => void press("folder")}
            isDisabled={add.isPending || oldApp}
          >
            <Icon name="folder" />
            {t("docs.do.folder")}
          </Button>
        </form>
      ) : (
        <form className="docs-add__path" onSubmit={submit}>
          <input
            className="fld"
            type="text"
            aria-label={t("docs.path")}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            placeholder="C:\Docs\…"
          />
          <Button size="sm" type="submit" isDisabled={add.isPending || !path.trim()}>
            <Icon name="plus" />
            {t("docs.do.add")}
          </Button>
          <FileButton multiple onFiles={(files) => chosen.mutate(files)} disabled={chosen.isPending}>
            {t("docs.do.choose")}
          </FileButton>
        </form>
      )}
      <p role="status" aria-live="polite" className="docs-add__status">
        {oldApp && t("docs.old_app")}
        {added > 0 && t("docs.added", { count: added })}
        {chosen.data?.cut && ` · ${t("error.partly")}`}
      </p>
      {result?.added
        .filter((a) => a.changing)
        .map((a) => (
          <p key={a.id} role="status">
            {a.name}: {t("source.state.changing")}
          </p>
        ))}
      {result?.refused.map((r) => (
        <p key={r.name + r.code} role="alert" className="docs-add__refused">
          {r.name}: {t(`error.code.${r.code}`, { defaultValue: r.code })}
        </p>
      ))}
      {chosen.data?.refused.map((r) => (
        <p key={r.name} role="alert" className="docs-add__refused">
          {r.name}: {errorText(r.error, t("chat.offline"))}
        </p>
      ))}
      {(add.error ?? chosen.error) && (
        <p role="alert">{errorText(add.error ?? chosen.error, t("chat.offline"))}</p>
      )}
    </div>
  );
}
