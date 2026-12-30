import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { lazy, type ReactNode, Suspense, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { contentUrl, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { SelectionPill } from "../../ui/amorph/SelectionPill";
import { AuthedImg } from "../../ui/FileLink";
import { Icon, type IconName } from "../../ui/icons";

import { RegionState } from "../../ui/RegionState";
import { type Bib, names, openLink, plainText, yearOf } from "../documents/card/bib";
import { fileVersion } from "../documents/fileVersion";
import { useLook } from "../documents/useLook";
import { DocumentActions } from "./DocumentActions";
import { useDocumentNames } from "./documentNames";
import { EditionLinks } from "./EditionLinks";
import { MarkdownView } from "./FileViews";
import { fileKind, useSheetNames } from "./kind";
import { MissingFile } from "./MissingFile";
import { SheetPreview } from "./SheetPreview";
import { TextFragment } from "./TextFragment";
import "../record/i18n/load";
import "./source.css";

const DocxView = lazy(() => import("./DocxView"));
const PdfPage = lazy(() => import("./PdfPage"));
const KeepCopy = lazy(() => import("./KeepCopy"));
const WAIT = <RegionState state="loading" skeleton={<div className="skeleton-row" />} />;

type Source = components["schemas"]["SourceView"];
/** Opens the document itself; behind: in a tab behind this one. */
type OpenDocument = (behind: boolean) => void;
type MarkedAction = (sheet?: string) => ReactNode;
type Selector = { type: string; value?: unknown; label?: string };
type Verdict = NonNullable<Source["verdict"]> | "none";

const VERDICT: Record<Verdict, [IconName, "ok" | "wait" | "bad" | "quiet"]> = {
  ok: ["check", "ok"],
  moved: ["check", "ok"],
  fuzzy: ["warn", "wait"],
  by_locator: ["warn", "wait"],
  unresolved: ["fault", "bad"],
  not_found: ["fault", "bad"],
  no_file: ["dash", "quiet"],
  no_text: ["dash", "quiet"],
  external: ["dash", "quiet"],
  error: ["fault", "bad"],
  none: ["dash", "quiet"],
};

const sel = (s: Source, type: string) =>
  (s.selectors as unknown as Selector[] | undefined)?.find((x) => x.type === type);

/** Тип файла коротко: PDF, XLSX, MD, САЙТ, ПИСЬМО. */
export function fileType(
  s: { media_type?: string | null; object_kind?: string; object_name?: string; original_name?: string },
  lang = "ru",
) {
  if (s.object_kind === "web") return lang.startsWith("en") ? "WEB" : "САЙТ";
  if (s.object_kind === "message") return lang.startsWith("en") ? "MAIL" : "ПИСЬМО";
  const name = s.object_name ?? s.original_name ?? "";
  const ext = name.includes(".") ? name.split(".").pop() : "";
  if (ext) return ext.toUpperCase().slice(0, 4);
  return (s.media_type ?? "").split("/").pop()?.toUpperCase().slice(0, 4) ?? "";
}

/** Место в файле словами: «страница 12», «лист В-2, B4:C9». */
export function placeText(selectors: unknown[] | undefined, t: TFunction) {
  const parts: string[] = [];
  for (const s of (selectors ?? []) as Selector[]) {
    // печатная страница — «с. 114», без подписи — «стр. файла 3» (7.2): сверка читает страницу файла
    if (s.type === "page")
      parts.push(s.label ? t("source.page_printed", { n: s.label }) : t("source.page_file", { n: s.value }));
    else if (s.type === "slide") parts.push(t("source.slide", { n: s.label ?? s.value }));
    else if (s.type === "sheet") parts.push(t("source.sheet", { name: s.value }));
    else if (s.type === "range") parts.push(String(s.value));
    else if (s.label || s.value) parts.push(String(s.label ?? s.value));
  }
  return parts.join(", ");
}

// без файла и без текста — не ошибка, а состояние: тихая черта и слово о файле
const STATE: Partial<Record<Verdict, string>> = {
  no_file: "docs.card.no_file",
  no_text: "source.state.only_in_file",
  not_found: "page.quote_none",
};

export function VerdictText({ verdict }: { verdict: Source["verdict"] | null | undefined }) {
  const { t } = useTranslation();
  const v: Verdict = verdict ?? "none";
  const [icon, tone] = VERDICT[v];
  return (
    <span className="status" data-tone={tone}>
      <Icon name={icon} />
      {t(STATE[v] ?? `source.verdict.${v}`)}
    </span>
  );
}

/** away: the bytes of the cited version are nowhere, only its stored text is shown; looking: it is not known yet;
 * onOpen: the page of a PDF stands alone, without its tools, and a press on it opens the document. */
function Viewer({
  s,
  here,
  away,
  looking,
  at,
  onOpen,
  onSwap,
  whenMarked,
}: {
  s: Source;
  here: boolean;
  away: boolean;
  looking: boolean;
  at?: string;
  onOpen?: OpenDocument;
  /** The page gives way to its text, or the text to the page: what was found in the first is no longer seen. */
  onSwap: () => void;
  whenMarked?: MarkedAction;
}) {
  const { t } = useTranslation();
  // слайд презентации — её страница (так же считает проверка службы)
  const found = s.verdict === "fuzzy" || s.verdict === "moved" ? s.page : undefined;
  const page = found || Number(sel(s, "page")?.value ?? sel(s, "slide")?.value ?? 0) || undefined;
  const kind = fileKind(s);
  const quotes = useMemo(() => (s.quote ? [s.quote] : []), [s.quote]);
  const [asText, setAsText] = useState(false);
  if (!here) {
    if (s.verdict === "no_file" && !s.quote) return null;
    return s.quote ? (
      <blockquote className="quote">{s.quote}</blockquote>
    ) : (
      <p className="muted">{t("source.no_preview")}</p>
    );
  }
  const url = at ?? contentUrl(s.object, s.object_version);
  const action = whenMarked?.();
  const sheet = (
    <Suspense fallback={WAIT}>
      <PdfPage url={url} page={page ?? 1} quotes={quotes} onOpen={onOpen} whenMarked={action} />
    </Suspense>
  );
  if (kind === "image" && !away)
    return <AuthedImg className="objimg" src={url} alt={s.object_name || t("edit.source_card")} />;
  if (kind === "pdf" && onOpen && !away) return looking ? WAIT : sheet;
  if (kind === "pdf") {
    // «Текст страницы» (spec, chapter 12): the words of the page instead of its picture; for a document from Zotero
    // the service takes Zotero's text, then the file, and keeps neither (6.8)
    return (
      <>
        <Button
          size="sm"
          variant="ghost"
          className="srcpanel__as-text"
          aria-pressed={asText}
          onPress={() => {
            onSwap();
            setAsText((v) => !v);
          }}
        >
          <Icon name="text" />
          {t("source.page_text")}
        </Button>
        {asText ? (
          <TextFragment
            id={s.object}
            version={s.object_version}
            page={page ?? 1}
            quotes={quotes}
            whenMarked={action}
          />
        ) : away ? null : looking ? (
          WAIT
        ) : (
          sheet
        )}
      </>
    );
  }
  if (sel(s, "range") || sel(s, "sheet")) {
    if (away) return null;
    return looking ? WAIT : <SheetSource s={s} whenMarked={whenMarked} />;
  }
  const props = { id: s.object, version: s.object_version, quotes, whenMarked: action };
  if (kind === "md") return <MarkdownView {...props} />;
  const text = <TextFragment {...props} page={page} />;
  if (kind === "docx" && !away) {
    if (looking) return WAIT;
    return (
      <Suspense fallback={WAIT}>
        <DocxView url={url} quotes={quotes} fallback={text} whenMarked={action} />
      </Suspense>
    );
  }
  return text;
}

/** Лист или диапазон таблицы: тот же просмотр, что на странице объекта; процитированные ячейки подсвечены. */
function SheetSource({ s, whenMarked }: { s: Source; whenMarked?: MarkedAction }) {
  const { t } = useTranslation();
  const o = useQuery(q.object(s.object));
  const names = useSheetNames(s.object, o.data ? s.object_version : undefined, o.data?.sheets);
  const sheet = String(sel(s, "sheet")?.value ?? "");
  const range = String(sel(s, "range")?.value ?? "");
  if (o.isPending || names.pending) return WAIT;
  const sheets = names.names;
  if (!sheets.length) return <p className="muted">{t("source.no_preview")}</p>;
  const checked = s.verdict === "fuzzy" || s.verdict === "moved";
  const found = checked && s.page ? sheets[s.page - 1] : undefined;
  const name = found ?? (sheet || (sheets[0] ?? ""));
  const missing = s.verdict === "not_found";
  const anchor = s.verdict === "fuzzy" ? s.anchor : checked || missing || !range ? s.quote : undefined;
  return (
    <SheetPreview
      key={name}
      id={s.object}
      version={s.object_version}
      sheets={sheets}
      cited={[{ sheet: name, range: sheet && sheet !== name ? "" : range }]}
      anchor={anchor}
      fallbackRange={missing}
      whenMarked={!s.quote || anchor ? whenMarked?.(name) : undefined}
    />
  );
}

/** The card that holds the cited file (lit-19): the source reads «Иванов, 2020, с. 12»; when the file is not here,
 * the DOI or address of the work is a link that opens only on a press, nothing is asked before (П6.32). */
function CardLine({ s, paged }: { s: Source; paged: boolean }) {
  const { t } = useTranslation();
  const ref = s.edition?.startsWith("atm:") || s.edition?.startsWith("ent:") ? s.edition : "";
  const card = useQuery({ ...q.record(ref), enabled: !!ref });
  const bib = (card.data?.payload as { bib?: Bib } | undefined)?.bib;
  if (!bib || typeof bib !== "object") return null;
  const who = names(bib.author ?? bib.editor)[0];
  const head = (who && (who.family || who.literal)) || plainText(bib["title-short"] ?? bib.title);
  const pageSel = !paged && sel(s, "page");
  const page = pageSel
    ? pageSel.label
      ? t("source.page_printed", { n: pageSel.label })
      : t("source.page_file", { n: pageSel.value })
    : "";
  const link = s.verdict === "no_file" ? openLink(bib) : null;
  return (
    <>
      <p className="srcpanel__card">{[head, yearOf(bib), page].filter(Boolean).join(", ")}</p>
      {link && (
        <a className="srcpanel__link" href={link} target="_blank" rel="noreferrer noopener">
          {link}
        </a>
      )}
    </>
  );
}

/** The text around the quote (lit-11) and `other`: when the file of the quote is not here, another file of the same
 * card that has the quote (6.5). */
function useAround(s: Source | undefined, own: boolean) {
  const file = !!s && s.object_kind !== "web" && s.object_kind !== "message";
  const quote = s?.quote ?? "";
  return useQuery({
    queryKey: ["around", s?.object, s?.object_version, s?.page ?? null, quote],
    enabled: own && file && !!quote,
    queryFn: async () =>
      data(
        await api.GET("/objects/{id}/around", {
          params: {
            path: { id: s?.object ?? "" },
            query: { version: s?.object_version ?? 1, quote, ...(s?.page ? { page: s.page } : {}) },
          },
        }),
      ),
    staleTime: 60_000,
  }).data;
}

type Around = NonNullable<ReturnType<typeof useAround>>;

/** «Другой файл той же работы» (6.5): its page with the quote, for a file that is not here. The verdict of the source
 * stays about its own file. */
function OtherFile({
  other,
  quote,
  mark,
}: {
  other: NonNullable<Around["other"]>;
  quote: string;
  mark: ReactNode;
}) {
  const { t } = useTranslation();
  const quotes = useMemo(() => [quote], [quote]);
  const pdf = fileKind({ original_name: other.name }) === "pdf";
  return (
    <section className="srcpanel__other" aria-label={t("source.state.other_file")}>
      <p>
        <span className="status" data-tone="quiet">
          <Icon name="file" />
          {t("source.state.other_file")}
        </span>
        <Link to="/object/$id" params={{ id: other.object }}>
          {other.name}
        </Link>
      </p>
      {pdf ? (
        <Suspense fallback={WAIT}>
          <PdfPage
            url={contentUrl(other.object, other.version)}
            page={other.page}
            quotes={quotes}
            whenMarked={mark}
          />
        </Suspense>
      ) : (
        <TextFragment
          id={other.object}
          version={other.version}
          page={other.page}
          quotes={quotes}
          whenMarked={mark}
        />
      )}
    </section>
  );
}

/** The quote with the text around it (lit-11): about 300 characters on each side, cut from the stored page text when
 * shown; only for the person of this service, by its own address. Text forgotten, or none: the quote alone. */
function Quote({ s, around }: { s: Source; around: Around["around"] | undefined }) {
  const got = s.prefix || s.suffix ? null : around;
  return (
    <blockquote className="srcpanel__quote">
      {s.prefix ?? (got?.before ? <span className="srcpanel__around">…{got.before}</span> : null)}
      <q>{s.quote}</q>
      {s.suffix ?? (got?.after ? <span className="srcpanel__around">{got.after}…</span> : null)}
    </blockquote>
  );
}

/** The file of a source as it is now (6.5); the verdict of the source is what its last check saw. `gone`: neither the
 * cited version nor the last one is found. `changed`: the file is here, but with other bytes and another text than the
 * quote was taken from. Both are said only after the service has looked (useLook); `looking` until then. `partly`: a
 * limit stopped that search. `last` is the version the search is for. `here`: the bytes can be shown; a check made
 * before the file came («no_file») does not hide a file that is here now. `waits`: it is not known yet who reads. */
function useFile(s: Source | undefined, own: boolean, waits: boolean) {
  const file = !!s && s.object_kind !== "web" && s.object_kind !== "message";
  const unseen = s?.verdict === "no_file";
  const id = s?.object ?? "";
  const n = s?.object_version ?? 1;
  const object = useQuery({ ...q.object(id), enabled: file && (own || unseen) });
  const last = own && file && !unseen && object.data ? fileVersion(object.data) : undefined;
  const cited = object.data?.versions.find((v) => v.n === n);
  const missing = !!last && cited?.state === "not_found";
  const look = useLook(id, n, missing);
  const away = missing && look.data?.here === false;
  const lost = last?.state === "not_found";
  const came = cited?.state === "copy" || cited?.state === "in_place" || cited?.state === "no_place";
  return {
    last,
    here: file && (!unseen || came),
    gone: away && lost,
    partly: away && lost && !!look.data?.partly,
    changed: away && !lost,
    looking: file && !unseen && (waits || (own && (object.isLoading || look.isLoading))),
  };
}

/** Where the web page of a source is, when it has a proper address. */
function webLink(s: Source): URL | undefined {
  if (s.object_kind !== "web" || !s.object_name) return undefined;
  try {
    const url = new URL(s.object_name);
    if (url.protocol === "https:" && !url.username && !url.password) return url;
  } catch {
    /* Older references can have a display name only. */
  }
  return undefined;
}

/** A page turn or a redraw can unmount the highlight without changing what the viewer found. */
function Marked({ address, set }: { address: string; set: (value: string) => void }) {
  useLayoutEffect(() => set(address), [address, set]);
  return null;
}

function useMatch(address: string) {
  const [found, setFound] = useState<string>();
  if (found && found !== address) setFound(undefined);
  const forget = () => setFound(undefined);
  return { address, found: found === address, forget, mark: <Marked address={address} set={setFound} /> };
}

/** A source and its file as it is now: who reads, whether the file is here, the text around the quote. */
export function useSource(s: Source | undefined, { index, at }: { index?: number; at?: string } = {}) {
  const session = useQuery(q.session());
  const own = !!session.data?.owner && !session.data?.role;
  const file = useFile(s, own, session.isLoading);
  const away = file.gone || file.changed;
  const address = JSON.stringify([
    index,
    s?.object,
    s?.object_version,
    s?.selectors,
    s?.page,
    s?.quote,
    s?.verdict === "fuzzy" ? s.anchor : null,
    at,
    away || !file.here,
  ]);
  return {
    own,
    ...file,
    away,
    at,
    around: useAround(s, own),
    match: useMatch(address),
  };
}
type Now = ReturnType<typeof useSource>;

/** What is known about the file here and now. */
export function SourceState({ s, now, quiet }: { s: Source; now: Now; quiet?: boolean }) {
  const { t } = useTranslation();
  const { own, last, here, gone, partly, changed } = now;
  const missing = gone || (!here && s.verdict === "no_file");
  const contradicted = now.match.found && (s.verdict === "not_found" || s.verdict === "by_locator");
  const verdict = <VerdictText verdict={s.verdict} />;
  return (
    <>
      <MissingFile
        key={s.object}
        id={s.object}
        version={last?.n ?? s.object_version}
        gone={missing}
        may={own && !!s.object && s.object_kind !== "web" && s.object_kind !== "message"}
        partly={partly}
      />
      {changed && (
        <span className="status" data-tone="wait">
          <Icon name="refresh" />
          {t("source.check.file_changed")}
        </span>
      )}
      {!missing && !quiet && !contradicted && s.verdict !== "no_file" && (
        <div className="srcpanel__state">
          {own && s.verdict === "no_text" ? (
            <Suspense fallback={verdict}>
              <KeepCopy key={`${s.object}-${s.object_version}`} id={s.object} version={s.object_version}>
                {verdict}
              </KeepCopy>
            </Suspense>
          ) : (
            verdict
          )}
        </div>
      )}
      {here && !gone && !s.witness && s.verdict === "no_file" && (
        <span className="muted">{t("source.check.unchecked")}</span>
      )}
      <CardLine s={s} paged={here && !now.away && fileKind(s) === "pdf"} />
    </>
  );
}

/** The page of a source with its quote; without a page the quote stands in its place. */
export function SourceSight({
  s,
  now,
  onOpen,
  whenMarked,
}: {
  s: Source;
  now: Now;
  onOpen?: OpenDocument;
  whenMarked?: MarkedAction;
}) {
  const { here, away, looking, around, match } = now;
  const other = away || !here ? around?.other : undefined;
  const alternative = useMatch(JSON.stringify([match.address, other?.object, other?.version]));
  const marked = match.found || alternative.found;
  const near = onOpen && here && !away && s.verdict === "fuzzy" && s.anchor;
  const file = s.object_kind !== "web" && s.object_kind !== "message";
  // the quote with the text around it; with no page to look at it takes the place of the page, not a second one
  const quote = !!s.quote && (!!s.prefix || !!s.suffix || file) && <Quote s={s} around={around?.around} />;
  const link = webLink(s);
  return (
    <>
      <div className="srcpanel__view">
        {/* a lost or changed file has no page to show: the quote in its place, the stored text after it */}
        {away && here && !marked && quote}
        {!here && quote ? (
          !marked && quote
        ) : (
          <Viewer
            key={match.address}
            s={near ? { ...s, quote: near } : s}
            whenMarked={(sheet) => (
              <>
                {match.mark}
                {near && whenMarked?.(sheet)}
              </>
            )}
            here={here}
            away={away}
            looking={looking}
            at={now.at}
            onOpen={onOpen}
            onSwap={match.forget}
          />
        )}
        {other && s.quote && (
          <OtherFile key={alternative.address} other={other} quote={s.quote} mark={alternative.mark} />
        )}
      </div>
      {here && !away && !onOpen && !marked && quote}
      {link ? (
        <a href={link.href} target="_blank" rel="noreferrer">
          {s.identifier ?? link.href}
        </a>
      ) : (
        s.identifier && <p>{s.identifier}</p>
      )}
    </>
  );
}

/** Панель источника справа от записи: что за файл, где цитата, нашлась ли — и сама страница. */
export function SourcePanel({
  sources,
  active,
  onActive,
}: {
  sources: Source[];
  active: number;
  onActive: (i: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const current = sources[Math.min(active, sources.length - 1)];
  const now = useSource(current, { index: active });
  const name = useDocumentNames(current ? [current] : []);
  if (!sources.length) {
    return (
      <aside className="srcpanel" aria-label={t("source.panel")}>
        <p className="muted">{t("source.none")}</p>
      </aside>
    );
  }
  const s = sources[Math.min(active, sources.length - 1)] as Source;
  const paged = now.here && !now.away && fileKind(s) === "pdf";
  const place = paged ? "" : placeText(s.selectors, t);
  return (
    <aside className="srcpanel" aria-label={t("source.panel")}>
      <header className="srcpanel__head">
        {sources.length > 1 && (
          <ToggleButtonGroup
            size="sm"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([String(active)])}
            onSelectionChange={(keys) => {
              const k = [...keys][0];
              if (k != null) onActive(Number(k));
            }}
            aria-label={t("source.panel")}
          >
            <SelectionPill className="chosen-mark" selected={String(active)} among={String(sources.length)} />
            {sources.map((x, i) => (
              <ToggleButton
                key={`${x.object}-${JSON.stringify(x.selectors)}`}
                id={String(i)}
                data-pill-key={i}
                aria-label={t("source.which", { n: i + 1 })}
              >
                {i > 0 && <ToggleButtonGroup.Separator />}
                {i + 1}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}
        <div className="srcpanel__file">
          <span className="ft" aria-hidden="true">
            {fileType(s, i18n.language)}
          </span>
          <span className="srcpanel__name">
            <strong>{name(s)}</strong>
            <span className="muted">
              {[place, t("source.version", { n: s.object_version })].filter(Boolean).join(" · ")}
            </span>
          </span>
        </div>
        <SourceState s={s} now={now} />
      </header>
      <SourceSight s={s} now={now} />
      <footer className="srcpanel__foot">
        <DocumentActions id={s.object} citedVersion={s.object_version} />
        <Link to="/object/$id" params={{ id: s.object }} className="navlink">
          <Icon name="file" />
          {t("source.open_page")}
        </Link>
        {now.here && !now.away && !now.looking && (
          <EditionLinks id={s.object} version={s.object_version} name={s.object_name} />
        )}
      </footer>
    </aside>
  );
}
