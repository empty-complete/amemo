// The places of the settings: the rows of the menu, the pages behind the rows with «›» and every setting the search
// finds. Search ranks the names in these tables ahead of aliases. The files in pages/ draw the places.
// The raw string of settingsWindow.open() and of ?settings= stays in the store: resolve() only says which place it
// means, so every link of an older version keeps working.
import type { components } from "../../api/schema";
import type { IconName } from "../../ui/icons";
import { MCP_ADDRESS, MENU, ONTOLOGY_LIBRARY, refusedOf, teamOf } from "./store";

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
  | "import"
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
  {
    id: "storage",
    icon: "crystal",
    title: "settings.s_storage",
    aliases: [ONTOLOGY_LIBRARY],
    pages: [
      { id: "export", title: "settings.to_file" },
      { id: "import", title: "settings.from_file", needs: ["import"] },
      { id: "service", title: "settings.storage_about" },
    ],
  },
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
    pages: [
      { id: "library", title: "settings.s_library", needs: ["home"], aliases: ["zotero", "styles"] },
      { id: "library/style", title: "docset.style_title", needs: ["home"] },
    ],
  },
  {
    id: "apps",
    icon: "link",
    title: "settings.s_apps",
    needs: ["connect"],
    aliases: ["connections"],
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
  [MCP_ADDRESS]: { section: "apps", anchor: "address" },
  "documents/scans": { section: "documents", anchor: "scans" },
  "keeper/accounts": { section: "keeper", anchor: "accounts" },
  "keeper/own": { section: "keeper", anchor: "own" },
  updates: { section: "general", anchor: "version" },
  autobackup: { section: "general", anchor: "autobackup" },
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

/** Кристалл и его страницы. Старые ссылки из «Новое» ведут сразу к нужному списку. */
const CRYSTAL = /^c-([0-9a-f-]+)(?:\/(agents|folders|members|scheme))?$/i;
export const crystalOf = (page?: string) => CRYSTAL.exec(page ?? "")?.[1];
export const crystalPage = (id: string) => `c-${id}`;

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
  const page = raw.slice("storage/".length);
  if (raw.startsWith("storage/") && crystalOf(page)) return { section: "storage", page };
  for (const prefix of [teamOf(""), refusedOf("")]) {
    if (!raw.startsWith(prefix)) continue;
    const id = raw.slice(prefix.length);
    return { section: "storage", page: crystalPage(id) + (prefix === teamOf("") ? "/members" : "") };
  }
  return HOME;
}

const BY_ID = Object.fromEntries(PLACES.map((x) => [x.id, x])) as Record<SectionId, Place>;
export const placeOf = (section: SectionId): Place => BY_ID[section];
/** The page of a spot. That of a kind and that of a helper stand in no table: they have no title, the name of the kind
 * and of the helper is their name. */
export function pageOf(spot: Spot): (Omit<Page, "title"> & { title?: string }) | undefined {
  if (spot.page && crystalOf(spot.page)) {
    const part = spot.page.split("/")[1];
    return { id: spot.page, title: part ? `storage.${part}` : undefined };
  }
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
  if (met.has("writes") && !off.has("bundles_import")) met.add("import");
  if (met.has("writes") && !off.has("kinds_edit")) met.add("kinds");
  if (connect) met.add("connect");
  if (session?.owner && !session.role && !off.has("speech")) met.add("speech");
  for (const feature of ["documents", "updates", "catalyst"] as const)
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
    words: "мой id my id пароль password 12 слов файл ключа 12 words key file",
    needs: ["own"],
  },
  {
    id: "person-card",
    at: "profile",
    label: "settings.card",
    words: "визитка карточка подпись сайт business card signature website",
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
      "хранилище storage создать переименовать влить в другой кристалл удалить облачный подключить " +
      "create rename merge into another crystal delete cloud connect a crystal " +
      "доступ права агентов access rights of agents",
  },
  {
    id: "new-records",
    at: "storage",
    label: "storage.new_records",
    words: "куда писать по умолчанию default destination",
    needs: ["writes"],
  },
  { id: "agent-records", at: "storage", label: "storage.agent_records", needs: ["owner"] },
  {
    id: "projects",
    at: "storage",
    label: "crystals.projects_title",
    words: "папки проектов привязать доверять project folders bind trust .amemo.toml git",
  },
  {
    id: "base",
    at: "storage/service",
    words: "о кристалле база версии диагностика копии about this crystal technical details database backup",
  },
  {
    id: "bundles",
    at: "storage/export",
    words: "подборки импорт и экспорт выгрузить в файл bundles import and export obsidian",
  },
  {
    id: "import",
    at: "storage/import",
    words: "подборки импорт импортировать загрузить из файла import bundles obsidian notion evernote",
  },
  {
    id: "team",
    at: "team",
    words: "участники приглашения компьютеры журнал members invitations devices log",
  },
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
  {
    id: "docs",
    at: "documents",
    label: "docset.docs",
    words: "документы и поиск файлы путь каталог docs folder documents and search",
  },
  {
    id: "scans",
    at: "documents/scans",
    label: "docset.ocr",
    words: "ocr pdf языки сканов tesseract scan languages распознавание сканов scan recognition",
  },
  {
    id: "care",
    at: "documents",
    label: "docset.all",
    words: "проверить файлы текст документов очистить убрать копии check files text clear remove copies",
    needs: ["owner"],
  },
  { id: "style", at: "documents/library/style", label: "docset.style", words: "apa ieee elsevier vancouver" },
  {
    id: "library",
    at: "documents/library",
    words:
      "zotero mendeley стиль стили styles csl гост apa ieee список литературы " +
      "references коллекции collections",
  },
  {
    id: "connections",
    at: "apps",
    words:
      "подключения connections подключить всё connect all облачные чаты cloud chats плагин plugin " +
      "коннектор connector доступ к кристаллам права читать писать crystal access rights read write",
  },
  {
    id: "app-claude",
    at: "apps",
    label: "settings.app_claude",
    words: "claude code cloud desktop anthropic сайт site телефон phone wsl подключения connections",
  },
  {
    id: "app-chatgpt",
    at: "apps",
    label: "settings.app_chatgpt",
    words: "codex cloud openai сайт site wsl подключения connections",
  },
  {
    id: "app-other",
    at: "apps",
    label: "settings.app_other",
    words:
      "подключения токен token ключ доступа access key api key base url baseurl mcp адрес address " +
      "интеграции integrations чат chat cursor vs code opencode gemini kimi",
  },
  {
    id: "mcp-address",
    at: MCP_ADDRESS,
    label: "settings.mcp_address",
    words: "адрес в интернете address on the internet tailscale url публичный public base url",
  },
  {
    id: "keeper",
    at: "keeper",
    words:
      "провайдер модель усилие аккаунт войти вход ключ api отвечает " +
      "provider model effort account sign in key answered by",
  },
  {
    id: "keeper-own",
    at: "keeper/own",
    label: "settings.keeper.own",
    words:
      "своя локальная модель на этом компьютере own local model ollama lm studio openrouter " +
      "base url baseurl адрес address токен token ключ api key",
    needs: ["own"],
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
  { id: "language", at: "general", label: "settings.language", words: "русский английский russian english" },
  {
    id: "theme",
    at: "general",
    label: "settings.theme",
    words: "вид оформление светлая тёмная appearance dark light",
  },
  {
    id: "effects",
    at: "general",
    label: "settings.effects",
    words: "оформление эффекты движение effects appearance анимация motion",
  },
  {
    id: "map.record",
    at: "general",
    label: "settings.core.map.record",
    words: "окрестность связи карта links neighbourhood map",
  },
  {
    id: "map.home",
    at: "general",
    label: "settings.core.map.home",
    words: "вид граф дополнения карта памяти add-ons memory map graph",
  },
  {
    id: "semantic",
    at: "semantic",
    label: "docset.search",
    words:
      "документы и поиск смысловой поиск модель поиска семантический эмбеддинги " +
      "documents and search semantic search model embeddings",
    needs: ["documents"],
  },
  {
    id: "dictation",
    at: "general/dictation",
    words:
      "голос речь микрофон язык речи модель модели распознавания речи hugging face " +
      "voice speech microphone spoken language transcription models whisper",
  },
  {
    id: "autobackup",
    at: "autobackup",
    label: "autoBackup.on",
    words:
      "бэкап бекап архив резервная копия копии папка как часто хранить последний бэкап сделать сейчас " +
      "backup back up archive folder how often keep last backup back up now",
    needs: ["own"],
  },
  {
    id: "keys",
    at: "general/keys",
    words: "горячие клавиши хоткеи клавиатура hotkeys keyboard shortcuts ctrl",
  },
  {
    id: "version",
    at: "updates",
    label: "updates.row",
    words:
      "версия и обновления обновление обновить обновлять автоматически релиз " +
      "version and updates update automatically release",
  },
];

const normal = (text: string) => text.toLowerCase().replaceAll("ё", "е");

/** The rule of the search: every word of the query stands somewhere in the text, in any order. */
export const answers = (query: string, text: string): boolean =>
  normal(query)
    .split(/\s+/)
    .every((word) => normal(text).includes(word));

/** A prefix of the displayed name comes first, then its other matches, then paths and hidden words. */
export function searchRank(query: string, name: string) {
  if (normal(name).startsWith(normal(query.trim()))) return 0;
  return answers(query, name) ? 1 : 2;
}

/** A setting is found only where its place is open to the person. */
export const found = (met: ReadonlySet<Need>, setting: Setting): boolean =>
  allows(met, setting.needs) && opens(met, resolve(setting.at));
