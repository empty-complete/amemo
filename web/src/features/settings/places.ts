// The places of the settings: the rows of the menu, the pages behind the rows with «›» and every setting the search
// finds. The menu, the search and the phone list are drawn from these tables; pages/*.tsx draw the places.
// The raw string of settingsWindow.open() and of ?settings= stays in the store: resolve() only says which place it
// means, so every link of an older version keeps working.
import type { components } from "../../api/schema";
import type { IconName } from "../../ui/icons";
import { CLOUD_CHATS, MENU, ONTOLOGY_LIBRARY, refusedOf, teamOf } from "./store";

export type SectionId =
  | "profile"
  | "storage"
  | "team"
  | "atoms"
  | "documents"
  | "apps"
  | "keeper"
  | "general";

/** What a place, a page or a row needs to be shown: own — the person of their own amemo; owner — the owner of the
 * base; server — a page of a team server; home — not a team server; connect — may connect apps; writes — a person who
 * may write; kinds — a person who may change the kinds of records (on a team server its administrator); the rest are
 * the features a team server may refuse (Session.off). */
export type Need =
  | "own"
  | "owner"
  | "server"
  | "home"
  | "connect"
  | "writes"
  | "kinds"
  | "documents"
  | "speech"
  | "updates"
  | "catalyst";

export interface Page {
  /** the address after the section; a page behind a page has both names: «kinds/note» */
  id: string;
  /** the key of its name */
  title: string;
  needs?: readonly Need[];
  /** the ids that led here before */
  aliases?: readonly string[];
}

export interface Place {
  id: SectionId;
  /** catalyst — his own outline */
  icon: IconName | "catalyst";
  title: string;
  needs?: readonly Need[];
  aliases?: readonly string[];
  pages: readonly Page[];
}

export const PLACES: readonly Place[] = [
  {
    id: "profile",
    icon: "user",
    title: "settings.profile",
    aliases: [MENU, "person-key"],
    pages: [{ id: "people", title: "settings.s_people", needs: ["own"], aliases: ["people"] }],
  },
  { id: "storage", icon: "crystal", title: "settings.s_storage", aliases: [ONTOLOGY_LIBRARY], pages: [] },
  { id: "team", icon: "team", title: "team.section.title", needs: ["server"], pages: [] },
  {
    id: "atoms",
    icon: "stack",
    title: "settings.s_atoms",
    aliases: ["files"],
    pages: [
      { id: "tags", title: "tags.title", aliases: ["tags"] },
      { id: "kinds", title: "settings.s_kinds", aliases: ["kinds", "kinds/mine", "atoms/kinds/mine"] },
    ],
  },
  {
    id: "documents",
    icon: "file",
    title: "settings.s_documents",
    needs: ["documents"],
    pages: [{ id: "library", title: "settings.s_library", needs: ["home"], aliases: ["zotero", "styles"] }],
  },
  {
    id: "apps",
    icon: "link",
    title: "settings.s_apps",
    needs: ["connect"],
    aliases: ["connections", CLOUD_CHATS],
    pages: [],
  },
  {
    id: "keeper",
    icon: "catalyst",
    title: "keeper.title",
    needs: ["catalyst", "owner"],
    aliases: ["agents", "linking"],
    pages: [
      { id: "answers", title: "settings.keeper.answers" },
      { id: "background", title: "settings.keeper.background" },
      { id: "background/log", title: "settings.keeper.log" },
      { id: "memory", title: "settings.keeper.memory" },
      { id: "memory/notes", title: "settings.keeper.notes" },
      { id: "memory/rules", title: "settings.keeper.rules" },
      { id: "memory/agreed", title: "settings.keeper.agreed" },
      { id: "usage", title: "settings.keeper.usage" },
      { id: "usage/more", title: "settings.keeper.more" },
      { id: "crystals", title: "settings.s_storage" },
      { id: "team", title: "settings.keeper.team" },
    ],
  },
  {
    id: "general",
    icon: "sliders",
    title: "settings.s_general",
    aliases: ["appearance", "core"],
    pages: [
      { id: "dictation", title: "speech.title", needs: ["speech"], aliases: ["speech"] },
      { id: "keys", title: "settings.s_keys", aliases: ["hotkeys"] },
    ],
  },
];

/** A row an address names: its place opens and the row is scrolled into view. */
const ANCHORS: Record<string, Spot> = {
  "keeper/accounts": { section: "keeper", anchor: "accounts" },
  updates: { section: "general", anchor: "version" },
  semantic: { section: "general", anchor: "search" },
};

export type Spot = { section: SectionId; page?: string; anchor?: string };

export const HOME: Spot = { section: "profile" };

/** «kinds/<code>»: the page of one kind; KIND_NEW — of a kind that is not there yet. */
const KIND = "kinds/";
export const KIND_NEW = "new";
export const kindPage = (code: string) => `${KIND}${code}`;
/** The code in the address of a page of a kind; undefined — another page. */
export const kindOf = (page?: string) => (page?.startsWith(KIND) ? page.slice(KIND.length) : undefined);

/** «team/<id>»: the page of one helper of Catalyst; undefined — another page. */
export const helperOf = (page?: string) => /^team\/([a-z][a-z0-9-]*)$/.exec(page ?? "")?.[1];

/** What a place gets from the shell: its open page, the row to show, and the ways it may go. */
export interface PageProps {
  page?: string;
  anchor?: string;
  /** opens a page of this place; focus — what takes the focus there, «‹» without it */
  go: (page: string, focus?: string) => void;
  /** the way of «‹» */
  back: () => void;
  /** the open page goes on under another address: nothing on it moves, the cursor stays */
  become: (page: string) => void;
}

/** Where an id leads. An id nobody knows leads to «Профиль». */
export function resolve(raw: string): Spot {
  const anchored = ANCHORS[raw];
  if (anchored) return anchored;
  for (const place of PLACES) {
    if (raw === place.id || place.aliases?.includes(raw)) return { section: place.id };
    for (const page of place.pages)
      if (raw === `${place.id}/${page.id}` || page.aliases?.includes(raw))
        return { section: place.id, page: page.id };
  }
  if (/^atoms\/kinds\/[a-z0-9_]+$/.test(raw)) return { section: "atoms", page: raw.slice("atoms/".length) };
  const helper = raw.startsWith("keeper/") ? raw.slice("keeper/".length) : undefined;
  if (helperOf(helper)) return { section: "keeper", page: helper };
  return raw.startsWith(teamOf("")) || raw.startsWith(refusedOf("")) ? { section: "storage" } : HOME;
}

const BY_ID = Object.fromEntries(PLACES.map((x) => [x.id, x])) as Record<SectionId, Place>;
export const placeOf = (section: SectionId): Place => BY_ID[section];
/** The page of a spot. That of a kind and that of a helper stand in no table: they have no title, the name of the kind
 * and of the helper is their name. */
export function pageOf(spot: Spot): (Omit<Page, "title"> & { title?: string }) | undefined {
  const code = kindOf(spot.page);
  if (spot.page && code) return { id: spot.page, needs: code === KIND_NEW ? ["kinds"] : [] };
  if (spot.section === "keeper" && helperOf(spot.page)) return { id: `${spot.page}` };
  return placeOf(spot.section).pages.find((x) => x.id === spot.page);
}

/** The full address of a spot, the one resolve() reads: «atoms/kinds/note». */
export const addressOf = (spot: Spot): string => (spot.page ? `${spot.section}/${spot.page}` : spot.section);

/** Where «‹» leads from a page: the page above it, or its section. */
export function above(spot: Spot): Spot {
  const parts = (spot.page ?? "").split("/").slice(0, -1);
  return parts.length ? { section: spot.section, page: parts.join("/") } : { section: spot.section };
}

type Session = components["schemas"]["Session"];

/** What the signed-in person has. Until the session is here only what everybody has. */
export function metNeeds(session: Session | undefined, connect: boolean): ReadonlySet<Need> {
  const person = !!session?.agent.startsWith("person:");
  const off = new Set(session?.off ?? []);
  const met = new Set<Need>(session?.role ? ["server"] : ["home"]);
  if (person && session?.local && !session.role) met.add("own");
  if (session?.owner) met.add("owner");
  if (person && session?.can_write) met.add("writes");
  if (met.has("writes") && !off.has("kinds_edit")) met.add("kinds");
  if (connect) met.add("connect");
  for (const feature of ["documents", "speech", "updates", "catalyst"] as const)
    if (!off.has(feature)) met.add(feature);
  return met;
}

export const allows = (met: ReadonlySet<Need>, needs?: readonly Need[]): boolean =>
  (needs ?? []).every((need) => met.has(need));

/** A place is open to the person when its section and its page are. */
export const opens = (met: ReadonlySet<Need>, spot: Spot): boolean =>
  allows(met, placeOf(spot.section).needs) && allows(met, pageOf(spot)?.needs);

/** One setting the search finds. */
export interface Setting {
  /** a short control under this id (CONTROLS in pages/index.ts) is drawn in the results; the rest are a way there */
  id: string;
  /** the address it opens, as resolve() reads it */
  at: string;
  /** the key of its name; none — the place itself */
  label?: string;
  /** hidden words the search also reads, in both languages: every old name of the place and of the setting */
  words?: string;
  needs?: readonly Need[];
}

export const SETTINGS: readonly Setting[] = [
  { id: "display-name", at: "profile", label: "settings.displayName", words: "подпись signature" },
  {
    id: "person-key",
    at: "profile",
    label: "identity.key",
    words: "мой id my id пароль password",
    needs: ["own"],
  },
  { id: "server-key", at: "profile", label: "identity.key", needs: ["server"] },
  {
    id: "person-card",
    at: "profile",
    label: "settings.card",
    words: "визитка business card",
    needs: ["own"],
  },
  { id: "computers", at: "profile", label: "identity.computers", words: "devices ноутбук", needs: ["own"] },
  { id: "people", at: "profile/people", words: "знакомы контакты contacts", needs: ["own"] },
  {
    id: "about",
    at: "profile",
    label: "settings.who",
    words: "выйти служба о службе sign out about the service",
  },
  {
    id: "crystals",
    at: "storage",
    words:
      "хранилище storage создать переименовать влить в другой кристалл удалить облачный " +
      "create rename merge into another crystal delete cloud " +
      "доступ права агентов access rights of agents",
  },
  {
    id: "projects",
    at: "storage",
    label: "crystals.projects_title",
    words: "папки проектов привязать project folders bind .amemo.toml git",
  },
  {
    id: "base",
    at: "storage",
    label: "nav.base",
    words: "служебные сведения копии technical details backup",
  },
  {
    id: "bundles",
    at: "storage",
    label: "settings.s_bundles",
    words: "подборки экспорт bundles export obsidian",
  },
  { id: "team", at: "team", words: "участники members" },
  {
    id: "tags",
    at: "atoms/tags",
    words: "хэштег хештег метка переименовать объединить hashtag label rename merge",
  },
  {
    id: "kinds",
    at: "atoms/kinds",
    words: "виды записей шаблоны record types templates вид записи шаблон template мои виды my kinds",
  },
  {
    id: "new-in",
    at: "atoms",
    label: "settings.new_in",
    words: "файлы и ссылки папка для новых записей files and links new records",
  },
  {
    id: "mention-kind",
    at: "atoms",
    label: "settings.mention_kind",
    words: "файлы и ссылки упоминание files and links mention",
  },
  { id: "docs", at: "documents", label: "docset.docs", words: "документы и поиск documents and search" },
  {
    id: "scans",
    at: "documents",
    label: "docset.ocr",
    words: "ocr pdf языки сканов tesseract scan languages",
  },
  { id: "page-text", at: "documents", label: "settings.s_page_text", words: "очистить clear size" },
  { id: "copies", at: "documents", label: "settings.s_copies", words: "убрать копии remove copies" },
  {
    id: "library",
    at: "documents/library",
    words: "zotero стили styles csl гост список литературы references коллекции collections",
  },
  {
    id: "connections",
    at: "apps",
    words:
      "подключения connections подключить всё connect all облачные чаты cloud chats адрес address " +
      "mcp плагин plugin коннектор connector токен token claude codex chatgpt cursor gemini kimi " +
      "доступ к кристаллам права читать писать crystal access rights read write",
  },
  {
    id: "keeper",
    at: "keeper",
    words:
      "провайдер модель усилие аккаунт войти вход ключ api отвечает " +
      "provider model effort account sign in key answered by",
  },
  {
    id: "keeper-answers",
    at: "keeper/answers",
    words:
      "длина язык стиль характер усилие вопросы под ответом дальше " +
      "length language style effort follow-up questions next",
  },
  {
    id: "keeper-background",
    at: "keeper/background",
    words:
      "фоновая работа обход раз в день связи сравнивать проверять другой моделью сливать повторы карточки " +
      "прибирать записи опечатки " +
      "once a day pass links compare check with another model merge repeats cards tidy typos",
  },
  { id: "keeper-log", at: "keeper/background/log", words: "обходы история passes history" },
  {
    id: "keeper-memory",
    at: "keeper/memory",
    words: "запомнил правила договорились портрет заметки remembers rules agreed about you notes",
  },
  {
    id: "keeper-usage",
    at: "keeper/usage",
    words: "лимит токены неделя статистика тратить меньше limit tokens week statistics costs spend less",
  },
  {
    id: "keeper-spending",
    at: "keeper/usage/more",
    words: "ключ api провайдер порядок запасная запуски в сутки предел key provider order runs a day cap",
  },
  {
    id: "specialists",
    at: "keeper/team",
    words: "команда специалисты роли сайты браузер team specialists roles sites browser",
  },
  {
    id: "keeper-crystals",
    at: "keeper/crystals",
    words:
      "доступ к кристаллам права агента читать писать облачные " +
      "crystal access rights of the agent read write cloud",
  },
  {
    id: "usage",
    at: "keeper/usage",
    label: "settings.keeper.below",
    words:
      "расход лимитов в строке состояния обновляется раз в 5 минут " +
      "usage limits in the status bar every 5 minutes",
  },
  { id: "language", at: "general", label: "settings.language", words: "русский english" },
  { id: "theme", at: "general", label: "settings.theme", words: "оформление appearance тёмная dark light" },
  { id: "effects", at: "general", label: "settings.effects", words: "оформление appearance анимация motion" },
  {
    id: "map.home",
    at: "general",
    label: "settings.core.map.home",
    words: "дополнения карта памяти add-ons memory map",
  },
  {
    id: "semantic",
    at: "semantic",
    label: "docset.search",
    words: "документы и поиск смысловой поиск модель поиска documents and search semantic search model",
    needs: ["documents"],
  },
  {
    id: "dictation",
    at: "general/dictation",
    words:
      "голос речь микрофон язык речи модель модели распознавания речи hugging face " +
      "voice speech microphone spoken language transcription models whisper",
  },
  { id: "keys", at: "general/keys", words: "горячие клавиши hotkeys shortcuts" },
  {
    id: "version",
    at: "updates",
    label: "updates.row",
    words:
      "версия и обновления обновить обновлять автоматически релиз " +
      "version and updates update automatically release",
  },
];

/** The rule of the search: every word of the query stands somewhere in the text, in any order. */
export const answers = (query: string, text: string): boolean =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.toLowerCase().includes(word));

/** A setting is found only where its place is open to the person. */
export const found = (met: ReadonlySet<Need>, setting: Setting): boolean =>
  allows(met, setting.needs) && opens(met, resolve(setting.at));
