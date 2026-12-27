import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { renderedRange } from "../chat/context";
import { renderMarkdown } from "./markdown";
import { reachWide } from "./wide";

export type WikiTarget =
  | { to: "/atom/$ref"; params: { ref: string } }
  | { to: "/far/$crystal/$wire"; params: { crystal: string; wire: string } }
  | { to: "/search"; search: { q: string } };

/** Тело записи. Markdown рендерится в очищенный DOM-фрагмент и вставляется через ref; [[ссылки]] ведут роутером. */
export function Body({
  text,
  target,
  names,
  onSelection,
}: {
  text: string;
  target: (to: string) => WikiTarget;
  names?: Record<string, string>;
  onSelection?: (value: ReturnType<typeof renderedRange>, ambiguous: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const { i18n } = useTranslation();
  const targetRef = useRef(target);
  targetRef.current = target;

  // biome-ignore lint/correctness/useExhaustiveDependencies: слова выносок и задач — на языке страницы
  useEffect(() => {
    let live = true;
    let end = () => {};
    const resolve = (to: string) => router.buildLocation(target(to) as never).href;
    renderMarkdown(text, resolve, true, names).then((frag) => {
      if (!live || !ref.current) return;
      ref.current.replaceChildren(frag);
      end = reachWide(ref.current);
    });
    return () => {
      live = false;
      end();
    };
  }, [text, router, target, names, i18n.language]);

  useEffect(() => {
    if (!onSelection) return;
    const capture = () => {
      const selection = document.getSelection();
      if (selection?.isCollapsed && document.activeElement?.closest(".chat-compose")) return;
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

  // biome-ignore lint/a11y/noStaticElementInteractions: клик ловится делегированием от настоящих ссылок <a> внутри тела
  // biome-ignore lint/a11y/useKeyWithClickEvents: ссылки внутри — обычные <a href>, клавиатура работает по ним
  return <div ref={ref} className="prose" onClick={onClick} />;
}
