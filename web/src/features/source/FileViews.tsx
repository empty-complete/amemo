// Просмотр файлов-источников без своей вёрстки: Markdown — отрисованным, презентация — слайдами (текст слайда).
// Выделение мышью — цитата для «+ Источник».
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { RegionState } from "../../ui/RegionState";
import { selectedWords, writtenWords } from "../../ui/textMarks";
import { renderMarkdown } from "../record/markdown";
import { reachWide } from "../record/wide";
import { markQuote, scrollWithin } from "./mark";
import { TextFragment } from "./TextFragment";

/** Выделенный мышью текст внутри — цитатой (пробелы сжаты); с клавиатуры цитату вводят полем рядом. */
export function SelectQuote({
  onQuote,
  children,
}: {
  onQuote?: (text: string) => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: выделение мышью; с клавиатуры цитата вводится полем рядом
    <div
      onMouseUp={(e) => {
        const selection = window.getSelection();
        if (!selection?.rangeCount || !onQuote) return;
        // слова, которое нарисовала выноска, в файле нет; прочие файлы делит на абзацы сам браузер
        const words = e.currentTarget.querySelector("[data-drawn]")
          ? selectedWords(selection.getRangeAt(0))
          : selection.toString();
        const text = words.replace(/\s+/g, " ").trim();
        if (text) onQuote(text);
      }}
    >
      {children}
    </div>
  );
}

/** Файл Markdown — отрисованным, как тело записи (без HTML, формулы KaTeX); цитата подсвечена. */
export function MarkdownView({
  id,
  version,
  quotes,
  hint,
  whenMarked,
}: {
  id: string;
  version: number;
  quotes: string[];
  hint?: ReactNode;
  whenMarked?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const text = useQuery(q.objectText(id, version));
  const box = useRef<HTMLDivElement>(null);
  const src = (text.data?.pages ?? []).join("\n\n");
  const [marked, setMarked] = useState(false);
  const [selectable, setSelectable] = useState("");
  const key = quotes.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: quotes — по содержимому (key), язык — слова выносок
  useEffect(() => {
    let live = true;
    let end = () => {};
    // [[ссылки]] файла — просто текст: это не записи базы
    const draw = (md: string) => renderMarkdown(md, () => "#", false);
    Promise.all([draw(src), Promise.all(quotes.map(draw))]).then(([frag, pieces]) => {
      if (!live || !box.current) return;
      box.current.replaceChildren(frag);
      setSelectable(box.current.textContent?.trim() ? src : "");
      end = reachWide(box.current);
      const root = box.current;
      const first = pieces
        .map((piece, i) => {
          const words = writtenWords(piece);
          // Служба сводит строки в одну: знаки списков, заголовков и таблиц остаются между словами.
          const plain = words
            .replaceAll("|", " ")
            .replace(/(?:^|\s)(?:[-+*]|#{1,6}|>+|\d+[.)]|:?-{3,}:?)(?=\s|$)/g, " ");
          return markQuote(root, [words, quotes[i] ?? "", plain]);
        })
        .find(Boolean);
      // цитата в свёрнутой выноске раскрывает её
      for (const fold of box.current.querySelectorAll("details"))
        if (fold.querySelector(".docx__quote")) fold.open = true;
      setMarked(!!first);
      scrollWithin(first ?? null);
    });
    return () => {
      live = false;
      end();
    };
  }, [src, key, i18n.language]);
  if (text.isPending) return <RegionState state="loading" />;
  if (text.isError) return <RegionState state="error" message={errorText(text.error, t("region.offline"))} />;
  if (!src.trim()) return <p className="muted">{t("source.verdict.no_text")}</p>;
  return (
    <>
      {selectable === src && hint}
      <div ref={box} className="prose mdfile" />
      {marked && whenMarked}
    </>
  );
}

/** Презентация — по слайду: стрелки листают, текст слайда абзацами; выделение — цитата. */
export function SlidesView({
  id,
  version,
  slide,
  onSlide,
  hint,
  quotes,
  onSelectText,
}: {
  id: string;
  version: number;
  slide: number;
  onSlide: (n: number) => void;
  hint?: ReactNode;
  quotes: string[];
  onSelectText?: (text: string) => void;
}) {
  const { t } = useTranslation();
  const all = useQuery(q.objectText(id, version));
  const count = all.data?.pages.length ?? 0;
  if (all.isPending) return <RegionState state="loading" />;
  if (all.isError) return <RegionState state="error" message={errorText(all.error, t("region.offline"))} />;
  if (!count) return <p className="muted">{t("source.no_slides")}</p>;
  const n = Math.min(Math.max(1, slide), count);
  return (
    <div className="slides">
      <div className="pick__row">
        <Button
          size="sm"
          variant="ghost"
          isDisabled={n <= 1}
          onPress={() => onSlide(n - 1)}
          aria-label={t("pick.prev")}
        >
          ←
        </Button>
        <span>{t("source.slide_of", { n, count })}</span>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={n >= count}
          onPress={() => onSlide(n + 1)}
          aria-label={t("pick.next")}
        >
          →
        </Button>
      </div>
      <div className="slides__card">
        <TextFragment
          id={id}
          version={version}
          page={n}
          hint={hint}
          quotes={quotes}
          onSelectText={onSelectText ? (s) => onSelectText(s) : undefined}
        />
      </div>
    </div>
  );
}
