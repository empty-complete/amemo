// PDF целиком: страницы по прокрутке (холст pdf.js и слой текста поверх рисуются только рядом с видимой областью,
// дальние освобождают холст — память не растёт с каждой страницей). Открывается на странице цитаты, цитата
// подсвечена. Номер страницы, переход, «на весь экран». Модуль грузится лениво.

import { Button } from "@heroui/react";
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, TextLayer } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { authHeaders } from "../../api/auth";
import { IconButton } from "../../ui/IconButton";

import { markRange, scrollWithin } from "./mark";
import { pdfFit } from "./pdfFit";
import { findQuote } from "./quote";
import { type Picked, picked, Selection } from "./Selection";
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

/** Одна страница: место нужной высоты сразу, холст и слой текста — когда страница рядом с видимой областью. */
function Sheet({
  doc,
  n,
  scale,
  est,
  root,
  quotes,
  onMarked,
  onText,
}: {
  doc: PDFDocumentProxy;
  n: number;
  scale: number;
  est: { w: number; h: number };
  root: HTMLElement | null;
  quotes: string[];
  onMarked?: Mark;
  onText: (n: number, hasText: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState(est);
  const [spans, setSpans] = useState<HTMLElement[]>();

  useEffect(() => {
    const el = host.current;
    if (!el || !root) return;
    const io = new IntersectionObserver((es) => setNear(es.some((e) => e.isIntersecting)), {
      root,
      rootMargin: `${KEEP}px 0px`,
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    if (!near) {
      setSpans(undefined);
      return;
    }
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    (async () => {
      const p = await doc.getPage(n);
      const viewport = p.getViewport({ scale });
      if (cancelled) return;
      setSize({ w: viewport.width, h: viewport.height });
      const content = await p.getTextContent();
      if (cancelled) return;
      const ratio = globalThis.devicePixelRatio || 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      const layer = document.createElement("div");
      layer.className = "textLayer";
      layer.style.setProperty("--scale-factor", String(scale));
      layer.style.setProperty("--total-scale-factor", String(scale));
      const inner = document.createElement("div");
      inner.className = "pdf__inner";
      inner.append(canvas, layer);
      el.replaceChildren(inner);
      const render = p.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      task = render;
      const text = new TextLayer({ textContentSource: content, container: layer, viewport });
      await Promise.all([render.promise, text.render()]);
      if (cancelled) return;
      const els = text.textDivs as HTMLElement[];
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
  }, [near, doc, n, scale, onText]);

  // Выделение меняет только разметку текста. Прокрутка не трогает ни текст, ни холст.
  const key = quotes.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: quotes — по содержимому (key)
  useEffect(() => {
    if (!spans || !onMarked) return;
    const words = spans.map((el) => el.textContent ?? "");
    let first: HTMLElement | null = null;
    for (const quote of quotes) {
      const r = findQuote(words, quote);
      if (r) first ??= markRange(spans, r.start, r.end);
    }
    onMarked(first);
    return () => {
      if (!first) return;
      spans.forEach((el, i) => {
        if (el.querySelector("mark.q")) el.textContent = words[i] ?? "";
      });
      onMarked(undefined);
    };
  }, [spans, key, onMarked]);

  return (
    <div
      ref={host}
      className="pdf__sheet"
      data-page={n}
      style={{ width: `${size.w}px`, height: `${size.h}px` }}
    />
  );
}

export default function PdfPage({
  url,
  page,
  quotes,
  quotePage,
  onSelectText,
  onPage,
  hint,
  onQuote,
  tools,
  onOpen,
  panel,
  whenMarked,
}: {
  url: string;
  /** Страница цитаты: с неё документ открывается. */
  page: number;
  quotes: string[];
  /** В выборе источника цитата остаётся на странице, где её взяли. */
  quotePage?: number;
  /** Выделение в слое текста — цитата для «+ Источник». */
  onSelectText?: (text: string, page: number) => void;
  onPage?: (page: number) => void;
  hint?: ReactNode;
  /** «В запись» у выделения (lit-19): цитата и страница файла. */
  onQuote?: (p: Picked) => void;
  /** Кнопки у панели страниц: «Ещё документ» (lit-19). */
  tools?: ReactNode;
  /** Страница рядом с записью: только «Стр. 14 из 62» и ‹ ›, нажатие на страницу открывает сам документ (behind —
   * вкладкой позади). */
  onOpen?: (behind: boolean) => void;
  panel?: boolean;
  whenMarked?: ReactNode;
}) {
  const { t } = useTranslation();
  const view = useRef<HTMLElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [base, setBase] = useState<{ w: number; h: number; read: number; left: number } | null>(null);
  const compact = !!onOpen || !!panel || !!onPage;
  const [width, setWidth] = useState(0);
  const [state, setState] = useState<"loading" | "ok" | "missing" | "error">("loading");
  const [selectable, setSelectable] = useState<Set<number>>(() => new Set());
  const opened = useRef(false);
  const [zoom, setZoom] = useState(false);
  const [full, setFull] = useState(false);
  const [current, setCurrent] = useState(page);
  const [goto, setGoto] = useState<string>();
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
    setSelectable(new Set());
    opened.current = false;
    setDoc(null);
    open(url)
      .then(async (d) => {
        const p = await d.getPage(Math.min(Math.max(page, 1), d.numPages));
        const v = p.getViewport({ scale: 1 });
        let area = { read: v.width, left: 0 };
        if (compact && !v.rotation) {
          const content = await p.getTextContent();
          area = pdfFit(v.width, content.items, v.viewBox[0], v.userUnit);
        }
        if (!alive) return;
        setCurrent(Math.min(Math.max(page, 1), d.numPages));
        setBase({ w: v.width, h: v.height, ...area });
        setDoc(d);
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [url, page, compact]);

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
  const target = quotePage ?? initial;
  const fit = base && width ? Math.max(0.2, (width - 16) / base.read) : 1;
  const scale = zoom ? fit * 1.5 : fit;
  const est = base ? { w: base.w * scale, h: base.h * scale } : { w: 0, h: 0 };

  const toPage = useCallback((n: number) => {
    const el = view.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (el && view.current) view.current.scrollTop = el.offsetTop - 8;
  }, []);
  useEffect(() => {
    if (!doc || !base) return;
    const frame = requestAnimationFrame(() => toPage(initial));
    return () => cancelAnimationFrame(frame);
  }, [doc, base, initial, toPage]);
  useEffect(() => {
    if (view.current && base && !zoom) view.current.scrollLeft = Math.max(0, base.left * scale - 4);
  }, [base, scale, zoom]);

  const onText = useCallback((n: number, hasText: boolean) => {
    setSelectable((seen) => {
      if (seen.has(n) === hasText) return seen;
      const next = new Set(seen);
      if (hasText) next.add(n);
      else next.delete(n);
      return next;
    });
  }, []);
  const picker = !!onSelectText;
  const onMarked = useCallback(
    (found: HTMLElement | null | undefined) => {
      if (found === undefined) return setState("loading");
      setState(quotes.length && !found && !picker ? "missing" : "ok");
      if (picker || opened.current || !found) return;
      opened.current = true;
      scrollWithin(found);
      if (zoom && view.current)
        view.current.scrollLeft +=
          found.getBoundingClientRect().left - view.current.getBoundingClientRect().left - 24;
    },
    [quotes.length, zoom, picker],
  );

  const onScroll = () => {
    const el = view.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    const mid = el.scrollTop + el.clientHeight / 2;
    const sheets = el.querySelectorAll<HTMLElement>("[data-page]");
    let at = 1;
    for (const s of sheets) if (s.offsetTop <= mid) at = Number(s.dataset.page);
    // долистали до конца — последняя страница, даже если она не дошла до линии
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) at = sheets.length || at;
    setCurrent(at);
    onPage?.(at);
  };

  useEffect(() => {
    if (!full) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // the place it stands in stays for the next Esc
      e.preventDefault();
      setFull(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full]);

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

  return (
    <div
      className="pdf"
      data-original={original || undefined}
      data-full={full || undefined}
      data-empty={state === "error" || undefined}
    >
      {state === "missing" && current === target && !onOpen && (
        <p className="pdf__note">{t("page.quote_none")}</p>
      )}
      {state === "error" && (
        <p className="pdf__note" role="alert">
          {t("page.failed")}
        </p>
      )}
      {pages > 0 && (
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
      )}
      {!onOpen && (
        <div className="pdf__tools">
          {selectable.has(current) && hint}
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
        aria-busy={state === "loading" && (!doc || current === target)}
        onScroll={onScroll}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: выделение мышью в слое текста; с клавиатуры цитата вводится полем рядом */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: с клавиатуры документ открывает его название над страницей */}
        <div
          className="pdf__page"
          onClick={onOpen && press}
          onMouseUp={() => {
            if (!onSelectText) return;
            const sel = picked(view.current, window.getSelection());
            if (sel) onSelectText(sel.text, sel.page);
          }}
        >
          {doc &&
            base &&
            Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
              <Sheet
                key={`${n}-${scale}`}
                doc={doc}
                n={n}
                scale={scale}
                est={est}
                root={root}
                quotes={n === target ? quotes : []}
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
