// «Экспорт» in the bar of chosen rows (literature 8.1, lit-26): the cards of the chosen rows as one file. The window
// is its own lazy chunk.
import { Button } from "@heroui/react";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../../ui/icons";
import type { ActionProps } from "../SelectionBar";

const Export = lazy(() => import("../Export"));

/** Place in the bar: after «Список» (6). */
export const order = 7;

export function Action({ rows }: ActionProps) {
  const { t } = useTranslation();
  const [refs, setRefs] = useState<string[] | null>(null);
  const cards = [...new Set(rows.filter((r) => r.card).map((r) => `atm:${r.card}`))];
  if (!cards.length) return null;
  return (
    <>
      <Button size="sm" variant="secondary" onPress={() => setRefs(cards)}>
        <Icon name="download" />
        {t("docs.export.do.export")}
      </Button>
      {refs && (
        <Suspense fallback={null}>
          <Export source={{ refs }} onClose={() => setRefs(null)} />
        </Suspense>
      )}
    </>
  );
}
