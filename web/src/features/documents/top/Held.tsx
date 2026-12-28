// The line at the top of «Документы» while files wait for a place (lit-8): «Где лежат файлы?» with «Указать папку»
// (the native folder dialog in the app, the path field in a browser) and «Сохранить» (into «Загрузки» of the
// documents folder, no copy in the store).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import { formatSize } from "../../../ui/format";
import { Icon } from "../../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../../ui/pickFiles";
import { recalled } from "../../../ui/remember";
import type { TopProps } from "../DocumentsPage";
import "../i18n/load";

export function Top(_: TopProps) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const app = inDesktop();
  const [path, setPath] = useState(() => recalled("docs-folder"));
  const [asking, setAsking] = useState(false);
  const [oldApp, setOldApp] = useState(false);
  const waiting = useQuery({
    queryKey: ["documents", "held"],
    queryFn: async () => data(await api.GET("/documents/held")),
  });
  const done = () => {
    setAsking(false);
    void client.invalidateQueries({ queryKey: ["documents"] });
  };
  // the answer stays on the line: «Найдено 2 из 5» while files still wait, «Укажите папку точнее» when the search
  // stopped at the limit of a folder
  const find = useMutation({
    mutationFn: async (body: { ticket: string } | { paths: string[] }) => ({
      ...data(await api.POST("/documents/find", { body })),
      asked: waiting.data?.count ?? 0,
    }),
    onSuccess: done,
  });
  const save = useMutation({
    mutationFn: async () => data(await api.POST("/documents/held/save", { body: {} })),
    onSuccess: done,
  });
  const count = waiting.data?.count ?? 0;
  if (!count) return null;
  const pick = async () => {
    if (!app) return setAsking(!asking);
    try {
      const ticket = await pickFiles("folder");
      if (ticket) find.mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) find.mutate({ paths: [path.trim()] });
  };
  const err = find.error ?? save.error;
  return (
    <section className="docs-top docs-held" aria-label={t("docs.held.question")}>
      <p>
        <strong>{t("docs.held.question")}</strong>{" "}
        <span className="muted">
          {t("docs.held.waiting", { count, size: formatSize(waiting.data?.size ?? 0, i18n.language) })}
        </span>
      </p>
      <div className="docs-held__do">
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void pick()}
          isDisabled={find.isPending || oldApp}
        >
          <Icon name="folder" />
          {t("docs.held.do.pick")}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => save.mutate()} isDisabled={save.isPending}>
          <Icon name="inbox" />
          {t("docs.held.do.save")}
        </Button>
      </div>
      {asking && !app && (
        <form className="docs-add__path" onSubmit={submit}>
          <label>
            <span>{t("docs.path")}</span>
            <input
              className="fld"
              type="text"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              spellCheck={false}
            />
          </label>
          <Button size="sm" type="submit" isDisabled={!path.trim() || find.isPending}>
            {t("docs.held.do.pick")}
          </Button>
        </form>
      )}
      {find.data && find.data.bound < find.data.asked && (
        <p role="status">
          {t("docs.find.found", { found: find.data.bound, total: find.data.asked })}
          {find.data.cut && ` · ${t("docs.held.narrower")}`}
        </p>
      )}
      {oldApp && <p role="status">{t("docs.old_app")}</p>}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
