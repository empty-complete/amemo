import { motion } from "../ui/motion/chips";

export type Theme = "system" | "light" | "dark";
type Shown = "light" | "dark";
const KEY = "amemo.theme";
const dark = () => window.matchMedia("(prefers-color-scheme: dark)");

/** Выбор человека; без localStorage (приватное окно, запрет) — «как в системе». */
export function readTheme(): Theme {
  try {
    const t = window.localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function resolveTheme(t: Theme): Shown {
  return t === "system" ? (dark().matches ? "dark" : "light") : t;
}

/** Тема, к которой страница уже идёт: второе быстрое нажатие меняет её, а не ту, что ещё видна. */
let coming: Shown | null = null;

/** Ставит data-theme и класс на <html>: HeroUI читает оба. */
function put() {
  if (!coming) return;
  const root = document.documentElement;
  // части со своим переходом цвета пришли бы позже остальных: в этот кадр ни один не начнётся (styles/move.css)
  root.dataset.theming = "";
  root.dataset.theme = coming;
  root.classList.remove("light", "dark");
  root.classList.add(coming);
  root.getBoundingClientRect();
  delete root.dataset.theming;
  coming = null;
}

/** Вся страница разом проявляется в новой теме; без движения или без снимков в движке тема встаёт сразу. */
function show(next: Shown) {
  coming = next;
  const same = document.documentElement.dataset.theme === next;
  const able = typeof document.startViewTransition === "function";
  if (same || !able || motion() === "still" || document.hidden) return put();
  const going = document.startViewTransition(put);
  // прерванный переход отвечает отказом: тема при этом уже стоит
  going.ready.catch(() => {});
  // снимки двух тем лежат поверх страницы и забирают нажатие: оно их снимает и доходит до своей кнопки
  const press = () => {
    going.skipTransition();
    window.addEventListener(
      "click",
      async (e) => {
        if (e.target !== document.documentElement) return;
        await going.finished;
        document.elementFromPoint(e.clientX, e.clientY)?.dispatchEvent(new MouseEvent("click", e));
      },
      { capture: true, once: true },
    );
  };
  window.addEventListener("pointerdown", press, { capture: true, once: true });
  const end = () => window.removeEventListener("pointerdown", press, { capture: true });
  going.finished.then(end, end);
}

/** Показывает тему и запоминает выбор. */
export function applyTheme(t: Theme) {
  show(resolveTheme(t));
  try {
    if (t === "system") window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, t);
  } catch {
    // хранилище недоступно: выбор живёт до перезагрузки
  }
}

/** Тёмная ли тема сейчас на экране (в компонентах — useDarkTheme). */
export const isDark = () => document.documentElement.dataset.theme === "dark";
/** Нажатие: увиденное меняется на другое и становится выбором человека. */
export const toggleTheme = () =>
  applyTheme((coming ?? document.documentElement.dataset.theme) === "dark" ? "light" : "dark");

/** При «как в системе» следить за сменой темы ОС. */
export function watchSystemTheme(): () => void {
  const mq = dark();
  const on = () => {
    if (readTheme() === "system") applyTheme("system");
  };
  mq.addEventListener("change", on);
  return () => mq.removeEventListener("change", on);
}
