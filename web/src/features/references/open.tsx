// «Список» opens one window from the selection bar of records, the menu of a folder and the row of a tag
// (literature 8.4). The window is its own lazy chunk; only this opener and the words live in the app.
import { lazy, Suspense, useState } from "react";
import type { ReferenceSource } from "../../api/references";
import "./i18n/load";

const ReferenceWindow = lazy(() => import("./ReferenceWindow"));

export function useReferenceWindow() {
  const [source, setSource] = useState<ReferenceSource | null>(null);
  return {
    open: setSource,
    window: source && (
      <Suspense fallback={null}>
        <ReferenceWindow source={source} onClose={() => setSource(null)} />
      </Suspense>
    ),
  };
}
