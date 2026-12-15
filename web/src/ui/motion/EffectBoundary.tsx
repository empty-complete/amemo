import { Component, type ReactNode, Suspense } from "react";

/** Any error of an effect, or of loading its chunk, shows the static form; the rest of the screen keeps working.
 * The boundary stays on the static form until `resetKey` changes. */
export class EffectBoundary extends Component<
  { fallback: ReactNode; children: ReactNode; resetKey?: string },
  { failed: boolean; key?: string }
> {
  state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { failed: boolean; key?: string },
  ): { failed: boolean; key?: string } | null {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }
  componentDidCatch() {
    // decorative: nothing to report to the person; the static form carries the same information
  }
  render() {
    if (this.state.failed) return this.props.fallback;
    return <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>;
  }
}
