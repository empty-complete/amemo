// «Список» opens one window from the selection bar of records, the menu of a folder and the row of a tag
// (literature 8.4). The window is its own lazy chunk; only this opener and the words live in the app.
import { lazy, Suspense, useState } from "react";
import type { ReferenceSource } from "../../api/references";
import { Leaving } from "../../ui/Leaving";
import "./i18n/load";

const ReferenceWindow = lazy(() => import("./ReferenceWindow"));

export function useReferenceWindow(count?: number) {
  const [asked, setAsked] = useState<{ source: ReferenceSource; left: string[] } | null>(null);
  return {
    /** left — names of what was chosen and has no card: the window says they are not in the list. */
    open: (source: ReferenceSource, left: string[] = []) => setAsked({ source, left }),
    window: (
      <Leaving>
        {asked && (
          <Suspense fallback={null}>
            <ReferenceWindow
              source={asked.source}
              left={asked.left}
              documents={count}
              onClose={() => setAsked(null)}
            />
          </Suspense>
        )}
      </Leaving>
    ),
  };
}
