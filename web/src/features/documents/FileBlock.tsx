// The block «Файл» on the page of a document (literature, lit-6): what the file is (type, pages, size), «Открыть»,
// «В папке» in the desktop app (the service finds the file at its place and hands it over by a ticket), «Для агентов» (the
// box object_agents: programs read a file the person added from their own folder only while it is ticked) and under
// «Ещё» the fingerprint and «Забыть текст» (lit-11: the text of pages goes for good, quotes stay). A file from Zotero
// (lit-35) has «В Zotero» (zotero://select opens its item in Zotero) and, while the item lies in Zotero's trash, the
// line «В корзине Zotero.». On a card (lit-18), when the file is not here, the DOI or the address of the work as a
// link: it opens in the browser on a press, nothing is asked before (П6.32). Under «Ещё» also «Хранить копию» and
// «Убрать копию» (lit-10a): a copy only by a press; it goes only when the same file lies in a place that counts.
// A file of a cloud crystal (lit-31) has the part CloudFile: who sent it, «Открыть» from the cloud, «Забрать файл».
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { desktop } from "../../ui/desktop";
import { FileLink } from "../../ui/FileLink";
import { Unfold } from "../../ui/Fold";
import { formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { FileState } from "../source/FileState";
import { fileKind } from "../source/kind";
import { ZoteroLink } from "../zotero/ZoteroLink";
import { CloudFile } from "./CloudFile";
import { Parts } from "./card/Parts";
import { FindFiles } from "./FindFiles";
import { fileVersion } from "./fileVersion";
import { useLook } from "./useLook";
import "../zotero/i18n/load";
import "./i18n/load";
import "./documents.css";

type ObjectView = components["schemas"]["ObjectView"];

/** States of a file that is not on this computer: the card offers the work's link instead. */
const AWAY = new Set(["not_here", "no_file", "not_found", "in_cloud"]);

export function FileBlock({
  o,
  type,
  owner,
  link,
  viewer = false,
}: {
  o: ObjectView;
  type: string;
  owner: boolean;
  /** The DOI or address of the work, shown when the file is not here. */
  link?: string | null;
  /** On a card: «Читать» leads to the page of the file, where a passage goes «В запись» (read-5 pages-0). */
  viewer?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [more, setMore] = useState(false);
  // a file put back to earlier bytes: the version at its path stands for the file (documents-pages-6)
  const last = fileVersion(o);
  // «Не найден» only after the service looked for the file and at what lies in its place now
  const lost = last?.state === "not_found";
  const look = useLook(o.id, last?.n ?? 1, owner && lost);
  // only the owner's look asks the service: until it is known who reads, nothing is said either
  const who = useQuery(q.session());
  const state = lost && (who.isLoading || look.isLoading) ? null : last?.state;
  // «Указать» and «Найти» stay once the file was not found: the file they bind is «На месте» at once, and their
  // answer («Найдено 1 из 3») must still be read
  const [finding, setFinding] = useState(false);
  if (state === "not_found" && !finding) setFinding(true);
  const open = useMutation({
    mutationFn: async (version: number) => {
      const ticket = data(
        await api.POST("/documents/{id}/open", { params: { path: { id: o.id } }, body: { version } }),
      );
      await desktop()?.core.invoke("open_document", ticket);
    },
    // the press looked for the file: a file that is back at its place loses «Не найден»
    onSuccess: () => void client.invalidateQueries({ queryKey: ["object", o.id] }),
  });
  const reveal = useMutation({
    mutationFn: async (version: number) => {
      const { ticket } = data(
        await api.POST("/documents/{id}/reveal", { params: { path: { id: o.id } }, body: { version } }),
      );
      await desktop()?.core.invoke("show_document", { ticket });
    },
    onSuccess: () => void client.invalidateQueries({ queryKey: ["object", o.id] }),
  });
  const agents = useMutation({
    mutationFn: async (allowed: boolean) =>
      data(await api.PUT("/objects/{id}/agents", { params: { path: { id: o.id } }, body: { allowed } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["object", o.id] }),
  });
  const [forgetting, setForgetting] = useState(false);
  const forget = useMutation({
    mutationFn: async () =>
      data(await api.POST("/objects/{id}/forget-text", { params: { path: { id: o.id } } })),
    onSuccess: () => {
      setForgetting(false);
      void client.invalidateQueries({ queryKey: ["object", o.id] });
      void client.invalidateQueries({ queryKey: ["around"] });
    },
  });
  const copy = useMutation({
    mutationFn: async ({ n, keep }: { n: number; keep: boolean }) => {
      const params = { params: { path: { id: o.id, n } } };
      return data(
        keep
          ? await api.POST("/objects/{id}/versions/{n}/copy", params)
          : await api.DELETE("/objects/{id}/versions/{n}/copy", params),
      );
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["object", o.id] });
      void client.invalidateQueries({ queryKey: ["documents"] });
    },
  });
  const linkLine = link ? (
    <a className="file-block__link" href={link} target="_blank" rel="noreferrer noopener">
      {link}
    </a>
  ) : null;
  if (o.kind !== "file" || !last?.digest)
    return linkLine ? (
      <section className="widget file-block" aria-label={t("docs.file.title")}>
        <h2>{t("docs.file.title")}</h2>
        {linkLine}
      </section>
    ) : null;
  const cited = (o.cited_by?.length ?? 0) > 0;
  const size = formatSize(last.size, i18n.language);
  const info = o.pages ? t("docs.file.info", { type, pages: o.pages, size }) : `${type} · ${size}`;
  const app = Boolean(desktop()) && owner;
  const err = open.error ?? reveal.error ?? agents.error ?? forget.error ?? copy.error;
  // the own card of the whole file, also when the file itself was sent to a cloud crystal; a card of a cloud crystal
  // takes no file from here
  const card = o.cards?.find((c) => !c.part && !c.cloud)?.id.replace(/^atm:/, "");
  return (
    <section className="widget file-block" aria-label={t("docs.file.title")}>
      <h2>{t("docs.file.title")}</h2>
      <p className="file-block__info">
        <span>{info}</span>
        <FileState state={state} />
      </p>
      {owner && finding && <FindFiles id={o.id} version={last.n} card={card} />}
      {o.cloud && <CloudFile o={o} owner={owner} />}
      <div className="file-block__do">
        {/* a file of a cloud crystal that is not here opens by «Открыть» of CloudFile: it brings the bytes first */}
        {/* «Не найден» is what the last look saw: the press looks again, so «Открыть» stays (read-13 records-0) */}
        {o.cloud && last.state === "in_cloud" && !o.cloud.cached ? null : app ? (
          <Button size="sm" variant="secondary" onPress={() => open.mutate(last.n)}>
            {t("docs.file.do.open")}
          </Button>
        ) : (
          <FileLink className="navlink" href={contentUrl(o.id, last.n)} target="_blank" rel="noreferrer">
            {t("docs.file.do.open")}
          </FileLink>
        )}
        {viewer && fileKind(o) === "pdf" && (
          <Link className="file-block__read" to="/object/$id" params={{ id: o.id }}>
            {t("docs.file.do.read")}
          </Link>
        )}
        {o.zotero && <ZoteroLink place={o.zotero} className="file-block__zotero" />}
        {app && (
          <Button size="sm" variant="ghost" onPress={() => reveal.mutate(last.n)}>
            <Icon name="folder" />
            {t("docs.file.do.reveal")}
          </Button>
        )}
        {owner && (
          <Check checked={o.agents ?? false} onChange={(v) => agents.mutate(v)} disabled={agents.isPending}>
            {t("docs.file.do.ai")}
          </Check>
        )}
        <Button size="sm" variant="ghost" aria-expanded={more} onPress={() => setMore(!more)}>
          <Icon name="more" />
          {t("docs.file.do.more")}
        </Button>
      </div>
      {owner && <Parts o={o} />}
      {AWAY.has(state ?? "") && linkLine}
      {o.zotero?.trash && (
        // the trash is the last moment the file is whole (spec 9.4): «Хранить копию» stands beside the line
        <p className="file-block__trash">
          <span>{t("zotero.trash")}</span>
          {owner && last.state !== "copy" && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => copy.mutate({ n: last.n, keep: true })}
              isDisabled={copy.isPending}
            >
              <Icon name="archive" />
              {t("docs.file.do.keep")}
            </Button>
          )}
        </p>
      )}
      <Unfold open={more}>
        <dl className="file-block__more">
          <dt>{t("docs.file.fingerprint")}</dt>
          <dd>
            <code className="code">{last.digest}</code>
          </dd>
        </dl>
      </Unfold>
      <Unfold open={more && owner}>
        <div className="file-block__do">
          {last.state === "copy" ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => copy.mutate({ n: last.n, keep: false })}
              isDisabled={copy.isPending}
            >
              {t("docs.file.do.drop")}
            </Button>
          ) : (
            (last.state === "in_place" ||
              last.state === "not_downloaded" ||
              last.state === "no_place" ||
              (last.state === "in_cloud" && o.cloud?.cached)) && (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => copy.mutate({ n: last.n, keep: true })}
                isDisabled={copy.isPending}
              >
                <Icon name="archive" />
                {t("docs.file.do.keep")}
              </Button>
            )
          )}
          <Button size="sm" variant="ghost" onPress={() => setForgetting(!forgetting)}>
            <Icon name="trash" />
            {t("docs.file.do.forget")}
          </Button>
          {forgetting && (
            <>
              {cited && <span>{t("docs.text.stay")}</span>}
              <Button
                size="sm"
                variant="danger"
                onPress={() => forget.mutate()}
                isDisabled={forget.isPending}
              >
                {t("docs.text.do.forget")}
              </Button>
            </>
          )}
        </div>
      </Unfold>
      {copy.isSuccess && copy.variables?.keep && <p role="status">{t("docs.file.kept")}</p>}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
