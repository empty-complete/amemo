import { useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { renderedRange } from "../chat/context";
import { type RunPlace, runPlaces } from "../text/run";
import { type TextStyle, textAttributes } from "../text/textStyle";
import { markedText } from "../versions/changes";
import { renderMarkdown } from "./markdown";
import type { PicturePlace } from "./Pictures";
import { readingReady } from "./turn";
import { reachWide } from "./wide";

const Pictures = lazy(() => import("./Pictures").then((m) => ({ default: m.Pictures })));
const HtmlRun = lazy(() => import("../text/HtmlRun").then((m) => ({ default: m.HtmlRun })));

export type WikiTarget =
  | { to: "/atom/$ref"; params: { ref: string } }
  | { to: "/far/$crystal/$wire"; params: { crystal: string; wire: string } }
  | { to: "/search"; search: { q: string } };

/** Тело записи. Markdown рендерится в очищенный DOM-фрагмент и вставляется через ref; [[ссылки]] ведут роутером.
 * Картинки по адресу рисует только страница записи (pictures), в остальных местах на их месте слова. Страницу со
 * скриптами открывает она же (pictures.runs), а где открыть нельзя, показывает её имя. В чужом кристалле, прошлой
 * версии и сравнении это код. */
export function Body({
  text,
  textStyle,
  firstLine,
  was,
  own = false,
  target,
  onSelection,
  pictures,
}: {
  text: string;
  textStyle?: TextStyle;
  firstLine?: number;
  /** С чем текст сравнен: убранное и добавленное стоят в нём размеченными. */
  was?: string;
  /** Видны только слова самого текста, которых нет в was: два текста стоят друг под другом (объединение). */
  own?: boolean;
  target: (to: string) => WikiTarget;
  onSelection?: (value: ReturnType<typeof renderedRange>, ambiguous: string) => void;
  pictures?: PicturePlace;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [spots, setSpots] = useState<readonly HTMLElement[]>([]);
  const [places, setPlaces] = useState<readonly RunPlace[]>([]);
  const runs = pictures?.own ? pictures.runs : undefined;
  const page = !!pictures;
  const router = useRouter();
  const { i18n } = useTranslation();
  const targetRef = useRef(target);
  targetRef.current = target;

  // до отрисовки: когда рендер уже загружен, текст стоит на месте в том же кадре и страница не мигает
  // biome-ignore lint/correctness/useExhaustiveDependencies: слова выносок и задач — на языке страницы
  useLayoutEffect(() => {
    let live = true;
    let end = () => {};
    // адрес, каким его видит окно: по нему нажатие с Ctrl открывает вкладку рядом
    const resolve = (to: string) => router.buildLocation(target(to) as never).publicHref;
    const marks = was !== undefined && was !== text;
    renderMarkdown(marks ? markedText(was, text, own) : text, resolve, true, firstLine, marks)
      .catch(() => null)
      .then((frag) => {
        if (!live || !ref.current) return;
        const found = frag ? [...frag.querySelectorAll<HTMLElement>(".pic")] : [];
        const rows = frag && page && !marks ? runPlaces(frag, runs) : [];
        // Если разметку не удалось загрузить, виден сам текст, как набран.
        ref.current.replaceChildren(frag ?? text);
        setSpots((old) => (found.length || old.length ? found : old));
        setPlaces((old) => (rows.length || old.length ? rows : old));
        end = reachWide(ref.current);
        readingReady(ref.current);
      });
    return () => {
      live = false;
      end();
    };
  }, [text, was, own, runs, page, router, target, firstLine, i18n.language]);

  useEffect(() => {
    if (!onSelection) return;
    const capture = () => {
      // the cursor is in the field of the talk: nothing is being selected here, whatever that press did to it
      if (document.activeElement?.closest(".chat-compose")) return;
      const selection = document.getSelection();
      if (!ref.current || !selection?.anchorNode || !ref.current.contains(selection.anchorNode)) return;
      const range = renderedRange(ref.current, text, selection);
      onSelection(range, range ? "" : selection.toString());
    };
    document.addEventListener("selectionchange", capture);
    return () => document.removeEventListener("selectionchange", capture);
  }, [text, onSelection]);
  const onClick = (e: React.MouseEvent) => {
    const to = (e.target as HTMLElement).closest<HTMLElement>("a.wiki")?.dataset.wiki;
    if (!to || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    router.navigate(targetRef.current(to) as never);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: клик ловится делегированием от настоящих ссылок <a> внутри тела
    // biome-ignore lint/a11y/useKeyWithClickEvents: ссылки внутри — обычные <a href>, клавиатура работает по ним
    <div ref={ref} className="prose" data-body={firstLine} {...textAttributes(textStyle)} onClick={onClick}>
      {pictures && spots.length > 0 && (
        <Suspense fallback={null}>
          <Pictures spots={spots} place={pictures} />
        </Suspense>
      )}
      {places.length > 0 && (
        <Suspense fallback={null}>
          <HtmlRun places={places} />
        </Suspense>
      )}
    </div>
  );
}
