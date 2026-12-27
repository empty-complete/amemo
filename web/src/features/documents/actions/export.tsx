// «Экспорт» in the bar of chosen rows (literature 8.1, lit-26): the cards of the chosen rows as one file. The window
// is its own lazy chunk; it names the chosen rows that have no card.
import { Button } from "@heroui/react";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import { chosenCards } from "../chosen";
import type { ActionProps } from "../SelectionBar";

const Export = lazy(() => import("../Export"));

/** Place in the bar: after «Список» (6). */
export const order = 7;

export function Action({ rows }: ActionProps) {
  const { t } = useTranslation();
  const [asked, setAsked] = useState<ReturnType<typeof chosenCards> | null>(null);
  const chosen = chosenCards(rows);
  if (!chosen.refs.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setAsked(chosen)}>
        <Icon name="download" />
        {t("docs.export.do.export")}
      </Button>
      {asked && (
        <Suspense fallback={null}>
          <Export source={{ refs: asked.refs }} left={asked.left} onClose={() => setAsked(null)} />
        </Suspense>
      )}
    </>
  );
}
