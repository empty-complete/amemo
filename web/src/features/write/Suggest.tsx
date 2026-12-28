// Подсказки под полем ввода (окно «Записать», поле тегов): список по шаблону ARIA combobox — фокус остаётся в
// поле, стрелки двигают выбор (aria-activedescendant), Enter или Tab подставляют, Esc закрывает.
import { useEnterAnimation } from "@react-aria/utils";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import "../palette/palette.css";

/** Значение с задержкой: запрос подсказок не на каждую букву. */
export function useDebounced<T>(v: T, ms = 150) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export interface Option {
  id: string;
  label: string;
  /** Справа мелко: число записей, вид. */
  meta?: string;
  /** Под названием: первая строка записи, если такое название в списке не одно. */
  line?: ReactNode;
}

/** Состояние списка и обработчик клавиш для поля; onPick — что сделать с выбранным. */
/** word: what the list is for now, null — nothing; its place in the text, or 0 where the field holds one word. The
 * list comes out of the field once for a word and not after every key: the options are gone until each answer.
 * tabPicks: false — Tab picks only after the arrows moved the highlight; otherwise it leaves the field (a list that
 * opens on focus with nothing typed must not catch Tab). */
export function useSuggest(
  options: Option[],
  word: number | null,
  onPick: (o: Option) => void,
  opts?: { tabPicks?: boolean },
) {
  const id = useId();
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(false);
  const [moved, setMoved] = useState(false);
  const open = !closed && options.length > 0;
  const at = Math.min(active, Math.max(options.length - 1, 0));
  /** The word whose list has already come. */
  const grown = useRef<number | null>(null);
  useEffect(() => {
    if (open || word === null) grown.current = word;
  }, [open, word]);
  const pick = (o: Option) => {
    setActive(0);
    setMoved(false);
    onPick(o);
  };
  /** true — клавишу обработал список: полю её не обрабатывать. */
  const onKey = (e: KeyboardEvent): boolean => {
    if (!open) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = options.length;
      setActive((at + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      setMoved(true);
      return true;
    }
    if (e.key === "Tab" && opts?.tabPicks === false && !moved) return false;
    if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
      const o = options[at];
      if (!o) return false;
      e.preventDefault();
      pick(o);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      grown.current = null;
      setClosed(true);
      return true;
    }
    return false;
  };
  const optId = (i: number) => `${id}-o${i}`;
  // the list scrolls (up to 16 tags): the highlighted option stays in view as the arrows move it
  // biome-ignore lint/correctness/useExhaustiveDependencies: optId is derived from id
  useEffect(() => {
    if (open) document.getElementById(optId(at))?.scrollIntoView?.({ block: "nearest" });
  }, [open, at, id]);
  return {
    open,
    /** The row Enter would take. */
    lit: open ? options[at] : undefined,
    /** true — the arrows moved the highlight since the last input: Enter picks it, not the text typed in full. */
    moved: open && moved,
    /** Новый ввод снова открывает закрытый по Esc список. */
    reopen: () => {
      setClosed(false);
      setActive(0);
      setMoved(false);
    },
    onKey,
    fieldProps: {
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": open ? optId(at) : undefined,
    },
    list: open ? (
      <SuggestList id={id} grows={grown.current !== word}>
        {options.map((o, i) => (
          <div
            key={o.id}
            id={optId(i)}
            role="option"
            // фокус остаётся в поле (aria-activedescendant); -1 — чтобы щелчок не уводил его сюда
            tabIndex={-1}
            aria-selected={i === at}
            className="palette__opt"
            data-focused={i === at || undefined}
            // mousedown, а не click: поле не теряет фокус
            onMouseDown={(e) => {
              e.preventDefault();
              pick(o);
            }}
          >
            <span className="palette__label" data-lines={/^(atm|ent):/.test(o.id) ? "2" : undefined}>
              {o.label}
            </span>
            {o.meta && <span className="palette__meta">{o.meta}</span>}
            {o.line}
          </div>
        ))}
      </SuggestList>
    ) : null,
  };
}

/** The list on the page; its way out of the field is that of the menus (styles/move.css). */
function SuggestList({ id, grows, children }: { id: string; grows: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const entering = useEnterAnimation(box);
  return (
    <div
      ref={box}
      id={id}
      role="listbox"
      className="palette palette__list suggest"
      data-entering={(grows && entering) || undefined}
      // the field keeps focus while the list is scrolled with the mouse
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}
