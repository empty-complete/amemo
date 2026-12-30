import i18next from "i18next";
import { addStrings, changeLocale, readLocale } from "./i18n";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  localStorage.removeItem("amemo.locale");
  sessionStorage.clear();
});

test.each(["ru-RU", "fr-FR"])("a fresh profile uses English on %s", (osLanguage) => {
  vi.spyOn(navigator, "language", "get").mockReturnValue(osLanguage);
  expect(readLocale()).toBe("en");
  expect(localStorage.getItem("amemo.locale")).toBeNull();
});

test.each(["ru", "en"] as const)("the saved %s choice is read on the next launch", async (locale) => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ja-JP");
  await changeLocale(locale);
  expect(localStorage.getItem("amemo.locale")).toBe(locale);
  expect(readLocale()).toBe(locale);
});

test("an unsupported saved value falls back to English", () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");
  localStorage.setItem("amemo.locale", "de");
  expect(readLocale()).toBe("en");
});

test("an unreadable profile uses English", () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage is blocked", "SecurityError");
  });
  expect(readLocale()).toBe("en");
});

test.each(["ru", "en"] as const)("desktop setup seeds %s for later page loads", (lang) => {
  vi.stubGlobal("__TAURI__", {});
  history.replaceState(null, "", `/ui/#setup-lang=${lang}`);
  expect(readLocale()).toBe(lang);
  history.replaceState(null, "", "/ui/settings");
  expect(localStorage.getItem("amemo.locale")).toBeNull();
  expect(readLocale()).toBe(lang);
});

test("a later desktop setup choice applies until main Settings has a choice", () => {
  vi.stubGlobal("__TAURI__", {});
  history.replaceState(null, "", "/ui/#setup-lang=ru");
  expect(readLocale()).toBe("ru");
  history.replaceState(null, "", "/ui/#setup-lang=en");
  expect(readLocale()).toBe("en");
});

test.each(["ru", "en"] as const)("an explicit main preference for %s wins on restart", (lang) => {
  vi.stubGlobal("__TAURI__", {});
  localStorage.setItem("amemo.locale", lang);
  history.replaceState(null, "", `/ui/#setup-lang=${lang === "ru" ? "en" : "ru"}`);
  expect(readLocale()).toBe(lang);
  expect(localStorage.getItem("amemo.locale")).toBe(lang);
});

test("a regular browser ignores even a copied desktop launch URL", () => {
  history.replaceState(null, "", "/ui/#setup-lang=ru");
  expect(readLocale()).toBe("en");
  expect(localStorage.getItem("amemo.locale")).toBeNull();
});

test("a caller without a browser window uses English", () => {
  vi.stubGlobal("window", undefined);
  expect(readLocale()).toBe("en");
});

test("an invalid saved preference and a failed write still allow the setup language", () => {
  vi.stubGlobal("__TAURI__", {});
  history.replaceState(null, "", "/ui/#setup-lang=ru");
  localStorage.setItem("amemo.locale", "unknown");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  });
  expect(readLocale()).toBe("ru");
});

test("an unreadable desktop preference still allows the setup language", () => {
  vi.stubGlobal("__TAURI__", {});
  history.replaceState(null, "", "/ui/#setup-lang=ru");
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage is blocked", "SecurityError");
  });
  expect(readLocale()).toBe("ru");
});

test("strings added before init wait for it, so the entry chunk cannot blank the application", async () => {
  const fresh = i18next.createInstance();
  expect(() =>
    addStrings({ ru: { probe: "Файла здесь нет" }, en: { probe: "File is not here" } }, fresh),
  ).not.toThrow();
  await fresh.init({ resources: { ru: { translation: {} }, en: { translation: {} } }, lng: "ru" });
  expect(fresh.t("probe")).toBe("Файла здесь нет");
  addStrings({ en: { later: "Later" } }, fresh);
  expect(fresh.t("later", { lng: "en" })).toBe("Later");
});

test("the page starts with one language; the other comes with the choice, and its common strings win", async () => {
  const { i18n, loadLocale } = await import("./i18n");
  await loadLocale("en");
  const common = i18n.t("nav.settings", { lng: "en" });
  addStrings({ en: { nav: { settings: "A feature's own word" } } });
  await loadLocale("en");
  expect(i18n.t("nav.settings", { lng: "en" })).toBe(common);
});

test("the name of a record in a comparison is its title", async () => {
  const { i18n, loadLocale } = await import("./i18n");
  await loadLocale("ru");
  await loadLocale("en");
  expect(i18n.t("review.field.label", { lng: "ru" })).toBe("Название");
  expect(i18n.t("review.field.label", { lng: "en" })).toBe("Title");
});

test("no module adds a bundle directly: every feature goes through addStrings", () => {
  const sources = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!./i18n.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const direct = Object.entries(sources)
    .filter(([, text]) => text.includes(".addResourceBundle("))
    .map(([path]) => path);
  expect(Object.keys(sources).length).toBeGreaterThan(50);
  expect(direct).toEqual([]);
});
