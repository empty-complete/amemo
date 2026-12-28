import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { settingsWindow } from "../features/settings/store";
import { placeStore } from "../features/write/place";
import { covered } from "./covered";
import { findWindow } from "./shell/find";
import { foldColumn } from "./shell/fold";
import { collapseAll, treePick } from "./shell/folderTree";
import { inApp } from "./shell/WindowControls";
import { goKey, shortcuts as k } from "./shortcuts";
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
  (e.code === k.menu.code && bare(e)) || (e.code === "KeyP" && primaryModifier(e));

/** G, затем буква — на страницу. */
const PAGES: Record<string, "/" | "/news" | "/changes"> = {
  [k.home.code]: "/",
  [k.news.code]: "/news",
  KeyR: "/news",
  [k.changes.code]: "/changes",
};

/** Клавиша вкладок и что она делает. */
function ofTabs(e: KeyboardEvent): (() => void) | undefined {
  if (e.code === (e.shiftKey ? k.previous.code : k.next.code))
    return () => nextTab(e.shiftKey ? -1 : 1);
  if (e.code === (e.shiftKey ? k.reopen.code : k.fresh.code)) return e.shiftKey ? reopenTab : newTab;
  if (e.shiftKey) return undefined;
  if (e.code === k.close.code) return () => closeTab();
  if (e.code === "PageDown") return () => nextTab(1);
  if (e.code === "PageUp") return () => nextTab(-1);
  const n = Number(/^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1]);
  return n >= Number(k.number.face) && n <= Number(k.last.face) ? () => tabAt(n) : undefined;
}

/** Клавиши окна программы: в браузере они его собственные. Что на клавише — или ничего, если она не наша. */
function ofProgram(e: KeyboardEvent, find: () => void): (() => void) | undefined {
  if (e.code === k.menu.code && bare(e))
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
  if (e.code === k.larger.code || e.code === "NumpadAdd") return () => zoom.step(1);
  if (e.shiftKey) return undefined;
  if (e.code === k.smaller.code || e.code === "NumpadSubtract") return () => zoom.step(-1);
  if (e.code === k.reset.code || e.code === "Numpad0") return zoom.reset;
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
      const say = primaryModifier(e) && e.code === k.voice.code;
      const act = say ? voice?.start : voice && bare(e) && voice.press(e.key);
      if (act && (say || !covered())) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat && (!say || !covered())) act();
        return;
      }
      if (!primaryModifier(e) || e.code !== k.capture.code) return;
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
      if (primaryModifier(e) && e.code === k.find.code) {
        e.preventDefault();
        findWindow.key();
        return;
      }
      if (primaryModifier(e) && e.code === k.settings.code) {
        // настройки — окном поверх рабочей области, как в Obsidian
        e.preventDefault();
        settingsWindow.open();
        return;
      }
      if (inField(document.activeElement)) return;
      if (primaryModifier(e) && e.code === k.fold.code) {
        // в тексте это жирный шрифт, над страницей окно — колонки не видно
        if (covered()) return;
        e.preventDefault();
        foldColumn();
        return;
      }
      if (mod || e.altKey) return;
      const page = g && !e.shiftKey ? PAGES[e.code] : undefined;
      if (e.code !== goKey) g = false;
      if (page) {
        e.preventDefault();
        void navigate({ to: page });
      } else if (e.code === "Slash") {
        e.preventDefault();
        focusSearch();
      } else if (e.code === k.full.code && !e.shiftKey) {
        e.preventDefault();
        placeStore.openQuick(true);
      } else if (e.code === k.folders.code && e.shiftKey) {
        // Shift+C — свернуть все папки в панели
        e.preventDefault();
        collapseAll();
      } else if (e.code === "Escape") {
        treePick.clear();
      } else if (e.code === goKey) {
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
