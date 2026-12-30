// A file is picked directly. Searching a folder can also suggest other files of the same work.
// Only «Да» attaches a suggestion. The browser keeps the typed path when the form closes.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { inDesktop, OldApp, pickFiles } from "../../ui/pickFiles";
import { AnotherFile, type Attachment, AttachmentResult } from "./card/AnotherFile";
import { QuotesFound } from "./QuotesFound";
import "./i18n/load";
import "./documents.css";

type Body = { ticket: string } | { paths: string[] };

export function FindFiles({
  id,
  version,
  card,
  gone,
  partly,
  begin,
}: {
  id: string;
  version: number;
  card?: string;
  gone: boolean;
  partly?: boolean;
  begin: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const app = inDesktop();
  const [asking, setAsking] = useState<"locate" | "find" | null>(null);
  const [path, setPath] = useState("");
  const [oldApp, setOldApp] = useState(false);
  const [attached, setAttached] = useState<Attachment>();
  const done = () => {
    setAsking(null);
    void client.invalidateQueries({ queryKey: ["object", id] });
    void client.invalidateQueries({ queryKey: ["documents"] });
    void client.invalidateQueries({ queryKey: ["document-card"] });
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
    onError: (e) => {
      if (e instanceof ApiError && e.code === "other_file") setAsking(null);
    },
  });
  const [picked, setPicked] = useState<string[]>([]);
  const accept = useMutation({
    mutationFn: async (body: { ids: string[] } | { no: string[] }) =>
      data(await api.POST("/documents/find/apply", { body })),
    onSuccess: done,
  });
  const find = useMutation({
    mutationFn: async (body: Body) =>
      data(await api.POST("/documents/find", { body: { ...body, object: id } })),
    onSuccess: () => {
      done();
      accept.reset();
      setPicked([]);
    },
  });
  const other = locate.error instanceof ApiError && locate.error.code === "other_file";
  const run = async (what: "locate" | "find") => {
    begin();
    setAttached(undefined);
    if (what === "locate" && accept.isSuccess) {
      find.reset();
      accept.reset();
    }
    if (what === "find" || other) locate.reset();
    if (!app) return setAsking(asking === what ? null : what);
    try {
      const ticket = await pickFiles(what === "locate" ? "file" : "folder");
      if (ticket) (what === "locate" ? locate : find).mutate({ ticket });
    } catch (e) {
      if (e instanceof OldApp) setOldApp(true);
      else throw e;
    }
  };
  const busy = oldApp || locate.isPending || find.isPending || accept.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || !asking || !path.trim()) return;
    (asking === "locate" ? locate : find).mutate({ paths: [path.trim()] });
  };
  if (other && card)
    return (
      <div className="file-block__find">
        <div className="file-missing">
          <AnotherFile
            card={card}
            known={locate.variables}
            onChoose={() => void run("locate")}
            onAdded={(result) => {
              locate.reset();
              setAttached(result);
            }}
          />
        </div>
      </div>
    );
  const err = (other ? null : locate.error) ?? find.error ?? accept.error;
  const got = find.data;
  const offers = accept.isSuccess ? [] : (got?.other ?? []);
  const only = offers.length === 1 ? offers[0] : undefined;
  const buttons = (
    <div className="file-block__do">
      <Button
        size="sm"
        variant="outline"
        isDisabled={busy}
        onPress={() => accept.mutate({ no: offers.map((o) => o.id) })}
      >
        {t("docs.care.no")}
      </Button>
      <Button
        size="sm"
        isDisabled={busy || (!only && !picked.length)}
        onPress={() => accept.mutate({ ids: only ? [only.id] : picked })}
      >
        {t("docs.care.yes")}
      </Button>
    </div>
  );
  return (
    <div className="file-block__find">
      {gone && (
        <div className="file-missing">
          {other ? <span role="alert">{t("docs.file.other")}</span> : <span>{t("docs.file.missing")}</span>}
          <button type="button" className="smallbtn" onClick={() => void run("locate")} disabled={busy}>
            {t("docs.file.choose")}
          </button>
          {asking !== "find" && !offers.length && (
            <button type="button" className="smallbtn" onClick={() => void run("find")} disabled={busy}>
              {t("docs.file.do.find")}
            </button>
          )}
        </div>
      )}
      {attached && <AttachmentResult result={attached} missing={id} />}
      {!other && partly && <span className="muted">{t("error.partly")}</span>}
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
          <Button size="sm" type="submit" isDisabled={!path.trim() || busy}>
            {t(asking === "locate" ? "docs.file.do.locate" : "docs.file.do.find")}
          </Button>
        </form>
      )}
      {!offers.length && got?.total != null && (
        <p role="status">{t("docs.find.found", { found: got.found ?? 0, total: got.total })}</p>
      )}
      {got?.cut && <p role="status">{t("docs.held.narrower")}</p>}
      {only ? (
        <div className="file-block__same" data-single>
          <span>
            {t("docs.file.same", { name: only.name })}
            {only.card !== card && <small className="muted">{only.label}</small>}
          </span>
          {buttons}
        </div>
      ) : (
        offers.length > 0 && (
          <fieldset className="file-block__same">
            <legend>{t("source.state.other_file")}</legend>
            {offers.map((o) => (
              <Check
                key={o.id}
                checked={picked.includes(o.id)}
                disabled={busy}
                onChange={(on) => setPicked(on ? [...picked, o.id] : picked.filter((x) => x !== o.id))}
              >
                {`${o.name} · ${o.label}`}
              </Check>
            ))}
            {buttons}
          </fieldset>
        )
      )}
      {accept.data && accept.variables && "ids" in accept.variables && (
        <p role="status">{t("docs.added", { count: accept.data.added })}</p>
      )}
      <QuotesFound quotes={accept.data?.quotes} />
      {oldApp && <p role="status">{t("docs.old_app")}</p>}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </div>
  );
}
