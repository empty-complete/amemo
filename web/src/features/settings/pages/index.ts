// Одно место настроек — один файл; что за чем стоит и кому открыто, говорит places.ts.
import type { ComponentType } from "react";
import type { PageProps, SectionId } from "../places";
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
