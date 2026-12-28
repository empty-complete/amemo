import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { type ApiError, errorText, problemText } from "../../api/errors";
import { contentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { AuthedImg } from "../../ui/FileLink";
import { formatDate, formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { KindChip } from "../../ui/KindChip";
import { RegionState } from "../../ui/RegionState";
import { summaryOf, textOf } from "../../ui/textOf";
import { useCopy } from "../../ui/useCopy";
import { useKindVocab } from "../crystals/kindVocab";
import { FileBlock } from "../documents/FileBlock";
import { fileVersion } from "../documents/fileVersion";
import { Highlights } from "../documents/Highlights";
import { useLook } from "../documents/useLook";
import { Body } from "../record/Body";
import { wikiTarget } from "../record/ref";
import { DocumentActions } from "./DocumentActions";
import "../record/record.css";
import { kindLabel, recordPath } from "../records/RecordLinks";
import { FileState } from "./FileState";
import { MarkdownView, SlidesView } from "./FileViews";
import { fileKind, useSheetNames } from "./kind";
import { type CitedRange, SheetPreview } from "./SheetPreview";
import { fileType, placeText, VerdictText } from "./SourcePanel";
import { TextFragment } from "./TextFragment";
import { quoteDraft } from "./toRecord";
import "./source.css";

const PdfPage = lazy(() => import("./PdfPage"));
const DocxView = lazy(() => import("./DocxView"));

type Obj = components["schemas"]["ObjectView"];
type Cite = components["schemas"]["ObjectCitation"];
type Selector = { type: string; value?: string; label?: string };
const sels = (c: Cite) => c.selectors as unknown as Selector[];

/** Имя файла как заголовок: без подчёркиваний и расширения. */
export const fileTitle = (o: Obj) =>
  (o.original_name ?? o.url ?? o.id).replace(/_/g, " ").replace(/\.[a-z0-9]+$/i, "");

/** Что в файле ещё не разобрано: листы и страницы без цитат, если разбор частичный. */
export function unparsed(o: Obj, pageWord: (n: number) => string): string[] {
  if (o.status !== "partial") return [];
  const cited = o.cited_by ?? [];
  if (o.sheets?.length) {
    const used = new Set(
      cited.flatMap((c) =>
        sels(c)
          .filter((s) => s.type === "sheet")
          .map((s) => s.value),
      ),
    );
    return o.sheets.filter((s) => !used.has(s));
  }
  if (o.pages) {
    const used = new Set(
      cited.flatMap((c) =>
        sels(c)
          .filter((s) => s.type === "page")
          .map((s) => Number(s.value)),
      ),
    );
    return Array.from({ length: o.pages }, (_, i) => i + 1)
      .filter((n) => !used.has(n))
      .map(pageWord);
  }
  return [];
}

/** «Попросить агента» разобрать то, что не разобрано: задача через POST /tasks; агенты берут её через MCP. */
function AskAgent({ object, version, what }: { object: string; version: number; what: string[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const tasks = useQuery(q.tasks(object));
  const busy = tasks.data?.some((x) => x.state === "open" || x.state === "claimed");
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        isDisabled={busy}
        onPress={async () => {
          try {
            await api.POST("/tasks", { body: { kind: "parse", object, version, note: what.join(", ") } });
            setMsg(t("source.task_set"));
            qc.invalidateQueries({ queryKey: ["tasks", object] });
          } catch (e) {
            setMsg(problemText(e as ApiError));
          }
        }}
      >
        {busy ? t("source.task_open") : t("source.ask_agent")}
      </Button>
      <span role="status" className="muted">
        {msg}
      </span>
    </>
  );
}

function Brief({ objectId }: { objectId: string }) {
  const notes = useQuery(q.about(`obj:${objectId}`));
  // бриф — заметка, которая ссылается на файл как на источник (about у атома ведёт только на сущности)
  const first = notes.data?.items.find((r) => r.kind_or_class === "note");
  const rec = useQuery({ ...q.record(first?.ref ?? ""), enabled: !!first });
  const { t, i18n } = useTranslation();
  const p = rec.data?.payload;
  if (!p) return null;
  const md = [summaryOf(p, i18n.language), textOf(p, i18n.language)].filter(Boolean).join("\n\n");
  return (
    <section className="widget" aria-label={t("source.brief")}>
      <h2>{t("source.brief")}</h2>
      <Body text={md} target={wikiTarget} />
      {first && (
        <Link className="muted" {...recordPath(first.ref)}>
          {first.label}
        </Link>
      )}
    </section>
  );
}

function ObjectView_({ o }: { o: Obj }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const session = useQuery(q.session());
  const kinds = useKindVocab();
  const own = !!session.data?.owner && !session.data?.role;
  const { copy, message } = useCopy(t("record.copy_failed"));
  const navigate = useNavigate();
  // a file put back to earlier bytes: the version at its path is read and quoted (documents-lookup-3)
  const last = fileVersion(o);
  // the file itself is not here: no preview reads its bytes (a text preview still serves from the stored text); a
  // file that a cloud drive keeps only online waits for «Открыть»: a preview would start its download
  const online = last?.state === "not_downloaded";
  const file = last && last.state !== "not_found" && !online ? last : undefined;
  const look = useLook(o.id, last?.n ?? 1, own && last?.state === "not_found");
  // «Файла здесь нет» is said after the owner's look; until it is known who reads, nobody has looked
  const looking = last?.state === "not_found" && (session.isLoading || look.isLoading);
  const path = o.logical_paths?.[0] ?? o.url ?? null;
  const cited = o.cited_by ?? [];
  const ranges: CitedRange[] = useMemo(
    () =>
      cited.flatMap((c) => {
        const sheet = sels(c).find((s) => s.type === "sheet")?.value;
        const range = sels(c).find((s) => s.type === "range")?.value;
        return sheet && range ? [{ sheet, range, label: c.record.label }] : [];
      }),
    [cited],
  );
  const pageQuotes = useMemo(() => {
    const first = sels(cited[0] ?? ({ selectors: [] } as never)).find((s) => s.type === "page");
    const n = Number(first?.value ?? 1);
    return {
      page: n,
      quotes: cited
        .filter((c) => sels(c).some((s) => s.type === "page" && Number(s.value) === n))
        .flatMap((c) => (c.quote ? [c.quote] : [])),
    };
  }, [cited]);
  const rest = unparsed(o, (n) => t("source.page", { n }));
  const name = o.original_name ?? o.url ?? o.id;
  const kind = fileKind(o);
  const sheets = useSheetNames(o.id, kind === "sheet" ? last?.n : undefined, o.sheets);
  // первый процитированный слайд — с него начинается просмотр презентации
  const [slide, setSlide] = useState(() => {
    const first = (o.cited_by ?? [])
      .flatMap((c) => (c.selectors as unknown as { type: string; value?: unknown }[] | undefined) ?? [])
      .find((x) => x.type === "slide");
    return Number(first?.value) || 1;
  });

  return (
    <article className="note objpage" aria-labelledby="obj-title">
      <div className="note__bar">
        <span className="ft" aria-hidden="true">
          {fileType(o, lang)}
        </span>
        <span className="crumbs">{t("source.panel")}</span>
        <DeviateFromFile objectId={o.id} />
      </div>
      <h1 id="obj-title" className="title">
        {fileTitle(o)}
      </h1>

      <dl className="props" aria-label={t("source.props")}>
        <div className="prop">
          <dt className="k">
            <Icon name="file" size={14} />
            <span>{t("record.p_kind")}</span>
          </dt>
          <dd className="v">
            {fileType(o, lang)}
            {o.status && <span className="muted">· {t(`source.status.${o.status}`)}</span>}
          </dd>
        </div>
        {path && (
          <div className="prop">
            <dt className="k">
              <Icon name="folder" size={14} />
              <span>{t("source.path")}</span>
            </dt>
            <dd className="v">
              <code className="code">{path}</code>
              <Button size="sm" variant="ghost" onPress={() => copy(path, t("source.path_copied"))}>
                <Icon name="copy" />
                {t("source.copy_path")}
              </Button>
              <span role="status" aria-live="polite" className="muted">
                {message}
              </span>
            </dd>
          </div>
        )}
        {last && (
          <div className="prop">
            <dt className="k">
              <Icon name="history" size={14} />
              <span>{t("source.versions")}</span>
            </dt>
            <dd className="v">
              {t("source.v_line", {
                n: last.n,
                date: formatDate(last.recorded_at, lang),
                size: formatSize(last.size, lang),
              })}
            </dd>
          </div>
        )}
        {(o.sheets?.length || o.pages) && (
          <div className="prop">
            <dt className="k">
              <Icon name="stack" size={14} />
              <span>{o.sheets?.length ? t("source.sheets") : t("source.pages")}</span>
            </dt>
            <dd className="v">{o.sheets?.length ? o.sheets.join(", ") : o.pages}</dd>
          </div>
        )}
      </dl>

      <Brief objectId={o.id} />

      <div className="widgets">
        <FileBlock o={o} type={fileType(o, lang)} owner={own} />

        {own && <Highlights id={o.id} />}

        <section className="widget" aria-label={t("source.preview")}>
          <h2>{t("source.preview")}</h2>
          {looking && <RegionState state="loading" />}
          {last && !file && !looking && (
            <p className="muted">{t(online ? "source.state.not_downloaded" : "source.state.not_here")}</p>
          )}
          {file && kind === "pdf" ? (
            <Suspense fallback={<RegionState state="loading" />}>
              <div className="objpdf">
                <PdfPage
                  url={contentUrl(o.id, file.n)}
                  page={pageQuotes.page}
                  quotes={pageQuotes.quotes}
                  onQuote={(p) =>
                    void navigate({ to: "/new", search: { draft: quoteDraft(o, file, p) } as never })
                  }
                />
              </div>
            </Suspense>
          ) : file && kind === "sheet" ? (
            sheets.pending ? (
              <RegionState state="loading" />
            ) : sheets.names.length ? (
              <SheetPreview id={o.id} version={file.n} sheets={sheets.names} cited={ranges} />
            ) : (
              <p className="muted">{t("source.no_preview")}</p>
            )
          ) : file && kind === "image" ? (
            <AuthedImg className="objimg" src={contentUrl(o.id, file.n)} alt={name} />
          ) : file && kind === "docx" ? (
            <Suspense fallback={<RegionState state="loading" />}>
              <DocxView
                url={contentUrl(o.id, file.n)}
                quotes={[]}
                fallback={<TextFragment id={o.id} version={file.n} quotes={[]} />}
              />
            </Suspense>
          ) : last && kind === "md" ? (
            <MarkdownView id={o.id} version={last.n} quotes={[]} />
          ) : last && kind === "slides" ? (
            <SlidesView id={o.id} version={last.n} slide={slide} onSlide={setSlide} quotes={[]} />
          ) : last && o.kind === "file" ? (
            <TextFragment id={o.id} version={last.n} quotes={[]} />
          ) : (
            <p className="muted">{t("source.no_preview")}</p>
          )}
        </section>
      </div>

      <div className="widgets">
        {cited.length > 0 && (
          <section className="widget" aria-label={t("source.cited_by")}>
            <h2>{t("source.cited_by")}</h2>
            <ul className="cites">
              {cited.map((c) => (
                <li key={`${c.record.ref}-${JSON.stringify(c.selectors)}`}>
                  <Link {...recordPath(c.record.ref)} className="cite">
                    {c.record.kind && (
                      <KindChip kind={c.record.kind} label={kindLabel(kinds.data, c.record.kind, lang)} />
                    )}
                    <span className="cite__main">
                      <span>{c.record.label}</span>
                      <span className="muted">
                        {placeText(c.selectors, t)}
                        {c.quote ? ` · «${c.quote}»` : ""}
                      </span>
                    </span>
                    <VerdictText verdict={c.verdict} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="widget" aria-label={t("source.versions")}>
          <h2>{t("source.versions")}</h2>
          <ol className="hist">
            {[...o.versions].reverse().map((v) => (
              <li key={v.n}>
                <time dateTime={v.recorded_at}>{formatDate(v.recorded_at, lang)}</time>
                <span>
                  {t("source.version", { n: v.n })}
                  {v.size != null && ` · ${formatSize(v.size, lang)}`}
                  <FileState state={v.state} />
                </span>
                <span className="muted">{v.cited_by ? t("source.v_cited", { count: v.cited_by }) : ""}</span>
              </li>
            ))}
          </ol>
        </section>

        {o.status === "partial" && (
          <section className="widget" aria-label={t("source.unparsed")}>
            <h2>{t("source.unparsed")}</h2>
            {rest.length ? (
              <div className="rels">
                {rest.map((r) => (
                  <span key={r} className="pill">
                    {r}
                  </span>
                ))}
                <AskAgent object={o.id} version={last?.n ?? 1} what={rest} />
              </div>
            ) : (
              <p className="muted">{t("source.nothing_unparsed")}</p>
            )}
          </section>
        )}
      </div>
      {last && (
        <footer className="foot">
          {/* the file opens from the block «Файл» above: one «Открыть» on the page */}
          <DocumentActions id={o.id} />
          <span className="spacer" />
          <code className="ref">{o.id}</code>
        </footer>
      )}
    </article>
  );
}

/** Страница источника (разд. 5.12): свойства и путь, превью с цитатами, кто ссылается, версии, что не разобрано. */
/** «Записать отклонение» от файла: документ или чертёж становится тем, что «было». */
function DeviateFromFile({ objectId }: { objectId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const session = useQuery(q.session());
  if (!session.data?.can_write || !session.data.agent.startsWith("person:")) return null;
  const was = objectId.startsWith("obj:") ? objectId : `obj:${objectId}`;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="objpage__deviate"
      onPress={() => void navigate({ to: "/new", search: { kind: "deviation", was } as never })}
    >
      {t("teamwork.deviation.menu")}
    </Button>
  );
}

export function ObjectPage({ objectId }: { objectId: string }) {
  const { t } = useTranslation();
  const o = useQuery(q.object(objectId));
  if (o.isPending) return <RegionState state="loading" />;
  if (o.isError)
    return (
      <RegionState
        state="error"
        message={errorText(o.error, t("region.offline"))}
        retry={() => o.refetch()}
      />
    );
  return <ObjectView_ o={o.data} />;
}
