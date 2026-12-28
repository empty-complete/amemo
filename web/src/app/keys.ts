import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { settingsWindow } from "../features/settings/store";
import { placeStore } from "../features/write/place";
import { covered } from "./covered";
import { findWindow } from "./shell/find";
import { foldColumn } from "./shell/fold";
import { collapseAll, treePick } from "./shell/folderTree";
import { inApp } from "./shell/WindowControls";
import { closeTab, newTab, nextTab, reopenTab, tabAt } from "./tabs/deeds";
import { zoom } from "./zoom";

function inField(el: Element | null) {
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
}

export function primaryModifier(e: KeyboardEvent) {
  return e.metaKey !== e.ctrlKey && !e.shiftKey && !e.altKey;
}

const bare = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

/** Только пока открыта запись на компьютере с диктовкой. */
type Voice = { start: () => void; press: (key: string) => (() => void) | undefined };
let voice: Voice | undefined;
export function bindVoice(keys: Voice) {
  voice = keys;
  return () => {
    if (voice === keys) voice = undefined;
  };
}

/** Что окно программы (WebView2) сделало бы само: на F10 — своё меню, на Ctrl+P — печать. */
const ofWebView = (e: KeyboardEvent) =>
  (e.code === "F10" && bare(e)) || (e.code === "KeyP" && primaryModifier(e));

/** G, затем буква — на страницу. */
const PAGES = { KeyH: "/", KeyN: "/news", KeyR: "/news", KeyC: "/changes" } as const;

/** Клавиша вкладок и что она делает. */
function ofTabs(e: KeyboardEvent): (() => void) | undefined {
  if (e.code === "Tab") return () => nextTab(e.shiftKey ? -1 : 1);
  if (e.code === "KeyT") return e.shiftKey ? reopenTab : newTab;
  if (e.shiftKey) return undefined;
  if (e.code === "KeyW") return () => closeTab();
  if (e.code === "PageDown") return () => nextTab(1);
  if (e.code === "PageUp") return () => nextTab(-1);
  const n = Number(/^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1]);
  return n ? () => tabAt(n) : undefined;
}

/** Клавиши окна программы: в браузере они его собственные. Что на клавише — или ничего, если она не наша. */
function ofProgram(e: KeyboardEvent, find: () => void): (() => void) | undefined {
  if (e.code === "F10" && bare(e))
    return () => {
      if (!covered()) document.querySelector<HTMLElement>(".bar__dots")?.click();
    };
  if (e.metaKey === e.ctrlKey || e.altKey) return undefined;
  const tab = ofTabs(e);
  // над страницей окно: вкладок под ним не видно
  if (tab)
    return () => {
      if (!covered()) tab();
    };
  // «+» стоит на клавише «=» с Shift и без него
  if (e.code === "Equal" || e.code === "NumpadAdd") return () => zoom.step(1);
  if (e.shiftKey) return undefined;
  if (e.code === "Minus" || e.code === "NumpadSubtract") return () => zoom.step(-1);
  if (e.code === "Digit0" || e.code === "Numpad0") return zoom.reset;
  return e.code === "KeyP" ? find : undefined;
}

/** Клавиши оболочки: по event.code, работают в русской раскладке. */
export function useHotkeys({ focusSearch }: { focusSearch: () => void }) {
  const navigate = useNavigate();
  useEffect(() => {
    let g = false;
    let gTimer: ReturnType<typeof setTimeout> | undefined;
    function onCapture(e: KeyboardEvent) {
      // окно над страницей может не выпускать клавиш (быстрая запись): эти держим до него, делать им нечего
      if (inApp && ofWebView(e) && covered()) return e.preventDefault();
      if (e.isComposing || e.keyCode === 229) return;
      const say = primaryModifier(e) && e.code === "KeyR";
      const act = say ? voice?.start : voice && bare(e) && voice.press(e.key);
      if (act && (say || !covered())) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && (!say || !covered())) act();
        return;
      }
      if (!primaryModifier(e) || e.code !== "KeyN") return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) findWindow.close(placeStore.openCapture);
    }
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const deed = inApp ? ofProgram(e, focusSearch) : undefined;
      if (deed) {
        // удержанная клавиша тоже не достаётся окну: у него на F10 своё меню, на Ctrl+P — печать
        e.preventDefault();
        if (!e.repeat) deed();
        return;
      }
      if (e.repeat) return;
      const mod = e.metaKey || e.ctrlKey;
      if (primaryModifier(e) && e.code === "KeyK") {
        e.preventDefault();
        findWindow.key();
        return;
      }
      if (primaryModifier(e) && e.code === "Comma") {
        // настройки — окном поверх рабочей области, как в Obsidian
        e.preventDefault();
        settingsWindow.open();
        return;
      }
      if (inField(document.activeElement)) return;
      if (primaryModifier(e) && e.code === "KeyB") {
        // в тексте это жирный шрифт, над страницей окно — колонки не видно
        if (covered()) return;
        e.preventDefault();
        foldColumn();
        return;
      }
      if (mod || e.altKey) return;
      const page = g && !e.shiftKey ? PAGES[e.code as keyof typeof PAGES] : undefined;
      if (e.code !== "KeyG") g = false;
      if (page) {
        e.preventDefault();
        void navigate({ to: page });
      } else if (e.code === "Slash") {
        e.preventDefault();
        focusSearch();
      } else if (e.code === "KeyN" && !e.shiftKey) {
        e.preventDefault();
        placeStore.openQuick(true);
      } else if (e.code === "KeyC" && e.shiftKey) {
        // Shift+C — свернуть все папки в панели
        e.preventDefault();
        collapseAll();
      } else if (e.code === "Escape") {
        treePick.clear();
      } else if (e.code === "KeyG") {
        g = true;
        clearTimeout(gTimer);
        gTimer = setTimeout(() => (g = false), 1200);
      }
    }
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onKey);
      clearTimeout(gTimer);
    };
  }, [focusSearch, navigate]);
}
