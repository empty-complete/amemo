import { lazy, Suspense } from "react";

const Panel = lazy(async () => ({ default: (await import("./DocumentsPanel")).DocumentsPanel }));
const Actions = lazy(async () => ({ default: (await import("./DocumentsPanel")).DocumentActions }));
export function DocumentsWidget() {
  return (
    <Suspense fallback={null}>
      <Panel />
    </Suspense>
  );
}
export function DocumentActions({ id, revision }: { id: string; revision?: string }) {
  return (
    <Suspense fallback={null}>
      <Actions id={id} revision={revision} />
    </Suspense>
  );
}
