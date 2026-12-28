// One figure in the panel: from the middle of an empty talk to his place, and from the question down under the bubble.
// The page is drawn with him in the new place at once; only his picture still flies there.
import { Component, createRef, type ReactNode } from "react";
import { motion, play } from "../../ui/motion/chips";

type Spot = { x: number; y: number; size: number; view: number };

export class Flight extends Component<{ way: string; children: ReactNode }, object, Spot | null> {
  box = createRef<HTMLDivElement>();
  private going: Animation | null = null;

  private figure = () => this.box.current?.querySelector<HTMLElement>(".him__cat") ?? null;

  /** Where he stands in the list, whatever part of it is in sight. */
  private spot(): Spot | null {
    const el = this.figure();
    const log = el?.closest<HTMLElement>(".talk__log");
    if (!el || !log) return null;
    const [at, all] = [el.getBoundingClientRect(), log.getBoundingClientRect()];
    return {
      x: at.left - all.left,
      y: at.top - all.top + log.scrollTop,
      size: at.width,
      view: log.clientHeight,
    };
  }

  getSnapshotBeforeUpdate(before: { way: string }) {
    return before.way !== this.props.way && motion() === "move" ? this.spot() : null;
  }

  componentDidUpdate(_props: unknown, _state: unknown, was: Spot | null) {
    const el = was && this.figure();
    // from where he is seen now, also in the middle of a flight
    if (el) this.going?.cancel();
    const now = el && this.spot();
    if (!was || !el || !now?.size || typeof el.animate !== "function") return;
    const [x, y, size] = [was.x - now.x, was.y - now.y, was.size / now.size];
    if (Math.abs(y) > now.view || (Math.abs(x) < 1 && Math.abs(y) < 1)) return;
    this.going = play(
      el,
      [
        { translate: `${x}px ${y}px`, scale: String(size) },
        { translate: "0 0", scale: "1" },
      ],
      300,
      "--sp-size",
    );
  }

  render() {
    return (
      <div ref={this.box} className="talk__him">
        {this.props.children}
      </div>
    );
  }
}
