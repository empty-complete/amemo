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
import { KindChip } from "../../ui/KindChip";
import { RegionState } from "../../ui/RegionState";
import { summaryOf, textOf } from "../../ui/textOf";
import { useKindVocab } from "../crystals/kindVocab";
import { FileBlock, fileName, ownCard, useFileTools } from "../documents/FileBlock";
import { fileVersion } from "../documents/fileVersion";
import { Highlights } from "../documents/Highlights";
import { Beside, useBeside } from "../record/Beside";
import { Body } from "../record/Body";
import { Facts, useValues } from "../record/Facts";
import { Frame } from "../record/Frame";
import { LineFold } from "../record/LineFold";
import { wikiTarget } from "../record/ref";
import { kindLabel, recordPath } from "../records/RecordLinks";
import { MarkdownView, SlidesView } from "./FileViews";
import { fileKind, useSheetNames } from "./kind";
import { type CitedRange, SheetPreview } from "./SheetPreview";
import { placeText, VerdictText } from "./SourcePanel";
import { TextFragment } from "./TextFragment";
import { quoteDraft } from "./toRecord";
import "../record/record.css";
import "./source.css";

const PdfPage = lazy(() => import("./PdfPage"));
const DocxView = lazy(() => import("./DocxView"));

type Obj = components["schemas"]["ObjectView"];
type Cite = components["schemas"]["ObjectCitation"];
type Selector = { type: string; value?: string; label?: string };
const sels = (c: Cite) => c.selectors as unknown as Selector[];

/** Имя файла как заголовок, если нет своей карточки. */
export function fileTitle(o: Obj) {
  const name = fileName(o);
  const title = o.kind === "file" ? name?.replace(/_/g, " ").replace(/\.[a-z0-9]+$/i, "") : name;
  return ownCard(o)?.label || title || o.url || "";
}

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
    <section className="rec__text" aria-label={t("source.brief")}>
      <Body text={md} target={wikiTarget} />
      {first && (
        <Link className="muted" {...recordPath(first.ref)}>
          {first.label}
        </Link>
      )}
    </section>
  );
}

function Card({ view }: { view: components["schemas"]["RecordView"] }) {
  const values = useValues(view, false);
  return <Facts view={view} values={values} />;
}

function Reader({ o }: { o: Obj }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const last = fileVersion(o);
  // Пока сам файл недоступен, читаем только сохранённый текст.
  const file =
    last?.state === "not_found" ||
    last?.state === "not_downloaded" ||
    (o.cloud && last?.state === "in_cloud" && !o.cloud.cached)
      ? undefined
      : last;
  const cited = o.cited_by ?? [];
  const ranges: CitedRange[] = useMemo(
    () =>
      cited.flatMap((c) => {
        const sheet = sels(c).find((s) => s.type === "sheet")?.value;
        const range = sels(c).find((s) => s.type === "range")?.value;
        return sheet && range ? [{ sheet, range }] : [];
      }),
    [cited],
  );
  const pageQuotes = useMemo(() => {
    const first = cited.flatMap(sels).find((s) => s.type === "page");
    const n = Number(first?.value ?? 1);
    return {
      page: n,
      quotes: cited
        .filter((c) => sels(c).some((s) => s.type === "page" && Number(s.value) === n))
        .flatMap((c) => (c.quote ? [c.quote] : [])),
    };
  }, [cited]);
  const kind = fileKind(o);
  const sheets = useSheetNames(o.id, kind === "sheet" ? file?.n : undefined, o.sheets);
  const [slide, setSlide] = useState(() => {
    const first = cited.flatMap(sels).find((s) => s.type === "slide");
    return Number(first?.value) || 1;
  });
  if (!last) return null;
  if (file && kind === "pdf")
    return (
      <div className="objpdf">
        <PdfPage
          url={contentUrl(o.id, file.n)}
          page={pageQuotes.page}
          quotes={pageQuotes.quotes}
          onQuote={(p) => void navigate({ to: "/new", search: { draft: quoteDraft(o, file, p) } as never })}
        />
      </div>
    );
  if (file && kind === "sheet") {
    if (sheets.pending) return <RegionState state="loading" />;
    if (sheets.names.length)
      return <SheetPreview id={o.id} version={file.n} sheets={sheets.names} cited={ranges} />;
    return <p className="muted">{t("page.failed")}</p>;
  }
  if (file && kind === "image")
    return <AuthedImg className="objimg" src={contentUrl(o.id, file.n)} alt={fileName(o) ?? ""} />;
  const text = (
    <TextFragment
      id={o.id}
      version={last.n}
      quotes={[]}
      empty={<p className="muted">{t(file ? "source.verdict.no_text" : "page.text_failed")}</p>}
    />
  );
  if (file && kind === "docx") return <DocxView url={contentUrl(o.id, file.n)} quotes={[]} fallback={text} />;
  if (kind === "md") return <MarkdownView id={o.id} version={last.n} quotes={[]} />;
  if (kind === "slides")
    return <SlidesView id={o.id} version={last.n} slide={slide} onSlide={setSlide} quotes={[]} />;
  return text;
}

function Citations({ cited }: { cited: Cite[] }) {
  const { t, i18n } = useTranslation();
  const kinds = useKindVocab();
  return (
    <ul className="cites">
      {cited.map((c) => (
        <li key={`${c.record.ref}-${c.version}-${JSON.stringify(c.selectors)}-${c.quote}`}>
          <Link {...recordPath(c.record.ref)} className="cite">
            {c.record.kind && (
              <KindChip kind={c.record.kind} label={kindLabel(kinds.data, c.record.kind, i18n.language)} />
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
  );
}

function ObjectView_({ o }: { o: Obj }) {
  const { t, i18n } = useTranslation();
  const { owner, menu, after } = useFileTools(o);
  const reader = useBeside<boolean>();
  const card = ownCard(o);
  const record = useQuery({ ...q.record(card?.id ?? ""), enabled: !!card });
  const title = fileTitle(o) || t("edit.source_card");
  const p = record.data?.payload;
  const md = [summaryOf(p, i18n.language), textOf(p, i18n.language)].filter(Boolean).join("\n\n");
  const cited = (o.cited_by ?? []).filter((c) => c.record.ref !== card?.id);
  const count = new Set(cited.map((c) => c.record.ref)).size;
  const rest = unparsed(o, (n) => t("source.page", { n }));
  return (
    <Frame
      name={title}
      label="obj-title"
      tools={menu}
      beside={
        reader.place && (
          <Beside name={fileName(o) || title} onFold={reader.close}>
            <Suspense fallback={<RegionState state="loading" />}>
              <Reader o={o} />
            </Suspense>
          </Beside>
        )
      }
    >
      <h1 id="obj-title" className="rec__title">
        {card ? <Link {...recordPath(card.id)}>{title}</Link> : title}
      </h1>
      {md ? (
        <div className="rec__text">
          <Body text={md} target={wikiTarget} />
        </div>
      ) : (
        <Brief objectId={o.id} />
      )}
      <FileBlock o={o} owner={owner} onPreview={() => reader.open(true)}>
        {after}
      </FileBlock>
      {record.data && <Card view={record.data} />}
      <div className="links">
        {count > 0 && (
          <LineFold name="quoted" word={t("docs.quoted")} count={count}>
            <Citations cited={cited} />
          </LineFold>
        )}
        {owner && <Highlights id={o.id} />}
        {rest.length > 0 && (
          <LineFold name="unparsed" word={t("source.unparsed")} count={rest.length}>
            <p>{rest.join(", ")}</p>
            <AskAgent object={o.id} version={fileVersion(o)?.n ?? 1} what={rest} />
          </LineFold>
        )}
      </div>
    </Frame>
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
  return <ObjectView_ key={o.data.id} o={o.data} />;
}
