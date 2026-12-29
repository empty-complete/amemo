// Rows of a list, or chips in a line, come, go and change place. The one that goes is gone at once; what stood after it
// slides from where it was seen, and a new one rises where it stands. Put it into the list, with what tells the order:
//   <ul ref={list}><RowsMove list={list} order={rows.map((r) => r.id).join(" ")} />…</ul>
// or take the list that has it: <MovingRows order={…}>…</MovingRows>.
// Other rows altogether, or more than ten that go different ways, come as one list. At most ten rows move: the places
// are read once before the change and once after it. Not for a list that follows every typed letter.
import { Component, type ComponentProps, type RefObject, useRef } from "react";
import { motion, play } from "./chips";
import { fadeIn, riseIn, travels } from "./slide";

const MANY = 10;

interface Props {
  list: RefObject<HTMLElement | null>;
  order: string;
}
/** How far each row stood from the corner of its list. */
type Places = Map<Element, { left: number; top: number }>;

function look(list: HTMLElement | null): Places | null {
  if (!list || motion() === "still" || document.hidden) return null;
  const { left, top } = list.getBoundingClientRect();
  return new Map(
    [...list.children].map((row) => {
      const at = row.getBoundingClientRect();
      return [row, { left: at.left - left, top: at.top - top }];
    }),
  );
}

function settle(list: HTMLElement, before: Places) {
  const { left, top } = list.getBoundingClientRect();
  const came: HTMLElement[] = [];
  const moved: { row: HTMLElement; at: DOMRect; x: number; y: number }[] = [];
  let stays = false;
  for (const row of [...list.children] as HTMLElement[]) {
    const at = row.getBoundingClientRect();
    if (at.bottom <= 0 || at.top >= window.innerHeight) continue;
    const old = before.get(row);
    if (old === undefined) {
      came.push(row);
      continue;
    }
    stays = true;
    const x = old.left - (at.left - left);
    const y = old.top - (at.top - top);
    if (Math.abs(x) >= 1 || Math.abs(y) >= 1) moved.push({ row, at, x, y });
  }
  if (!came.length && !moved.length) return;
  const together = moved.every(({ x, y }) => Math.abs(x) < 1 && Math.abs(y - (moved[0]?.y ?? 0)) < 1);
  if (!stays || (!together && moved.length > MANY)) return void fadeIn(list);
  // the row after the ten stands in its new place at once: one that would slide over it only shows in its own
  const edge = moved[MANY]?.at.top ?? Number.POSITIVE_INFINITY;
  if (travels())
    for (const { row, at, x, y } of moved.slice(0, MANY)) {
      if (at.bottom + y > edge + 1) fadeIn(row);
      else play(row, [{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], 300, "--sp-size", true);
    }
  for (const row of came.slice(0, Math.max(0, MANY - moved.length))) riseIn(row, 6, 220);
}

/** Draws nothing. A class: only here React gives the page as it was right before it changes. */
export class RowsMove extends Component<Props> {
  getSnapshotBeforeUpdate(was: Props) {
    return was.order === this.props.order ? null : look(this.props.list.current);
  }
  componentDidUpdate(_: Props, _state: unknown, before: Places | null) {
    if (before && this.props.list.current) settle(this.props.list.current, before);
  }
  render() {
    return null;
  }
}

/** A small list only: skip both measurements when either side of the change is long or follows typing. */
export function shortOrder<T>(rows: readonly T[], key: (row: T) => string, extra = 0) {
  return rows.length + extra > MANY ? null : rows.map(key).join("\n");
}

export function MovingRows({ order, children, ...list }: ComponentProps<"ul"> & { order: string | null }) {
  const own = useRef<HTMLUListElement>(null);
  return (
    <ul {...list} ref={own}>
      {order !== null && <RowsMove list={own} order={order} />}
      {children}
    </ul>
  );
}
