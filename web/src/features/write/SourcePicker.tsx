import { Button } from "@heroui/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { contentUrl, type ObjectType, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { AuthedImg } from "../../ui/FileLink";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { fileVersion } from "../documents/fileVersion";
import { useLook } from "../documents/useLook";
import { MarkdownView, SelectQuote, SlidesView } from "../source/FileViews";
import { fileKind, useSheetNames } from "../source/kind";
import { SheetPreview } from "../source/SheetPreview";
import { fileType } from "../source/SourcePanel";
import { TextFragment } from "../source/TextFragment";
import type { DraftSource } from "./proposal";
import { uploadObject } from "./uploadObject";

const PdfPage = lazy(() => import("../source/PdfPage"));
const DocxView = lazy(() => import("../source/DocxView"));
type Obj = components["schemas"]["ObjectView"];

/** Bbox протяжкой по картинке: доли ширины и высоты, как селектор amemo. */
function BoxPick({ src, alt, onPick }: { src: string; alt: string; onPick: (b: string) => void }) {
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const rel = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  return (
    <div
      className="boxpick"
      onPointerDown={(e) => {
        start.current = rel(e);
        setBox({ ...start.current, w: 0, h: 0 });
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        const p = rel(e);
        const s = start.current;
        setBox({
          x: Math.min(s.x, p.x),
          y: Math.min(s.y, p.y),
          w: Math.abs(p.x - s.x),
          h: Math.abs(p.y - s.y),
        });
      }}
      onPointerUp={() => {
        start.current = null;
        if (box && box.w > 0.01 && box.h > 0.01)
          onPick([box.x, box.y, box.w, box.h].map((v) => v.toFixed(3)).join(","));
      }}
    >
      <AuthedImg src={src} alt={alt} draggable={false} />
      {box && (
        <span
          className="boxpick__rect"
          style={{
            left: `${box.x * 100}%`,
            top: `${box.y * 100}%`,
            width: `${box.w * 100}%`,
            height: `${box.h * 100}%`,
          }}
        />
      )}
    </div>
  );
}

/** «+ Источник» (разд. 5.4): файл (найти или загрузить), затем место по виду файла. */
export function SourcePicker({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (s: DraftSource) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<Obj | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [identifier, setIdentifier] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [quote, setQuote] = useState("");
  const [place, setPlace] = useState<{ type: string; value: string }[]>([]);
  const [type, setType] = useState<ObjectType | undefined>(undefined);
  const list = useInfiniteQuery({ ...q.objectPages(text, type), enabled: open && !chosen });
  const found = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [slide, setSlide] = useState(1);
  const fileInput = useRef<HTMLInputElement>(null);
  const session = useQuery(q.session());
  const own = !!session.data?.owner && !session.data?.role;
  // the list does not say where a file lies: the view of the chosen one does, and a file changed at its place gets its
  // present version there after the look (6.5). An upload is the version whose bytes were just read
  const asked = own && !!chosen && chosen.uploaded_version === undefined;
  const view = useQuery({ ...q.object(chosen?.id ?? ""), enabled: asked });
  const obj = (asked && view.data) || chosen;
  const latest = obj?.versions.at(-1);
  const present =
    obj?.uploaded_version === undefined
      ? obj && fileVersion(obj)
      : obj.versions.find((v) => v.n === obj.uploaded_version);
  const look = useLook(chosen?.id ?? "", present?.n ?? 1, asked && present?.state === "not_found");
  const looking = asked && (view.isLoading || look.isLoading);
  // until then there is no version: nothing is drawn or quoted from bytes that may be gone
  const version = looking ? undefined : present;
  // Cached page counts and sheet names in ObjectView describe the latest version.
  const pageCount = version === latest ? obj?.pages : undefined;
  const reset = () => {
    setChosen(null);
    setIdentifier("");
    setPrefix("");
    setSuffix("");
    setQuote("");
    setPlace([]);
    setPage(1);
    setSlide(1);
    setErr(null);
  };
  const kind = obj ? fileKind(obj) : null;
  const sheets = useSheetNames(
    obj?.id ?? "",
    kind === "sheet" ? version?.n : undefined,
    version === latest ? obj?.sheets : undefined,
  );
  const done = () => {
    if (!obj || !version) return;
    const selectors =
      kind === "pdf"
        ? [{ type: "page", value: String(page) }]
        : kind === "slides"
          ? [{ type: "slide", value: String(slide) }]
          : place;
    onPick({
      object: `obj:${obj.id}`,
      object_name: obj.original_name,
      object_version: version.n,
      ...(version.digest ? { digest: version.digest } : {}),
      media_type: obj.media_type,
      selectors,
      quote: quote || null,
      ...(quote ? { prefix, suffix } : {}),
    });
    reset();
    onClose();
  };

  return (
    <ModalOverlay
      isOpen={open}
      onOpenChange={(o) => {
        if (!o) {
          reset();
          onClose();
        }
      }}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal modal--wide">
        <Dialog className="modal__in" aria-label={t("pick.title")}>
          <Heading slot="title">{obj ? obj.original_name : t("pick.title")}</Heading>
          {err && (
            <p className="fielderr" role="alert">
              {err}
            </p>
          )}
          {!obj ? (
            <>
              <Fold summary={t("documents.identifier")}>
                <label>
                  {t("documents.identifier")}
                  <input value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
                </label>
                <label>
                  {t("pick.quote")}
                  <textarea value={quote} onChange={(e) => setQuote(e.target.value)} />
                </label>
                <button
                  type="button"
                  disabled={!identifier.trim()}
                  onClick={() => {
                    onPick({
                      object: "",
                      object_name: identifier,
                      object_version: 1,
                      identifier: identifier.trim(),
                      quote: quote || null,
                      selectors: [],
                    });
                    reset();
                    onClose();
                  }}
                >
                  {t("pick.done")}
                </button>
              </Fold>
              <div className="pick__find">
                <input
                  className="fld"
                  type="search"
                  aria-label={t("pick.search")}
                  placeholder={t("pick.search")}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <Button variant="outline" onPress={() => fileInput.current?.click()}>
                  <Icon name="plus" />
                  {t("pick.upload")}
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  hidden
                  aria-label={t("pick.upload")}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      const o = await uploadObject(f);
                      qc.invalidateQueries({ queryKey: ["objects"] });
                      qc.invalidateQueries({ queryKey: ["documents"] }); // a document has its card at once
                      setChosen(o);
                    } catch (x) {
                      setErr(x instanceof ApiError ? problemText(x) : (x as Error).message);
                    }
                  }}
                />
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: строка выбора рода файла, не поля формы */}
              <div className="rfilters" role="group" aria-label={t("pick.types")}>
                {([undefined, "pdf", "sheet", "doc", "slides", "image"] as const).map((k) => (
                  <button
                    key={k ?? "all"}
                    type="button"
                    className="chipbtn"
                    aria-pressed={type === k}
                    onClick={() => setType(k)}
                  >
                    {t(`pick.t_${k ?? "all"}`)}
                  </button>
                ))}
              </div>
              {list.isPending ? (
                <RegionState state="loading" />
              ) : !found.length ? (
                <p className="muted">{t("pick.nothing")}</p>
              ) : (
                <ul className="pick__list">
                  {found.map((o) => (
                    <li key={o.id}>
                      <button type="button" className="cite" onClick={() => setChosen(o)}>
                        <span className="ft" aria-hidden="true">
                          {fileType(o, i18n.language)}
                        </span>
                        <span className="cite__main">
                          <span>{o.original_name}</span>
                          <span className="muted">{o.logical_paths?.[0]}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                  {list.hasNextPage && (
                    <li className="rows__more">
                      <Button
                        variant="ghost"
                        isDisabled={list.isFetchingNextPage}
                        onPress={() => void list.fetchNextPage()}
                      >
                        {list.isFetchingNextPage ? t("records.loading_more") : t("records.more")}
                      </Button>
                    </li>
                  )}
                </ul>
              )}
            </>
          ) : (
            <div className="pick__place">
              {looking && <RegionState state="loading" />}
              {kind === "pdf" && version && (
                <>
                  <div className="pick__row">
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={page <= 1}
                      onPress={() => setPage((p) => p - 1)}
                      aria-label={t("pick.prev")}
                    >
                      ←
                    </Button>
                    <span>{t("source.page", { n: page })}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={!!pageCount && page >= pageCount}
                      onPress={() => setPage((p) => p + 1)}
                      aria-label={t("pick.next")}
                    >
                      →
                    </Button>
                    <span className="muted">{t("pick.select_hint")}</span>
                  </div>
                  <Suspense fallback={<RegionState state="loading" />}>
                    <div className="pick__preview">
                      <PdfPage
                        url={contentUrl(obj.id, version.n)}
                        page={page}
                        quotes={quote ? [quote] : []}
                        onSelectText={setQuote}
                      />
                    </div>
                  </Suspense>
                </>
              )}
              {kind === "sheet" && version && sheets.pending && <RegionState state="loading" />}
              {kind === "sheet" && version && !sheets.pending && (
                <>
                  <p className="muted">{t("pick.range_hint")}</p>
                  <SheetPreview
                    id={obj.id}
                    version={version.n}
                    sheets={sheets.names}
                    cited={[]}
                    onPick={(sheet, range) =>
                      setPlace([
                        { type: "sheet", value: sheet },
                        { type: "range", value: range },
                      ])
                    }
                  />
                  <label className="pick__row">
                    {t("pick.range")}
                    <input
                      className="fld"
                      value={place.find((p) => p.type === "range")?.value ?? ""}
                      placeholder="B4:C9"
                      onChange={(e) =>
                        setPlace([
                          {
                            type: "sheet",
                            value: place.find((p) => p.type === "sheet")?.value ?? sheets.names[0] ?? "",
                          },
                          { type: "range", value: e.target.value.toUpperCase() },
                        ])
                      }
                    />
                  </label>
                </>
              )}
              {kind === "image" && version && (
                <>
                  <p className="muted">{t("pick.box_hint")}</p>
                  <BoxPick
                    src={contentUrl(obj.id, version.n)}
                    alt={obj.original_name ?? ""}
                    onPick={(b) => setPlace([{ type: "bbox", value: b }])}
                  />
                </>
              )}
              {kind === "text" && version && (
                <>
                  <p className="muted">{t("pick.select_hint")}</p>
                  <div className="pick__preview">
                    <TextFragment
                      id={obj.id}
                      version={version.n}
                      quotes={quote ? [quote] : []}
                      onSelectText={(s, [a, b]) => {
                        setQuote(s);
                        setPlace([{ type: "lines", value: a === b ? String(a) : `${a}-${b}` }]);
                      }}
                    />
                  </div>
                </>
              )}
              {kind === "docx" && version && (
                <>
                  <p className="muted">{t("pick.select_hint")}</p>
                  <div className="pick__preview">
                    <SelectQuote onQuote={setQuote}>
                      <Suspense fallback={<RegionState state="loading" />}>
                        <DocxView
                          url={contentUrl(obj.id, version.n)}
                          quotes={quote ? [quote] : []}
                          fallback={
                            <TextFragment id={obj.id} version={version.n} quotes={quote ? [quote] : []} />
                          }
                        />
                      </Suspense>
                    </SelectQuote>
                  </div>
                </>
              )}
              {kind === "md" && version && (
                <>
                  <p className="muted">{t("pick.select_hint")}</p>
                  <div className="pick__preview">
                    <SelectQuote onQuote={setQuote}>
                      <MarkdownView id={obj.id} version={version.n} quotes={quote ? [quote] : []} />
                    </SelectQuote>
                  </div>
                </>
              )}
              {kind === "slides" && version && (
                <>
                  <p className="muted">{t("pick.select_hint")}</p>
                  <div className="pick__preview">
                    <SlidesView
                      id={obj.id}
                      version={version.n}
                      slide={slide}
                      onSlide={setSlide}
                      quotes={quote ? [quote] : []}
                      onSelectText={setQuote}
                    />
                  </div>
                </>
              )}
              {quote && (
                <Fold summary={t("documents.context")}>
                  <label>
                    {t("documents.prefix")}
                    <input value={prefix} onChange={(e) => setPrefix(e.target.value)} />
                  </label>
                  <label>
                    {t("documents.suffix")}
                    <input value={suffix} onChange={(e) => setSuffix(e.target.value)} />
                  </label>
                </Fold>
              )}
              {kind !== "sheet" && kind !== "image" && (
                <label className="pick__quote">
                  {t("pick.quote")}
                  <textarea
                    className="fld"
                    rows={2}
                    value={quote}
                    onChange={(e) => setQuote(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          <div className="editor__foot">
            {obj && (
              <Button className="pillbtn" onPress={done} isDisabled={!version}>
                {t("pick.done")}
              </Button>
            )}
            {obj && (
              <Button variant="ghost" onPress={reset}>
                {t("pick.other")}
              </Button>
            )}
            <Button
              variant="ghost"
              onPress={() => {
                reset();
                onClose();
              }}
            >
              {t("edit.cancel")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
