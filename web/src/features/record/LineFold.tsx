// A closed line of a page: its word, its number, and what it holds, which is mounted by the press.
import { type ReactNode, useId } from "react";
import { usePageMemory } from "../../app/tabs/memory";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";

export function LineFold({
  name,
  word,
  count,
  children,
}: {
  /** The page remembers under it whether the line is open. */
  name: string;
  word: string;
  count: number;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = usePageMemory(`record.open.${name}`, false);
  return (
    <section className="line" data-open={open || undefined}>
      <div className="line__top">
        <h2>
          <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <span className="line__word">{word}</span>{" "}
            <span className="line__n">
              <Swap>{count}</Swap>
            </span>
            <Icon name="down" size={14} className="turns" />
          </button>
        </h2>
      </div>
      <Unfold open={open} id={id}>
        {children}
      </Unfold>
    </section>
  );
}
