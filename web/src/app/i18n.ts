import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "../i18n/en.json";
import ru from "../i18n/ru.json";
import { MOD } from "../ui/platform";

export type Locale = "ru" | "en";
const KEY = "amemo.locale";

export function readLocale(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    const v = window.localStorage.getItem(KEY);
    if (v === "ru" || v === "en") return v;
  } catch {
    // The main preference may be unavailable.
  }
  if (!("__TAURI__" in window)) return "en";

  // Keep the native handoff across route reloads. Only Settings writes the persistent preference.
  let setupLang = new URLSearchParams(window.location.hash.slice(1)).get("setup-lang");
  try {
    if (setupLang === "ru" || setupLang === "en") window.sessionStorage.setItem(KEY, setupLang);
    else setupLang = window.sessionStorage.getItem(KEY);
  } catch {
    // The URL still supplies the choice for this launch when session storage is blocked.
  }
  return setupLang === "ru" ? "ru" : "en";
}

export async function setupI18n(locale: Locale = readLocale()) {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      resources: { ru: { translation: ru }, en: { translation: en } },
      lng: locale,
      fallbackLng: "ru",
      interpolation: { escapeValue: false, defaultVariables: { mod: MOD } },
    });
  }
  document.documentElement.lang = locale;
  return i18n;
}

export async function changeLocale(locale: Locale) {
  try {
    window.localStorage.setItem(KEY, locale);
  } catch {
    // хранилище недоступно
  }
  await i18n.changeLanguage(locale);
  document.documentElement.lang = locale;
}

export { i18n };
