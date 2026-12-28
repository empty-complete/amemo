// The file line of a document and the deeds of its «⋯». A cloud file comes here only by a press (CloudFile).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { desktop } from "../../ui/desktop";
import { FileLink } from "../../ui/FileLink";
import { formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { useCopy } from "../../ui/useCopy";
import { DocumentActions } from "../source/DocumentActions";
import { FileState } from "../source/FileState";
import { MissingFile } from "../source/MissingFile";
import { ZoteroLink } from "../zotero/ZoteroLink";
import { CloudFile } from "./CloudFile";
import { Parts } from "./card/Parts";
import { fileVersion } from "./fileVersion";
import { useLook } from "./useLook";
import "../zotero/i18n/load";
import "./i18n/load";
import "./documents.css";

type ObjectView = components["schemas"]["ObjectView"];

export const fileName = (o: ObjectView) =>
  o.kind !== "file" && o.original_name
    ? o.original_name
    : (o.original_name || o.logical_paths?.[0] || "").split(/[\\/]/).at(-1);

export function ownCard(o: ObjectView) {
  const whole = o.cards?.filter((c) => !c.part && !c.cloud);
  return whole?.length === 1 ? whole[0] : undefined;
}

export function useFileTools(o: ObjectView) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = useQuery(q.session());
  const who = session.data;
  const owner = !!who?.owner && !who.role;
  const [details, setDetails] = useState<boolean | undefined>();
  const { copy: write, message } = useCopy(t("record.copy_failed"));
  const path = o.logical_paths?.[0] ?? o.url;
  const last = fileVersion(o);
  const agents = useMutation({
    mutationFn: async (allowed: boolean) =>
      data(await api.PUT("/objects/{id}/agents", { params: { path: { id: o.id } }, body: { allowed } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["object", o.id] }),
  });
  const forget = useMutation({
    mutationFn: async () =>
      data(await api.POST("/objects/{id}/forget-text", { params: { path: { id: o.id } } })),
    onSuccess: () => {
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
  const rows: MenuRow[] = [];
  if (last && who?.owner)
    rows.push({
      id: "document",
      label: t("edit.source_card"),
      checked: details,
      run: () => setDetails(!details),
    });
  if (path)
    rows.push({ id: "path", label: t("source.copy_path"), run: () => write(path, t("source.path_copied")) });
  // Access belongs to the file, even before its bytes have been read.
  if (owner && o.kind === "file")
    rows.push({
      id: "agents",
      label: t("docs.file.do.ai"),
      checked: !!o.agents,
      disabled: agents.isPending,
      run: () => agents.mutate(!o.agents),
    });
  if (owner && o.kind === "file" && last?.digest) {
    const keep = last.state !== "copy";
    if (
      !keep ||
      last.state === "in_place" ||
      last.state === "not_downloaded" ||
      last.state === "no_place" ||
      (last.state === "in_cloud" && o.cloud?.cached) ||
      o.zotero?.trash
    )
      rows.push({
        id: "copy",
        label: t(keep ? "docs.file.do.keep" : "docs.file.do.drop"),
        disabled: copy.isPending,
        run: () => copy.mutate({ n: last.n, keep }),
      });
    rows.push({
      id: "forget",
      label: t("docs.file.do.forget"),
      disabled: forget.isPending,
      step: (close) => (
        <>
          {!!o.cited_by?.length && <p>{t("docs.text.stay")}</p>}
          <Button
            size="sm"
            variant="danger"
            onPress={() => {
              close();
              forget.mutate();
            }}
          >
            {t("docs.text.do.forget")}
          </Button>
        </>
      ),
    });
  }
  if (who?.can_write && who.agent.startsWith("person:")) {
    const was = o.id.startsWith("obj:") ? o.id : `obj:${o.id}`;
    rows.push({
      id: "deviation",
      label: t("teamwork.deviation.menu"),
      run: () => void navigate({ to: "/new", search: { kind: "deviation", was } as never }),
    });
  }
  const err = agents.error ?? forget.error ?? copy.error;
  return {
    owner,
    menu: !session.isPending && rows.length > 0 && <StepMenu label={t("page.more")} rows={() => rows} />,
    after: (
      <>
        {message && <span role="status">{message}</span>}
        {copy.isSuccess && copy.variables?.keep && <p role="status">{t("docs.file.kept")}</p>}
        {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
        {/* Closing the deeds must leave a typed address, pages or a chosen file alone. */}
        {details !== undefined && who?.owner && (
          <div hidden={!details}>
            {owner && <Parts o={o} />}
            <DocumentActions id={o.id} page />
          </div>
        )}
      </>
    ),
  };
}

export function FileBlock({
  o,
  owner,
  onPreview,
  children,
}: {
  o: ObjectView;
  owner: boolean;
  onPreview?: () => void;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const last = fileVersion(o);
  const lost = last?.state === "not_found";
  const look = useLook(o.id, last?.n ?? 1, owner && lost);
  const who = useQuery(q.session());
  const state = lost && (who.isLoading || look.isLoading) ? null : last?.state;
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
  const app = Boolean(desktop()) && owner;
  const err = open.error ?? reveal.error;
  const pages = o.pages ? t("page.pages", { count: o.pages }) : "";
  const size = last?.size != null ? formatSize(last.size, i18n.language) : "";
  const name = fileName(o) || t("docs.file.title");
  const remote = !!o.cloud && last?.state === "in_cloud" && !o.cloud.cached;
  const file = o.kind === "file" && last;
  return (
    <section className="rec__sources file-block" aria-label={t("docs.file.title")}>
      {file && (
        <>
          <div className="rec__from" data-state={state}>
            <button type="button" className="golink" data-tip={o.logical_paths?.[0]} onClick={onPreview}>
              <Icon name="file" size={14} />
              <span>{name}</span>
              <Icon name="chev" size={14} />
            </button>
            {state && !["in_place", "copy", "not_found"].includes(state) ? (
              <FileState state={state} />
            ) : (
              <span className="muted">{[pages, size].filter(Boolean).join(", ")}</span>
            )}
            {/* «Открыть» looks again even if the last look found nothing. CloudFile fetches remote bytes. */}
            {file.digest &&
              !remote &&
              (app ? (
                <button type="button" className="smallbtn" onClick={() => open.mutate(file.n)}>
                  {t("docs.file.do.open")}
                </button>
              ) : (
                <FileLink
                  className="navlink"
                  href={contentUrl(o.id, file.n)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("docs.file.do.open")}
                </FileLink>
              ))}
            {app && file.digest && (
              <button type="button" className="smallbtn" onClick={() => reveal.mutate(file.n)}>
                {t("docs.file.do.reveal")}
              </button>
            )}
            {o.zotero && <ZoteroLink place={o.zotero} className="file-block__zotero" />}
          </div>
          <MissingFile
            id={o.id}
            version={file.n}
            card={o.cards?.find((c) => !c.part && !c.cloud)?.id.replace(/^atm:/, "")}
            gone={state === "not_found"}
            may={owner}
            partly={lost && look.data?.partly}
          />
          {o.cloud && <CloudFile key={o.id} o={o} owner={owner} />}
          {o.zotero?.trash && <p className="file-block__trash">{t("zotero.trash")}</p>}
          {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
        </>
      )}
      {children}
    </section>
  );
}
