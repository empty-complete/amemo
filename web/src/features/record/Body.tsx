import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { renderedRange } from "../chat/context";
import { renderMarkdown } from "./markdown";
import { reachWide } from "./wide";

export type WikiTarget =
  | { to: "/atom/$ref"; params: { ref: string } }
  | { to: "/search"; search: { q: string } };

/** Тело записи. Markdown рендерится в очищенный DOM-фрагмент и вставляется через ref; [[ссылки]] ведут роутером. */
export function Body({
  text,
  target,
  onSelection,
}: {
  text: string;
  target: (label: string) => WikiTarget;
  onSelection?: (value: ReturnType<typeof renderedRange>, ambiguous: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    let live = true;
    let end = () => {};
    renderMarkdown(text, (label) => router.buildLocation(target(label) as never).href).then((frag) => {
      if (!live || !ref.current) return;
      ref.current.replaceChildren(frag);
      end = reachWide(ref.current);
    });
    return () => {
      live = false;
      end();
    };
  }, [text, router, target]);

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
    const a = (e.target as HTMLElement).closest("a.wiki");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    router.navigate(targetRef.current(a.textContent ?? "") as never);
  };

  // biome-ignore lint/a11y/noStaticElementInteractions: клик ловится делегированием от настоящих ссылок <a> внутри тела
  // biome-ignore lint/a11y/useKeyWithClickEvents: ссылки внутри — обычные <a href>, клавиатура работает по ним
  return <div ref={ref} className="prose" onClick={onClick} />;
}
