import type { components } from "../../api/schema";
import {
  above,
  answers,
  found,
  HOME,
  KIND_NEW,
  metNeeds,
  opens,
  PLACES,
  pageOf,
  resolve,
  SETTINGS,
} from "./places";
import { kindPlace, MCP_ADDRESS, MENU, ONTOLOGY_LIBRARY, teamOf } from "./store";

type Session = components["schemas"]["Session"];
const person: Session = {
  agent: "person:anna",
  base: "0193b000-0000-7000-8000-000000000001",
  amem_version: "0.1.0",
  semantic: "used",
  can_write: true,
  owner: true,
};
const own = metNeeds({ ...person, local: true }, true);

/** Every id the settings were ever opened with: links, notices, ?settings=, the command line. */
const OLD: Record<string, string> = {
  profile: "profile",
  "person-key": "profile",
  people: "profile/people",
  general: "general",
  appearance: "general",
  core: "general",
  updates: "general#version",
  speech: "general/dictation",
  hotkeys: "general/keys",
  files: "atoms",
  tags: "atoms/tags",
  kinds: "atoms/kinds",
  "kinds/mine": "atoms/kinds",
  "atoms/kinds/mine": "atoms/kinds",
  [kindPlace()]: "atoms/kinds",
  [kindPlace("zamer_2")]: "atoms/kinds/zamer_2",
  "atoms/kinds/new": "atoms/kinds/new",
  documents: "documents",
  zotero: "documents/library",
  styles: "documents/library",
  storage: "storage",
  "storage/export": "storage/export",
  "storage/import": "storage/import",
  "storage/service": "storage/service",
  [ONTOLOGY_LIBRARY]: "storage",
  [teamOf("0190a000-0000-7000-8000-00000000c0de")]: "storage/c-0190a000-0000-7000-8000-00000000c0de/members",
  "storage/c-f00d/agents": "storage/c-f00d/agents",
  connections: "apps",
  [MCP_ADDRESS]: "apps#address",
  keeper: "keeper",
  "keeper/usage": "keeper/usage",
  "keeper/usage/more": "keeper/usage/more",
  "keeper/accounts": "keeper#accounts",
  "keeper/own": "keeper#own",
  "keeper/background": "keeper/background",
  agents: "keeper",
  linking: "keeper",
  "keeper/team": "keeper/team",
  "keeper/team/linker": "keeper/team/linker",
  "keeper/team/own-1a": "keeper/team/own-1a",
  team: "team",
  [MENU]: "profile",
  "no-such-place": "profile",
};

test.each(Object.entries(OLD))("the old id %s leads to %s", (id, place) => {
  const { section, page, anchor } = resolve(id);
  expect(`${section}${page ? `/${page}` : ""}${anchor ? `#${anchor}` : ""}`).toBe(place);
});

test("the menu has seven rows, and «Команда» after «Кристаллы» only on a team server", () => {
  const rows = (met: ReturnType<typeof metNeeds>) =>
    PLACES.filter((x) => opens(met, { section: x.id })).map((x) => x.id);
  expect(rows(own)).toEqual(["profile", "storage", "atoms", "documents", "apps", "keeper", "general"]);
  const member = metNeeds(
    { ...person, owner: false, role: "member", off: ["documents", "speech", "updates", "catalyst"] },
    false,
  );
  expect(rows(member)).toEqual(["profile", "storage", "team", "atoms", "general"]);
});

test("every setting stands in a place that opens, and every address it names is its own", () => {
  expect(new Set(SETTINGS.map((x) => x.id)).size).toBe(SETTINGS.length);
  for (const setting of SETTINGS.filter((x) => !x.needs?.includes("server") && x.id !== "team")) {
    expect(found(own, setting), setting.id).toBe(true);
    // an address nobody knows would silently lead to «Профиль»
    if (setting.at !== "profile") expect(resolve(setting.at), setting.id).not.toEqual(HOME);
  }
});

// the names on the buttons and in the rows behind «›», and the names of a19: a place alone does not show them
test.each([
  ["about", "О службе", "About the service"],
  ["crystals", "Влить в другой кристалл", "Merge into another crystal"],
  ["crystals", "Права агентов", "Rights of agents"],
  ["connections", "Подключить всё", "Connect all"],
  ["connections", "Доступ к кристаллам", "Crystal access"],
  ["app-other", "Ключ доступа", "Access key"],
  ["keeper", "Провайдер", "Provider"],
  ["keeper-own", "Своя модель", "Own model"],
  ["keeper-own", "Токен", "Base URL"],
  ["keeper-answers", "Вопросы под ответом", "Follow-up questions"],
  ["keeper-background", "Фоновая работа", "Once a day"],
  ["keeper-background", "Проверять другой моделью", "Check with another model"],
  ["specialists", "Специалисты", "Specialists"],
  ["usage", "Расход лимитов в строке состояния", "Usage limits in the status bar"],
  ["keeper-crystals", "Доступ к кристаллам", "Crystal access"],
  ["semantic", "Модель поиска", "Search model"],
  ["scans", "Распознавание сканов", "Scan recognition"],
  ["dictation", "Модели распознавания речи", "Transcription models"],
  ["dictation", "Язык речи", "Spoken language"],
  ["version", "Обновлять автоматически", "Update automatically"],
  ["person-card", "Визитка", "Business card"],
] as const)("the search finds %s by «%s» and «%s»", (id, ru, en) => {
  const words = SETTINGS.find((x) => x.id === id)?.words ?? "";
  expect([answers(ru, words), answers(en, words)]).toEqual([true, true]);
  expect(answers(`${ru} нет`, words)).toBe(false);
});

test("«Каталист» is a place of the owner: nobody else opens it, a page of it or finds one", () => {
  const other = metNeeds({ ...person, owner: false, local: true }, true);
  const his = SETTINGS.filter((x) => resolve(x.at).section === "keeper");
  expect(his.length).toBeGreaterThan(5);
  for (const [met, open] of [
    [own, true],
    [other, false],
  ] as const) {
    for (const at of ["keeper", "keeper/team", "keeper/team/linker"])
      expect(opens(met, resolve(at))).toBe(open);
    expect(his.map((x) => found(met, x))).toEqual(his.map(() => open));
  }
});

test("the page of a helper has no title in the table, and «‹» leads from it to the helpers", () => {
  const helper = resolve("keeper/team/linker");
  expect(pageOf(helper)).toEqual({ id: "team/linker" });
  expect(pageOf(above(helper))?.title).toBe("settings.keeper.team");
  expect(pageOf(above(resolve("keeper/usage/more")))?.title).toBe("settings.keeper.usage");
});

test("the page of a new kind opens for who may change kinds, that of a kind for everybody", () => {
  const server = { ...person, owner: false };
  const admin = metNeeds({ ...server, role: "admin" }, false);
  const member = metNeeds({ ...server, role: "member", off: ["kinds_edit"] }, false);
  const reader = metNeeds({ ...server, role: "reader", can_write: false, off: ["kinds_edit"] }, false);
  const open = (id: string) => [own, admin, member, reader].map((met) => opens(met, resolve(id)));
  expect(open(kindPlace("note"))).toEqual([true, true, true, true]);
  expect(open(kindPlace(KIND_NEW))).toEqual([true, true, false, false]);
});

test("what a team server refuses is not found either", () => {
  const met = metNeeds({ ...person, owner: false, role: "reader", off: ["documents", "updates"] }, false);
  const ids = SETTINGS.filter((x) => found(met, x)).map((x) => x.id);
  const none = ["people", "person-key", "server-key", "docs", "library", "semantic", "dictation"];
  for (const gone of [...none, "connections", "mcp-address"]) expect(ids).not.toContain(gone);
  // the version stays: without /updates it is a plain row
  expect(ids).toEqual(expect.arrayContaining(["team", "language", "version"]));
});
