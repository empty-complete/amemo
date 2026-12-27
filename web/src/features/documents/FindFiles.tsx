// «Указать» and «Найти» for a file that is not found (lit-9). «Указать» takes one file: the same fingerprint records
// the place, another answers «Это другой файл.» with «Ещё файл», which adds it to the card as another file of the same
// work. «Найти» takes a folder and binds every document not found whose fingerprint is there: «Найдено 214 из 230».
// In the app both go by a ticket of the native dialog, in a browser by a path the person types.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../ui/pickFiles";
import { AnotherFile } from "./card/AnotherFile";
import "./i18n/load";
import "./documents.css";

type Body = { ticket: string } | { paths: string[] };

/** card: the card of this file, when it has one of this computer. */
export function FindFiles({ id, version, card }: { id: string; version: number; card?: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const app = inDesktop();
  const [asking, setAsking] = useState<"locate" | "find" | null>(null);
  const [path, setPath] = useState("");
  const [oldApp, setOldApp] = useState(false);
  const done = () => {
    setAsking(null);
    void client.invalidateQueries({ queryKey: ["object", id] });
    void client.invalidateQueries({ queryKey: ["documents"] });
    // the quotes of the file were checked again: the records that cite it show their new verdicts
    void client.invalidateQueries({ queryKey: ["record"] });
  };
  const locate = useMutation({
    mutationFn: async (body: Body) =>
      data(
        await api.POST("/objects/{id}/versions/{n}/place", { params: { path: { id, n: version } }, body }),
      ),
    onSuccess: done,
  });
  const find = useMutation({
    mutationFn: async (body: Body) => data(await api.POST("/documents/find", { body })),
    onSuccess: done,
  });
  const run = async (what: "locate" | "find") => {
    if (!app) return setAsking(asking === what ? null : what);
    try {
      const ticket = await pickFiles(what === "locate" ? "file" : "folder");
      if (ticket) (what === "locate" ? locate : find).mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!asking || !path.trim()) return;
    (asking === "locate" ? locate : find).mutate({ paths: [path.trim()] });
  };
  const other = locate.error instanceof ApiError && locate.error.code === "other_file";
  const err = (other ? null : locate.error) ?? find.error;
  const got = find.data;
  return (
    <div className="file-block__find">
      <div className="file-block__do">
        <Button size="sm" variant="secondary" onPress={() => void run("locate")} isDisabled={oldApp}>
          <Icon name="file" />
          {t("docs.file.do.locate")}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => void run("find")} isDisabled={oldApp}>
          <Icon name="folder" />
          {t("docs.file.do.find")}
        </Button>
      </div>
      {asking && (
        <form className="docs-add__path" onSubmit={submit}>
          <label>
            <span>{t("docs.path")}</span>
            <input type="text" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
          </label>
          <Button size="sm" type="submit" isDisabled={!path.trim() || locate.isPending || find.isPending}>
            {t(asking === "locate" ? "docs.file.do.locate" : "docs.file.do.find")}
          </Button>
        </form>
      )}
      {got?.total != null && (
        <p role="status">{t("docs.find.found", { found: got.found ?? 0, total: got.total })}</p>
      )}
      {other && (
        <div className="file-block__do">
          <p role="alert">{t("docs.file.other")}</p>
          {card && <AnotherFile card={card} known={locate.variables} />}
        </div>
      )}
      {oldApp && <p role="status">{t("docs.old_app")}</p>}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </div>
  );
}
