// Граница ошибок вокруг полного вида: ошибка загрузки куска или отрисовки показывает упрощённый вид, панель цела.
import { Component, type ReactNode } from "react";

export class CrystalBoundary extends Component<
  { fallback: ReactNode; onError?: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("crystal:", error);
    this.props.onError?.();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
