import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { api, data } from "../../api/client";
import { errorText, problemFromResponse } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { FileButton } from "../../ui/FileButton";
import { Fold } from "../../ui/Fold";
import { EditionLinks } from "./EditionLinks";

type S = components["schemas"];
type Doc = S["DocumentEntry"];
function useDocumentOwner() {
  const identity = useQuery(q.session());
  return identity.data?.owner ? identity.data.base : undefined;
}

function Connections({ doc, owner }: { doc: Doc; owner: string }) {
  const { t } = useTranslation();
  const [graph, setGraph] = useState(false);
  const params = { path: { id: doc.id } };
  const list = useInfiniteQuery({
    queryKey: ["document-atoms", owner, doc.id, doc.count],
    enabled: !graph,
    gcTime: 0,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      data(await api.GET("/documents/{id}/atoms", { params: { ...params, query: { offset: pageParam } } })),
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const map = useQuery({
    queryKey: ["document-graph", owner, doc.id, doc.count],
    enabled: graph,
    gcTime: 0,
    queryFn: async () => data(await api.GET("/documents/{id}/graph", { params })),
  });
  const nodes = map.data?.items ?? [];
  const radius = Math.max(130, nodes.length * 7);
  const points = new Map(
    nodes.map((n, i) => [
      "atm:" + n.id,
      {
        x: radius + 25 + radius * Math.cos((2 * Math.PI * i) / nodes.length),
        y: radius + 25 + radius * Math.sin((2 * Math.PI * i) / nodes.length),
      },
    ]),
  );
  return (
    <section>
      <button type="button" aria-pressed={graph} onClick={() => setGraph(!graph)}>
        {t(graph ? "documents.list" : "documents.graph")}
      </button>
      {(graph ? map.error : list.error) && <p role="alert">{t("chat.offline")}</p>}
      {graph && map.data && !map.error ? (
        <svg
          viewBox={`0 0 ${2 * radius + 50} ${2 * radius + 50}`}
          role="img"
          aria-label={t("documents.graph")}
        >
          {map.data.edges.map((e) => {
            const a = points.get(e.src),
              b = points.get(e.dst);
            return (
              a &&
              b && (
                <line key={JSON.stringify(e)} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="currentColor">
                  <title>{e.rel}</title>
                </line>
              )
            );
          })}
          {nodes.map((n) => {
            const point = points.get("atm:" + n.id);
            return (
              point && (
                <circle key={n.id} data-atom={n.id} cx={point.x} cy={point.y} r={8} fill="currentColor">
                  <title>{n.label}</title>
                </circle>
              )
            );
          })}
        </svg>
      ) : (
        !graph &&
        !list.error && (
          <>
            <ul>
              {list.data?.pages
                .flatMap((p) => p.items)
                .map((a) => (
                  <li key={a.id}>
                    <Link to="/atom/$ref" params={{ ref: "atm:" + a.id }}>
                      {a.label}
                    </Link>
                  </li>
                ))}
            </ul>
            {list.hasNextPage && (
              <button type="button" onClick={() => void list.fetchNextPage()}>
                {t("documents.more")}
              </button>
            )}
          </>
        )
      )}
    </section>
  );
}

type DocumentContext = { revision?: string; citedVersion?: number };

function Actions({ doc, owner, revision, citedVersion }: { doc: Doc; owner: string } & DocumentContext) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const params = { path: { id: doc.id } };
  const [members, setMembers] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [action, setAction] = useState<"archive" | "remote" | null>(null);
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<S["DocumentConsequences"] | null>(null);
  const refresh = async () => {
    setFile(null);
    setAction(null);
    setPreview(null);
    await qc.invalidateQueries({
      predicate: (q) =>
        [
          "document",
          "documents",
          "document-graph",
          "document-atoms",
          "object",
          "objects",
          "record",
          "review",
          "document-candidates",
        ].includes(String(q.queryKey[0])),
    });
  };
  const replace = useMutation({
    mutationFn: async () => {
      if (!file) return;
      const staged = await apiFetch("/api/v1/documents/" + encodeURIComponent(doc.id) + "/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      if (!staged.ok) throw await problemFromResponse(staged);
      const attachment: S["DocumentAttachment"] = await staged.json();
      return data(
        await api.POST("/documents/{id}/versions", {
          params,
          body: { expected_version: doc.version, attachment: attachment.attachment },
        }),
      );
    },
    onSuccess: refresh,
    onError: () => void qc.invalidateQueries({ queryKey: ["document", owner, doc.id] }),
  });
  const preference = useMutation({
    mutationFn: async (confirm: boolean) => {
      if (!action) throw Error();
      return data(
        await api.POST("/documents/{id}/preference", {
          params,
          body: {
            action,
            url: action === "remote" ? url : undefined,
            expected_version: doc.version,
            fingerprint: confirm ? preview?.fingerprint : undefined,
          },
        }),
      );
    },
    onSuccess: (r, confirm) => {
      if (confirm) void refresh();
      else setPreview(r);
    },
  });
  const [checking, setChecking] = useState(false);
  const candidates = useQuery({
    queryKey: ["document-candidates", owner, doc.id, revision, doc.version],
    enabled: checking && !!revision,
    gcTime: 0,
    queryFn: async () =>
      data(
        await api.GET("/documents/{id}/revisions/{revision}/candidates", {
          params: { path: { id: doc.id, revision: revision ?? "" } },
        }),
      ),
  });
  const err = replace.error ?? preference.error ?? candidates.error;
  return (
    <section>
      <p>
        {doc.name} · v{doc.version}
        {doc.size != null && ` · ${doc.size} B`}
      </p>
      <button type="button" aria-expanded={members} onClick={() => setMembers(!members)}>
        {t("documents.atoms", { count: doc.count })}
      </button>
      {members && <Connections doc={doc} owner={owner} />}
      {doc.url && (
        <a href={doc.url} target="_blank" rel="noreferrer">
          {doc.url}
        </a>
      )}
      {doc.kind === "file" && (
        <>
          {citedVersion !== doc.version && <EditionLinks id={doc.id} version={doc.version} name={doc.name} />}
          {revision && (
            <button type="button" onClick={() => setChecking(true)}>
              {t("documents.recheck")}
            </button>
          )}
          {checking && candidates.data && !candidates.error && (
            <ul>
              {candidates.data.items.map((hit, i) => (
                <li key={String(i)}>
                  {hit
                    ? t("documents.hit", { page: hit.page, start: hit.start, end: hit.end })
                    : t("documents.ambiguous")}
                </li>
              ))}
            </ul>
          )}
          {doc.manage && (
            <FileButton chosen={file?.name} onFiles={(files) => setFile(files[0] ?? null)}>
              {t("documents.newfile")}
            </FileButton>
          )}
          {file && (
            <button type="button" disabled={replace.isPending} onClick={() => replace.mutate()}>
              {t("documents.replace", { version: doc.version, name: file.name })}
            </button>
          )}
        </>
      )}
      {doc.manage && (
        <Fold summary={t("documents.manage")}>
          {(["remote", "archive"] as const).map((a) => (
            <button
              key={a}
              type="button"
              onClick={() => {
                setAction(a);
                setPreview(null);
              }}
            >
              {t("documents." + a)}
            </button>
          ))}
          {action === "remote" && (
            <label>
              {t("documents.remoteUrl")}
              <input
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setPreview(null);
                }}
              />
            </label>
          )}
          {action && !preview && (
            <button type="button" disabled={preference.isPending} onClick={() => preference.mutate(false)}>
              {t("research.preview")}
            </button>
          )}
          {preview && (
            <>
              <p>
                {t("documents.consequences", {
                  version: preview.version,
                  revisions: preview.revisions,
                  bytes: preview.bytes_freed,
                })}{" "}
                {preview.url}
              </p>
              {!preview.allowed && <p>{t("documents.protected")}</p>}
              <button
                type="button"
                disabled={!preview.allowed || preference.isPending}
                onClick={() => preference.mutate(true)}
              >
                {t("dialogue.confirm")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAction(null);
                  setPreview(null);
                }}
              >
                {t("documents.cancel")}
              </button>
            </>
          )}
        </Fold>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}

export function DocumentActions({ id, ...context }: { id: string } & DocumentContext) {
  const owner = useDocumentOwner();
  const [expanded, setExpanded] = useState(false);
  const { t } = useTranslation();
  const doc = useQuery({
    queryKey: ["document", owner, id],
    enabled: !!owner && expanded,
    gcTime: 0,
    retry: false,
    // a file id answers DocumentEntry; a card id (lit-15) never comes from this panel
    queryFn: async () => data(await api.GET("/documents/{id}", { params: { path: { id } } })) as Doc,
  });
  if (!owner) return null;
  return (
    <>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t("documents.manage")}
      </button>
      {expanded && doc.error && <p role="alert">{errorText(doc.error, t("chat.offline"))}</p>}
      {expanded && doc.data && !doc.error && (
        <Actions key={owner + id + doc.data.version} doc={doc.data} owner={owner} {...context} />
      )}
    </>
  );
}

export function DocumentsPanel() {
  const { t } = useTranslation();
  const owner = useDocumentOwner();
  const docs = useInfiniteQuery({
    queryKey: ["documents", owner],
    enabled: !!owner,
    initialPageParam: 0,
    gcTime: 0,
    queryFn: async ({ pageParam }) =>
      // with offset the service answers the earlier list of files (DocumentList)
      data(await api.GET("/documents", { params: { query: { offset: pageParam } } })) as S["DocumentList"],
    getNextPageParam: (last) => last.next ?? undefined,
  });
  if (!owner) return null;
  if (docs.error) return <p role="alert">{errorText(docs.error, t("chat.offline"))}</p>;
  return (
    <section>
      {docs.data?.pages
        .flatMap((p) => p.items)
        .map((doc) => (
          <Actions key={doc.id + doc.version} doc={doc} owner={owner} />
        ))}
      {docs.hasNextPage && (
        <button type="button" onClick={() => void docs.fetchNextPage()}>
          {t("documents.more")}
        </button>
      )}
      {docs.data && !docs.data.pages[0]?.items.length && <p>{t("documents.empty")}</p>}
    </section>
  );
}
