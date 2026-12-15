import { createFileRoute } from "@tanstack/react-router";
import { ShellDemo } from "../ui/amorph/ShellDemo";

// Страница-образец аморфной оболочки (шаг 1): только для проверки снимков и показа движения владельцу.
export const Route = createFileRoute("/shell-demo")({
  validateSearch: (s: Record<string, unknown>): { scene?: string; p?: number } => ({
    scene: typeof s.scene === "string" && s.scene ? s.scene : undefined,
    p: s.p == null || s.p === "" || Number.isNaN(Number(s.p)) ? undefined : Number(s.p),
  }),
  component: function ShellDemoRoute() {
    const { scene, p } = Route.useSearch();
    return <ShellDemo scene={scene} progress={p} />;
  },
});
