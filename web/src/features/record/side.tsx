// Виджеты правой панели записи (место side): «Источник» и «Окрестность». Данные записи — из контекста панели,
// чтобы виджет плагина получал то же, что и виджеты ядра.
import { createContext, useContext } from "react";
import type { components } from "../../api/schema";
import type { WidgetProps } from "../../app/plugin";
import { MemoryMap } from "../map/MemoryMap";
import { SourcePanel } from "../source/SourcePanel";

type Source = components["schemas"]["RecordView"]["sources"][number];

export type SideData = {
  revision?: string;
  sources: Source[];
  basis?: string | null;
  active: number;
  onActive: (i: number) => void;
};

export const SideContext = createContext<SideData | null>(null);

/** Источники записи: файл, место, цитата и сама страница. */
export function SourceWidget() {
  const c = useContext(SideContext);
  if (!c) return null;
  return (
    <SourcePanel
      revision={c.revision}
      sources={c.sources}
      basis={c.basis}
      active={c.active}
      onActive={c.onActive}
    />
  );
}

/** Окрестность записи на карте — плагин ядра, выключается в настройках. */
export function NeighbourhoodWidget({ recordRef }: WidgetProps) {
  return recordRef ? <MemoryMap centerRef={recordRef} height="100%" /> : null;
}
