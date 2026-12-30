import { Button } from "@heroui/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, problemText } from "../../api/errors";
import { contentUrl, type ObjectType, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { AuthedImg } from "../../ui/FileLink";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { fileVersion } from "../documents/fileVersion";
import { folderOf } from "../documents/folderOf";
import { useLook } from "../documents/useLook";
import { MarkdownView, SelectQuote, SlidesView } from "../source/FileViews";
import { fileKind, useSheetNames } from "../source/kind";
import { findQuote, normalize, type Pos } from "../source/quote";
import type { PickText } from "../source/Selection";
import { SheetPreview } from "../source/SheetPreview";
import { fileType } from "../source/SourcePanel";
import { TextFragment } from "../source/TextFragment";
import type { DraftSource } from "./proposal";
import { uploadObject } from "./uploadObject";
import "../documents/i18n/load";
import "./i18n/load";

const PdfPage = lazy(() => import("../source/PdfPage"));
const DocxView = lazy(() => import("../source/DocxView"));
type Obj = components["schemas"]["ObjectView"];

/** При небольшой правке узнаём выделение по общему началу и концу. */
function smallEdit(before: string, after: string) {
  const a = normalize(before);
  const b = normalize(after);
  const length = Math.min(a.length, b.length);
  let start = 0;
  let end = 0;
  while (start < length && a[start] === b[start]) start++;
  while (start + end < length && a.at(-1 - end) === b.at(-1 - end)) end++;
  const total = Math.max(a.length, b.length);
  return start + end > 0 && total - start - end <= Math.max(1, total / 4);
}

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

/** Длинное имя раскрывается в прокручиваемой части окна, крестик остаётся на месте. */
function PdfTitle({
  name,
  panel,
  expanded,
  onExpand,
}: {
  name: string;
  panel: string;
  expanded: boolean;
  onExpand: (show: boolean) => void;
}) {
  const title = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = title.current;
    if (!el) return;
    const measure = () => {
      const text = el.querySelector("span");
      // Если уже раскрывали, при повороте не убираем кнопку из-под фокуса.
      if (text && text.scrollWidth > el.clientWidth) setClipped(true);
    };
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    measure();
    return () => resize.disconnect();
  }, []);
  useLayoutEffect(() => {
    const modal = title.current?.closest(".modal");
    if (!expanded || !modal) return;
    modal.scrollTop = 0;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || modal.querySelector(".pdf[data-full]")) return;
      e.preventDefault();
      e.stopPropagation();
      onExpand(false);
      title.current?.querySelector("button")?.focus();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [expanded, onExpand]);
  const text = <span data-tip="">{name}</span>;
  return (
    <span ref={title} className="pick__title">
      {clipped || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panel : undefined}
          onClick={() => onExpand(!expanded)}
        >
          {text}
          <Icon name="chev" size={16} />
        </button>
      ) : (
        text
      )}
    </span>
  );
}

/** В очень низком окне после сжатия листа прокручивается сама рамка. Учитываем её закреплённые края
 * и при смене фокуса, и когда клавиатура или вторая строка действий меняет доступную высоту. */
function usePdfWindow(pdf: boolean) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = place.current;
    if (!pdf || !body) return;
    const modal = body.closest<HTMLElement>(".modal");
    const bar = modal?.querySelector(".modal__bar");
    const foot = modal?.querySelector(".modal__foot");
    if (!modal || !bar || !foot) return;
    const overlay = modal.parentElement;
    const screen = window.visualViewport;
    const reveal = () => {
      const field = document.activeElement;
      if (!field || !body.contains(field) || field.closest("[data-full]")) return;
      const box = field.getBoundingClientRect();
      const top = bar.getBoundingClientRect().bottom + 2;
      const bottom = foot.getBoundingClientRect().top - 2;
      if (box.bottom > bottom) modal.scrollTop += box.bottom - bottom;
      else if (box.top < top) modal.scrollTop += box.top - top;
    };
    // React Aria задаёт высоту. С клавиатурой видимая часть экрана может также сдвинуться.
    const move = () => {
      if (!screen || !overlay) return;
      overlay.style.setProperty("--pick-top", `${screen.offsetTop}px`);
      overlay.style.setProperty("--pick-left", `${screen.offsetLeft}px`);
      const right = Math.max(0, window.innerWidth - screen.width - screen.offsetLeft);
      overlay.style.setProperty("--pick-right", `${right}px`);
      reveal();
    };
    move();
    screen?.addEventListener("scroll", move);
    screen?.addEventListener("resize", move);
    const resize = new ResizeObserver(reveal);
    for (const el of [modal, bar, body, foot]) resize.observe(el);
    body.addEventListener("focusin", reveal);
    return () => {
      resize.disconnect();
      body.removeEventListener("focusin", reveal);
      screen?.removeEventListener("scroll", move);
      screen?.removeEventListener("resize", move);
      for (const key of ["--pick-top", "--pick-left", "--pick-right"]) overlay?.style.removeProperty(key);
    };
  }, [pdf]);
  return place;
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
  const [showName, setShowName] = useState(false);
  const fullName = useId();
  const owner = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [identifier, setIdentifier] = useState("");
  const [linkQuote, setLinkQuote] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [quote, setQuote] = useState("");
  const [canSelect, setCanSelect] = useState(false);
  const [selection, setSelection] = useState<{ text: string; spans: string[]; anchor?: Pos }>();
  const [place, setPlace] = useState<{ type: string; value: string }[]>([]);
  const [type, setType] = useState<ObjectType | undefined>(undefined);
  const list = useInfiniteQuery({ ...q.objectPages(text, type), enabled: open && !chosen });
  const found = list.data?.pages.flatMap((p) => p.items) ?? [];
  const [slide, setSlide] = useState(1);
  const fileInput = useRef<HTMLInputElement>(null);
  // Пока читается файл, можно выбрать другой источник, в том числе вернуться к уже открытой ссылке.
  const upload = useRef(0);
  useLayoutEffect(() => {
    if (!open) upload.current++;
  }, [open]);
  const leaveUpload = () => {
    upload.current++;
    setErr(null);
  };
  const choose = (file: Obj) => {
    leaveUpload();
    setChosen(file);
  };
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
  const resetFile = () => {
    leaveUpload();
    setChosen(null);
    setShowName(false);
    setPrefix("");
    setSuffix("");
    setQuote("");
    setCanSelect(false);
    setSelection(undefined);
    setPlace([]);
    setPage(1);
    setSlide(1);
  };
  const close = () => {
    resetFile();
    setIdentifier("");
    setLinkQuote("");
    onClose();
  };
  const kind = obj ? fileKind(obj) : null;
  const pdf = kind === "pdf";
  const placeRef = usePdfWindow(pdf);
  const sheets = useSheetNames(
    obj?.id ?? "",
    kind === "sheet" ? version?.n : undefined,
    version === latest ? obj?.sheets : undefined,
  );
  const hint = <p className="muted pick__hint">{t("pick.select_hint")}</p>;
  const pdfQuote: PickText = (text, n, spans, anchor) => {
    // При прокрутке дальний лист освобождается. Для правки храним только текст листа выделения.
    setSelection({ text, spans, anchor });
    setQuote(text);
    setPlace([{ type: "page", value: String(n) }]);
  };
  const changeQuote = (text: string) => {
    setQuote(text);
    if (
      selection &&
      (!smallEdit(selection.text, text) || !findQuote(selection.spans, text, undefined, selection.anchor))
    ) {
      setSelection(undefined);
      setPlace([]);
    }
  };
  const quotePage = Number(place[0]?.value) || page;
  const done = () => {
    if (!obj || !version) return;
    const editor = owner.current?.closest(".editor__fields");
    const selectors =
      kind === "pdf"
        ? [{ type: "page", value: String(quotePage) }]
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
    close();
    if (editor) {
      // При первом добавлении прежняя кнопка исчезает, её место занимает кнопка у списка источников.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body && !active.closest(".modal-overlay[inert]")) return;
        editor.querySelector<HTMLElement>(".srcs + .addprop, .srcfld__go")?.focus();
      });
    }
  };

  const context = quote && (
    <Fold summary={t(pdf ? "sourcePicker.context" : "documents.context")}>
      <label>
        {t(pdf ? "sourcePicker.before" : "documents.prefix")}
        <input className="fld" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
      </label>
      <label>
        {t(pdf ? "sourcePicker.after" : "documents.suffix")}
        <input className="fld" value={suffix} onChange={(e) => setSuffix(e.target.value)} />
      </label>
    </Fold>
  );
  const field = (
    <label className="pick__quote">
      <span>{t(pdf ? "captureFiles.quote" : "pick.quote")}</span>
      <textarea
        className="fld"
        rows={2}
        placeholder={pdf && canSelect ? t("sourcePicker.select") : undefined}
        value={quote}
        onChange={(e) => changeQuote(e.target.value)}
      />
    </label>
  );
  const title = obj?.original_name ?? t("pick.title");
  const dialog = (
    <Window
      title={
        pdf ? (
          <PdfTitle name={title} panel={fullName} expanded={showName} onExpand={setShowName} />
        ) : (
          title
        )
      }
      label={t("pick.title")}
      isOpen={open}
      onOpenChange={(o) => !o && close()}
      className={pdf ? "modal modal--page pick-pdf" : "modal modal--page"}
    >
      {err && (
        <p className="fielderr" role="alert">
          {err}
        </p>
      )}
      {!obj ? (
        <>
          <Fold summary={t("docs.source_link")} onOpenChange={(expanded) => expanded && leaveUpload()}>
            <label>
              <input
                className="fld"
                aria-label={t("docs.source_link")}
                value={identifier}
                onFocus={leaveUpload}
                onChange={(e) => {
                  leaveUpload();
                  setIdentifier(e.target.value);
                }}
              />
            </label>
            <label>
              {t("pick.quote")}
              <textarea
                className="fld"
                value={linkQuote}
                onFocus={leaveUpload}
                onChange={(e) => {
                  leaveUpload();
                  setLinkQuote(e.target.value);
                }}
              />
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
                  quote: linkQuote || null,
                  selectors: [],
                });
                close();
              }}
            >
              {t("pick.add")}
            </button>
          </Fold>
          <div className="pick__find">
            <input
              ref={search}
              className="fld"
              type="search"
              aria-label={t("pick.search")}
              placeholder={t("sourcePicker.find")}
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
                e.currentTarget.value = "";
                const request = ++upload.current;
                setErr(null);
                try {
                  const o = await uploadObject(f);
                  qc.invalidateQueries({ queryKey: ["objects"] });
                  qc.invalidateQueries({ queryKey: ["documents"] }); // a document has its card at once
                  if (request === upload.current) choose(o);
                } catch (x) {
                  if (request !== upload.current) return;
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
              {found.map((o) => {
                const folder = folderOf(o.logical_paths?.[0] ?? "");
                return (
                  <li key={o.id}>
                    <button type="button" className="cite" onClick={() => choose(o)}>
                      <span className="ft" aria-hidden="true">
                        {fileType(o, i18n.language)}
                      </span>
                      <span className="cite__main">
                        <span>{o.original_name}</span>
                        {folder && <span className="muted">{folder}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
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
        <div ref={placeRef} className="pick__place">
          {pdf && showName && (
            <p className="pick__name" id={fullName}>
              {title}
            </p>
          )}
          {looking && <RegionState state="loading" />}
          {pdf && version && (
            <Suspense fallback={<RegionState state="loading" />}>
              <div className="pick__preview">
                <PdfPage
                  onSelectable={setCanSelect}
                  url={contentUrl(obj.id, version.n)}
                  page={1}
                  quotePage={quotePage}
                  quoteAnchor={selection?.anchor}
                  onPage={setPage}
                  quotes={quote ? [quote] : []}
                  onSelectText={pdfQuote}
                />
              </div>
            </Suspense>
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
            <div className="pick__preview">
              <TextFragment
                hint={hint}
                id={obj.id}
                version={version.n}
                quotes={quote ? [quote] : []}
                onSelectText={(s, [a, b]) => {
                  setQuote(s);
                  setPlace([{ type: "lines", value: a === b ? String(a) : `${a}-${b}` }]);
                }}
              />
            </div>
          )}
          {kind === "docx" && version && (
            <div className="pick__preview">
              <SelectQuote onQuote={setQuote}>
                <Suspense fallback={<RegionState state="loading" />}>
                  <DocxView
                    hint={hint}
                    url={contentUrl(obj.id, version.n)}
                    quotes={quote ? [quote] : []}
                    fallback={
                      <TextFragment
                        hint={hint}
                        id={obj.id}
                        version={version.n}
                        quotes={quote ? [quote] : []}
                      />
                    }
                  />
                </Suspense>
              </SelectQuote>
            </div>
          )}
          {kind === "md" && version && (
            <div className="pick__preview">
              <SelectQuote onQuote={setQuote}>
                <MarkdownView hint={hint} id={obj.id} version={version.n} quotes={quote ? [quote] : []} />
              </SelectQuote>
            </div>
          )}
          {kind === "slides" && version && (
            <div className="pick__preview">
              <SlidesView
                hint={hint}
                id={obj.id}
                version={version.n}
                slide={slide}
                onSlide={setSlide}
                quotes={quote ? [quote] : []}
                onSelectText={setQuote}
              />
            </div>
          )}
          {pdf ? (
            <div className="pick__edit">
              {field}
              {context}
            </div>
          ) : (
            <>
              {context}
              {kind !== "sheet" && kind !== "image" && field}
            </>
          )}
        </div>
      )}
      <WindowFoot>
        <Button size="sm" variant="outline" onPress={close}>
          {t("edit.cancel")}
        </Button>
        {obj && (
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              resetFile();
              if (pdf) requestAnimationFrame(() => search.current?.focus());
            }}
          >
            {t("pick.other")}
          </Button>
        )}
        {obj && (
          <Button className="pillbtn" onPress={done} isDisabled={!version}>
            {t("pick.add")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
  return (
    <>
      {pdf && <span ref={owner} hidden />}
      {dialog}
    </>
  );
}
