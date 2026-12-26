// «Управление документом», loaded with its first use: the graph and the file actions stay out of the first load.
import { lazy, Suspense } from "react";

const Actions = lazy(async () => ({ default: (await import("./DocumentManage")).DocumentActions }));
export function DocumentActions(props: React.ComponentProps<typeof Actions>) {
  return (
    <Suspense fallback={null}>
      <Actions {...props} />
    </Suspense>
  );
}
