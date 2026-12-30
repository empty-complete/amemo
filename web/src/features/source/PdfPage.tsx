// PDF целиком: страницы по прокрутке (холст pdf.js и слой текста поверх рисуются только рядом с видимой областью,
// дальние освобождают холст — память не растёт с каждой страницей). Открывается на странице цитаты, цитата
// подсвечена. Номер страницы, переход, «на весь экран». Модуль грузится лениво.

import { Button } from "@heroui/react";
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, TextLayer } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { authHeaders } from "../../api/auth";
import { IconButton } from "../../ui/IconButton";

import { markRange, scrollWithin } from "./mark";
import {
  addPage,
  drawRatio,
  type Layout,
  MIN_READ,
  type PageSize,
  pageInView,
  pageScale,
  pdfFit,
  pickerLeft,
  quoteLeft,
} from "./pdfFit";
import { findQuote, type Pos } from "./quote";
import { type Picked, type PickText, Selection, usePickerSelection } from "./Selection";
import "../record/i18n/load";

GlobalWorkerOptions.workerSrc = workerUrl;
const ORIGINAL_KEY = "amemo.pdf_original";

const docs = new Map<string, Promise<PDFDocumentProxy>>();
const open = (url: string) => {
  let p = docs.get(url);
  if (!p) {
    // pdf.js 6 не генерирует код во время выполнения — строгая CSP службы ему не мешает (e2e «csp»)
    p = getDocument({ url, rangeChunkSize: 65536, httpHeaders: authHeaders() }).promise;
    p.catch(() => docs.delete(url));
    docs.set(url, p);
  }
  return p;
};

/** Сколько страниц вокруг видимой держать нарисованными; дальше — только место под страницу. */
const KEEP = 1600;

type Mark = (found: HTMLElement | null | undefined) => void;
type Position = {
  n: number;
  top: number;
  left: number;
  height: number;
  scroll: number;
  viewport: number;
  size?: PageSize;
};

/** Одна страница: место нужной высоты сразу, холст и слой текста — когда страница рядом с видимой областью. */
function Sheet({
  doc,
  n,
  scale,
  drawWidth,
  readZoom,
  size,
  onSize,
  root,
  quotes,
  anchor,
  onMarked,
  onText,
  picker,
  onReady,
}: {
  doc: PDFDocumentProxy;
  n: number;
  scale: number;
  drawWidth: number;
  readZoom: number;
  size: { w: number; h: number };
  onSize: (n: number, size: PageSize) => void;
  root: HTMLElement | null;
  quotes: string[];
  anchor?: Pos;
  onMarked?: Mark;
  onText: (n: number, hasText: boolean) => void;
  picker: boolean;
  onReady?: (n: number) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [spans, setSpans] = useState<HTMLElement[]>();

  useEffect(() => {
    // У неизмеренного листа центр может быть далеко за правым краем широкого PDF.
    // В выборе смотрим на всю строку сетки, не меняя вертикальный запас.
    const el = picker ? row.current : sheet.current;
    if (!el || !root) return;
    const io = new IntersectionObserver((es) => setNear(es.some((e) => e.isIntersecting)), {
      root,
      rootMargin: `${KEEP}px 0px`,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root, picker]);

  useLayoutEffect(() => {
    onReady?.(near && spans ? n : 0);
  }, [onReady, n, near, spans]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    setSpans(undefined);
    if (!near) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    (async () => {
      const p = await doc.getPage(n);
      if (cancelled) return;
      const v = p.getViewport({ scale: 1 });
      const content = await p.getTextContent();
      if (cancelled) return;
      const area = pdfFit(v.width, v.rotation ? [] : content.items, v.viewBox[0], v.userUnit);
      onSize(n, { w: v.width, h: v.height, ...area });
      // Рисуем с запасом на поля. Позже ширина текста меняет только масштаб готового слоя.
      const draw = drawWidth / v.width;
      const viewport = p.getViewport({ scale: draw });
      const extra = drawRatio(draw, area.min, readZoom);
      const ratio = (globalThis.devicePixelRatio || 1) * extra;
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      const layer = document.createElement("div");
      layer.className = "textLayer";
      layer.style.setProperty("--scale-factor", String(draw));
      layer.style.setProperty("--total-scale-factor", String(draw));
      el.replaceChildren(canvas, layer);
      const render = p.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      task = render;
      const text = new TextLayer({ textContentSource: content, container: layer, viewport });
      await Promise.all([render.promise, text.render()]);
      if (cancelled) return;
      // На широком листе внешний scale увеличивает и округление размеров слоя до целых CSS-пикселей.
      if (picker) {
        layer.style.width = canvas.style.width;
        layer.style.height = canvas.style.height;
      }
      const els = picker
        ? [...layer.querySelectorAll<HTMLElement>("span:not(.markedContent)")]
        : (text.textDivs as HTMLElement[]);
      const hasText = els.some((el) => !!el.textContent?.trim());
      onText(n, hasText);
      setSpans(els);
    })().catch((e: unknown) => {
      if (cancelled || (e as { name?: string })?.name === "RenderingCancelledException") return;
      onText(n, false);
      setSpans([]);
    });
    return () => {
      cancelled = true;
      task?.cancel();
      // далеко от видимой области холст освобождается, место под страницу остаётся
      el.replaceChildren();
    };
  }, [near, doc, n, drawWidth, readZoom, onSize, onText, picker]);

  // Выделение меняет только разметку текста. Прокрутка не трогает ни текст, ни холст.
  const key = quotes.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: quotes — по содержимому (key)
  useEffect(() => {
    if (!spans || !onMarked) return;
    const words = spans.map((el) => el.textContent ?? "");
    let first: HTMLElement | null = null;
    for (const quote of quotes) {
      const r = findQuote(words, quote, undefined, anchor);
      if (r) first ??= markRange(spans, r.start, r.end);
    }
    onMarked(first);
    return () => {
      if (!first) return onMarked(undefined);
      spans.forEach((el, i) => {
        if (el.querySelector("mark.q")) el.textContent = words[i] ?? "";
      });
      onMarked(undefined);
    };
  }, [spans, key, anchor, onMarked]);

  const page = (
    <div
      ref={sheet}
      className="pdf__sheet"
      data-page={n}
      aria-busy={picker ? !spans : undefined}
      style={{ width: size.w * scale, height: size.h * scale }}
    >
      <div
        ref={host}
        className="pdf__inner"
        style={{
          width: drawWidth,
          height: (drawWidth * size.h) / size.w,
          transform: `scale(${(size.w * scale) / drawWidth})`,
        }}
      />
    </div>
  );
  return picker ? (
    <div ref={row} className="pdf__row">
      {page}
    </div>
  ) : (
    page
  );
}

export default function PdfPage({
  url,
  page,
  quotes,
  quotePage,
  quoteAnchor,
  onSelectText,
  onSelectable,
  onPage,
  hint,
  onQuote,
  tools,
  onOpen,
  whenMarked,
}: {
  url: string;
  /** Страница цитаты: с неё документ открывается. */
  page: number;
  quotes: string[];
  /** В выборе источника цитата остаётся на странице, где её взяли. */
  quotePage?: number;
  /** Только для текущего выбора. При повторе слов сохраняем выбранную колонку. */
  quoteAnchor?: Pos;
  /** Выделение в слое текста — цитата для «+ Источник». */
  onSelectText?: PickText;
  /** Подсказка у поля цитаты нужна только на странице с текстом. */
  onSelectable?: (available: boolean) => void;
  onPage?: (page: number) => void;
  hint?: ReactNode;
  /** «В запись» у выделения (lit-19): цитата и страница файла. */
  onQuote?: (p: Picked) => void;
  /** Кнопки у панели страниц: «Ещё документ» (lit-19). */
  tools?: ReactNode;
  /** Страница рядом с записью: только «Стр. 14 из 62» и ‹ ›, нажатие на страницу открывает сам документ (behind —
   * вкладкой позади). */
  onOpen?: (behind: boolean) => void;
  whenMarked?: ReactNode;
}) {
  const { t } = useTranslation();
  const view = useRef<HTMLElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [base, setBase] = useState<{ w: number; h: number } | null>(null);
  const [layout, setLayout] = useState<Layout>({ widest: 0, sizes: new Map() });
  const position = useRef<Position | null>(null);
  const quoteX = useRef<number | undefined>(undefined);
  const previousQuote = useRef("");
  const [width, setWidth] = useState(0);
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [selectable, setSelectable] = useState<Set<number>>(() => new Set());
  const opened = useRef(false);
  const [zoom, setZoom] = useState(false);
  const [full, setFull] = useState(false);
  const [current, setCurrent] = useState(page);
  const [ready, setReady] = useState(0);
  const [goto, setGoto] = useState<string>();
  const canSelect = selectable.has(current);
  useEffect(() => onSelectable?.(canSelect), [canSelect, onSelectable]);
  // «Как в файле» — выбор человека, запоминается: по умолчанию в тёмной теме страница перекрашена под палитру
  // (как в читалках); кнопка видна только в тёмной теме (source.css)
  const [original, setOriginal] = useState(() => {
    try {
      return window.localStorage.getItem(ORIGINAL_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleOriginal = () =>
    setOriginal((o) => {
      try {
        window.localStorage.setItem(ORIGINAL_KEY, o ? "0" : "1");
      } catch {}
      return !o;
    });

  useEffect(() => {
    let alive = true;
    setState("loading");
    setReady(0);
    setSelectable(new Set());
    opened.current = false;
    position.current = null;
    quoteX.current = undefined;
    setLayout({ widest: 0, sizes: new Map() });
    setDoc(null);
    open(url)
      .then(async (d) => {
        const p = await d.getPage(Math.min(Math.max(page, 1), d.numPages));
        const v = p.getViewport({ scale: 1 });
        if (!alive) return;
        setCurrent(Math.min(Math.max(page, 1), d.numPages));
        setBase({ w: v.width, h: v.height });
        setDoc(d);
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [url, page]);

  // ширина панели — под неё масштаб страницы
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    setRoot(el);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const pages = doc?.numPages ?? 0;
  const initial = Math.min(Math.max(page, 1), Math.max(pages, 1));
  const held = usePickerSelection(root, onSelectText, {
    target: quotePage ?? initial,
    quotes,
    anchor: quoteAnchor,
  });
  const target = held?.target ?? quotePage ?? initial;
  const marked = held?.quotes ?? quotes;
  const anchor = held ? held.anchor : quoteAnchor;
  const quoteKey = onSelectText ? JSON.stringify([target, anchor, marked]) : "";
  const room = Math.max(1, width - 16);
  const magnify = zoom ? 1.5 : 1;
  const paper = base?.w ?? 1;
  const panel = !!onOpen;
  const picker = !!onSelectText;
  // В выборе первая страница может быть обложкой или сканом. Берём размер букв с самого листа,
  // увеличиваем уже читаемый масштаб. В панели ориентиром по-прежнему служит страница цитаты.
  const scaleOf = (n: number) =>
    pageScale(layout, n, paper, room, panel || picker, picker ? n : initial) * magnify;
  const scale = scaleOf(current);
  const onSize = useCallback(
    (n: number, size: PageSize) => {
      setLayout((seen) => addPage(seen, n, size, paper));
    },
    [paper],
  );

  const toPage = useCallback((n: number) => {
    const el = view.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (el && view.current) view.current.scrollTop = el.offsetTop - 8;
  }, []);
  useLayoutEffect(() => {
    if (doc) toPage(initial);
  }, [doc, initial, toPage]);

  useLayoutEffect(() => {
    if (previousQuote.current !== quoteKey) {
      previousQuote.current = quoteKey;
      quoteX.current = undefined;
    }
    const el = view.current;
    const sheet = el?.querySelector<HTMLElement>(`[data-page="${current}"]`);
    if (!el || !sheet) return;
    const { offsetTop: top, offsetLeft: left, offsetHeight: height } = sheet;
    // При смене масштаба сохраняем место в середине окна.
    const prev = position.current;
    if (prev?.n === current && prev.height && (top !== prev.top || height !== prev.height)) {
      // У конца книги браузер уже мог обрезать scrollTop по новой высоте.
      const middle = (prev.scroll + prev.viewport / 2 - prev.top) / prev.height;
      el.scrollTop =
        picker && prev.scroll <= prev.top ? top - 8 : top + middle * height - el.clientHeight / 2;
    }
    const size = layout.sizes.get(current);
    position.current = {
      n: current,
      top,
      left,
      height,
      scroll: el.scrollTop,
      viewport: el.clientHeight,
      size,
    };
    const resized = prev?.n === current && (prev.height !== height || prev.left !== left);
    const moved = resized || prev?.size !== size;
    if (picker) {
      if (!size || !moved) return;
      el.scrollLeft =
        current === target && quoteX.current !== undefined
          ? quoteLeft(sheet, quoteX.current)
          : left + pickerLeft(size, scale, el.clientWidth);
      return;
    }
    // увеличенный лист читатель двигает сам: возврат к странице цитаты место не меняет
    if ((panel ? moved : zoom && resized) && current === target && quoteX.current !== undefined) {
      el.scrollLeft = quoteLeft(sheet, quoteX.current);
    } else if (size && !zoom && (!panel || moved)) {
      const gap = Math.max(0, (el.clientWidth - size.read * scale) / 2);
      el.scrollLeft = left + size.left * scale - gap;
    }
  }, [current, layout, scale, zoom, panel, picker, target, quoteKey]);

  const onText = useCallback((n: number, hasText: boolean) => {
    setSelectable((seen) => {
      if (seen.has(n) === hasText) return seen;
      const next = new Set(seen);
      if (hasText) next.add(n);
      else next.delete(n);
      return next;
    });
  }, []);
  const onMarked = useCallback(
    (found: HTMLElement | null | undefined) => {
      if (found === undefined) return setState("loading");
      setState(marked.length && !found ? "missing" : "ok");
      if (picker) quoteX.current = undefined;
      if (!found || (!picker && opened.current)) return;
      if (!picker) {
        opened.current = true;
        scrollWithin(found);
        if (position.current && view.current) position.current.scroll = view.current.scrollTop;
      }
      const sheet = found.closest<HTMLElement>("[data-page]");
      if (sheet && view.current) {
        const rect = sheet.getBoundingClientRect();
        if (!rect.width) return;
        const x = found.getBoundingClientRect().left;
        quoteX.current = (x - rect.left) / rect.width;
        const box = view.current.getBoundingClientRect();
        const outside =
          picker && anchor && position.current?.n === target && (x < box.left || x >= box.right);
        if (outside || (!picker && (zoom || panel))) {
          view.current.scrollLeft = quoteLeft(sheet, quoteX.current);
        }
      }
    },
    [marked.length, zoom, picker, panel, anchor, target],
  );

  const onScroll = () => {
    const el = view.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    if (position.current) position.current.scroll = el.scrollTop;
    const at = pageInView(el);
    setCurrent(at);
    onPage?.(at);
  };

  useEffect(() => {
    if (!full) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // the place it stands in stays for the next Esc
      e.preventDefault();
      if (picker) e.stopPropagation();
      setFull(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full, picker]);

  const leaf = (n: number) => {
    toPage(n);
    setCurrent(n);
    onPage?.(n);
  };
  const [before, after] = t("source.page_of", { n: "#", total: pages }).split("#");
  const go = () => {
    const n = Number(goto);
    if (Number.isInteger(n) && n >= 1 && n <= pages) leaf(n);
    setGoto(undefined);
  };
  const press = (e: MouseEvent) => {
    // выделенные слова — не нажатие
    if (window.getSelection()?.toString()) return;
    onOpen?.(e.ctrlKey || e.metaKey);
  };

  const navigation = pages > 0 && (
    <div className="pdf__leaf">
      <IconButton
        icon="back"
        label={t("source.page_prev")}
        isDisabled={current <= 1}
        onPress={() => leaf(current - 1)}
      />
      <span className="pdf__pages" aria-live="polite">
        {before}
        <input
          className="fld pdf__goto"
          inputMode="numeric"
          aria-label={t("source.goto_page")}
          style={picker ? { width: `max(44px, calc(${String(pages).length}ch + 12px))` } : undefined}
          value={goto ?? current}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setGoto(e.target.value.replace(/\D/g, ""))}
          onBlur={go}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            go();
          }}
        />
        {after}
      </span>
      <IconButton
        icon="chev"
        label={t("source.page_next")}
        isDisabled={current >= pages}
        onPress={() => leaf(current + 1)}
      />
    </div>
  );
  return (
    <div
      className="pdf"
      data-original={original || undefined}
      data-full={full || undefined}
      data-empty={state === "error" || undefined}
      data-selecting={held ? true : undefined}
    >
      {state === "missing" && current === target && !onOpen && !held && (!picker || canSelect) && (
        <p className="pdf__note">{t("page.quote_none")}</p>
      )}
      {state === "error" && (
        <p className="pdf__note" role="alert">
          {t("page.failed")}
        </p>
      )}
      {picker ? (
        <div className="pdf__bar">
          {navigation}
          {pages > 0 && (
            <div className="pdf__tools">
              <IconButton
                icon="theme"
                label={t("source.original_colors")}
                className="pdf__darkbtn"
                aria-pressed={original}
                onPress={toggleOriginal}
              />
              <IconButton
                icon={zoom ? "minus" : "plus"}
                label={t(zoom ? "sourcePicker.zoomOut" : "source.zoom_in")}
                aria-pressed={zoom}
                onPress={() => setZoom((z) => !z)}
              />
              <IconButton
                icon={full ? "fit" : "expand"}
                label={t(full ? "source.full_exit" : "source.full")}
                aria-pressed={full}
                onPress={() => setFull((f) => !f)}
              />
            </div>
          )}
        </div>
      ) : (
        navigation
      )}
      {!onOpen && !picker && (
        <div className="pdf__tools">
          {canSelect && hint}
          <span className="spacer" />
          {tools}
          {/* nothing to enlarge without a preview */}
          {state !== "error" && (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="pdf__darkbtn"
                aria-pressed={original}
                onPress={toggleOriginal}
              >
                {t("source.original_colors")}
              </Button>
              <Button size="sm" variant="ghost" aria-pressed={zoom} onPress={() => setZoom((z) => !z)}>
                {zoom ? t("source.zoom_fit") : t("source.zoom_in")}
              </Button>
              <Button size="sm" variant="ghost" aria-pressed={full} onPress={() => setFull((f) => !f)}>
                {full ? t("source.full_exit") : t("source.full")}
              </Button>
            </>
          )}
        </div>
      )}
      <section
        ref={view}
        className="pdf__zoom pdf__doc"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: документ прокручивается — нужен фокус с клавиатуры
        tabIndex={0}
        aria-label={t("source.preview")}
        aria-busy={
          picker
            ? state !== "error" && ready !== current
            : state === "loading" && (!doc || current === target)
        }
        onScroll={onScroll}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: выделение мышью в слое текста; с клавиатуры цитата вводится полем рядом */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: с клавиатуры документ открывает его название над страницей */}
        <div className="pdf__page" onClick={onOpen && press}>
          {doc &&
            base &&
            Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
              <Sheet
                key={n}
                doc={doc}
                n={n}
                scale={scaleOf(n)}
                drawWidth={(room * magnify) / MIN_READ}
                readZoom={panel || picker ? magnify : 0}
                size={layout.sizes.get(n) ?? base}
                onSize={onSize}
                root={root}
                picker={picker}
                onReady={picker && n === current ? setReady : undefined}
                quotes={n === target ? marked : []}
                anchor={n === target ? anchor : undefined}
                onText={onText}
                onMarked={n === target ? onMarked : undefined}
              />
            ))}
        </div>
        {onQuote && <Selection root={view} onPick={onQuote} />}
      </section>
      {state === "ok" && current === target && quotes.length > 0 && whenMarked}
    </div>
  );
}
