// «Указать» and «Найти» for a file that is not found (lit-9). «Указать» takes one file: the same fingerprint records
// the place, another answers «Это другой файл.» with «Ещё файл», which adds it to the card as another file of the same
// work. «Найти» takes a folder and binds every document not found whose fingerprint is there: «Найдено 214 из 230».
// Then it offers «Другой файл той же работы»: files of the folder that name the DOI of the card of a file still not
// found (publishers stamp every download) or have every quote taken from it; «Принять» adds the ticked ones to their
// cards and says how many quotes stand in them. In the app both go by a ticket of the native dialog, in a browser by a
// path the person types.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { inDesktop, OldApp, pickFiles } from "../../ui/pickFiles";
import { AnotherFile } from "./card/AnotherFile";
import { QuotesFound } from "./QuotesFound";
import "./i18n/load";
import "./documents.css";

type Body = { ticket: string } | { paths: string[] };
type Offer = { id: string; card: string; label: string; name: string };

/** Ticked beforehand: the only file offered for its card; of several the person chooses. */
const alone = (offers: Offer[]) =>
  offers.filter((o) => offers.filter((x) => x.card === o.card).length === 1).map((o) => o.id);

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
    void client.invalidateQueries({ queryKey: ["around"] });
  };
  const locate = useMutation({
    mutationFn: async (body: Body) =>
      data(
        await api.POST("/objects/{id}/versions/{n}/place", { params: { path: { id, n: version } }, body }),
      ),
    onSuccess: done,
  });
  const [picked, setPicked] = useState<string[]>([]);
  const accept = useMutation({
    mutationFn: async (ids: string[]) => data(await api.POST("/documents/find/apply", { body: { ids } })),
    onSuccess: () => {
      done();
      void client.invalidateQueries({ queryKey: ["document-card"] });
    },
  });
  const find = useMutation({
    mutationFn: async (body: Body) =>
      data(await api.POST("/documents/find", { body: { ...body, object: id } })),
    onSuccess: (got) => {
      done();
      accept.reset();
      setPicked(alone(got.other ?? []));
    },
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
  const err = (other ? null : locate.error) ?? find.error ?? accept.error;
  const got = find.data;
  const offers = accept.isSuccess ? [] : (got?.other ?? []);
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
            <input
              className="fld"
              type="text"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              spellCheck={false}
            />
          </label>
          <Button size="sm" type="submit" isDisabled={!path.trim() || locate.isPending || find.isPending}>
            {t(asking === "locate" ? "docs.file.do.locate" : "docs.file.do.find")}
          </Button>
        </form>
      )}
      {got?.total != null && (
        <p role="status">{t("docs.find.found", { found: got.found ?? 0, total: got.total })}</p>
      )}
      {got?.cut && <p role="status">{t("docs.held.narrower")}</p>}
      {offers.length > 0 && (
        <fieldset className="file-block__same">
          <legend>{t("source.state.other_file")}</legend>
          {offers.map((o) => (
            <Check
              key={o.id}
              checked={picked.includes(o.id)}
              onChange={(on) => setPicked(on ? [...picked, o.id] : picked.filter((x) => x !== o.id))}
            >
              {`${o.name} · ${o.label}`}
            </Check>
          ))}
          <Button
            size="sm"
            onPress={() => accept.mutate(picked)}
            isDisabled={!picked.length || accept.isPending}
          >
            {t("docs.lookup.do.accept")}
          </Button>
        </fieldset>
      )}
      {accept.data && <p role="status">{t("docs.added", { count: accept.data.added })}</p>}
      <QuotesFound quotes={accept.data?.quotes} />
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
