// Одно место настроек — один файл; что за чем стоит и кому открыто, говорит places.ts.
import type { ComponentType } from "react";
import type { PageProps, SectionId } from "../places";
import { AppsPage } from "./AppsPage";
import { AtomsPage, MentionKind, NewInField } from "./AtomsPage";
import { CatalystPage, UsagePolling } from "./CatalystPage";
import { CrystalsPage } from "./CrystalsPage";
import { DocumentsPage } from "./DocumentsPage";
import { EffectsSelect, GeneralPage, Language, MapHome, MapRecord, ThemeSelect } from "./GeneralPage";
import { DisplayName, ProfilePage } from "./ProfilePage";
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

/** Короткие настройки, которые результат поиска меняет на месте (по id из SETTINGS); остальные он открывает. */
export const CONTROLS: Record<string, ComponentType> = {
  "display-name": DisplayName,
  language: Language,
  theme: ThemeSelect,
  effects: EffectsSelect,
  "map.home": MapHome,
  "map.record": MapRecord,
  "new-in": NewInField,
  "mention-kind": MentionKind,
  usage: UsagePolling,
};
