// Одно место настроек — один файл; что за чем стоит и кому открыто, говорит places.ts.
import type { ComponentType } from "react";
import { type PageProps, SETTINGS, type SectionId, type Setting } from "../places";
import { AppsPage } from "./AppsPage";
import { AtomsPage, MentionKind } from "./AtomsPage";
import { CatalystPage, UsagePolling } from "./CatalystPage";
import { CrystalsPage } from "./CrystalsPage";
import { DocumentsPage } from "./DocumentsPage";
import { EffectsSelect, GeneralPage, Language, MapHome, ThemeSelect } from "./GeneralPage";
import { ProfilePage } from "./ProfilePage";
import { TeamPage } from "./TeamPage";

export const PAGES: Record<SectionId, ComponentType<PageProps>> = {
  profile: ProfilePage,
  storage: CrystalsPage,
  team: TeamPage,
  atoms: AtomsPage,
  documents: DocumentsPage,
  apps: AppsPage,
  keeper: CatalystPage,
  general: GeneralPage,
};

/** В pages/Имя.find.ts экспортируйте find: SearchRow[]. id из SETTINGS заменяет старую строку.
 * at — адрес из places.ts, label — ключ подписи, words — прежние имена. Короткий control работает здесь же.
 * result рисует целиком Item, когда по состоянию строки нужно то управление, то переход. */
export interface SearchRow extends Setting {
  control?: ComponentType;
  result?: ComponentType<{ way: string; open: () => void }>;
  hidden?: () => boolean;
}

const files = import.meta.glob<{ find: readonly SearchRow[] }>("./*.find.ts", { eager: true });
const byId = new Map<string, SearchRow>();
for (const row of SETTINGS) byId.set(row.id, row);
for (const file of Object.values(files))
  for (const row of file.find) byId.set(row.id, { ...byId.get(row.id), ...row });
export const SEARCH = [...byId.values()];

/** Переключатели и списки в одну клетку, которые результат поиска меняет на месте (по id из SETTINGS); остальное он
 * открывает. */
export const CONTROLS: Record<string, ComponentType> = {
  language: Language,
  theme: ThemeSelect,
  effects: EffectsSelect,
  "map.home": MapHome,
  "mention-kind": MentionKind,
  usage: UsagePolling,
};
